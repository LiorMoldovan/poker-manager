// Server-side notification dispatcher.
//
// The pg_net trigger on notification_jobs INSERT (and the pg_cron sweep
// every minute) call this Edge Function with `{ job_id, kind }` in the
// body and the shared secret in `X-Worker-Secret`. The worker:
//
//   1. Claims the job via the service-role-aware RPC
//      (claim_notification_job_internal). The claim is atomic via
//      `FOR UPDATE SKIP LOCKED`, so a duplicate webhook+sweep race ends
//      with one winner and one no-op.
//   2. Reads context from the DB using the service-role client (the
//      worker has no user JWT — RLS would otherwise hide everything).
//   3. Builds a Hebrew push title/body and email subject/body from
//      simple templates. The per-kind message builders mirror the spirit
//      of the rich client-side helpers in `src/utils/scheduleNotifications.ts`
//      but trade gender-aware conjugation (`verbForName`) for plain
//      neutral Hebrew. Result: every push/email lands reliably even when
//      no client is online — the original goal of this rebuild.
//   4. Resolves the recipient player names for that kind. Each kind has
//      a different audience rule (creation = permanent members,
//      target_filled = yes-voters on the pinned date, vote_change =
//      admins/owners/super-admins/subscribers, trivia_report_filed =
//      super-admins, etc.).
//   5. POSTs to /api/send-push and (if email is enabled for the group)
//      to /api/send-email per recipient, using `X-Worker-Secret` so
//      those endpoints accept the call without a user JWT and switch to
//      service-role DB access for their internal queries.
//   6. Marks the job done (or failed, with attempts incremented) via
//      complete_notification_job_internal. Failures with retries left
//      flip back to `pending`; the next pg_cron sweep retries. Three
//      attempts max, then terminal `failed`.
//
// The worker is best-effort per-channel: a push failure doesn't block
// the email leg, and vice versa. The job is marked `done` if AT LEAST
// ONE channel succeeded — partial delivery is preferable to repeating
// the whole job and double-pushing the channel that already worked.
// Total channel failure flips the job to `failed` after the third try.

import { verifyAuth } from './_auth';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const config = { runtime: 'edge' };

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://ursjltxklmxmapfvkttj.supabase.co';

// Owner group identifier — only this group can broadcast email (cost
// control: EmailJS is one shared free-tier account). Mirror of the
// /api/send-email check; computed once per cold start.
const OWNER_GROUP_ID = process.env.OWNER_GROUP_ID || '';

// ─── Shared types ──────────────────────────────────────────────────────────

type Kind =
  | 'creation' | 'expanded' | 'confirmed' | 'cancellation' | 'target_filled'
  | 'vote_change' | 'reminder'
  // Automatic nudges (migration 120). Built entirely server-side by
  // fn_sweep_poll_reminders, which puts the Hebrew copy and the recipient
  // list straight into the payload — so they fall into the generic
  // payload-driven branch of planForJob with no kind-specific handler.
  // Push-only and permanents-only, both enforced upstream in the sweep.
  | 'reminder_no_vote' | 'reminder_maybe'
  | 'trivia_report_filed' | 'trivia_report_resolved'
  | 'training_report_filed' | 'training_report_resolved' | 'training_milestone'
  // Per-date exclude broadcast (migration 087). Client pre-builds the
  // Hebrew push/email payload in sendDateExcludedNotifications and
  // enqueues with the kind. Falls into the generic payload-driven
  // branch of planForJob (line ~631) — no kind-specific handler
  // needed; the recipient list is built client-side (poll voters ∪
  // permanent members) and passed via `recipient_player_names`.
  | 'date_excluded'
  | 'waitlist_promoted'
  | 'roster_change'
  | 'forecast_mismatch';

interface Job {
  id: string;
  group_id: string;
  poll_id: string | null;
  kind: Kind;
  attempts: number;
  payload: Record<string, unknown>;
}

interface BuiltMessage {
  pushTitle: string;
  pushBody: string;
  emailSubject: string;
  // emailBody is plain text; the existing /api/send-email wraps it in an
  // RTL-direction HTML envelope before handing to EmailJS.
  emailBody: string;
  // Deep-link URL relative to the app origin (used in the push payload).
  url: string;
}

interface DispatchPlan {
  message: BuiltMessage;
  recipientPlayerNames: string[];
  kind?: string;
  // Push to every subscriber in the group rather than to
  // recipientPlayerNames, which then only governs the email leg. Used by the
  // two group-wide announcements ('creation', 'target_filled'). Expressed to
  // send-push by omitting the target list, which also keeps a 40-name roster
  // out of a PostgREST query string.
  pushToWholeGroup?: boolean;
  // When set, push goes to `recipientPlayerNames` but email is restricted
  // to this narrower list. Mirrors the client dispatcher's option of the
  // same name. An empty array means "push only for this leg".
  emailRecipientNames?: string[];
  groupId: string;
  // When true, the email leg is skipped entirely (group has emails off,
  // or kind is push-only by design — trivia/training reports).
  pushOnly: boolean;
  // When true, the push leg is skipped (group has push disabled). Email
  // can still fire if pushOnly is also false. Both flags being true =
  // the job is a no-op (planForJob returns null in that case).
  emailOnly: boolean;
  // Optional email message to send as a fallback ONLY to recipients whose
  // push delivery failed (e.g. 410 Gone) when pushOnly is true.
  fallbackEmailMessage?: BuiltMessage;
  // Set on an AT-TARGET 'confirmed' job: the message we're about to send
  // already says the table is full, so any queued 'target_filled' for
  // this poll would repeat it. Mirrors the browser worker's
  // preemptTargetFilledJobRpc call (src/utils/notificationWorker.ts).
  preemptTargetFilledPollId?: string;
}

// ─── Service-role Supabase client (RLS bypassed) ───────────────────────────

let _supabase: SupabaseClient | null = null;
function db(): SupabaseClient {
  if (_supabase) return _supabase;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) throw new Error('SUPABASE_SERVICE_ROLE_KEY missing');
  _supabase = createClient(SUPABASE_URL, serviceKey, {
    auth: { persistSession: false },
  });
  return _supabase;
}

// ─── Hebrew formatters ─────────────────────────────────────────────────────

// Resolve the Hebrew weekday for a YYYY-MM-DD calendar date.
// IMPORTANT: do NOT combine the date with the wall-clock time and then
// pass timeZone:'Asia/Jerusalem' to toLocaleDateString. The Edge runtime
// is in UTC, so `new Date('2026-05-14T21:00')` parses as 2026-05-14T21:00Z;
// shifting that to Asia/Jerusalem (UTC+3 in DST) bumps it past midnight
// to 2026-05-15 and the weekday renders one day late ("14/5 יום שישי"
// instead of "14/5 יום חמישי"). Anchor at noon UTC and read the weekday
// in UTC so the calendar date is immune to any reasonable TZ offset.
function hebrewWeekdayForDate(dateIso: string): string {
  const d = new Date(`${dateIso}T12:00:00Z`);
  return d.toLocaleDateString('he-IL', { weekday: 'long', timeZone: 'UTC' });
}

function formatHebrewDateTime(dateIso: string, timeStr: string | null): string {
  try {
    const t = timeStr ? timeStr.slice(0, 5) : '21:00';
    const weekday = hebrewWeekdayForDate(dateIso);
    const day = Number(dateIso.slice(8, 10));
    const month = Number(dateIso.slice(5, 7));
    return `${day}/${month} ${weekday} ${t}`;
  } catch {
    return dateIso;
  }
}

function formatHebrewDateTimeVerbose(dateIso: string, timeStr: string | null): string {
  try {
    const t = timeStr ? timeStr.slice(0, 5) : null;
    const weekday = hebrewWeekdayForDate(dateIso);
    const day = Number(dateIso.slice(8, 10));
    const month = Number(dateIso.slice(5, 7));
    const timeLabel = t ? ` בשעה ${t}` : '';
    return `תאריך ${day}/${month}, ${weekday}${timeLabel}`;
  } catch {
    return dateIso;
  }
}

function deepLinkUrl(pollId: string): string {
  // Top-level `/schedule` route as of v5.60. Old `/settings?tab=schedule`
  // URLs are transparently redirected by SettingsScreen on the client,
  // so push notifications already in users' OS queues continue to work.
  return `/schedule?pollId=${encodeURIComponent(pollId)}`;
}

// Absolute URL for email bodies (push uses the relative path above).
function emailVoteLink(pollIdOrSlug: string): string {
  return `${resolvePublicOrigin()}/p/${encodeURIComponent(pollIdOrSlug)}`;
}

// Two-NBSP indent so HTML email's `white-space: normal` doesn't collapse
// the visual hierarchy. Same trick the client-side builders use.
const I = '\u00a0\u00a0';

function emailGreeting(name: string): string {
  return name ? `היי ${name},\n\n` : '';
}

// ─── Poll context loader ───────────────────────────────────────────────────

interface PollCtx {
  poll: {
    id: string;
    group_id: string;
    status: string;
    target_player_count: number;
    confirmed_date_id: string | null;
    expanded_at: string | null;
    default_location: string | null;
    cancellation_reason: string | null;
    share_slug: string | null;
  };
  dates: Array<{
    id: string;
    proposed_date: string;
    proposed_time: string | null;
    location: string | null;
    disabled_at: string | null;
  }>;
  votes: Array<{
    player_id: string;
    date_id: string;
    response: string;
    user_id: string | null;
    voted_at?: string;
    is_preferred?: boolean;
    created_at: string;
  }>;
  playersById: Map<string, { id: string; name: string; type: string }>;
  playersByName: Map<string, { id: string; name: string; type: string }>;
}

async function loadPollCtx(pollId: string): Promise<PollCtx | null> {
  const sb = db();
  const [pollRes, datesRes, votesRes, playersRes] = await Promise.all([
    sb.from('game_polls').select('id, group_id, status, target_player_count, confirmed_date_id, expanded_at, default_location, cancellation_reason, share_slug').eq('id', pollId).maybeSingle(),
    sb.from('game_poll_dates').select('id, proposed_date, proposed_time, location, disabled_at').eq('poll_id', pollId).order('proposed_date'),
    sb.from('game_poll_votes').select('player_id, date_id, response, user_id, created_at, voted_at, is_preferred').eq('poll_id', pollId),
    // Deferred: load all players in the group (cheap, one query) so the
    // recipient resolver and confirmed-line builder have name + type.
    sb.from('players').select('id, name, type, group_id'),
  ]);
  if (pollRes.error || !pollRes.data) return null;
  const groupId = (pollRes.data as { group_id: string }).group_id;
  const playersRaw = (playersRes.data || []) as Array<{ id: string; name: string; type: string; group_id: string }>;
  const groupPlayers = playersRaw.filter(p => p.group_id === groupId);
  const playersById = new Map(groupPlayers.map(p => [p.id, p]));
  const playersByName = new Map(groupPlayers.map(p => [p.name, p]));
  return {
    poll: pollRes.data as PollCtx['poll'],
    dates: (datesRes.data || []) as PollCtx['dates'],
    votes: (votesRes.data || []) as PollCtx['votes'],
    playersById,
    playersByName,
  };
}

// ─── Recipient resolution ──────────────────────────────────────────────────

// Returns the names of yes-voters on the pinned date, ordered by RSVP time
// (matches the client builder so the confirmed-line ordering is consistent).
function yesVoterNamesOnPinnedDate(ctx: PollCtx): string[] {
  const dateId = ctx.poll.confirmed_date_id;
  if (!dateId) return [];
  return ctx.votes
    .filter(v => v.date_id === dateId && v.response === 'yes')
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map(v => ctx.playersById.get(v.player_id)?.name)
    .filter((n): n is string => Boolean(n));
}

function waitlistVoterNamesOnPinnedDate(ctx: PollCtx): string[] {
  const dateId = ctx.poll.confirmed_date_id;
  if (!dateId) return [];
  return ctx.votes
    .filter(v => v.date_id === dateId && v.response === 'waitlist')
    .sort((a, b) => (a.voted_at || a.created_at).localeCompare(b.voted_at || b.created_at))
    .map((v, idx) => {
      const name = ctx.playersById.get(v.player_id)?.name;
      return name ? `#${idx + 1} ${name}` : null;
    })
    .filter((n): n is string => Boolean(n));
}

function permanentNames(ctx: PollCtx): string[] {
  const out: string[] = [];
  for (const p of ctx.playersById.values()) {
    if (p.type === 'permanent') out.push(p.name);
  }
  return out;
}


function guestAndPermanentGuestNames(ctx: PollCtx): string[] {
  const out: string[] = [];
  for (const p of ctx.playersById.values()) {
    if (p.type === 'permanent_guest' || p.type === 'guest') out.push(p.name);
  }
  return out;
}

// Everyone who should hear that a date got picked, minus the players who
// are already in the game. Mirrors resolveConfirmedOthers in
// src/utils/scheduleNotifications.ts — the two workers race for the same
// job, so they have to agree on the audience.
//
// Guests are included only once the poll has expanded: before that they
// were never shown the poll, and telling them about a night they could not
// have joined reads as noise.
//
// This audience is push-only, so there is no narrower email variant to
// compute. Someone who said no to this date still gets the push — knowing
// the night is settled is how they plan around it.
function confirmedOthersNames(ctx: PollCtx): string[] {
  const expanded = !!ctx.poll.expanded_at;
  const ids = new Set<string>();
  for (const p of ctx.playersById.values()) {
    if (p.type === 'permanent') ids.add(p.id);
    else if (expanded && (p.type === 'permanent_guest' || p.type === 'guest')) ids.add(p.id);
  }
  // Anyone who engaged with the poll hears the outcome regardless of tier.
  for (const v of ctx.votes) ids.add(v.player_id);

  for (const v of ctx.votes) {
    if (v.date_id !== ctx.poll.confirmed_date_id) continue;
    if (v.response === 'yes') ids.delete(v.player_id);
  }

  const out: string[] = [];
  for (const id of ids) {
    const name = ctx.playersById.get(id)?.name;
    if (name) out.push(name);
  }
  return out;
}

function allParticipantNames(ctx: PollCtx): string[] {
  const seen = new Set<string>();
  for (const v of ctx.votes) {
    const name = ctx.playersById.get(v.player_id)?.name;
    if (name) seen.add(name);
  }
  // Cancellation also pings everyone who could have voted — admins
  // + permanents — so they know not to wait.
  for (const p of ctx.playersById.values()) {
    if (p.type === 'permanent') seen.add(p.name);
  }
  return Array.from(seen);
}

// Server-side equivalent of get_poll_change_recipients RPC — everyone in
// the group whose own preference flag is on, minus the actor. Role and the
// old per-poll game_poll_change_subscribers table no longer participate:
// see migration 118 for why, and for the backfill that made the switchover
// a no-op for every existing member.
async function voteChangeRecipientNames(pollId: string, actorUserId: string | null): Promise<string[]> {
  const sb = db();
  // The existing RPC is SECURITY DEFINER but checks auth.uid(). We have
  // no user — go straight at the underlying tables via service-role.
  const { data: poll } = await sb.from('game_polls').select('group_id').eq('id', pollId).maybeSingle();
  if (!poll) return [];
  const groupId = (poll as { group_id: string }).group_id;

  const { data: members } = await sb.from('group_members')
    .select('user_id, schedule_vote_change_notifs, player_id')
    .eq('group_id', groupId);
  const memberRows = (members || []) as Array<{ user_id: string; schedule_vote_change_notifs: boolean | null; player_id: string }>;

  // Resolve player names by joining group_members.player_id → players.name.
  const playerIds = memberRows.map(m => m.player_id).filter(Boolean);
  const { data: players } = playerIds.length
    ? await sb.from('players').select('id, name').in('id', playerIds)
    : { data: [] as Array<{ id: string; name: string }> };
  const nameById = new Map(((players || []) as Array<{ id: string; name: string }>).map(p => [p.id, p.name]));

  // vote_change is strictly push-only: only players who have an active push subscription should be targeted.
  const { data: subs } = await sb.from('push_subscriptions')
    .select('player_name')
    .eq('group_id', groupId);
  const pushNames = new Set((subs || []).map(s => (s as { player_name?: string }).player_name).filter(Boolean));

  const out = new Set<string>();
  for (const m of memberRows) {
    if (m.user_id === actorUserId) continue;
    // Absent means on, matching the column default and the SQL rule.
    if (m.schedule_vote_change_notifs === false) continue;
    const name = nameById.get(m.player_id);
    if (name && pushNames.has(name)) out.add(name);
  }
  return Array.from(out);
}

async function superAdminPlayerNamesInGroup(groupId: string): Promise<string[]> {
  const sb = db();
  // Reuse the existing RPC — it's SECURITY DEFINER and works for the
  // service role too (it doesn't reference auth.uid() in its body).
  const { data, error } = await sb.rpc('get_super_admin_player_names_in_group', { p_group_id: groupId });
  if (error || !data) return [];
  return data as string[];
}

async function allAdminPlayerNamesInGroup(groupId: string): Promise<string[]> {
  const sb = db();
  const { data: members } = await sb
    .from('group_members')
    .select('role, player_id')
    .eq('group_id', groupId)
    .eq('role', 'admin');
  const pIds = (members || []).map(m => (m as { player_id?: string }).player_id).filter(Boolean) as string[];
  const names = new Set<string>();
  if (pIds.length > 0) {
    const { data: players } = await sb.from('players').select('name').in('id', pIds);
    for (const p of (players || []) as Array<{ name?: string }>) {
      if (p.name) names.add(p.name);
    }
  }
  const supers = await superAdminPlayerNamesInGroup(groupId);
  for (const s of supers) names.add(s);
  return Array.from(names);
}

// ─── Message builders (one per kind) ───────────────────────────────────────

// Each builder produces a BuiltMessage. They're intentionally simpler than
// the client-side builders in scheduleNotifications.ts — they drop the
// gender-aware verb conjugations (`verbForName`) in favor of neutral
// Hebrew. This is the deliberate trade for full server-side reliability.

function buildCreationMessage(ctx: PollCtx): BuiltMessage {
  const dateLines = ctx.dates.map(d => {
    const loc = d.location || ctx.poll.default_location;
    return `• ${formatHebrewDateTime(d.proposed_date, d.proposed_time)}${loc ? ` — ${loc}` : ''}`;
  }).join('\n');
  const subject = '🃏 ערב פוקר חדש — הצביעו!';
  const datesCount = ctx.dates.length;
  const pushBody = datesCount === 1
    ? 'הוצע תאריך אחד. היכנסו והצביעו 📅'
    : `הוצעו ${datesCount} תאריכים. היכנסו והצביעו 📅`;
  const cta = `\n\n${I}👉 להצבעה: ${emailVoteLink(ctx.poll.share_slug || ctx.poll.id)}`;
  return {
    pushTitle: subject,
    pushBody,
    emailSubject: subject,
    emailBody:
      'נפתחה הצבעה חדשה לערב פוקר.\n\n' +
      `${I}📅 התאריכים המוצעים:\n${dateLines}\n\n` +
      `${I}🎯 יעד: ${ctx.poll.target_player_count} שחקנים` +
      cta,
    url: deepLinkUrl(ctx.poll.id),
  };
}

// "Open to everyone" is a recruitment pitch, so it has to answer the only
// question a guest actually has: is there room, and for when. The old copy
// answered neither — it listed every proposed date, including ones an admin
// had already excluded, and never showed how full the night was.
//
// Two shapes, because expansion can find the poll in two very different
// states. If a date is already pinned there is nothing to choose, only a
// seat to claim. If nothing is pinned yet the dates are still competing,
// so each one carries its own yes-tally.
function buildExpandedMessage(ctx: PollCtx): BuiltMessage {
  const open = ctx.dates.filter(d => !d.disabled_at);
  const target = ctx.poll.target_player_count;
  const yesOn = (dateId: string) =>
    ctx.votes.filter(v => v.date_id === dateId && v.response === 'yes').length;
  const seatsLine = (taken: number) => {
    const missing = Math.max(0, target - taken);
    if (missing === 0) return 'המקומות מלאים כרגע';
    return missing === 1 ? 'נשאר מקום אחד' : `נשארו ${missing} מקומות`;
  };
  const link = emailVoteLink(ctx.poll.share_slug || ctx.poll.id);
  const pinned = ctx.poll.confirmed_date_id
    ? open.find(d => d.id === ctx.poll.confirmed_date_id)
    : undefined;

  if (pinned) {
    const loc = pinned.location || ctx.poll.default_location;
    const when = formatHebrewDateTime(pinned.proposed_date, pinned.proposed_time);
    const seats = seatsLine(yesOn(pinned.id));
    return {
      pushTitle: '🎯 נקבע תאריך — יש מקום',
      pushBody: `${when}${loc ? ` — ${loc}` : ''} · ${seats}`,
      emailSubject: '🎯 נקבע תאריך — נשארו מקומות',
      emailBody:
        'הערב נסגר על תאריך, ועדיין מחפשים שחקנים.\n\n' +
        `${I}📅 ${formatHebrewDateTimeVerbose(pinned.proposed_date, pinned.proposed_time)}\n` +
        (loc ? `${I}📍 ${loc}\n` : '') +
        `${I}🪑 ${seats} מתוך ${target}\n\n` +
        `👉 לאישור הגעה: ${link}`,
      url: deepLinkUrl(ctx.poll.id),
    };
  }

  const dateLines = open.map(d => {
    const loc = d.location || ctx.poll.default_location;
    const taken = yesOn(d.id);
    return `• ${formatHebrewDateTime(d.proposed_date, d.proposed_time)}`
      + `${loc ? ` — ${loc}` : ''} · ${taken}/${target} אישרו`
      + (() => {
          const wl = ctx.votes.filter(v => v.date_id === d.id && v.response === 'waitlist').length;
          const pref = open.length >= 2
            ? ctx.votes.filter(v => v.date_id === d.id && v.is_preferred && (v.response === 'yes' || v.response === 'waitlist')).length
            : 0;
          return `${wl > 0 ? ` (⏳ ${wl} בהמתנה)` : ''}${pref > 0 ? ` · ⭐ ${pref} מעדיפים` : ''}`;
        })();
  }).join('\n');
  const leading = open.reduce((max, d) => Math.max(max, yesOn(d.id)), 0);
  const missing = Math.max(0, target - leading);

  return {
    pushTitle: '🎯 ההצבעה פתוחה לכולם',
    pushBody: missing === 0
      ? 'ההצבעה נפתחה לכולם — היכנסו והצביעו 📅'
      : missing === 1
        ? 'חסר שחקן אחד לסגירת הערב — היכנסו והצביעו 📅'
        : `חסרים ${missing} שחקנים לסגירת הערב — היכנסו והצביעו 📅`,
    emailSubject: '🎯 ההצבעה פתוחה — הצטרפו',
    emailBody:
      'ההצבעה לערב הפוקר נפתחה לכולם. אלה התאריכים ומצב ההצבעה בכל אחד:\n\n' +
      `${I}📅 התאריכים הפתוחים:\n${dateLines}\n\n` +
      `${I}🎯 יעד: ${target} שחקנים\n\n` +
      `👉 להצבעה: ${link}`,
    url: deepLinkUrl(ctx.poll.id),
  };
}

// A pin can land in one of two states, and they are genuinely different
// news: the date is set AND the table is full ("נסגר"), or the date is
// set but seats are still open ("נבחר תאריך — חסרים שחקנים"). Until
// migration 110 this builder ignored the distinction and always sent the
// "נסגר — ניפגש" copy, byte-identical to buildTargetFilledMessage below
// except for the title. That's what made the confirmed/target_filled
// pair read as the same message twice. The below-target branch mirrors
// the client's buildConfirmedBelowTargetYesMessage, minus the
// gender-aware conjugation the server deliberately trades away.
function buildConfirmedMessage(ctx: PollCtx): BuiltMessage | null {
  const dateRow = ctx.dates.find(d => d.id === ctx.poll.confirmed_date_id);
  if (!dateRow) return null;
  const loc = dateRow.location || ctx.poll.default_location;
  const dateCompact = formatHebrewDateTime(dateRow.proposed_date, dateRow.proposed_time);
  const dateVerbose = formatHebrewDateTimeVerbose(dateRow.proposed_date, dateRow.proposed_time);
  const yesNames = yesVoterNamesOnPinnedDate(ctx);
  const yesCount = yesNames.length;
  let confirmedLine: string;
  if (yesCount === 0) confirmedLine = '0 שחקנים אישרו';
  else if (yesCount === 1) confirmedLine = `שחקן אחד אישר: ${yesNames[0]}.`;
  else confirmedLine = `${yesCount} שחקנים אישרו: ${yesNames.join(', ')}.`;
  const locLine = loc ? `${I}📍 מיקום - ${loc}\n` : '';
  const cta = `\n\n${I}👉 לפרטים: ${emailVoteLink(ctx.poll.share_slug || ctx.poll.id)}`;

  const missing = Math.max(0, ctx.poll.target_player_count - yesCount);
  if (missing > 0) {
    const seatsPhrase = missing === 1
      ? 'נשאר עוד מקום אחרון'
      : `נשארו עוד ${missing} מקומות`;
    const subject = '✅ התאריך נבחר — עוד לא סגור';
    return {
      pushTitle: subject,
      pushBody: `${dateCompact}${loc ? ` — ${loc}` : ''} · ${seatsPhrase}`,
      emailSubject: subject,
      emailBody:
        'נבחר תאריך לערב הפוקר 🎯\n\n' +
        `${I}📅 ${dateVerbose}\n` +
        locLine +
        `${I}👥 ${confirmedLine}\n` +
        `🪑 ${seatsPhrase}\n\n` +
        'אם יש אורח שמתאים לו להצטרף — עדכנו 🤝' +
        cta,
      url: deepLinkUrl(ctx.poll.id),
    };
  }

  return {
    pushTitle: '✅ המשחק נסגר!',
    pushBody: `${dateCompact}${loc ? ` — ${loc}` : ''}`,
    emailSubject: '✅ נסגר! ניפגש בערב פוקר 🃏',
    emailBody:
      'הצבעת ערב הפוקר נסגרה — ניפגש 🎉\n\n' +
      `${I}📅 ${dateVerbose}\n` +
      locLine +
      `${I}👥 ${confirmedLine}` +
      (() => {
        const wl = waitlistVoterNamesOnPinnedDate(ctx);
        return wl.length > 0 ? `\n${I}⏳ רשימת המתנה (${wl.length}): ${wl.join(', ')}.` : '';
      })() +
      cta +
      '\n\nנתראה על השולחן! 🃏',
    url: deepLinkUrl(ctx.poll.id),
  };
}

// The other half of a date-selected announcement: the people who are NOT
// in the game. buildConfirmedMessage speaks to the yes-voters; until now
// nobody spoke to anyone else, so a member who hadn't voted was never told
// the night had been settled — the one fact they need in order to plan
// around it.
function buildConfirmedOthersMessage(ctx: PollCtx): BuiltMessage | null {
  const dateRow = ctx.dates.find(d => d.id === ctx.poll.confirmed_date_id);
  if (!dateRow) return null;
  const loc = dateRow.location || ctx.poll.default_location;
  const dateCompact = formatHebrewDateTime(dateRow.proposed_date, dateRow.proposed_time);
  const dateVerbose = formatHebrewDateTimeVerbose(dateRow.proposed_date, dateRow.proposed_time);
  const yesNames = yesVoterNamesOnPinnedDate(ctx);
  const yesCount = yesNames.length;
  const missing = Math.max(0, ctx.poll.target_player_count - yesCount);

  let confirmedLine: string;
  if (yesCount === 0) confirmedLine = '0 שחקנים אישרו';
  else if (yesCount === 1) confirmedLine = `שחקן אחד אישר: ${yesNames[0]}.`;
  else confirmedLine = `${yesCount} שחקנים אישרו: ${yesNames.join(', ')}.`;

  const locLine = loc ? `${I}📍 מיקום - ${loc}\n` : '';
  const cta = `\n\n${I}👉 לפרטים: ${emailVoteLink(ctx.poll.share_slug || ctx.poll.id)}`;

  if (missing === 0) {
    return {
      pushTitle: '📅 נקבע תאריך לערב הפוקר',
      pushBody: `${dateCompact}${loc ? ` — ${loc}` : ''} · המשחק מלא — ניתן להירשם לרשימת ההמתנה ⏳`,
      emailSubject: '📅 נקבע תאריך לערב הפוקר',
      emailBody:
        'נקבע תאריך לערב הפוקר 🎯\n\n' +
        `${I}📅 ${dateVerbose}\n` +
        locLine +
        `${I}👥 ${confirmedLine}\n` +
        (() => {
          const wl = waitlistVoterNamesOnPinnedDate(ctx);
          const wlBlock = wl.length > 0 ? `${I}⏳ רשימת המתנה (${wl.length}): ${wl.join(', ')}.\n` : '';
          return `${wlBlock}🪑 כל המקומות תפוסים — ניתן להירשם לרשימת ההמתנה באפליקציה ולקבל עדכון אוטומטי אם יתפנה מקום ⏳`;
        })() +
        cta,
      url: deepLinkUrl(ctx.poll.id),
    };
  }

  const seatsPhrase = missing === 1
    ? 'נשאר עוד מקום אחרון'
    : `נשארו עוד ${missing} מקומות`;
  return {
    pushTitle: '✅ התאריך נבחר — עוד לא סגור',
    pushBody: `${dateCompact}${loc ? ` — ${loc}` : ''} · ${seatsPhrase}`,
    emailSubject: '✅ התאריך נבחר — עוד לא סגור',
    emailBody:
      'נבחר תאריך לערב הפוקר 🎯\n\n' +
      `${I}📅 ${dateVerbose}\n` +
      locLine +
      `${I}👥 ${confirmedLine}\n` +
      `🪑 ${seatsPhrase}\n\n` +
      'רוצה מקום? עדכנו בהצבעה 🤝' +
      cta,
    url: deepLinkUrl(ctx.poll.id),
  };
}

function buildTargetFilledMessage(ctx: PollCtx): BuiltMessage | null {
  const dateRow = ctx.dates.find(d => d.id === ctx.poll.confirmed_date_id);
  if (!dateRow) return null;
  const loc = dateRow.location || ctx.poll.default_location;
  const dateCompact = formatHebrewDateTime(dateRow.proposed_date, dateRow.proposed_time);
  const dateVerbose = formatHebrewDateTimeVerbose(dateRow.proposed_date, dateRow.proposed_time);
  const yesNames = yesVoterNamesOnPinnedDate(ctx);
  const yesCount = yesNames.length;
  let confirmedLine: string;
  if (yesCount === 0) confirmedLine = '0 שחקנים אישרו';
  else if (yesCount === 1) confirmedLine = `שחקן אחד אישר: ${yesNames[0]}.`;
  else confirmedLine = `${yesCount} שחקנים אישרו: ${yesNames.join(', ')}.`;
  const locLine = loc ? `${I}📍 מיקום - ${loc}\n` : '';
  const cta = `\n\n${I}👉 לפרטים: ${emailVoteLink(ctx.poll.share_slug || ctx.poll.id)}`;
  return {
    pushTitle: '🎉 המשחק מלא — ניפגש!',
    pushBody: `${dateCompact}${loc ? ` — ${loc}` : ''}`,
    emailSubject: '🎉 המשחק מלא — ניפגש בערב פוקר 🃏',
    emailBody:
      'הצבעת ערב הפוקר נסגרה — ניפגש 🎉\n\n' +
      `${I}📅 ${dateVerbose}\n` +
      locLine +
      `${I}👥 ${confirmedLine}` +
      (() => {
        const wl = waitlistVoterNamesOnPinnedDate(ctx);
        return wl.length > 0 ? `\n${I}⏳ רשימת המתנה (${wl.length}): ${wl.join(', ')}.` : '';
      })() +
      cta +
      '\n\nנתראה על השולחן! 🃏',
    url: deepLinkUrl(ctx.poll.id),
  };
}

function buildCancellationMessage(ctx: PollCtx): BuiltMessage {
  const reason = ctx.poll.cancellation_reason?.trim();
  const reasonLine = reason ? `\n\nסיבה: ${reason}` : '';
  return {
    pushTitle: '❌ ההצבעה בוטלה',
    pushBody: 'ערב הפוקר בוטל הפעם — נתראה במשחק הבא 🃏',
    emailSubject: '❌ ערב הפוקר בוטל',
    emailBody:
      'ערב הפוקר בוטל הפעם.' +
      reasonLine +
      '\n\nנתראה במשחק הבא 🃏',
    url: deepLinkUrl(ctx.poll.id),
  };
}

function buildVoteChangeMessage(
  ctx: PollCtx,
  payload: Record<string, unknown>,
): BuiltMessage | null {
  const dateId   = payload.date_id   as string | undefined;
  const playerId = payload.player_id as string | undefined;
  const response = payload.response  as string | undefined;
  const isNew    = payload.is_new_vote === true;
  if (!dateId || !playerId || !response) return null;
  const dateRow = ctx.dates.find(d => d.id === dateId);
  const player  = ctx.playersById.get(playerId);
  if (!dateRow || !player) return null;
  const responseLabel: Record<string, string> = {
    yes: 'מגיע',
    no: 'לא מגיע',
    maybe: 'אעדכן',
    waitlist: 'רשימת המתנה',
  };
  const verb = isNew ? 'הצביע' : 'עדכן הצבעה';
  const fromWaitlist = payload.from_waitlist === true;
  const dateLabel = formatHebrewDateTime(dateRow.proposed_date, dateRow.proposed_time);
  const wlSorted = ctx.votes
    .filter(v => v.date_id === dateId && v.response === 'waitlist')
    .sort((a, b) => (a.voted_at || a.created_at).localeCompare(b.voted_at || b.created_at));
  const wlIdx = wlSorted.findIndex(v => v.player_id === playerId);
  const wlPosSuffix = response === 'waitlist' && wlIdx >= 0 ? ` (#${wlIdx + 1})` : '';
  const voteRow = ctx.votes.find(v => v.date_id === dateId && v.player_id === playerId);
  const enabledDatesCount = ctx.dates.filter(d => !d.disabled_at).length;
  const prefSuffix = voteRow?.is_preferred && enabledDatesCount >= 2 && (response === 'yes' || response === 'waitlist')
    ? ' ⭐'
    : '';
  const yesCountOnDate = ctx.votes.filter(v => v.date_id === dateId && v.response === 'yes').length;
  const wlCountOnDate = wlSorted.length;
  const seatSummary = `\n\n📊 אישרו ${yesCountOnDate} מתוך ${ctx.poll.target_player_count}${wlCountOnDate > 0 ? ` · ⏳ ${wlCountOnDate} בהמתנה` : ''}`;
  const text = fromWaitlist
    ? `${player.name} נכנס למשחק מרשימת ההמתנה ✓${prefSuffix} — ${dateLabel}`
    : `${player.name} ${verb}: ${responseLabel[response] || response}${wlPosSuffix}${prefSuffix} — ${dateLabel}`;
  const titleText = fromWaitlist
    ? '🎉 קודם מרשימת ההמתנה'
    : (isNew ? '🗳 הצבעה חדשה' : '🗳 שינוי בהצבעה');

  return {
    pushTitle: titleText,
    pushBody: text,
    emailSubject: fromWaitlist ? ('🎉 ' + player.name + ' קודם מרשימת ההמתנה') : ('🗳 ' + player.name + ' ' + verb),
    emailBody:
      text + seatSummary + '\n\n' +
      '👉 לצפייה בהצבעה: ' + emailVoteLink(ctx.poll.share_slug || ctx.poll.id),
    url: deepLinkUrl(ctx.poll.id),
  };
}

function buildRosterChangeMessage(
  ctx: PollCtx,
  payload: Record<string, unknown>,
): BuiltMessage | null {
  const dateId = (typeof payload.date_id === 'string' ? payload.date_id : null) || ctx.poll.confirmed_date_id;
  const dateRow = ctx.dates.find(d => d.id === dateId);
  if (!dateRow) return null;
  const loc = dateRow.location || ctx.poll.default_location;
  const dateCompact = formatHebrewDateTime(dateRow.proposed_date, dateRow.proposed_time);
  const dateVerbose = formatHebrewDateTimeVerbose(dateRow.proposed_date, dateRow.proposed_time);
  const promotedName = String(payload.promoted_player_name || 'שחקן');
  const droppedName = payload.dropped_player_name ? String(payload.dropped_player_name) : null;
  const changePhrase = droppedName
    ? `${promotedName} נכנס להרכב במקום ${droppedName}`
    : `${promotedName} נכנס להרכב המשחק`;
  const yesNames = yesVoterNamesOnPinnedDate(ctx);
  const yesCount = yesNames.length;
  const locLine = loc ? `${I}📍 מיקום - ${loc}\n` : '';
  const cta = `\n\n${I}👉 לפרטים: ${emailVoteLink(ctx.poll.share_slug || ctx.poll.id)}`;

  return {
    pushTitle: '🔄 עדכון הרכב למשחק',
    pushBody: `${changePhrase} — ${dateCompact}${loc ? ` · ${loc}` : ''}`,
    emailSubject: '🔄 עדכון הרכב לערב הפוקר 🃏',
    emailBody:
      'התעדכן הרכב השחקנים לערב הפוקר 🎯\n\n' +
      `${I}📅 ${dateVerbose}\n` +
      locLine +
      `${I}🔄 ${changePhrase}\n` +
      `${I}👥 ${yesCount} שחקנים אישרו: ${yesNames.join(', ')}.\n` +
      cta +
      '\n\nנתראה על השולחן! 🃏',
    url: deepLinkUrl(ctx.poll.id),
  };
}

function buildTriviaReportFiledMessage(payload: Record<string, unknown>): BuiltMessage {
  const reporter = String(payload.reporter_name || 'שחקן');
  const reason   = String(payload.reason || 'other');
  const question = String(payload.question_text || '');
  const reasonLabel: Record<string, string> = {
    wrong_answer: 'תשובה שגויה',
    unclear_question: 'שאלה לא ברורה',
    other: 'דיווח כללי',
  };
  const snippet = question.length > 80 ? `${question.slice(0, 77)}...` : question;
  const body = `${reporter} (${reasonLabel[reason] || reason}) — ${snippet}`;
  return {
    pushTitle: '🚩 דיווח חדש על שאלת חידון',
    pushBody: body,
    emailSubject: '🚩 דיווח חדש על שאלת חידון',
    emailBody: body,
    url: '/settings?tab=triviaReports',
  };
}

function buildTriviaReportResolvedMessage(payload: Record<string, unknown>): BuiltMessage {
  const outcome = String(payload.outcome || 'accept');
  const question = String(payload.question_text || '');
  const snippet = question.length > 80 ? `${question.slice(0, 77)}...` : question;
  const isAccept = outcome === 'accept';
  return {
    pushTitle: isAccept ? '✅ הדיווח שלך התקבל' : 'ℹ️ הדיווח שלך נבדק',
    pushBody: isAccept
      ? `הדיווח התקבל — השאלה תתוקן בעדכון הבא. ${snippet}`
      : `החלטנו שהשאלה תקינה — היא נשארת במאגר. ${snippet}`,
    emailSubject: isAccept ? '✅ הדיווח שלך התקבל' : 'ℹ️ הדיווח שלך נבדק',
    emailBody: isAccept
      ? `הדיווח שהגשת התקבל. השאלה תתוקן בעדכון הבא של המשחק.\n\nשאלה: ${question}`
      : `הדיווח שהגשת נבדק. החלטנו שהשאלה תקינה — היא נשארת במאגר.\n\nשאלה: ${question}`,
    url: '/settings?tab=triviaReports',
  };
}

// Generic builder for pre-built payloads — reminders + training reports
// + training milestones enqueue with a complete `{ title, body, ... }`
// payload because the client side knows the ad-hoc context (per-recipient
// reminder lists, batched flag counts, milestone numbers). The worker
// just unwraps and dispatches.
function buildFromPayload(payload: Record<string, unknown>): BuiltMessage | null {
  const t = String(payload.push_title || payload.title || '');
  const b = String(payload.push_body  || payload.body  || '');
  if (!t || !b) return null;
  return {
    pushTitle: t,
    pushBody: b,
    emailSubject: String(payload.email_subject || t),
    emailBody:    String(payload.email_body    || b),
    url:          String(payload.url           || '/'),
  };
}

// Rich email reminder for unvoted regulars who do not have push subscriptions.
// Displays the live voting status of all proposed dates and a direct CTA link.
function buildNoVoteEmailReminderMessage(
  ctx: PollCtx,
  payload: Record<string, unknown>,
): BuiltMessage {
  const target = ctx.poll.target_player_count;
  const openDates = ctx.dates.filter(d => !d.disabled_at);
  const yesOn = (dateId: string) =>
    ctx.votes.filter(v => v.date_id === dateId && v.response === 'yes').length;

  const dateLines = openDates.map(d => {
    const loc = d.location || ctx.poll.default_location;
    const taken = yesOn(d.id);
    const wl = ctx.votes.filter(v => v.date_id === d.id && v.response === 'waitlist').length;
    const pref = openDates.length >= 2
      ? ctx.votes.filter(v => v.date_id === d.id && v.is_preferred && (v.response === 'yes' || v.response === 'waitlist')).length
      : 0;
    return `• ${formatHebrewDateTime(d.proposed_date, d.proposed_time)}${loc ? ` — ${loc}` : ''} · ${taken}/${target} אישרו${wl > 0 ? ` (⏳ ${wl} בהמתנה)` : ''}${pref > 0 ? ` · ⭐ ${pref} מעדיפים` : ''}`;
  }).join('\n');

  const link = emailVoteLink(ctx.poll.share_slug || ctx.poll.id);
  const subject = '🃏 תזכורת: טרם הצבעת בסקר השבועי';
  const customBody = typeof payload.push_body === 'string' && payload.push_body
    ? payload.push_body
    : 'מחר הסקר ייפתח גם לאורחים — כדאי להצביע בהקדם ולשריין מקום!';

  return {
    pushTitle: '🃏 טרם הצבעת בסקר',
    pushBody: customBody,
    emailSubject: subject,
    emailBody:
      'היי,\n\n' +
      'טרם הצבעת בסקר לקראת ערב הפוקר הקרוב.\n\n' +
      `${I}📅 מצב ההצבעה בתאריכים המוצעים:\n${dateLines}\n\n` +
      `${I}🎯 יעד: ${target} שחקנים\n\n` +
      `${customBody}\n\n` +
      `👉 להצבעה: ${link}`,
    url: deepLinkUrl(ctx.poll.id),
  };
}

// ─── Obsolescence guard ────────────────────────────────────────────────────
//
// Quiet hours (migration 117) can hold a job until 07:00, which opens a gap
// the queue never had: the news can stop being true while the job waits. So
// re-check the premise at delivery time instead of trusting the state that
// existed at enqueue time.
//
// `reopen` decides whether that (poll, kind) channel stays usable afterwards.
// Completing a job stamps *_notifications_sent_at, and enqueue_poll_notification
// refuses to queue a kind whose sentinel is set — permanent suppression. That
// is right for a cancelled poll and wrong for a game that merely dipped below
// target and may fill again, which is the exact shape of the bug migration 108
// had to undo.
interface Obsolete {
  reason: string;
  reopen: boolean;
}

const SENTINEL_COLUMN: Partial<Record<Kind, string>> = {
  creation:      'creation_notifications_sent_at',
  expanded:      'expanded_notifications_sent_at',
  confirmed:     'confirmed_notifications_sent_at',
  cancellation:  'cancellation_notifications_sent_at',
  target_filled: 'target_filled_notifications_sent_at',
};

async function obsolescenceCheck(job: Job): Promise<Obsolete | null> {
  const { kind, poll_id } = job;
  const effectivePollId = poll_id || (typeof job.payload?.poll_id === 'string' ? job.payload.poll_id : null);
  if (!effectivePollId) return null;
  if (kind !== 'creation' && kind !== 'expanded' && kind !== 'confirmed'
      && kind !== 'target_filled' && kind !== 'vote_change'
      && kind !== 'reminder_no_vote' && kind !== 'reminder_maybe'
      && kind !== 'waitlist_promoted' && kind !== 'roster_change') {
    return null;
  }

  const sb = db();
  const { data } = await sb.from('game_polls')
    .select('status, confirmed_date_id, target_player_count, expanded_at')
    .eq('id', effectivePollId)
    .maybeSingle();
  if (!data) return null;
  const pollCheck = data as { status: string };
  if (kind === 'roster_change') {
    if (pollCheck.status === 'cancelled') {
      return { reason: 'poll was cancelled before roster_change notice went out', reopen: false };
    }
    return null;
  }
  if (kind === 'waitlist_promoted') {
    if (pollCheck.status === 'cancelled') {
      return { reason: 'poll was cancelled before waitlist_promoted notice went out', reopen: false };
    }
    const promoDateId = typeof job.payload?.date_id === 'string' ? job.payload.date_id : null;
    const promoPlayerId = typeof job.payload?.player_id === 'string'
      ? job.payload.player_id
      : (typeof job.payload?.recipient_player_id === 'string' ? job.payload.recipient_player_id : null);
    if (promoDateId && promoPlayerId) {
      const { data: vRow } = await sb.from('game_poll_votes')
        .select('response')
        .eq('date_id', promoDateId)
        .eq('player_id', promoPlayerId)
        .maybeSingle();
      if (!vRow || (vRow as { response?: string }).response !== 'yes') {
        return { reason: 'promoted voter is no longer yes on date before notice went out', reopen: false };
      }
    }
    return null;
  }
  const poll = data as {
    status: string;
    confirmed_date_id: string | null;
    target_player_count: number;
    expanded_at: string | null;
  };

  // A cancelled poll invalidates every announcement about it. The
  // cancellation job carries the only news still worth sending, and none of
  // these kinds should ever fire for this poll again.
  if (poll.status === 'cancelled') {
    return { reason: `poll was cancelled before the '${kind}' notice went out`, reopen: false };
  }

  // A nudge is only worth sending while the thing it warns about is still
  // ahead of the person. Once a date is pinned there is nothing left to
  // decide, and once guests are in, "vote before the guests" is a lie.
  if (kind === 'reminder_no_vote' || kind === 'reminder_maybe') {
    if (poll.status === 'confirmed') {
      return { reason: 'a date was pinned before the nudge went out', reopen: false };
    }
    if (kind === 'reminder_no_vote' && poll.expanded_at) {
      return { reason: 'guests were admitted before the nudge went out', reopen: false };
    }
    return null;
  }

  // Pin released overnight, so there is no pick to announce. manual_close
  // clears this sentinel on the next pin, so a future pick still announces.
  if (kind === 'confirmed' && (poll.status !== 'confirmed' || !poll.confirmed_date_id)) {
    return { reason: 'pin was released before the pick went out', reopen: false };
  }

  if (kind === 'target_filled') {
    if (poll.status !== 'confirmed' || !poll.confirmed_date_id) {
      return { reason: 'pin was released before the full-game notice went out', reopen: true };
    }
    const { count } = await sb.from('game_poll_votes')
      .select('player_id', { count: 'exact', head: true })
      .eq('date_id', poll.confirmed_date_id)
      .eq('response', 'yes');
    const yes = count ?? 0;
    if (yes < poll.target_player_count) {
      return {
        reason: `dropped to ${yes}/${poll.target_player_count} before the full-game notice went out`,
        reopen: true,
      };
    }
  }

  return null;
}

// Undo the sentinel that completeJob stamps, so a premise that becomes true
// again can be announced. Touches no column the poll triggers watch.
async function reopenChannel(pollId: string, kind: Kind): Promise<void> {
  const col = SENTINEL_COLUMN[kind];
  if (!col) return;
  const { error } = await db().from('game_polls').update({ [col]: null }).eq('id', pollId);
  if (error) console.warn('[notification-worker] reopen failed:', kind, error.message);
}

// ─── Plan resolution ───────────────────────────────────────────────────────

// Returns every dispatch a job implies. Usually one, but a date-selected
// job produces two — the players who are in the game and everyone else read
// completely different news from the same event.
async function planForJob(job: Job): Promise<DispatchPlan[]> {
  const { kind, group_id, poll_id, payload } = job;
  const sb = db();

  // Per-group push/email gates from `settings`.
  const { data: settings } = await sb.from('settings')
    .select('schedule_push_enabled, schedule_emails_enabled, schedule_email_kinds')
    .eq('group_id', group_id)
    .maybeSingle();
  const pushEnabled = (settings as { schedule_push_enabled?: boolean } | null)?.schedule_push_enabled !== false;
  const emailsEnabled = (settings as { schedule_emails_enabled?: boolean } | null)?.schedule_emails_enabled === true;
  // Per-event allowlist (migration 090). Missing column / missing key
  // defaults to true so groups that haven't customised the filter behave
  // exactly as before. A key explicitly set to `false` disables emails of
  // that kind even when the master toggle is on. Lifecycle + reminder
  // kinds map 1:1 to the keys; trivia/training/vote_change/date_excluded
  // kinds are not in this filter (push-only by design).
  const emailKinds = ((settings as { schedule_email_kinds?: Record<string, unknown> } | null)?.schedule_email_kinds) || {};
  const kindAllowedByFilter =
    kind === 'vote_change'
    || kind === 'reminder_no_vote'
    || kind === 'reminder_maybe'
    || kind === 'trivia_report_filed'
    || kind === 'trivia_report_resolved'
    || kind === 'training_report_filed'
    || kind === 'training_report_resolved'
    || kind === 'training_milestone'
    || kind === 'waitlist_promoted'
    || kind === 'forecast_mismatch'
      ? true
      : (emailKinds as Record<string, boolean | undefined>)[kind] !== false;
  // Email is also gated to the owner group at the network layer; mirror
  // here so we don't even queue email work for non-owner groups.
  const emailAllowedForGroup = !!OWNER_GROUP_ID && group_id === OWNER_GROUP_ID && emailsEnabled && kindAllowedByFilter;
  const emailOnly = !pushEnabled;

  // ── Poll-context kinds ──
  if (poll_id && (
    kind === 'creation' || kind === 'expanded' || kind === 'confirmed'
    || kind === 'cancellation' || kind === 'target_filled' || kind === 'vote_change'
    || kind === 'roster_change'
  )) {
    const ctx = await loadPollCtx(poll_id);
    if (!ctx) return [];

    let message: BuiltMessage | null = null;
    let recipientPlayerNames: string[] = [];
    let pushToWholeGroup = false;
    let pushOnly = false;
    let preemptTargetFilledPollId: string | undefined;
    // Additional audiences for the same event, each with its own copy.
    const extraPlans: DispatchPlan[] = [];

    if (kind === 'creation') {
      message = buildCreationMessage(ctx);
      // Every subscriber on push, permanents only on email. A poll opening is
      // the one event everybody wants on their phone regardless of tier —
      // guests just can't vote yet, which the deep-linked screen explains.
      recipientPlayerNames = permanentNames(ctx);
      pushToWholeGroup = true;
    } else if (kind === 'expanded') {
      message = buildExpandedMessage(ctx);
      recipientPlayerNames = guestAndPermanentGuestNames(ctx);
    } else if (kind === 'confirmed') {
      message = buildConfirmedMessage(ctx);
      recipientPlayerNames = yesVoterNamesOnPinnedDate(ctx);

      // Second audience: everyone who isn't in the game, including people who
      // voted no on this date — they still need to know the night is settled.
      //
      // Push-only, hard-coded rather than left to the email filter. A pick is
      // push news for people not in the game; mailing non-participants about
      // a game they aren't in is the exact category of noise that started this
      // rework, and it must not switch itself back on the day someone
      // re-enables `confirmed` emails for the yes-voters.
      const othersMessage = buildConfirmedOthersMessage(ctx);
      const othersPush = confirmedOthersNames(ctx);
      if (othersMessage && othersPush.length > 0) {
        extraPlans.push({
          message: othersMessage,
          recipientPlayerNames: othersPush,
          emailRecipientNames: [],
          groupId: group_id,
          kind,
          pushOnly: true,
          emailOnly,
        });
      }

      // At-target pin: buildConfirmedMessage just produced the "נסגר —
      // ניפגש" copy, so a follow-up 'target_filled' would say the same
      // thing again. The 500ms confirmed_at debounce inside
      // fn_enqueue_target_filled_on_vote can't catch this — on poll
      // edb1d40b the two enqueues landed a full second apart.
      if (recipientPlayerNames.length >= ctx.poll.target_player_count) {
        preemptTargetFilledPollId = poll_id;
      }
    } else if (kind === 'target_filled') {
      message = buildTargetFilledMessage(ctx);
      // The game filling up is group news — the people who didn't make it in
      // are exactly the ones who need to know the door just closed. Email
      // stays on the yes-voters so we don't re-email the whole roster.
      recipientPlayerNames = yesVoterNamesOnPinnedDate(ctx);
      pushToWholeGroup = true;
    } else if (kind === 'roster_change') {
      message = buildRosterChangeMessage(ctx, payload);
      recipientPlayerNames = yesVoterNamesOnPinnedDate(ctx);
      pushToWholeGroup = true;
      const closedGameEmailOn = (emailKinds as Record<string, boolean | undefined>).confirmed !== false
        || (emailKinds as Record<string, boolean | undefined>).target_filled !== false;
      pushOnly = !emailAllowedForGroup || !closedGameEmailOn;
    } else if (kind === 'cancellation') {
      message = buildCancellationMessage(ctx);
      recipientPlayerNames = allParticipantNames(ctx);
    } else if (kind === 'vote_change') {
      message = buildVoteChangeMessage(ctx, payload);
      const actorUid = (payload.actor_user_id as string | null | undefined) ?? null;
      recipientPlayerNames = await voteChangeRecipientNames(poll_id, actorUid);
      // Filter out the actor from recipient list by name as a backstop.
      const actorPlayerId = payload.player_id as string | undefined;
      if (actorPlayerId) {
        const actorName = ctx.playersById.get(actorPlayerId)?.name;
        if (actorName) {
          recipientPlayerNames = recipientPlayerNames.filter(n => n !== actorName);
        }
      }
      // vote_change is push-only by design: it fires on every RSVP cast
      // or edit, and emailing each one would flood the EmailJS quota and
      // the recipient's inbox (multiple emails per poll, sometimes per
      // minute). Mirrors the EMAIL_ALLOWLIST exclusion in the client-
      // side dispatcher (src/utils/scheduleNotifications.ts). Without
      // this forcing, the generic path below would email whenever the
      // group has scheduleEmailsEnabled=true.
      pushOnly = true;
    }

    if (!message) return [];
    // pushOnly = true when the group can't broadcast email (email disabled
    // in settings or non-owner group) OR the kind itself is push-only by
    // design (none in this branch — all poll lifecycle kinds support both
    // channels).
    return [{
      message,
      recipientPlayerNames,
      pushToWholeGroup,
      groupId: group_id,
      kind,
      pushOnly: !emailAllowedForGroup || pushOnly,
      emailOnly,
      preemptTargetFilledPollId,
    }, ...extraPlans];
  }

  // ── Trivia kinds (push only by design — email retired in v5.43) ──
  if (kind === 'trivia_report_filed') {
    const reporter = String(payload.reporter_name || '');
    const supers = await superAdminPlayerNamesInGroup(group_id);
    const targets = supers.filter(n => n !== reporter);
    return [{
      message: buildTriviaReportFiledMessage(payload),
      recipientPlayerNames: targets,
      groupId: group_id,
      pushOnly: true,
      emailOnly,
    }];
  }
  if (kind === 'trivia_report_resolved') {
    const reporter = String(payload.reporter_name || '');
    return [{
      message: buildTriviaReportResolvedMessage(payload),
      recipientPlayerNames: reporter ? [reporter] : [],
      groupId: group_id,
      pushOnly: true,
      emailOnly,
    }];
  }

  // ── Forecast mismatch alert (pings all group admins) ──
  if (kind === 'forecast_mismatch') {
    const adminTargets = await allAdminPlayerNamesInGroup(group_id);
    const dateId = typeof payload.date_id === 'string' ? payload.date_id : null;
    let dateStr = '';
    if (poll_id) {
      const ctx = await loadPollCtx(poll_id);
      if (ctx) {
        const dRow = ctx.dates.find(d => d.id === dateId) || (ctx.poll.confirmed_date_id ? ctx.dates.find(d => d.id === ctx.poll.confirmed_date_id) : null);
        if (dRow) {
          dateStr = ` (${formatHebrewDateTime(dRow.proposed_date, dRow.proposed_time)})`;
        }
      }
    }
    const promotedName = String(payload.promoted_player_name || 'שחקן');
    const droppedName = payload.dropped_player_name ? String(payload.dropped_player_name) : null;
    const changePhrase = droppedName
      ? `${promotedName} במקום ${droppedName}`
      : `${promotedName} נכנס להרכב`;

    return [{
      message: {
        pushTitle: '🔮 נדרש עדכון תחזית',
        pushBody: `הרכב המשחק${dateStr} השתנה (${changePhrase}) — יש לעדכן את התחזית.`,
        emailSubject: `🔮 נדרש עדכון תחזית לערב הפוקר`,
        emailBody: `הרכב השחקנים למשחק הקרוב${dateStr} השתנה:\n${changePhrase}.\n\nהתחזית המפורסמת אינה תואמת עוד את הרכב השחקנים ויש לרענן אותה במסך פתיחת המשחק.\n\n👉 לכניסה לאפליקציה: ${resolvePublicOrigin()}/new-game`,
        url: '/new-game',
      },
      recipientPlayerNames: adminTargets,
      groupId: group_id,
      kind,
      pushOnly: !emailAllowedForGroup,
      emailOnly,
    }];
  }

  // ── Reminder, training_*, anything else: payload IS the message ──
  const message = buildFromPayload(payload);
  if (!message) return [];
  let recipientNames = Array.isArray(payload.recipient_player_names)
    ? (payload.recipient_player_names as string[])
    : [];

  if (recipientNames.length === 0) {
    if (typeof payload.recipient_player_name === 'string' && payload.recipient_player_name.trim()) {
      recipientNames = [payload.recipient_player_name.trim()];
    } else if (typeof payload.recipient_player_id === 'string' && payload.recipient_player_id) {
      const { data: pRow } = await sb.from('players').select('name').eq('id', payload.recipient_player_id).maybeSingle();
      if (pRow?.name) {
        recipientNames = [pRow.name];
      }
    } else if (typeof payload.player_id === 'string' && payload.player_id) {
      const { data: pRow } = await sb.from('players').select('name').eq('id', payload.player_id).maybeSingle();
      if (pRow?.name) {
        recipientNames = [pRow.name];
      }
    }
  }

  // Special handling for reminder_no_vote:
  // Regulars who have push subscriptions receive push only (preserves EmailJS quota).
  // Regulars who do NOT have push subscriptions receive an informative email with current poll status and voting link.
  if (kind === 'reminder_no_vote') {
    const { data: subs } = await sb.from('push_subscriptions')
      .select('player_name')
      .eq('group_id', group_id);
    const pushSubscribedNames = new Set((subs || []).map(s => (s as { player_name?: string }).player_name).filter(Boolean));

    const pushRecipients = recipientNames.filter(name => pushSubscribedNames.has(name));
    const emailRecipients = recipientNames.filter(name => !pushSubscribedNames.has(name));

    const plans: DispatchPlan[] = [];
    const emailMsg = (emailAllowedForGroup && poll_id)
      ? await loadPollCtx(poll_id).then(ctx => (ctx ? buildNoVoteEmailReminderMessage(ctx, payload) : message))
      : null;

    // 1. Regulars with push: PUSH ONLY (falls back to email for any player whose push fails, e.g. 410 Gone)
    if (pushRecipients.length > 0 && pushEnabled) {
      plans.push({
        message,
        recipientPlayerNames: pushRecipients,
        groupId: group_id,
        kind,
        pushOnly: true,
        emailOnly: false,
        ...(emailMsg ? { fallbackEmailMessage: emailMsg } : {}),
      });
    }

    // 2. Regulars without push: EMAIL REMINDER with current proposed dates and vote counts
    if (emailRecipients.length > 0 && emailMsg) {
      plans.push({
        message: emailMsg,
        recipientPlayerNames: [],
        emailRecipientNames: emailRecipients,
        groupId: group_id,
        kind,
        pushOnly: false,
        emailOnly: true,
      });
    }

    return plans;
  }

  // Special handling for reminder_maybe:
  // Tailor push notification per recipient to mention the exact day(s) they voted 'maybe' on,
  // especially when they also confirmed 'yes' on other dates.
  if (kind === 'reminder_maybe' && poll_id && recipientNames.length > 0 && pushEnabled) {
    const ctx = await loadPollCtx(poll_id);
    if (ctx) {
      const plans: DispatchPlan[] = [];

      for (const name of recipientNames) {
        const player = ctx.playersByName.get(name)
          || Array.from(ctx.playersById.values()).find(p => p.name.trim() === name.trim());
        if (!player) continue;

        // In confirmed polls, only consider the pinned date
        const relevantDates = (ctx.poll.status === 'confirmed' && ctx.poll.confirmed_date_id)
          ? ctx.dates.filter(d => d.id === ctx.poll.confirmed_date_id)
          : ctx.dates;

        // Dates this player voted maybe on
        const maybeDateIds = ctx.votes
          .filter(v => v.player_id === player.id && v.response === 'maybe')
          .map(v => v.date_id);
        const maybeDates = relevantDates
          .filter(d => maybeDateIds.includes(d.id))
          .sort((a, b) => a.proposed_date.localeCompare(b.proposed_date));

        if (maybeDates.length === 0) continue;

        // Dates this player voted yes on
        const yesDateIds = ctx.votes
          .filter(v => v.player_id === player.id && v.response === 'yes')
          .map(v => v.date_id);
        const yesDates = relevantDates
          .filter(d => yesDateIds.includes(d.id))
          .sort((a, b) => a.proposed_date.localeCompare(b.proposed_date));

        const formatDayCompact = (d: PollCtx['dates'][0]) => {
          const weekday = hebrewWeekdayForDate(d.proposed_date);
          const day = Number(d.proposed_date.slice(8, 10));
          const month = Number(d.proposed_date.slice(5, 7));
          return `${weekday} (${day}/${month})`;
        };

        const maybeDaysStr = maybeDates.map(formatDayCompact).join(', ');
        const yesDaysStr = yesDates.map(formatDayCompact).join(', ');

        let pushTitle = '⏳ תזכורת "אעדכן"';
        let pushBody = '';

        if (maybeDates.length === 1) {
          pushTitle = `⏳ תזכורת "אעדכן" — ${formatDayCompact(maybeDates[0])}`;
        } else {
          pushTitle = `⏳ תזכורת "אעדכן" (${maybeDates.length} מועדים)`;
        }

        if (yesDates.length > 0) {
          pushBody = `אישרת הגעה ל${yesDaysStr}. לגבי ${maybeDaysStr}: בלי אישור, המקום עומד להשתחרר`;
        } else {
          pushBody = `סימנת "אעדכן" ל${maybeDaysStr} — בלי אישור הגעה, המקום עומד להשתחרר`;
        }

        const link = emailVoteLink(ctx.poll.share_slug || ctx.poll.id);
        const fallbackEmailMessage: BuiltMessage | undefined = emailAllowedForGroup
          ? {
              ...message,
              pushTitle,
              pushBody,
              emailSubject: pushTitle,
              emailBody: `${pushBody}\n\n👉 לעדכון ההצבעה: ${link}`,
            }
          : undefined;

        plans.push({
          message: {
            ...message,
            pushTitle,
            pushBody,
          },
          recipientPlayerNames: [name],
          groupId: group_id,
          kind,
          pushOnly: true,
          emailOnly: false,
          ...(fallbackEmailMessage ? { fallbackEmailMessage } : {}),
        });
      }

      if (plans.length > 0) {
        return plans;
      }
    }
  }

  // Reminders go to email if the group has it on. Training kinds are
  // push-only by convention (we retired training emails in v5.43), and
  // so is date_excluded: dropping one date while the poll stays open is
  // low-signal news that doesn't earn a slot against the monthly email
  // quota. Forcing it here rather than relying on empty payload fields
  // is deliberate — buildFromPayload falls back to the push title when
  // email_subject is blank, so a blank subject would still send.
  const pushOnlyKind = kind === 'training_report_filed'
    || kind === 'training_report_resolved'
    || kind === 'training_milestone'
    || kind === 'date_excluded'
    || kind === 'reminder_maybe';
  return [{
    message,
    recipientPlayerNames: recipientNames,
    groupId: group_id,
    kind,
    pushOnly: pushOnlyKind || !emailAllowedForGroup,
    emailOnly,
  }];
}

// ─── Dispatch ──────────────────────────────────────────────────────────────

async function postSendPush(plan: DispatchPlan): Promise<{ ok: boolean; status: number; bodyText: string }> {
  const url = new URL('/api/send-push', resolveInternalOrigin()).toString();
  const res = await fetch(url, {
    method: 'POST',
    headers: workerRequestHeaders(),
    body: JSON.stringify({
      groupId: plan.groupId,
      title: plan.message.pushTitle,
      body: plan.message.pushBody,
      kind: plan.kind || 'broadcast',
      // Omitted entirely for whole-group announcements: send-push reads a
      // missing target list as "every subscriber in this group".
      targetPlayerNames: plan.pushToWholeGroup ? undefined : plan.recipientPlayerNames,
      url: plan.message.url,
    }),
  });
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, bodyText: text };
}

async function postSendEmailFor(name: string, email: string, plan: DispatchPlan): Promise<{ ok: boolean; status: number; bodyText: string }> {
  const url = new URL('/api/send-email', resolveInternalOrigin()).toString();
  const res = await fetch(url, {
    method: 'POST',
    headers: workerRequestHeaders(),
    body: JSON.stringify({
      to: email,
      subject: plan.message.emailSubject,
      groupId: plan.groupId,
      kind: 'broadcast',
      message: emailGreeting(name) + plan.message.emailBody,
      senderName: 'Poker Manager',
      // Forwarded so the super-admin "Recent sends" audit card can show the
      // recipient's player name instead of the masked email. The `message`
      // above is stored verbatim as the email body for the same card.
      playerName: name,
    }),
  });
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, bodyText: text };
}

// Public origin used in customer-facing URLs (emails, deep links).
// Always prefer the stable production alias — Vercel's auto-injected
// VERCEL_URL points at the deployment-specific URL, which is gated by
// Deployment Protection when "Standard Protection" / "Vercel
// Authentication" is enabled, so it would render an SSO wall instead
// of the app for any recipient who follows the link.
function resolvePublicOrigin(): string {
  if (process.env.PUBLIC_APP_ORIGIN) return process.env.PUBLIC_APP_ORIGIN;
  return 'https://poker-manager-blond.vercel.app';
}

// Internal origin used by the worker to call /api/send-push and
// /api/send-email on the same deployment. We MUST NOT use VERCEL_URL
// here for the same reason as above: that URL is behind Deployment
// Protection on Standard Protection deployments, so the worker's
// self-call gets intercepted by Vercel's SSO wall and returns an HTML
// 401 ("Authentication Required") long before our handler runs.
// Sticking to the production alias keeps the call public; the request
// is still authenticated end-to-end by the X-Worker-Secret header that
// /api/_auth.verifyAuth checks.
function resolveInternalOrigin(): string {
  if (process.env.WORKER_INTERNAL_ORIGIN) return process.env.WORKER_INTERNAL_ORIGIN;
  return resolvePublicOrigin();
}

// Headers for worker→worker HTTP calls. Includes the shared secret
// expected by /api/_auth, plus an optional Vercel Protection Bypass
// header so the call still works if someone deliberately points
// WORKER_INTERNAL_ORIGIN at a Deployment-Protected URL (e.g. a
// preview deploy for testing). The bypass secret is only set in
// envs that enable Deployment Protection; in production with the
// public alias it's an unused no-op.
function workerRequestHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Worker-Secret': process.env.WORKER_INTERNAL_SECRET || '',
  };
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (bypass) headers['x-vercel-protection-bypass'] = bypass;
  return headers;
}

async function fetchEmailsFor(groupId: string, names: string[]): Promise<Array<{ name: string; email: string }>> {
  if (names.length === 0) return [];
  // Can't reuse get_player_email_for_notification — it gates on
  // auth.uid() ∈ group_members, which is NULL when called via service
  // role. Go straight at the underlying tables: the service role can
  // see auth.users (it's the only client with that privilege).
  const sb = db();
  // 1. Resolve player_id for each name, scoped to the group.
  const { data: players } = await sb
    .from('players')
    .select('id, name')
    .eq('group_id', groupId)
    .in('name', names);
  const idsByName = new Map<string, string>();
  for (const row of (players || []) as Array<{ id: string; name: string }>) {
    idsByName.set(row.name, row.id);
  }
  if (idsByName.size === 0) return [];

  // 2. Resolve user_id for each player via group_members.
  const playerIds = Array.from(idsByName.values());
  const { data: members } = await sb
    .from('group_members')
    .select('player_id, user_id')
    .eq('group_id', groupId)
    .in('player_id', playerIds);
  const userByPlayerId = new Map<string, string>();
  for (const row of (members || []) as Array<{ player_id: string; user_id: string }>) {
    userByPlayerId.set(row.player_id, row.user_id);
  }

  // 3. Resolve emails via auth.admin.listUsers — the service role's
  // dedicated path. We could also `select email from auth.users where
  // id = any(...)` but listUsers is the supported, future-proof API.
  // For a small group (<100 users) this is fast.
  const userIds = Array.from(new Set(userByPlayerId.values())).filter(Boolean);
  if (userIds.length === 0) return [];
  const emailByUserId = new Map<string, string>();
  // The Supabase auth-admin API doesn't have a "by-id-list" lookup,
  // but it does support per-id lookup. Parallelize.
  const results = await Promise.allSettled(
    userIds.map(uid => sb.auth.admin.getUserById(uid)),
  );
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    const u = r.value.data?.user;
    if (u?.id && u.email) emailByUserId.set(u.id, u.email);
  }

  const out: Array<{ name: string; email: string }> = [];
  for (const [name, playerId] of idsByName.entries()) {
    const userId = userByPlayerId.get(playerId);
    if (!userId) continue;
    const email = emailByUserId.get(userId);
    if (email) out.push({ name, email });
  }
  return out;
}

async function dispatch(plan: DispatchPlan): Promise<{
  pushOk: boolean; emailOk: boolean; errors: string[];
  pushSent: number; pushTotal: number;
}> {
  const errors: string[] = [];
  let pushOk = false;
  let emailOk = false;
  let pushSent = 0;
  let pushTotal = 0;
  let failedPushPlayers: string[] = [];

  // ── Push (skip when group has push disabled) ──
  if (!plan.emailOnly && (plan.pushToWholeGroup || plan.recipientPlayerNames.length > 0)) {
    try {
      const r = await postSendPush(plan);
      if (r.ok) {
        pushOk = true;
        // A 2xx from send-push only means the request was well-formed — it
        // also returns 200 with `sent: 0` when nothing matched. Carry the
        // real delivery counts out so the handler can report them; without
        // this a push that reached nobody is indistinguishable from a
        // perfect fan-out, which is why this bug survived so long.
        try {
          const parsed = JSON.parse(r.bodyText) as {
            sent?: number;
            total?: number;
            details?: Array<{ ok?: boolean; player?: string }>;
          };
          if (typeof parsed.sent === 'number') pushSent = parsed.sent;
          if (typeof parsed.total === 'number') pushTotal = parsed.total;
          if (plan.fallbackEmailMessage && !plan.pushToWholeGroup && plan.recipientPlayerNames.length > 0) {
            const deliveredSet = new Set(
              (Array.isArray(parsed.details) ? parsed.details : [])
                .filter(d => d.ok === true && typeof d.player === 'string')
                .map(d => d.player as string),
            );
            failedPushPlayers = plan.recipientPlayerNames.filter(name => !deliveredSet.has(name));
          }
        } catch {
          if (plan.fallbackEmailMessage && !plan.pushToWholeGroup) {
            failedPushPlayers = [...plan.recipientPlayerNames];
          }
        }
      } else {
        errors.push(`push ${r.status}: ${r.bodyText.slice(0, 200)}`);
        if (plan.fallbackEmailMessage && !plan.pushToWholeGroup) {
          failedPushPlayers = [...plan.recipientPlayerNames];
        }
      }
    } catch (err) {
      errors.push(`push: ${err instanceof Error ? err.message : String(err)}`);
      if (plan.fallbackEmailMessage && !plan.pushToWholeGroup) {
        failedPushPlayers = [...plan.recipientPlayerNames];
      }
    }
  } else {
    pushOk = true; // push disabled by group setting → not an error
  }

  // ── Email (skip when pushOnly, unless fallbackEmailMessage is set for failed push recipients) ──
  const usingFallbackEmail = plan.pushOnly && failedPushPlayers.length > 0 && Boolean(plan.fallbackEmailMessage);
  const emailNames = usingFallbackEmail ? failedPushPlayers : (plan.emailRecipientNames ?? plan.recipientPlayerNames);
  const emailPlan = usingFallbackEmail && plan.fallbackEmailMessage
    ? { ...plan, message: plan.fallbackEmailMessage }
    : plan;
  if ((!plan.pushOnly || usingFallbackEmail) && emailNames.length > 0) {
    try {
      const recipients = await fetchEmailsFor(plan.groupId, emailNames);
      if (recipients.length === 0) {
        // No emails on file for the recipients — not an error, just nothing
        // to send. Email leg counts as "ok" in this case so the job
        // doesn't show as a failure for a perfectly normal state.
        emailOk = true;
      } else {
        const results = await Promise.allSettled(
          recipients.map(({ name, email }) => postSendEmailFor(name, email, emailPlan)),
        );
        let anyOk = false;
        for (const r of results) {
          if (r.status === 'fulfilled' && r.value.ok) anyOk = true;
          else if (r.status === 'fulfilled') errors.push(`email ${r.value.status}: ${r.value.bodyText.slice(0, 200)}`);
          else errors.push(`email: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
        }
        emailOk = anyOk;
      }
    } catch (err) {
      errors.push(`email: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    emailOk = true; // push-only kinds: email is "n/a", not "failed"
  }

  return { pushOk, emailOk, errors, pushSent, pushTotal };
}

// ─── Top-level handler ─────────────────────────────────────────────────────

async function claimJob(): Promise<Job | null> {
  const sb = db();
  const secret = process.env.WORKER_INTERNAL_SECRET || '';
  const { data, error } = await sb.rpc('claim_notification_job_internal', { p_secret: secret });
  if (error) {
    console.warn('[notification-worker] claim error:', error.message);
    return null;
  }
  if (!data || (Array.isArray(data) && data.length === 0)) return null;
  const row = Array.isArray(data) ? data[0] : data;
  return row as Job;
}

// Retire a queued 'target_filled' whose news we just delivered inside an
// at-target 'confirmed'. Uses the worker-secret RPC twin (migration 110)
// because the user-facing preempt_target_filled_job gates on auth.uid(),
// which is NULL under the service role.
async function preemptTargetFilled(pollId: string): Promise<void> {
  const sb = db();
  const secret = process.env.WORKER_INTERNAL_SECRET || '';
  const { error } = await sb.rpc('preempt_target_filled_job_internal', {
    p_secret: secret,
    p_poll_id: pollId,
  });
  if (error) console.warn('[notification-worker] preempt error:', error.message);
}

async function completeJob(jobId: string, success: boolean, errorMessage: string | null): Promise<void> {
  const sb = db();
  const secret = process.env.WORKER_INTERNAL_SECRET || '';
  const { error } = await sb.rpc('complete_notification_job_internal', {
    p_secret: secret,
    p_job_id: jobId,
    p_success: success,
    p_error_message: errorMessage,
  });
  if (error) console.warn('[notification-worker] complete error:', error.message);
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  // Worker secret authentication. The pg_net trigger sends the secret in
  // X-Worker-Secret; user-JWT auth is rejected for this endpoint.
  const auth = await verifyAuth(req);
  if (!auth.ok) return auth.response;
  if (auth.mode !== 'worker') {
    return new Response(JSON.stringify({ error: { message: 'worker secret required' } }), {
      status: 403, headers: JSON_HEADERS,
    });
  }

  // Body is informational — we still claim from the queue to be sure we
  // operate on the canonical row and to handle the "duplicate webhook +
  // sweep" race correctly via SELECT FOR UPDATE SKIP LOCKED.
  let bodyJson: { job_id?: string; kind?: string } = {};
  try { bodyJson = await req.json(); } catch { /* ignore */ }
  void bodyJson;

  // ── Drain up to N jobs per invocation ──
  // The webhook fires per-row, so usually one invocation handles one job
  // and returns. The pg_cron sweep also fires one POST per job. But to be
  // resilient against a fleet of stuck jobs piling up, we drain a small
  // batch per call. 10 is enough to keep up with a busy poll night
  // without exceeding Vercel's Edge timeout (default 25s).
  const MAX_PER_INVOCATION = 10;
  // pushSent/pushTotal are the actual device counts, not the per-job 2xx
  // tally that pushOk carries. This body is stored verbatim by pg_net in
  // net._http_response, so it's the audit trail for "did that notification
  // reach anyone" — queryable long after the Vercel logs have rolled off.
  const stats = { processed: 0, pushOk: 0, emailOk: 0, failed: 0, stale: 0, pushSent: 0, pushTotal: 0 };

  for (let i = 0; i < MAX_PER_INVOCATION; i++) {
    const job = await claimJob();
    if (!job) break;
    stats.processed += 1;
    try {
      // Premise may have died while the job waited out quiet hours.
      const stale = await obsolescenceCheck(job);
      if (stale) {
        console.log('[notification-worker] skipping stale job', job.id, job.kind, '—', stale.reason);
        stats.stale += 1;
        await completeJob(job.id, true, null);
        if (stale.reopen && job.poll_id) await reopenChannel(job.poll_id, job.kind);
        continue;
      }
      const plans = await planForJob(job);
      if (plans.length === 0) {
        // Nothing to dispatch — settings forbid push+email, recipients are empty,
        // poll deleted, etc. Mark done so the queue doesn't keep retrying.
        await completeJob(job.id, true, null);
        continue;
      }
      const plan = plans[0];
      // BEFORE dispatch, deliberately. Dispatching first loses the race:
      // on poll edb1d40b the 'target_filled' row was enqueued one second
      // after 'confirmed' and a browser worker claimed it while this
      // worker was still fanning out 8 emails. Preempting up front also
      // stamps target_filled_notifications_sent_at, which makes
      // enqueue_poll_notification a no-op — so the duplicate row is
      // never even created. A failed dispatch below flips the job back to
      // 'pending' and the next attempt re-preempts idempotently.
      if (plan.preemptTargetFilledPollId) {
        await preemptTargetFilled(plan.preemptTargetFilledPollId);
      }
      // A job can imply more than one audience (see planForJob). The job
      // counts as delivered if any leg landed — a second audience failing
      // shouldn't force a retry that re-notifies the first.
      const results = await Promise.all(plans.map(p => dispatch(p)));
      const errors: string[] = [];
      let success = false;
      for (const r of results) {
        if (r.pushOk) stats.pushOk += 1;
        if (r.emailOk) stats.emailOk += 1;
        stats.pushSent += r.pushSent;
        stats.pushTotal += r.pushTotal;
        if (r.pushOk || r.emailOk) success = true;
        errors.push(...r.errors);
      }
      const errMsg = errors.length ? errors.join(' | ').slice(0, 480) : null;
      if (!success) stats.failed += 1;
      await completeJob(job.id, success, success ? null : errMsg);
    } catch (err) {
      stats.failed += 1;
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[notification-worker] job error:', job.id, msg);
      await completeJob(job.id, false, msg.slice(0, 480));
    }
  }

  return new Response(JSON.stringify({ ok: true, ...stats }), { headers: JSON_HEADERS });
}
