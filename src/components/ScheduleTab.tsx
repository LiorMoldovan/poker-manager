import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { ReactNode, CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  getAllPolls, getAllPlayers, getSettings, saveSettings,
  createPoll, castVote, cancelPoll, manuallyClosePoll, releasePollPin,
  setPollDateDisabled,
  updatePollMeta,
  deletePoll,
  adminCastVote, adminDeleteVote,
  adminSetPollPreferredDate, adminReorderPollWaitlist,
  getMyVoteChangeNotifs, setMyVoteChangeNotifs,
  getGroupId,
  getPlayerStats, getAllGames,
} from '../database/storage';
import { suggestHosts } from '../utils/hostRotation';
import { forceRefreshPollsFromDb } from '../database/supabaseCache';
import { formatHebrewHalf } from '../utils/calculations';
import { useTranslation } from '../i18n';
import { ToggleSwitch } from './ToggleSwitch';
import { NumericInput } from './NumericInput';
import { StyledSelect, type StyledSelectOption } from './StyledSelect';
import type { TranslationKey } from '../i18n/translations';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';
import { usePermissions } from '../App';
import {
  runSchedulerSweep,
  sendReminderNotifications,
  sendVoteChangeNotifications,
  sendDateExcludedNotifications,
} from '../utils/scheduleNotifications';
import { supabase } from '../database/supabaseClient';
import type { GamePoll, GamePollDate, RsvpResponse, Player, Settings, Game, ScheduleEmailKind, PollReminderRule, PollReminderKind } from '../types';
import { DEFAULT_POLL_REMINDERS } from '../types';
import PollCard from './PollCard';

// Render a modal as a direct child of <body>. This is critical for
// `position: fixed` overlays: any ancestor with a non-`none` transform,
// filter, perspective, or backdrop-filter promotes itself to the
// containing block for fixed-position descendants — clipping the overlay
// to that ancestor's box instead of the viewport. Cards in this tab
// commonly carry residual transforms from entry animations, so without
// a portal the overlay would be clipped to the card and the modal's
// pinned footer (Save button) ends up off-screen on mobile. Rendering
// at <body> guarantees the overlay anchors to the actual viewport.
export const ModalPortal = ({ children }: { children: ReactNode }) =>
  typeof document !== 'undefined' ? createPortal(children, document.body) : null;

// ─── Helpers ───────────────────────────────────────────

export const fmtHebrewDate = (d: GamePollDate): string => {
  try {
    const dt = new Date(`${d.proposedDate}T${d.proposedTime || '21:00'}`);
    const wd = dt.toLocaleDateString('he-IL', { weekday: 'long' });
    const day = dt.getDate();
    const mon = dt.getMonth() + 1;
    // Middle dot (`·`) between the three semantic chunks (weekday,
    // date, time) gives the field its rhythm — without it the
    // string `יום חמישי 7/5 21:00` reads as one run-on phrase
    // because plain spaces don't visually segment "weekday | date |
    // time". The separator is non-punctuation, RTL-safe, and only
    // appears between segments that actually exist (no `·` after
    // the date when no time was set).
    const time = d.proposedTime ? ` · ${d.proposedTime.slice(0, 5)}` : '';
    return `${wd} · ${day}/${mon}${time}`;
  } catch {
    return d.proposedDate;
  }
};

// Compact format for tight horizontal slots (DateCompetitionStrip rows).
// Drops the time and lets the caller decide about location — the strip
// sits directly above the per-date detail block which carries the full
// fmtHebrewDate + location, so omitting them here is loss-free for the
// reader and saves ~50px of width per row, which is the difference
// between fitting on a 360px viewport and ellipsis-truncating.
export const fmtHebrewDateCompact = (d: GamePollDate): string => {
  try {
    const dt = new Date(`${d.proposedDate}T${d.proposedTime || '21:00'}`);
    const wd = dt.toLocaleDateString('he-IL', { weekday: 'long' });
    const day = dt.getDate();
    const mon = dt.getMonth() + 1;
    return `${wd} · ${day}/${mon}`;
  } catch {
    return d.proposedDate;
  }
};

// True if the group has any non-permanent player. When false, the entire
// "permanents only → expand to all" two-phase voting concept collapses
// into noise: every member is already eligible from the moment the poll
// is created, so phase wording on the timer banner, the "permanents
// only / open to all" pill on the share card, the "opens to all on X"
// countdown, and the per-poll expansion-delay field have nothing to
// communicate. Hiding them is reactive — as soon as the admin adds a
// guest player the chrome reappears on the next render.
export const hasGuestTierPlayers = (players: Player[]): boolean =>
  players.some(p => p.type === 'permanent_guest' || p.type === 'guest');

const todayIso = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Pick the soonest upcoming date (today included) whose weekday is one of the
// configured game-night days. Falls back to today if the setting is empty,
// so the modal always pre-fills *something* sensible.
const nextGameNightIso = (gameNightDays: number[] | undefined): string => {
  const days = gameNightDays && gameNightDays.length ? gameNightDays : null;
  const d = new Date();
  if (days) {
    for (let offset = 0; offset < 14; offset++) {
      if (days.includes(d.getDay())) break;
      d.setDate(d.getDate() + 1);
    }
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Returns the next game-night ISO date strictly AFTER the given anchor.
// Used when the admin clicks "Add date" so each new row defaults to the
// next configured game-night day (e.g. Tue → Thu in a Tue/Thu group).
// Falls back to anchor + 7 days if no game-night days are configured.
const isoToDate = (iso: string): Date | null => {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(n => parseInt(n, 10));
  if (!y || !m || !d) return null;
  const dt = new Date(y, m - 1, d);
  return Number.isNaN(dt.getTime()) ? null : dt;
};

const formatIso = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const nextGameNightAfter = (anchorIso: string, gameNightDays: number[] | undefined): string => {
  const days = gameNightDays && gameNightDays.length ? gameNightDays : null;
  const anchor = isoToDate(anchorIso) || new Date();
  const d = new Date(anchor);
  d.setDate(d.getDate() + 1);
  if (!days) {
    // No configured game nights — fall back to one week later so adding
    // dates still produces distinct, sensible defaults.
    d.setDate(anchor.getDate() + 7);
    return formatIso(d);
  }
  for (let offset = 0; offset < 14; offset++) {
    if (days.includes(d.getDay())) break;
    d.setDate(d.getDate() + 1);
  }
  return formatIso(d);
};

// Vote is treated as "changed" when voted_at - created_at exceeds this
// threshold. Same tolerance used by VoterGroups for the "✎ עודכן" badge.
// Matches the SQL-level reasoning in 029-schedule-vote-history.sql.
const VOTE_CHANGE_DETECTION_MS = 5_000;

// Returns the NEXT (day-of-week, HH:MM) occurrence strictly after `now`.
// Used by the "no active poll, next one auto-opens at…" teaser in the
// empty state. If today matches the weekday but the time has already
// passed, this rolls forward to the same weekday next week (correct —
// the server cron already fired for today's anchor).
//
// Exported so the home dashboard's ScheduleCard empty-state can reuse
// the exact same anchor computation. Single source of truth = home card
// and Schedule page always agree on what day/time the next poll opens.
export const computeNextScheduledTrigger = (
  day: number, time: string, now: Date
): number => {
  const [hStr = '18', mStr = '00'] = (time || '18:00').split(':');
  const h = Math.max(0, Math.min(23, parseInt(hStr, 10) || 0));
  const m = Math.max(0, Math.min(59, parseInt(mStr, 10) || 0));
  const candidate = new Date(now);
  candidate.setHours(h, m, 0, 0);
  for (let i = 0; i < 8; i++) {
    if (candidate.getDay() === day && candidate.getTime() > now.getTime()) {
      return candidate.getTime();
    }
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate.getTime();
};

const ARCHIVE_DAYS = 30;

// A poll is "finished" once nothing actionable can happen on it: cancelled,
// expired, or confirmed AND the resulting game has actually been started
// (confirmedGameId is set). A confirmed poll where the admin hasn't clicked
// "התחל משחק" yet is NOT finished — the start-game button must stay visible
// in the active section.
const isFinishedPoll = (p: GamePoll): boolean =>
  p.status === 'cancelled'
  || p.status === 'expired'
  || (p.status === 'confirmed' && !!p.confirmedGameId);

// A poll is "actionable" if voting is live or a start-game action is pending.
// Used to determine whether older finished polls should be auto-archived
// even if they're younger than ARCHIVE_DAYS — once a new round of activity
// begins, the previous round's done-and-dusted polls are clutter.
const isActionablePoll = (p: GamePoll): boolean =>
  p.status === 'open'
  || p.status === 'expanded'
  || (p.status === 'confirmed' && !p.confirmedGameId);

// True when every proposed date on the poll is strictly before "today".
// We compare end-of-day for the latest date against the caller-supplied
// today-start: a poll whose latest date is yesterday counts as past-dated;
// a poll whose latest date is today is still live (the game might be
// happening right now); a poll with at least one future date is never
// past-dated even if other proposals already lapsed.
const isPastDatedPoll = (p: GamePoll, todayStartTs: number): boolean => {
  if (!p.dates || p.dates.length === 0) return false;
  let latestEndOfDayTs = 0;
  for (const d of p.dates) {
    if (!d.proposedDate) continue;
    // 'YYYY-MM-DD' parsed at end-of-day local time so a date marked
    // "today" is treated as still-live until midnight rolls over.
    const ts = new Date(`${d.proposedDate}T23:59:59`).getTime();
    if (Number.isNaN(ts)) continue;
    if (ts > latestEndOfDayTs) latestEndOfDayTs = ts;
  }
  // No parseable date → can't decide → leave it active.
  if (latestEndOfDayTs === 0) return false;
  return latestEndOfDayTs < todayStartTs;
};

// Archive a poll IF any of:
//   * every proposed date is strictly before today (the "the game date
//     already passed, nothing left to do" rule — applies to ANY status,
//     including open/expanded/confirmed-without-game; once the date is
//     in the past the poll is dead weight regardless), OR
//   * its linked game (`confirmedGameId`) is already completed and
//     visible in History — once chips are counted and the game is
//     finalized, the poll has done its job regardless of where the
//     proposed dates sit on the calendar (covers the common case of a
//     poll with future-dated alternatives that's already been resolved
//     by an early game), OR
//   * it's a finished poll (cancelled / expired / confirmed-with-game-
//     started) AND there's at least one actionable poll alongside it
//     (the "we've moved on" signal), OR
//   * it's a finished poll older than ARCHIVE_DAYS (the long-tail rule).
// Active polls with at least one future date stay active.
const shouldArchive = (
  p: GamePoll,
  hasActionable: boolean,
  todayStartTs: number,
  completedGameIds: Set<string>,
): boolean => {
  if (isPastDatedPoll(p, todayStartTs)) return true;
  if (p.confirmedGameId && completedGameIds.has(p.confirmedGameId)) return true;
  if (!isFinishedPoll(p)) return false;
  if (hasActionable) return true;
  const created = new Date(p.createdAt).getTime();
  return Date.now() - created > ARCHIVE_DAYS * 24 * 60 * 60 * 1000;
};

const errMsg = (e: unknown): string => {
  if (e && typeof e === 'object' && 'message' in e) {
    return String((e as { message: unknown }).message ?? '');
  }
  return String(e ?? '');
};

// ─── Component ─────────────────────────────────────────

interface DraftDate {
  proposedDate: string;
  proposedTime: string;
}

const DEFAULT_GAME_TIME = '21:00';

export default function ScheduleTab() {
  const { t, isRTL, language } = useTranslation();
  const { role, isOwner, isSuperAdmin, playerName } = usePermissions();
  const navigate = useNavigate();
  const location = useLocation();

  // Deep-link target: when a recipient taps the share-card URL
  // (`/schedule?poll=<id>`, or the legacy `/settings?tab=schedule&poll=<id>`
  // which SettingsScreen transparently redirects), we read `?poll=<id>`
  // here to scroll the matching PollCard into view and pulse a highlight
  // ring. After handling, we strip the `poll` param via
  // `navigate(..., { replace: true })` so a refresh doesn't re-trigger
  // the highlight and the back button stays clean.
  const [highlightedPollId, setHighlightedPollId] = useState<string | null>(null);

  // Admin gate: group admin OR group owner OR platform super-admin.
  // Mirrors the canonical check used elsewhere (e.g. App.tsx).
  const isAdmin = role === 'admin' || isOwner || isSuperAdmin;

  const [polls, setPolls] = useState<GamePoll[]>([]);
  const [players, setPlayers] = useState<Player[]>([]);
  // Games are loaded so the active/archive partition can react when a
  // poll's linked game (`confirmedGameId`) flips to `completed` — at
  // that point the poll should auto-archive regardless of date proximity.
  const [games, setGames] = useState<Game[]>([]);
  // Settings are mirrored into local state so the empty-state teaser
  // re-renders when an admin toggles `scheduleAutoCreateEnabled` —
  // the cache emits a `supabase-cache-updated` event on settings
  // writes, which `useRealtimeRefresh` picks up via `reload`.
  const [settings, setSettings] = useState<Settings>(() => getSettings());
  const [now, setNow] = useState(Date.now());
  const [actionMsg, setActionMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState<{ pollId: string } | null>(null);
  const [editPoll, setEditPoll] = useState<GamePoll | null>(null);
  const [deletePollConfirm, setDeletePollConfirm] = useState<GamePoll | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [manualClosePending, setManualClosePending] = useState<{ poll: GamePoll; dateId: string } | null>(null);
  const [manualCloseSubmitting, setManualCloseSubmitting] = useState(false);
  // Release-pin confirmation modal — undo a manual pin without
  // committing to a different date. The PollCard surfaces the
  // affordance on the currently-pinned tile (migration 084).
  const [releasePinPending, setReleasePinPending] = useState<{ poll: GamePoll } | null>(null);
  const [releasePinSubmitting, setReleasePinSubmitting] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  // Whether the current user wants a push for every vote. One durable
  // preference per (user, group) rather than the old per-poll opt-in,
  // which reset with each new poll and left admins with no way to
  // decline at all. Lives here rather than in the poll card so the bell
  // and the admin config toggle can never disagree within a session.
  const [voteChangeOn, setVoteChangeOn] = useState<boolean>(true);

  const reload = useCallback(() => {
    setPolls(getAllPolls());
    setPlayers(getAllPlayers());
    setGames(getAllGames());
    setSettings(getSettings());
  }, []);

  useEffect(() => { reload(); }, [reload]);
  // Pass `forceRefreshPollsFromDb` so that returning to the app (tab focus
  // or visibility change) re-fetches polls + dates + votes straight from
  // Supabase — not just a re-render of the in-memory cache. This is the
  // recovery path for the case where the Realtime WebSocket missed a vote
  // event while the phone was asleep or the tab was backgrounded; without
  // it the screen stays stuck on stale data until the user fully closes
  // and reopens the app. The forced fetch reuses the existing realtime
  // pipeline (`scheduleRealtimeRefresh('polls')`), so the resulting
  // `supabase-cache-updated` event drives `reload()` once the cache is
  // fresh.
  useRealtimeRefresh(reload, forceRefreshPollsFromDb);

  // Load the current user's vote-change preference once on mount. No
  // realtime subscription: only this user's own clicks change it, and the
  // toggle updates local state directly. Assume on until the server
  // answers, matching the column default, so the bell doesn't flicker.
  useEffect(() => {
    let cancelled = false;
    const groupId = getGroupId();
    if (!groupId) return;
    getMyVoteChangeNotifs(groupId)
      .then(enabled => { if (!cancelled) setVoteChangeOn(enabled); })
      .catch(err => console.warn('getMyVoteChangeNotifs failed:', err));
    return () => { cancelled = true; };
  }, []);

  // Periodic re-tick so "expansion is due" UI updates without realtime
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Deep-link handler: scroll to and highlight the poll referenced by
  // `?poll=<id>`. Runs whenever the URL changes OR `polls` finishes
  // loading (the param can arrive before polls are populated, so we
  // re-check on each polls update). We do not include the highlighted
  // poll in active list explicitly — if the poll has been archived
  // since the share, the lookup misses gracefully and we just leave
  // the user on the Schedule tab without scrolling. Future iteration
  // could auto-expand the archive when the target is archived.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const targetPollId = params.get('poll');
    if (!targetPollId) return;
    if (polls.length === 0) return; // wait for polls to load
    if (!polls.some(p => p.id === targetPollId)) {
      // Poll not in current visible set (archived / wrong group / deleted).
      // Strip the param so we don't keep retrying as the user navigates.
      params.delete('poll');
      navigate({ pathname: location.pathname, search: params.toString() ? `?${params.toString()}` : '' }, { replace: true });
      return;
    }
    // Defer to next paint so PollCards have committed to the DOM.
    const raf = requestAnimationFrame(() => {
      const el = document.getElementById(`poll-card-${targetPollId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setHighlightedPollId(targetPollId);
      }
      // Strip `poll` from the URL after handling so refresh / back
      // doesn't re-trigger. Preserve any other params by mutating the
      // same URLSearchParams and reusing `location.pathname` so the
      // rewrite works under both `/schedule` and the legacy
      // `/settings?tab=schedule` path (the latter rerouted by
      // SettingsScreen before this effect ever fires here).
      params.delete('poll');
      navigate(
        { pathname: location.pathname, search: params.toString() ? `?${params.toString()}` : '' },
        { replace: true }
      );
    });
    return () => cancelAnimationFrame(raf);
  }, [location.search, location.pathname, polls, navigate]);

  // Auto-clear the highlight after the pulse animation finishes (~2s),
  // so re-clicking the same deep-link from the same session can re-pulse.
  useEffect(() => {
    if (!highlightedPollId) return;
    const timer = setTimeout(() => setHighlightedPollId(null), 2200);
    return () => clearTimeout(timer);
  }, [highlightedPollId]);

  // Deep-link handler: `?action=create-poll` opens the create-poll
  // modal directly, saving admins the extra "Home → Schedule → +"
  // tap. NOTE: as of v5.60 the home dashboard does NOT use this
  // shortcut — `goSchedule()` always lands on `/schedule` without
  // the action param so members and admins see the same Schedule
  // page first. The handler stays in place for any future surface
  // that wants the shortcut. The param is stripped after handling
  // so a refresh or back-navigation doesn't re-open the modal.
  // Members who somehow land here see the param cleared without
  // anything popping up.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('action') !== 'create-poll') return;
    params.delete('action');
    const newSearch = params.toString() ? `?${params.toString()}` : '';
    if (isAdmin) setShowCreateModal(true);
    navigate({ pathname: location.pathname, search: newSearch }, { replace: true });
  }, [location.search, location.pathname, isAdmin, navigate]);

  // Flips the durable per-(user, group) vote-change preference. Optimistic
  // so the bell responds instantly; rolls back if the write fails.
  const handleToggleSubscription = async () => {
    const groupId = getGroupId();
    if (!groupId) return;
    const next = !voteChangeOn;
    setVoteChangeOn(next);
    try {
      await setMyVoteChangeNotifs(groupId, next);
      if (!next) {
        showMsg('success', t('schedule.subscribe.unsubscribed'));
        return;
      }
      // Vote-change alerts are push-only since v5.43 (email was
      // retired to stay inside the EmailJS free quota). If push
      // isn't actually enabled in this browser, the toggle is a
      // no-op until the user installs the PWA + grants permission
      // — surface that hint in the success toast so it's clear
      // why notifications aren't arriving.
      const pushReady = typeof Notification !== 'undefined' && Notification.permission === 'granted';
      showMsg(
        'success',
        pushReady
          ? t('schedule.subscribe.subscribed')
          : `${t('schedule.subscribe.subscribed')} — ${t('schedule.subscribe.pushHint')}`,
      );
    } catch (e) {
      setVoteChangeOn(!next);
      showMsg('error', handleRpcError(e));
    }
  };

  // Run scheduler sweep on mount and whenever a poll's status or
  // notification-claim flags change. Previous version only re-ran on
  // polls.length changes, which missed key transitions:
  //   - status: open → expanded (sweep itself triggers expand_poll, but
  //     the resulting 'expanded' state never re-ran the sweep so
  //     sendExpandedInvitations would wait until the next mount).
  //   - status: open/expanded → confirmed via auto-close from a vote
  //     cast on another client.
  //   - any *NotificationsSentAt becoming non-null (so we don't repeat
  //     sweep work that already claimed the notifications).
  // The string key dedups multiple quick realtime updates that produce
  // the same effective state, while still firing the sweep promptly when
  // anything notification-relevant has changed.
  const sweepKey = polls
    .map(p => [
      p.id, p.status,
      p.creationNotificationsSentAt ?? '',
      p.expandedNotificationsSentAt ?? '',
      p.confirmedNotificationsSentAt ?? '',
      p.cancellationNotificationsSentAt ?? '',
    ].join(':'))
    .join('|');
  useEffect(() => {
    runSchedulerSweep().catch(err => console.warn('runSchedulerSweep failed:', err));
  }, [sweepKey]);

  const showMsg = (type: 'success' | 'error', text: string) => {
    setActionMsg({ type, text });
    setTimeout(() => setActionMsg(null), 3500);
  };

  // Map error code from RPC to localized message
  const handleRpcError = (e: unknown): string => {
    const msg = errMsg(e);
    // 'voting_locked' is the migration-039 admin soft-lock; 'poll_locked'
    // is the long-standing terminal-status guard. Order matters — the
    // raw error message can contain both phrases when nested, so we
    // match the more specific one first.
    if (msg.includes('voting_locked')) return t('schedule.errorVotingLocked');
    if (msg.includes('poll_locked')) return t('schedule.errorPollLocked');
    if (msg.includes('seat_held')) return t('schedule.errorSeatHeld');
    if (msg.includes('seat_full')) return t('schedule.errorSeatFull');
    // Migration 106 — a picked date is the only votable date.
    if (msg.includes('date_not_picked')) return t('schedule.errorFillPinnedFirst');
    if (msg.includes('no_player_link')) return t('schedule.errorNoPlayerLink');
    // Migration 086 — per-date exclude error reasons. `date_disabled`
    // is what cast_poll_vote raises if a member tries to RSVP on an
    // excluded date; `date_is_pinned` / `last_enabled_date` are the
    // two admin-action guards on set_game_poll_date_disabled.
    if (msg.includes('date_disabled')) return t('schedule.errorDateDisabled');
    if (msg.includes('date_is_pinned')) return t('schedule.errorCantDisablePinned');
    if (msg.includes('last_enabled_date')) return t('schedule.errorCantDisableLast');
    if (msg.includes('tier_not_allowed')) return t('schedule.errorTierNotAllowed');
    if (msg.includes('past_date')) return t('schedule.errorPastDate');
    if (msg.includes('invalid_target')) return t('schedule.errorMinTarget');
    if (msg.includes('maybe_not_allowed')) return t('schedule.errorMaybeNotAllowed');
    if (msg.includes('invalid_date_count')) return t('schedule.errorInvalidDateCount');
    if (msg.includes('not_admin') || msg.includes('not_member')) return t('schedule.errorNotAdmin');
    return t('schedule.errorGeneric');
  };

  // Current user's player record (linked via playerName)
  const currentPlayer = useMemo<Player | null>(() => {
    if (!playerName) return null;
    return players.find(p => p.name === playerName) || null;
  }, [players, playerName]);

  // Day-bucket key: changes once when the calendar day rolls over.
  // We can't depend on `now` directly here — the heartbeat tick updates
  // it every second, which would re-run the partition memo every second
  // for no useful change. Day-bucket is stable for ~24h at a time, so
  // the memo only re-evaluates on poll change or midnight rollover.
  const dayBucket = Math.floor(now / (24 * 60 * 60 * 1000));

  // Set of completed game IDs, indexed for O(1) lookup inside the
  // partition memo. Recomputes whenever the games list changes — i.e.
  // when a game finishes the chip-entry flow and flips to `completed`,
  // any poll linked to it (via `confirmedGameId`) auto-archives on the
  // next render.
  const completedGameIds = useMemo(() => {
    const ids = new Set<string>();
    for (const g of games) {
      if (g.status === 'completed') ids.add(g.id);
    }
    return ids;
  }, [games]);

  // Partition polls into active vs archive.
  // Two-pass: first detect whether any poll is actionable (voting open or
  // start-game pending) AND has a future date, then route each poll
  // through shouldArchive with that signal, today's start-of-day
  // timestamp (used by the past-dated rule), and the set of completed
  // game IDs (used by the linked-game-completed rule). This implements
  // the "new poll → previous round's finished polls collapse to history"
  // UX, the "the game date already passed → archive" auto-cleanup, and
  // the "the game already finished → archive" tidiness rule.
  const { activePolls, archivePolls } = useMemo(() => {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayStartTs = todayStart.getTime();
    // Live-actionable = currently voting OR confirmed-waiting-to-start
    // AND has at least one future date. A past-dated open poll doesn't
    // count as "new round of activity" — it's junk that's about to
    // archive itself, so we don't let it drag finished polls along.
    const hasActionable = polls.some(p =>
      isActionablePoll(p) && !isPastDatedPoll(p, todayStartTs)
    );
    const a: GamePoll[] = [];
    const h: GamePoll[] = [];
    for (const p of polls) {
      if (shouldArchive(p, hasActionable, todayStartTs, completedGameIds)) h.push(p);
      else a.push(p);
    }
    return { activePolls: a, archivePolls: h };
    // dayBucket is read implicitly via the deps array — it's the
    // signal that today rolled over; the memo body still uses
    // `new Date()` for the actual timestamp.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polls, dayBucket, completedGameIds]);

  // ── Auto-create-poll schedule ──
  // The auto-create trigger lives SERVER-side in pg_cron
  // (fn_sweep_auto_create_polls, migrations 097/098). It runs every minute,
  // reads live DB state under a FOR UPDATE row lock, and is the SOLE writer
  // of auto-opened polls.
  //
  // The old client-side useEffect (migration 050) was retired in v6.x: it
  // shared the `schedule_auto_created_at` sentinel with the cron but gated
  // on the client's eventually-consistent cache. When an admin had this
  // screen open at the configured minute, the client's cache hadn't yet
  // received the realtime echo of either the cron's sentinel stamp OR its
  // new poll, so both skip guards missed and the client opened a SECOND
  // identical poll (~17s after the cron's). That's a dual-writer race
  // realtime can't close — realtime is eventually-consistent, not a lock.
  // The cron alone is race-free, so the client path is gone entirely.
  // First-enable sentinel init is also handled server-side by the cron.

  // ── Vote handler ──
  const handleVote = async (poll: GamePoll, dateId: string, response: RsvpResponse) => {
    // Snapshot the current player's response on this date BEFORE calling the
    // RPC. We need this to distinguish a "real change" (yes→no) from a
    // "no-op re-click" (yes→yes), since the server bumps voted_at on
    // every cast_poll_vote call regardless. Without this guard, repeatedly
    // tapping the same active button would spam vote_change notifications
    // because the voted_at vs created_at delta crosses the 5-second
    // threshold immediately.
    const previousVote = currentPlayer
      ? poll.votes.find(v => v.dateId === dateId && v.playerId === currentPlayer.id)
      : null;
    const previousResponse = previousVote?.response ?? null;
    try {
      const updated = await castVote(dateId, response);
      // Status transitions ('confirmed' from auto-close, 'target_filled'
      // from the post-pin trigger) are now enqueued atomically by DB
      // triggers from migration 061 — no client-side dispatch needed.
      // Vote-event notifications still fire fresh below since they're
      // not claim-gated and missing one is acceptable noise.

      // Vote-event notification: fire on a fresh INSERT (no prior row)
      // OR on an UPDATE that actually CHANGED the response. Same-response
      // re-clicks are filtered two ways: the previousResponse comparison
      // (cheap, primary guard) and a voted_at-vs-created_at delta (belt-
      // and-suspenders for the case where the previousResponse snapshot
      // is stale due to realtime lag). New votes skip the delta guard
      // since votedAt ≈ createdAt at INSERT time.
      const myVote = updated.votes.find(
        v => v.dateId === dateId && v.playerId === currentPlayer?.id,
      );
      if (myVote && currentPlayer) {
        const isNewVote = previousResponse === null;
        const isResponseChange = previousResponse !== null && previousResponse !== myVote.response;
        if (isNewVote) {
          sendVoteChangeNotifications(updated, myVote, currentPlayer.name, null, { isNewVote: true })
            .catch(err => console.warn('sendVoteChangeNotifications failed:', err));
        } else if (isResponseChange) {
          const delta = new Date(myVote.votedAt).getTime() - new Date(myVote.createdAt).getTime();
          if (delta > VOTE_CHANGE_DETECTION_MS) {
            sendVoteChangeNotifications(updated, myVote, currentPlayer.name, null)
              .catch(err => console.warn('sendVoteChangeNotifications failed:', err));
          }
        }
      }
      // A vote can free a seat for guests (e.g. a regular's 'maybe' → 'no',
      // migration 104), which may now let the poll open to guests. Re-run the
      // sweep so expand_game_poll is re-evaluated immediately instead of
      // waiting for the next tab mount.
      runSchedulerSweep().catch(err => console.warn('runSchedulerSweep failed:', err));
    } catch (e) {
      showMsg('error', handleRpcError(e));
    }
  };

  // ── Admin action handlers ──
  // Note: editing target / expansion delay / note / location / allow_maybe is
  // now consolidated into EditPollModal (single "Edit" button on PollCard)
  // backed by the update_game_poll_meta RPC. Keeping the call site here so
  // future per-field shortcuts can still be wired in if needed.

  // Opens the in-app manual-close confirmation modal. Native confirm()
  // was unreliable across browsers/embeddings (see deletePollConfirm) and
  // its OS-styled chrome breaks the app's premium look.
  const handleManualClose = (poll: GamePoll, dateId: string) => {
    setManualClosePending({ poll, dateId });
  };

  const performManualClose = async () => {
    if (!manualClosePending || manualCloseSubmitting) return;
    setManualCloseSubmitting(true);
    try {
      const requestedDateId = manualClosePending.dateId;
      const isRepin = manualClosePending.poll.status === 'confirmed';
      await manuallyClosePoll(manualClosePending.poll.id, requestedDateId);
      // Re-fetch the freshly confirmed poll and check whether the RPC
      // actually took effect. The SQL refuses to UPDATE if the status
      // filter excludes the row (e.g., on a confirmed poll when
      // migration 038 isn't applied yet) — `error` stays null and the
      // call resolves cleanly, but the row never changed. We detect
      // that here so the admin sees a clear "nothing happened, check
      // your DB migrations" message instead of clicking a button that
      // silently does nothing. Same check covers the after-game-
      // started guard from 038 (confirmed_game_id IS NOT NULL → no-op).
      const fresh = getAllPolls().find(p => p.id === manualClosePending.poll.id);
      const dateLabel = (() => {
        const d = manualClosePending.poll.dates.find(x => x.id === requestedDateId);
        return d ? fmtHebrewDate(d) : '';
      })();
      if (!fresh || fresh.status !== 'confirmed' || fresh.confirmedDateId !== requestedDateId) {
        showMsg('error', t('schedule.manualCloseNoop'));
      } else {
        // Notification dispatch handled by trg_enqueue_poll_notification
        // (migration 061) on the status='confirmed' transition.
        showMsg('success', t(
          isRepin ? 'schedule.manualRepinSuccess' : 'schedule.manualCloseSuccess',
          { date: dateLabel },
        ));
      }
      setManualClosePending(null);
    } catch (e) {
      showMsg('error', handleRpcError(e));
    } finally {
      setManualCloseSubmitting(false);
    }
  };

  // Opens the in-app release-pin confirmation modal. Mirrors the
  // manual-close pattern (styled overlay, ESC/overlay dismiss). The
  // release_game_poll_pin RPC reverts the poll back to its prior
  // recruitment phase (open / expanded) without committing to a
  // different date — exactly the gap that re-pin can't cover.
  const handleReleasePin = (poll: GamePoll) => {
    setReleasePinPending({ poll });
  };

  const performReleasePin = async () => {
    if (!releasePinPending || releasePinSubmitting) return;
    setReleasePinSubmitting(true);
    try {
      const pollId = releasePinPending.poll.id;
      await releasePollPin(pollId);
      // Verify the RPC actually took effect — same defensive pattern
      // as performManualClose. If migration 084 hasn't been applied
      // the rpc() call will surface 'function not found' through the
      // catch branch; here we only get false negatives when the row
      // failed the WHERE guards (game_already_started slipped past
      // the pre-check, etc.).
      const fresh = getAllPolls().find(p => p.id === pollId);
      if (!fresh || fresh.status === 'confirmed') {
        showMsg('error', t('schedule.releasePinNoop'));
      } else {
        showMsg('success', t('schedule.releasePinSuccess'));
      }
      setReleasePinPending(null);
    } catch (e) {
      showMsg('error', handleRpcError(e));
    } finally {
      setReleasePinSubmitting(false);
    }
  };

  // Per-date exclude/include toggle (migration 086). Fire-and-forget
  // with a toast — the action is trivially reversible (one tap to
  // toggle back) so we skip the confirmation modal. Realtime cache
  // refresh re-renders the affected tile in its new state.
  const handleToggleDateDisabled = async (
    poll: GamePoll,
    dateId: string,
    currentlyDisabled: boolean,
  ) => {
    try {
      await setPollDateDisabled(dateId, !currentlyDisabled);
      showMsg('success', t(
        currentlyDisabled
          ? 'schedule.includeDateSuccess'
          : 'schedule.excludeDateSuccess',
      ));
      // Broadcast push + email when an admin actively EXCLUDES a date
      // (not on re-include — bringing a date back is a quieter,
      // additive change that doesn't redirect anyone's commitment).
      // Recipients = poll voters ∪ permanent members; see
      // sendDateExcludedNotifications for the full audience rules.
      //
      // Fire-and-forget — the toast already confirmed the SQL success.
      // A push-enqueue failure shouldn't unwind the user-visible "date
      // was excluded" feedback; we log it and move on, same pattern as
      // sendReminderNotifications below.
      if (!currentlyDisabled) {
        void sendDateExcludedNotifications(poll, dateId)
          .catch(err => {
            console.warn('sendDateExcludedNotifications failed:', err);
          });
      }
    } catch (e) {
      showMsg('error', handleRpcError(e));
    }
  };

  // Opens the in-app delete-confirmation modal. Native confirm() was
  // unreliable across browsers/embeddings, so we route through a styled
  // modal that matches the rest of the app (see SettingsScreen patterns).
  const handleDeletePoll = (poll: GamePoll) => {
    setDeletePollConfirm(poll);
  };

  const performDeletePoll = async () => {
    if (!deletePollConfirm || deleteSubmitting) return;
    setDeleteSubmitting(true);
    try {
      await deletePoll(deletePollConfirm.id);
      showMsg('success', t('schedule.deletePollSuccess'));
      setDeletePollConfirm(null);
    } catch (e) {
      showMsg('error', handleRpcError(e));
    } finally {
      setDeleteSubmitting(false);
    }
  };

  // ── Render ──
  return (
    <div style={{ direction: 'rtl', textAlign: isRTL ? 'right' : 'left' }}>
      {/* Header */}
      <div className="card" style={{ marginBottom: 12, padding: 14 }}>
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          // Single-line layout on phones — the heading + ⚙️ + create-CTA used
          // to wrap to two rows at 320–375px. Trimming labels (HE: "פתיחת
          // הצבעה" → "+ הצבעה"; EN: "Open poll" → "+ Poll") and tightening
          // the gear chip lets the row hold one line down to a 280px card.
          // `min-width: 0` on the h2 lets the title truncate rather than
          // force a wrap, and `flex-shrink: 0` on the action group keeps
          // the buttons their natural size.
          gap: 6,
        }}>
          <h2 style={{
            margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text)',
            minWidth: 0,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          }}>
            📅 {t('schedule.tabTitle')}
          </h2>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
            {/* Primary first in DOM order so under RTL it sits at the
                right (where the eye lands), settings gear demotes
                to the left as a secondary chip. */}
            {isAdmin && (
              <button
                onClick={() => setShowCreateModal(true)}
                style={{
                  padding: '7px 12px', borderRadius: 8, border: 'none',
                  background: 'var(--primary)', color: '#fff', fontWeight: 600,
                  fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap',
                }}>
                {activePolls.length === 0 && archivePolls.length === 0
                  ? t('schedule.empty.createFirst')
                  : t('schedule.create')}
              </button>
            )}
            {isAdmin && (
              <button
                onClick={() => setShowConfig(s => !s)}
                title={t('schedule.config')}
                style={{
                  padding: '7px 9px', borderRadius: 8,
                  border: '1px solid var(--border)', background: 'transparent',
                  color: 'var(--text-muted)', cursor: 'pointer', fontSize: 14,
                  lineHeight: 1,
                }}>
                ⚙️
              </button>
            )}
          </div>
        </div>
        {showConfig && isAdmin && (
          <ScheduleConfigPanel
            onSuccess={(text) => showMsg('success', text)}
            onError={(text) => showMsg('error', text)}
            voteChangeOn={voteChangeOn}
            onToggleVoteChange={handleToggleSubscription}
            t={t}
          />
        )}
        {actionMsg && (
          <div style={{
            marginTop: 10, padding: '8px 12px', borderRadius: 6,
            background: actionMsg.type === 'success' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
            color: actionMsg.type === 'success' ? '#10b981' : '#ef4444',
            fontSize: 13,
          }}>
            {actionMsg.text}
          </div>
        )}
      </div>

      {/* Empty state — rendered whenever there's no active poll
          (regardless of archive count). Copy is picked three ways:
            1. Auto-schedule ON → teaser revealing the next anchor
               (day-of-week + date + time). Date/time is what members
               actually want to see; the abstract "stay tuned" without
               specifics felt useless. Computed live from settings, so
               toggling the config in Settings → Game updates the card
               on the next reload tick.
            2. Auto-schedule OFF + has history → neutral "no active
               poll right now" message. No future date promised.
            3. Auto-schedule OFF + brand-new group → keep the original
               onboarding explainer (HOW polls work). Loses no
               educational value for first-time admins.
          The CTA ("First poll" / "Poll") still lives in the header to
          keep a single create button across all states. */}
      {activePolls.length === 0 && (() => {
        const autoEnabled = settings.scheduleAutoCreateEnabled === true;
        const hasHistory = archivePolls.length > 0;
        const heading = autoEnabled
          ? t('schedule.empty.autoEnabledHeading')
          : hasHistory
            ? t('schedule.empty.idleHeading')
            : t('schedule.empty.heading');
        let explainer: string;
        if (autoEnabled) {
          // Compute the next (day-of-week, HH:MM) anchor strictly after
          // now, format the localized day name, date, and time, then
          // interpolate. Date format follows the locale's natural style:
          // Hebrew uses numeric DD.MM, English uses "MMM DD".
          const day = settings.scheduleAutoCreateDay ?? 0;
          const time = settings.scheduleAutoCreateTime ?? '18:00';
          const next = new Date(computeNextScheduledTrigger(day, time, new Date()));
          const dayKeys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
          const dayName = t(`home.trivia.dayOfWeek.${dayKeys[next.getDay()]}` as TranslationKey);
          const date = language === 'he'
            ? next.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })
            : next.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
          explainer = t('schedule.empty.autoEnabledExplainer', { dayName, date, time });
        } else if (hasHistory) {
          explainer = t('schedule.empty.idleExplainer');
        } else {
          explainer = t('schedule.empty.explainer');
        }
        return (
          <div className="card" style={{ padding: 24, textAlign: 'center' }}>
            <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8, color: 'var(--text)' }}>
              {heading}
            </div>
            <div style={{ fontSize: 14, color: 'var(--text-muted)', lineHeight: 1.6 }}>
              {explainer}
            </div>
          </div>
        );
      })()}

      {/* Active polls */}
      {activePolls.map(poll => (
        <div
          key={poll.id}
          id={`poll-card-${poll.id}`}
          className={highlightedPollId === poll.id ? 'poll-card-deeplink-highlight' : undefined}
        >
        <PollCard
          poll={poll}
          players={players}
          currentPlayer={currentPlayer}
          isAdmin={isAdmin}
          now={now}
          onVote={handleVote}
          onEdit={() => setEditPoll(poll)}
          onManualClose={(dateId) => handleManualClose(poll, dateId)}
          onReleasePin={() => handleReleasePin(poll)}
          onToggleDateDisabled={(dateId, currentlyDisabled) =>
            handleToggleDateDisabled(poll, dateId, currentlyDisabled)
          }
          onCancel={() => setShowCancelModal({ pollId: poll.id })}
          onDelete={() => handleDeletePoll(poll)}
          isSubscribed={voteChangeOn}
          onToggleSubscription={handleToggleSubscription}
          onError={(text) => showMsg('error', text)}
          onSuccess={(text) => showMsg('success', text)}
          handleRpcError={handleRpcError}
          navigate={navigate}
          t={t}
        />
        </div>
      ))}

      {/* Archive (history) */}
      {archivePolls.length > 0 && (
        <div className="card" style={{ padding: 12, marginTop: 12 }}>
          <button
            onClick={() => setShowHistory(s => !s)}
            style={{
              width: '100%', textAlign: isRTL ? 'right' : 'left',
              padding: '8px 12px', borderRadius: 6,
              background: 'transparent', border: '1px solid var(--border)',
              color: 'var(--text)', fontSize: 14, fontWeight: 600, cursor: 'pointer',
            }}>
            {showHistory ? t('schedule.closeHistory') : `${t('schedule.history')} (${archivePolls.length})`}
          </button>
          {showHistory && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {archivePolls.map(p => {
                const confirmedDate = p.dates.find(d => d.id === p.confirmedDateId);
                const yesCount = p.votes.filter(v => v.dateId === p.confirmedDateId && v.response === 'yes').length;
                // Resolve the linked game from real data. Two paths,
                // tried in order:
                //   1. Explicit FK (`confirmedGameId`) — set when the
                //      admin started the game via the poll's "Start
                //      Scheduled Game" button. Highest signal.
                //   2. Date match against the `games` table — for the
                //      common orphan case where the admin started the
                //      game from the regular New Game flow and the FK
                //      never got set. The games table is the single
                //      source of truth about which nights produced a
                //      game; we match poll dates → games.date by the
                //      day portion (YYYY-MM-DD), favoring the pinned
                //      `confirmedDateId` if the poll has one, then
                //      falling back to any of the proposed dates. No
                //      ±N-hour window needed — same calendar day in
                //      this group is decisive (nobody hosts two
                //      separate poker nights in the same group on the
                //      same day).
                let linkedGame = p.confirmedGameId
                  ? games.find(g => g.id === p.confirmedGameId) ?? null
                  : null;
                if (!linkedGame) {
                  const datesToTry: string[] = p.confirmedDateId
                    ? (confirmedDate?.proposedDate ? [confirmedDate.proposedDate] : [])
                    : p.dates.map(d => d.proposedDate).filter((s): s is string => !!s);
                  for (const dateStr of datesToTry) {
                    const match = games.find(g => g.date?.slice(0, 10) === dateStr);
                    if (match) {
                      linkedGame = match;
                      break;
                    }
                  }
                }
                // True when EVERY proposed date is strictly before today
                // (mirrors `isPastDatedPoll`). Used to label polls whose
                // dates lapsed without producing a game in the games
                // table — i.e. the night really didn't happen.
                let pollAllDatesPast = false;
                if (p.dates.length > 0) {
                  const todayStart = new Date();
                  todayStart.setHours(0, 0, 0, 0);
                  const todayStartTs = todayStart.getTime();
                  let latestEod = 0;
                  for (const d of p.dates) {
                    if (!d.proposedDate) continue;
                    const ts = new Date(`${d.proposedDate}T23:59:59`).getTime();
                    if (Number.isNaN(ts)) continue;
                    if (ts > latestEod) latestEod = ts;
                  }
                  pollAllDatesPast = latestEod > 0 && latestEod < todayStartTs;
                }
                let statusBg: string;
                let statusColor: string;
                let statusLabel: string;
                let gameNavTarget: string | null = null;
                if (p.status === 'cancelled') {
                  statusBg = 'rgba(239, 68, 68, 0.10)';
                  statusColor = '#ef4444';
                  statusLabel = t('schedule.statusCancelled');
                } else if (p.status === 'expired') {
                  statusBg = 'rgba(234, 179, 8, 0.10)';
                  statusColor = '#eab308';
                  statusLabel = t('schedule.statusExpired');
                } else if (linkedGame?.status === 'completed') {
                  statusBg = 'rgba(100, 116, 139, 0.12)';
                  statusColor = '#64748b';
                  statusLabel = t('schedule.gameEnded');
                  gameNavTarget = `/game/${linkedGame.id}`;
                } else if (linkedGame?.status === 'chip_entry') {
                  statusBg = 'rgba(59, 130, 246, 0.10)';
                  statusColor = '#3b82f6';
                  statusLabel = t('schedule.gameInChipEntry');
                  gameNavTarget = `/chip-entry/${linkedGame.id}`;
                } else if (linkedGame?.status === 'live') {
                  statusBg = 'rgba(16, 185, 129, 0.10)';
                  statusColor = '#10b981';
                  statusLabel = t('schedule.gameStarted');
                  gameNavTarget = `/live-game/${linkedGame.id}`;
                } else if (pollAllDatesPast) {
                  // No linked game AND every proposed date has already
                  // passed → the poll never resolved into a game. Three
                  // sub-cases collapse here, all with the same outcome:
                  //   * open/expanded poll that never reached the seat
                  //     target before its only date(s) lapsed.
                  //   * confirmed poll whose admin never hit "Start
                  //     Game" before the pinned date came and went.
                  //   * any-status poll with all-historical dates (rare
                  //     legacy data).
                  // Surfaced as a neutral "didn't happen" pill so the
                  // history is honest about the outcome instead of
                  // misleadingly claiming the game is still pending.
                  statusBg = 'rgba(234, 179, 8, 0.10)';
                  statusColor = '#eab308';
                  statusLabel = t('schedule.gameDidNotHappen');
                } else {
                  // Confirmed poll, no linked game, date still in the
                  // future (admin pinned a slot but hasn't started the
                  // game yet). Genuinely awaiting the start action.
                  statusBg = 'rgba(148, 163, 184, 0.10)';
                  statusColor = '#94a3b8';
                  statusLabel = t('schedule.gamePending');
                }
                const isClickable = gameNavTarget !== null;
                const handleRowClick = isClickable
                  ? () => navigate(gameNavTarget!, { state: { from: 'schedule' } })
                  : undefined;
                return (
                  <div
                    key={p.id}
                    onClick={handleRowClick}
                    role={isClickable ? 'button' : undefined}
                    tabIndex={isClickable ? 0 : undefined}
                    onKeyDown={isClickable ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleRowClick!();
                      }
                    } : undefined}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8,
                      padding: '10px 12px', borderRadius: 6,
                      background: 'var(--surface-elevated, var(--surface))',
                      border: '1px solid var(--border)',
                      cursor: isClickable ? 'pointer' : 'default',
                    }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{
                          padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700,
                          background: statusBg, color: statusColor,
                          border: `1px solid ${statusColor}55`,
                        }}>
                          {statusLabel}
                        </span>
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          {new Date(p.createdAt).toLocaleDateString('he-IL')}
                        </span>
                        {confirmedDate && (
                          <span style={{ fontSize: 12, color: 'var(--text)' }}>
                            📅 {fmtHebrewDate(confirmedDate)}
                            {yesCount > 0 && (
                              // Past-tense label ("אישרו" / "Confirmed"),
                              // not the action-oriented vote button text
                              // ("מגיע" / "I'm in"), since this is an
                              // archived/confirmed poll showing how many
                              // players ended up confirmed.
                              <span style={{ color: 'var(--text-muted)' }}>{` · ${yesCount} ${t('schedule.voters.yes')}`}</span>
                            )}
                          </span>
                        )}
                      </div>
                      {p.cancellationReason && (
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                          💬 {p.cancellationReason}
                        </div>
                      )}
                      {p.note && !p.cancellationReason && (
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                          {p.note}
                        </div>
                      )}
                    </div>
                    {isAdmin && (
                      <button
                        onClick={() => handleDeletePoll(p)}
                        title={t('schedule.deletePoll')}
                        style={{
                          padding: '6px 10px', borderRadius: 6,
                          border: '1px dashed rgba(239, 68, 68, 0.5)',
                          background: 'transparent', color: '#ef4444',
                          fontSize: 12, fontWeight: 500, cursor: 'pointer',
                          flex: 'none',
                        }}>
                        {t('schedule.deletePollShort')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Create Poll modal */}
      {showCreateModal && (
        <CreatePollModal
          onClose={() => setShowCreateModal(false)}
          onError={(text) => showMsg('error', text)}
          onSuccess={(text) => showMsg('success', text)}
          handleRpcError={handleRpcError}
          t={t}
        />
      )}

      {/* Cancel Poll modal */}
      {showCancelModal && (
        <CancelPollModal
          pollId={showCancelModal.pollId}
          onClose={() => setShowCancelModal(null)}
          onError={(text) => showMsg('error', text)}
          onSuccess={(text) => showMsg('success', text)}
          handleRpcError={handleRpcError}
          t={t}
        />
      )}

      {/* Edit Poll modal — single consolidated editor for note, target,
          expansion delay, default location, and allow_maybe. Replaces the
          old per-field prompt() flows. */}
      {editPoll && (
        <EditPollModal
          poll={editPoll}
          onClose={() => setEditPoll(null)}
          onError={(text) => showMsg('error', text)}
          onSuccess={(text) => showMsg('success', text)}
          handleRpcError={handleRpcError}
          t={t}
        />
      )}

      {/* Delete Poll confirmation modal — admin-only destructive action.
          Active polls show an additional warning recommending Cancel first. */}
      {deletePollConfirm && (() => {
        const isActive = deletePollConfirm.status === 'open' || deletePollConfirm.status === 'expanded';
        return (
          <ModalPortal>
          <div className="modal-overlay" onClick={() => !deleteSubmitting && setDeletePollConfirm(null)}>
            <div className="modal" onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <h3 className="modal-title">{t('schedule.deletePollConfirmTitle')}</h3>
                <button
                  className="modal-close"
                  onClick={() => setDeletePollConfirm(null)}
                  disabled={deleteSubmitting}
                  aria-label={t('common.close')}
                >×</button>
              </div>
              {isActive && (
                <p style={{ marginBottom: '0.75rem', color: '#ef4444', fontWeight: 600 }}>
                  ⚠️ {t('schedule.deletePollConfirmActive')}
                </p>
              )}
              <p className="text-muted" style={{ fontSize: '0.9rem', marginBottom: '1rem', lineHeight: 1.5 }}>
                {t('schedule.deletePollConfirm')}
              </p>
              <div className="actions">
                <button
                  className="btn btn-secondary"
                  onClick={() => setDeletePollConfirm(null)}
                  disabled={deleteSubmitting}
                >
                  {t('common.cancel')}
                </button>
                <button
                  className="btn"
                  onClick={performDeletePoll}
                  disabled={deleteSubmitting}
                  style={{
                    background: '#ef4444', color: '#fff', fontWeight: 600,
                    opacity: deleteSubmitting ? 0.7 : 1,
                    cursor: deleteSubmitting ? 'wait' : 'pointer',
                  }}
                >
                  {deleteSubmitting ? '...' : t('schedule.deletePollConfirmAction')}
                </button>
              </div>
            </div>
          </div>
          </ModalPortal>
        );
      })()}

      {/* Manual close confirmation modal — admin-only. Replaces the
          native confirm() dialog so the UX matches the rest of the app
          (premium chrome, RTL-aware, dismiss-on-overlay). The action
          flips the poll to 'confirmed' on the chosen date and drops
          the other proposed dates, so we surface the date prominently. */}
      {manualClosePending && (() => {
        const date = manualClosePending.poll.dates.find(d => d.id === manualClosePending.dateId);
        const dateLabel = date ? fmtHebrewDate(date) : '';
        // Re-pin path uses different copy than initial close so the
        // modal accurately reflects the action: "lock in" vs "switch
        // the lock to". Detected by whether the poll is already in
        // a confirmed state when the admin opened the dialog.
        const isRepin = manualClosePending.poll.status === 'confirmed';
        const titleKey       = isRepin ? 'schedule.manualRepinConfirmTitle'  : 'schedule.manualCloseConfirmTitle';
        const bodyKey        = isRepin ? 'schedule.manualRepinConfirmBody'   : 'schedule.manualCloseConfirmBody';
        const actionLabelKey = isRepin ? 'schedule.manualRepinConfirmAction' : 'schedule.manualCloseConfirmAction';
        return (
          <ModalPortal>
          <div className="modal-overlay" onClick={() => !manualCloseSubmitting && setManualClosePending(null)}>
            <div className="modal" onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <h3 className="modal-title">{t(titleKey)}</h3>
                <button
                  className="modal-close"
                  onClick={() => setManualClosePending(null)}
                  disabled={manualCloseSubmitting}
                  aria-label={t('common.close')}
                >×</button>
              </div>
              <p className="text-muted" style={{ fontSize: '0.9rem', marginBottom: '1rem', lineHeight: 1.5 }}>
                {t(bodyKey, { date: dateLabel })}
              </p>
              <div className="actions">
                <button
                  className="btn btn-secondary"
                  onClick={() => setManualClosePending(null)}
                  disabled={manualCloseSubmitting}
                >
                  {t('common.cancel')}
                </button>
                <button
                  className="btn"
                  onClick={performManualClose}
                  disabled={manualCloseSubmitting}
                  style={{
                    background: '#10b981', color: '#fff', fontWeight: 600,
                    opacity: manualCloseSubmitting ? 0.7 : 1,
                    cursor: manualCloseSubmitting ? 'wait' : 'pointer',
                  }}
                >
                  {manualCloseSubmitting ? '...' : t(actionLabelKey)}
                </button>
              </div>
            </div>
          </div>
          </ModalPortal>
        );
      })()}

      {/* Release-pin confirmation modal — admin-only. Undoes a manual
          pin without committing to a different date. Surfaces the
          currently-pinned date in the body so the admin sees exactly
          which lock they're releasing. */}
      {releasePinPending && (() => {
        const poll = releasePinPending.poll;
        const pinnedDate = poll.dates.find(d => d.id === poll.confirmedDateId);
        const dateLabel = pinnedDate ? fmtHebrewDate(pinnedDate) : '';
        return (
          <ModalPortal>
          <div className="modal-overlay" onClick={() => !releasePinSubmitting && setReleasePinPending(null)}>
            <div className="modal" onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <h3 className="modal-title">{t('schedule.releasePinConfirmTitle')}</h3>
                <button
                  className="modal-close"
                  onClick={() => setReleasePinPending(null)}
                  disabled={releasePinSubmitting}
                  aria-label={t('common.close')}
                >×</button>
              </div>
              <p className="text-muted" style={{ fontSize: '0.9rem', marginBottom: '1rem', lineHeight: 1.5 }}>
                {t('schedule.releasePinConfirmBody', { date: dateLabel })}
              </p>
              <div className="actions">
                <button
                  className="btn btn-secondary"
                  onClick={() => setReleasePinPending(null)}
                  disabled={releasePinSubmitting}
                >
                  {t('common.cancel')}
                </button>
                <button
                  className="btn"
                  onClick={performReleasePin}
                  disabled={releasePinSubmitting}
                  style={{
                    background: '#f97316', color: '#fff', fontWeight: 600,
                    opacity: releasePinSubmitting ? 0.7 : 1,
                    cursor: releasePinSubmitting ? 'wait' : 'pointer',
                  }}
                >
                  {releasePinSubmitting ? '...' : t('schedule.releasePinConfirmAction')}
                </button>
              </div>
            </div>
          </div>
          </ModalPortal>
        );
      })()}
    </div>
  );
}

// ─── Sub-components ────────────────────────────────────

export interface PollCardProps {
  poll: GamePoll;
  players: Player[];
  currentPlayer: Player | null;
  isAdmin: boolean;
  now: number;
  onVote: (poll: GamePoll, dateId: string, response: RsvpResponse) => void;
  onEdit: () => void;
  onManualClose: (dateId: string) => void;
  // Release a manual pin without committing to a different date —
  // reverts a confirmed poll back to its prior recruitment phase
  // (open / expanded). Migration 084 RPC.
  onReleasePin: () => void;
  // Toggle per-date exclude (migration 086). Caller passes the
  // current disabled state so the handler knows which toast to fire
  // without having to read it back from the poll.
  onToggleDateDisabled: (dateId: string, currentlyDisabled: boolean) => void;
  isSubscribed: boolean;
  onToggleSubscription: () => void;
  onCancel: () => void;
  onDelete: () => void;
  onError: (text: string) => void;
  onSuccess: (text: string) => void;
  handleRpcError: (e: unknown) => string;
  navigate: ReturnType<typeof useNavigate>;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}


export const ghostBtn: React.CSSProperties = {
  padding: '6px 10px', borderRadius: 6,
  border: '1px solid var(--border)', background: 'transparent',
  color: 'var(--text-muted)', fontSize: 12, cursor: 'pointer',
};

// App-standard compact share pill (mirrors StatisticsScreen / GraphsScreen).
export const shareBtn: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '0.3rem',
  padding: '0.4rem 0.8rem', fontSize: '0.75rem',
  background: 'var(--surface)', color: 'var(--text-muted)',
  border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer',
};

// ─── PollTimer ────────────────────────────────────────
// Phase-aware countdown banner shown at the top of every active poll card.
// Three phases mapped to the poll status:
//   * open      — "Permanents only · expands in {time}" (tick toward
//                  createdAt + expansionDelayHours).
//   * expanded  — "Open to all · closes in {time}" (tick toward the next
//                  upcoming proposed date/time; falls back to the latest
//                  proposed date once all are in the past).
//   * confirmed — "Game starts in {time}" (tick toward the confirmed
//                  date+time; flips to a "starting now" / "started" state
//                  in the last 30 minutes / past the start).
// cancelled / expired polls hide the timer entirely.
//
// Single-tier override: when the caller passes `hasGuestTier=false`, the
// open/expanded distinction collapses into one neutral "voting closes in
// {time}" countdown (always blue, ticking toward the soonest proposed
// date). The tiered wording adds zero signal in a permanents-only group
// — every member could already vote at t=0 — so we drop it entirely.
//
// Re-renders happen via the parent's `now` tick (1 min cadence). That's
// the right granularity — second-by-second motion would be noise on a
// poll page that mostly sits in multi-hour windows.

export interface PollTimerProps {
  poll: GamePoll;
  now: number;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  // True if the group contains permanent_guest / guest players. When
  // false, we collapse the open / expanded distinction into a single
  // neutral "voting closes in {time}" countdown — the expansion phase
  // adds zero new eligible voters in a permanents-only group, so the
  // tiered wording is noise.
  hasGuestTier?: boolean;
}

const SOON_WINDOW_MS = 30 * 60 * 1000;
const STARTED_WINDOW_MS = 30 * 60 * 1000;

const formatRemainingMs = (
  ms: number,
  t: PollTimerProps['t'],
): string => {
  if (ms <= 60_000) return t('schedule.timer.fmtSeconds');
  const totalMin = Math.floor(ms / 60_000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin - days * 60 * 24) / 60);
  const minutes = totalMin - days * 60 * 24 - hours * 60;
  if (days >= 1) {
    return hours > 0
      ? t('schedule.timer.fmtDays', { d: days, h: hours })
      : t('schedule.timer.fmtDaysShort', { d: days });
  }
  if (hours >= 1) {
    return minutes > 0
      ? t('schedule.timer.fmtHours', { h: hours, m: minutes })
      : t('schedule.timer.fmtHoursShort', { h: hours });
  }
  return t('schedule.timer.fmtMinutes', { m: minutes });
};

// Cap on names listed in the "still waiting on" line before it collapses
// into "+N more". Eight regulars all missing would otherwise wrap the
// timer banner to three lines on a phone.
const MAX_PENDING_NAMES_SHOWN = 4;

const getDateRowTimestamp = (d: GamePollDate): number => {
  const time = d.proposedTime || '21:00';
  const ts = new Date(`${d.proposedDate}T${time}`).getTime();
  return Number.isFinite(ts) ? ts : 0;
};

export function PollTimer({ poll, now, t, hasGuestTier = true }: PollTimerProps) {
  if (poll.status === 'cancelled' || poll.status === 'expired') return null;

  let color = '#3b82f6';
  let bg = 'rgba(59, 130, 246, 0.10)';
  let border = 'rgba(59, 130, 246, 0.30)';
  let label = '';
  let progress: number | null = null;
  let isSoon = false;
  // Optional sub-line under the headline. Used for the
  // confirmed-but-still-permanents-only case (poll pinned during the
  // open phase): the headline talks about seats / game start, the
  // sub-line communicates "guests can vote in X". Without this,
  // pinning during open silently hid the open→expanded countdown
  // (migration 086 + companion UI fix).
  let subLabel: string | null = null;

  // Single-tier group: "open" and "expanded" become indistinguishable
  // (every member could already vote at t=0). Render a single neutral
  // closing-deadline banner that ticks toward the soonest proposed
  // date, in the same blue palette regardless of underlying status.
  // The expansion-phase color shift (blue→orange) was a "hey, the
  // door just unlocked for non-permanents" signal — meaningless here.
  const singleTier = !hasGuestTier && (poll.status === 'open' || poll.status === 'expanded');

  if (singleTier) {
    color = '#3b82f6';
    bg = 'rgba(59, 130, 246, 0.10)';
    border = 'rgba(59, 130, 246, 0.30)';
    const start = new Date(poll.createdAt).getTime();
    const stamps = poll.dates.map(getDateRowTimestamp).filter(ts => ts > 0);
    const upcoming = stamps.find(ts => ts > now);
    const target = upcoming ?? (stamps.length ? Math.max(...stamps) : now);
    const remaining = target - now;
    if (remaining <= 0) {
      label = t('schedule.timer.expandedPhaseDue');
      progress = 1;
    } else {
      label = t('schedule.timer.singlePhase', { time: formatRemainingMs(remaining, t) });
      const total = target - start;
      progress = total > 0 ? Math.max(0, Math.min(1, (now - start) / total)) : null;
    }
  } else if (poll.status === 'open') {
    color = '#3b82f6';
    bg = 'rgba(59, 130, 246, 0.10)';
    border = 'rgba(59, 130, 246, 0.30)';
    // Upper bound, not an appointment: migration 111 also expands the
    // moment every permanent has answered, so this can fire hours early.
    // The copy says "within {time}" for that reason — don't tighten it
    // back to "in {time}" without also predicting the early trigger.
    const start = new Date(poll.createdAt).getTime();
    const end = start + poll.expansionDelayHours * 3600_000;
    const remaining = end - now;
    if (remaining <= 0) {
      label = t('schedule.timer.openPhaseDue');
      progress = 1;
    } else {
      label = t('schedule.timer.openPhase', { time: formatRemainingMs(remaining, t) });
      const total = end - start;
      progress = total > 0 ? Math.max(0, Math.min(1, (now - start) / total)) : 1;
    }
  } else if (poll.status === 'expanded') {
    color = '#f97316';
    bg = 'rgba(249, 115, 22, 0.10)';
    border = 'rgba(249, 115, 22, 0.30)';
    // Soonest upcoming proposed date — the de-facto deadline. If every
    // proposed date is already in the past, fall back to the latest one
    // so the banner still reads "expired" instead of going blank.
    const stamps = poll.dates.map(getDateRowTimestamp).filter(ts => ts > 0);
    const upcoming = stamps.find(ts => ts > now);
    const target = upcoming ?? (stamps.length ? Math.max(...stamps) : now);
    const remaining = target - now;
    if (remaining <= 0) {
      label = t('schedule.timer.expandedPhaseDue');
    } else {
      label = t('schedule.timer.expandedPhase', { time: formatRemainingMs(remaining, t) });
    }
    // No clean baseline for a progress bar in this phase (no fixed start),
    // so we omit it and let the text countdown carry the load.
    progress = null;
  } else if (poll.status === 'confirmed') {
    const confirmed = poll.dates.find(d => d.id === poll.confirmedDateId);
    if (!confirmed) return null;
    // Confirmed-below-target: a date was pinned (often via the admin's
    // 📌 manual-pick) before yes-votes hit the seat target. The banner
    // pivots to a recruit-urgency tone (amber) so the headline matches
    // the actual blocker — "we still need N more players" — instead of
    // celebrating a game that can't actually start at target headcount
    // yet. Lifts automatically when the missing count reaches 0.
    const yesForConfirmed = poll.votes.reduce(
      (n, v) => n + (v.dateId === confirmed.id && v.response === 'yes' ? 1 : 0),
      0,
    );
    const missing = Math.max(0, poll.targetPlayerCount - yesForConfirmed);
    const isBelowTarget = missing > 0;
    if (isBelowTarget) {
      // Soft indigo — same hue family as the "👑 Leading" badge so
      // it reads as informational ("we're recruiting"), not alarming.
      color = '#a5b4fc';
      bg = 'rgba(99, 102, 241, 0.08)';
      border = 'rgba(99, 102, 241, 0.25)';
    } else {
      color = '#10b981';
      bg = 'rgba(16, 185, 129, 0.10)';
      border = 'rgba(16, 185, 129, 0.30)';
    }
    const target = getDateRowTimestamp(confirmed);
    const remaining = target - now;
    if (remaining <= -STARTED_WINDOW_MS) {
      // Game time has passed — can't recruit any more, just tell members.
      label = isBelowTarget
        ? (missing === 1
            ? t('schedule.timer.confirmedBelowTargetDueOne')
            : t('schedule.timer.confirmedBelowTargetDueMany', { missing }))
        : t('schedule.timer.confirmedNow');
      isSoon = !isBelowTarget;
    } else if (remaining <= SOON_WINDOW_MS) {
      label = isBelowTarget
        ? (missing === 1
            ? t('schedule.timer.confirmedBelowTargetOne', { time: formatRemainingMs(remaining, t) })
            : t('schedule.timer.confirmedBelowTargetMany', { missing, time: formatRemainingMs(remaining, t) }))
        : t('schedule.timer.confirmedSoon');
      isSoon = !isBelowTarget;
    } else {
      label = isBelowTarget
        ? (missing === 1
            ? t('schedule.timer.confirmedBelowTargetOne', { time: formatRemainingMs(remaining, t) })
            : t('schedule.timer.confirmedBelowTargetMany', { missing, time: formatRemainingMs(remaining, t) }))
        : t('schedule.timer.confirmedPhase', { time: formatRemainingMs(remaining, t) });
    }
    const start = poll.confirmedAt
      ? new Date(poll.confirmedAt).getTime()
      : new Date(poll.createdAt).getTime();
    const total = target - start;
    progress = total > 0 ? Math.max(0, Math.min(1, (now - start) / total)) : 1;

    // Pinned during the permanents-only window: poll is confirmed but
    // expanded_at is still NULL. The seat-recruitment headline ("שחקן
    // אחרון וסוגרים") doesn't tell guests / permanent_guests when
    // they'll be eligible to vote. Surface that as a sub-line so the
    // open→expanded clock isn't lost (this is the message that
    // disappeared from the original v5.61-era PollTimer when a date
    // got pinned during open phase). Suppressed in single-tier groups
    // (no guest tier exists), and also suppressed once the target is
    // reached — at full seats the "opens to all in …" promise is
    // moot since there's no room left for guests to grab anyway.
    if (hasGuestTier && !poll.expandedAt && isBelowTarget) {
      const expandsAt = new Date(poll.createdAt).getTime()
        + poll.expansionDelayHours * 3600_000;
      const expandsIn = expandsAt - now;
      if (expandsIn > 0) {
        subLabel = t('schedule.timer.confirmedStillPermsOnly', {
          time: formatRemainingMs(expandsIn, t),
        });
      } else {
        subLabel = t('schedule.timer.confirmedStillPermsOnlyDue');
      }
    }
  } else {
    return null;
  }

  // Who the group is still waiting on. Only meaningful inside the
  // permanents-only window: since migration 111 the poll expands the
  // moment the last regular answers, so naming the stragglers turns the
  // countdown from a passive clock into something actionable — chase
  // these two and it opens tonight instead of tomorrow morning.
  //
  // "Answered" is deliberately the same loose test the expansion rule
  // uses: any vote row on any date, 'maybe' included, partial coverage
  // fine. A permanent with no app account can never vote and the server
  // excludes them from the gate, but the cache carries no linkage so
  // they'd sit here as permanently missing. Filtering them out properly
  // means the admin-only registered-members RPC, which we are not going
  // to fire from every poll card for every viewer.
  let pendingLine: string | null = null;
  const inPermsOnlyWindow = hasGuestTier
    && (poll.status === 'open' || (poll.status === 'confirmed' && !poll.expandedAt));
  if (inPermsOnlyWindow) {
    const answered = new Set(poll.votes.map(v => v.playerId));
    const permanents = getAllPlayers().filter(p => p.type === 'permanent');
    const pending = permanents
      .filter(p => !answered.has(p.id))
      .map(p => p.name)
      .sort((a, b) => a.localeCompare(b, 'he'));
    if (permanents.length > 0) {
      if (pending.length === 0) {
        pendingLine = t('schedule.timer.allPermanentsVoted');
      } else {
        const shown = pending.slice(0, MAX_PENDING_NAMES_SHOWN);
        const names = shown.join(' · ');
        pendingLine = pending.length > shown.length
          ? t('schedule.timer.pendingPermanentsMore', {
              names, n: pending.length - shown.length,
            })
          : t('schedule.timer.pendingPermanents', { names });
      }
    }
  }

  return (
    <div
      className={isSoon ? 'poll-timer--soon' : undefined}
      style={{
        marginBottom: 10,
        padding: '8px 12px',
        borderRadius: 8,
        background: bg,
        border: `1px solid ${border}`,
        display: 'flex', flexDirection: 'column', gap: 6,
      }}>
      <div style={{ fontSize: 13, fontWeight: 600, color, lineHeight: 1.35 }}>
        {label}
      </div>
      {subLabel && (
        <div style={{
          fontSize: 11.5, fontWeight: 500,
          color: 'var(--text-muted)', lineHeight: 1.3,
        }}>
          {subLabel}
        </div>
      )}
      {pendingLine && (
        <div style={{
          fontSize: 11.5, fontWeight: 500,
          color: 'var(--text-muted)', lineHeight: 1.3,
        }}>
          {pendingLine}
        </div>
      )}
      {progress !== null && (
        <div style={{
          height: 4,
          borderRadius: 2,
          background: 'rgba(255, 255, 255, 0.06)',
          overflow: 'hidden',
        }}>
          <div style={{
            width: `${Math.round(progress * 100)}%`,
            height: '100%',
            background: color,
            transition: 'width 0.6s cubic-bezier(0.16, 1, 0.3, 1)',
          }} />
        </div>
      )}
    </div>
  );
}


// Progress-bar palette for the date competition strip.
//
// Every bar — leader or not — uses the SAME continuous gradient that
// ends in green on the closure side (the side the bar grows toward as
// it fills to target). The gradient image is sized to span the *full
// track* via background-size + background-position, then clipped by
// the bar's width.
//
// Stop positions are explicit (not evenly distributed) and biased
// heavily toward green: the warm tones (red→orange→yellow) are
// compressed into the first ~25% of the gradient and the back half
// is solid green. That means a bar at 50% already reveals the green
// stop on its leading edge, and a bar at 100% reads as "fully green"
// (the last 50%+ of the palette is saturated green) — which matches
// how a thermometer should feel: warm when far from target, decisively
// green once close to / at target.
//
// Crucially, bar color is purely a function of the date's own pct to
// target — leader designation does NOT change the palette. Otherwise a
// stale "leader" with fewer yes-votes ends up with a more advanced
// (greener) bar than a runner-up that's actually further along, which
// reads as a contradiction. Leader status is communicated through the
// row's left-rail border, the bold weight, and (when the poll is
// confirmed at target) the ✅ glyph — never through a different bar
// color.
const PROGRESS_PALETTE_STOPS: ReadonlyArray<readonly [string, string]> = [
  ['#ef4444', '0%'],    // red — far from target
  ['#f97316', '8%'],    // orange — early warm tail
  ['#facc15', '18%'],   // yellow — getting going
  ['#84cc16', '30%'],   // lime  — green starts kicking in
  ['#10b981', '50%'],   // emerald — solid green from halfway
  ['#10b981', '100%'],  // emerald — saturated tail
];

export function buildProgressGradient(isRTL: boolean): string {
  const dir = isRTL ? 'to left' : 'to right';
  const stops = PROGRESS_PALETTE_STOPS.map(([c, p]) => `${c} ${p}`).join(', ');
  return `linear-gradient(${dir}, ${stops})`;
}

// background-size value that scales the gradient image to the full
// track width regardless of how wide the visible bar is. At pct=50 the
// image is 200% of the bar (=100% of track); at pct=100 the image is
// 100% of bar (=100% of track). pct=0 is degenerate (bar is invisible)
// — return any safe value, callers skip the inner div in practice via
// width:0% so the size doesn't matter.
export function progressBackgroundSize(pct: number): string {
  const safe = Math.max(pct, 0.5);
  return `${(100 / safe) * 100}% 100%`;
}

// ─── VoterGroups ───────────────────────────────────────
// Renders the live voter list for one poll-date, grouped yes → maybe → no.
// Visible to everyone (members + admins).
//   * Proxy votes get a small star marker.
//   * Each voter chip shows the time the vote was cast.
//   * If the vote was edited after creation (voted_at > created_at + 5s),
//     a small "✎" badge appears to flag the change. Hovering the chip
//     reveals the full original→latest history in a tooltip.

export interface VoterGroupsProps {
  voters: VoterRow[];
  playerById: Map<string, Player>;
  // Maps a vote's cast_by_user_id → player display name. Used to render
  // the "נוסף ע״י <admin name>" byline on proxy chips. Empty entries
  // (admin who has never self-voted) gracefully fall back to a generic
  // "by admin" label.
  userIdToPlayerName: Map<string, string>;
  allowMaybe: boolean;
  // When set, the matching voter chip gets a small "(you)" badge so
  // the current member can spot themselves at a glance instead of
  // scanning every name in the list. Defaults to no highlight.
  highlightPlayerId?: string | null;
  // Localised label rendered inside the highlight badge. Required
  // when `highlightPlayerId` is set; ignored otherwise.
  youLabel?: string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

// Tolerance window (ms) for treating voted_at == created_at as "no change".
// Same INSERT writes both columns via two now() evaluations that can land a
// few microseconds apart on slow nodes; 5s is a comfortable cushion.
const VOTE_CHANGE_TOLERANCE_MS = 5000;

// Compact "D.M HH:MM" — always includes the date so users can tell at a glance
// when the vote was cast, even on day-boundary edge cases (e.g. 00:23 votes
// previously rendered as just "00:23" and looked like "today").
const fmtVoteTime = (iso: string): string => {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const time = d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
    return `${d.getDate()}.${d.getMonth() + 1} ${time}`;
  } catch {
    return '';
  }
};

const fmtVoteDateTime = (iso: string): string => {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('he-IL', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return '';
  }
};

export function VoterGroups({ voters, playerById, userIdToPlayerName, allowMaybe, highlightPlayerId, youLabel, t }: VoterGroupsProps) {
  const groups: { response: RsvpResponse; label: string; color: string; tint: string }[] = [
    { response: 'yes',      label: t('schedule.voters.yes'),      color: '#10b981', tint: 'rgba(16, 185, 129, 0.12)' },
    { response: 'waitlist', label: `⏳ ${t('schedule.voters.waitlist')}`, color: '#c084fc', tint: 'rgba(168, 85, 247, 0.12)' },
    { response: 'maybe', label: t('schedule.voters.maybe'), color: '#eab308', tint: 'rgba(234, 179, 8, 0.12)' },
    { response: 'no',    label: t('schedule.voters.no'),    color: '#ef4444', tint: 'rgba(239, 68, 68, 0.10)' },
  ];

  const byResponse = new Map<RsvpResponse, VoterRow[]>();
  for (const g of groups) byResponse.set(g.response, []);
  for (const v of voters) {
    const arr = byResponse.get(v.response);
    if (arr) arr.push(v);
  }
  // Most-recent first inside each group so the latest activity is at the top.
  {
  for (const [respKey, arr] of byResponse.entries()) {
    if (respKey === 'waitlist') {
      arr.sort((a, b) => new Date(a.votedAt).getTime() - new Date(b.votedAt).getTime());
    } else {
      arr.sort((a, b) => new Date(b.votedAt).getTime() - new Date(a.votedAt).getTime());
    }
  }
  }

  if (voters.length === 0) return null;

  return (
    // Vertical list of groups — yes / maybe / no — each group is a
    // titled section with one voter per row. Per user feedback the old
    // inline-chip layout read as a soup of badges; a real list is
    // easier to scan, especially on mobile.
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
      {groups.map(g => {
        if (g.response === 'maybe' && !allowMaybe) return null;
        const list = byResponse.get(g.response) || [];
        if (list.length === 0) return null;
        return (
          <div key={g.response} style={{
            borderRadius: 6,
            background: g.tint,
            border: `1px solid ${g.color}33`,
            overflow: 'hidden',
          }}>
            {/* Group header — label + count, full width. */}
            <div style={{
              padding: '6px 10px',
              fontSize: 11, fontWeight: 700, color: g.color,
              background: `${g.color}1a`,
              borderBottom: `1px solid ${g.color}22`,
            }}>
              {g.label} · {list.length}
            </div>
            {/* Voters list — one row per voter. */}
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {list.map((v, idx) => {
                const name = playerById.get(v.playerId)?.name || '—';
                const time = fmtVoteTime(v.votedAt);
                const wasChanged =
                  new Date(v.votedAt).getTime() - new Date(v.createdAt).getTime()
                    > VOTE_CHANGE_TOLERANCE_MS;
                const adminName = v.isProxy && v.castByUserId
                  ? userIdToPlayerName.get(v.castByUserId) ?? null
                  : null;
                const proxyByline = v.isProxy
                  ? (adminName
                      ? t('schedule.voters.proxyBy', { name: adminName })
                      : t('schedule.voters.proxyByGeneric'))
                  : null;
                const tooltipParts: string[] = [];
                if (proxyByline) tooltipParts.push(proxyByline);
                tooltipParts.push(t('schedule.voters.votedAt', { time: fmtVoteDateTime(v.votedAt) }));
                if (wasChanged) {
                  tooltipParts.push(t('schedule.voters.changedFrom', { time: fmtVoteDateTime(v.createdAt) }));
                }
                return (
                  <div
                    key={`${g.response}-${v.playerId}`}
                    className="poll-voter-chip"
                    title={tooltipParts.join('\n')}
                    style={{
                      display: 'flex', alignItems: 'center',
                      justifyContent: 'space-between', gap: 8,
                      padding: '6px 10px',
                      // Subtle separator between rows; first row skips it.
                      borderTop: idx === 0 ? 'none' : `1px solid ${g.color}1f`,
                      // Stagger entrance for a soft cascading reveal as votes
                      // stream in via realtime.
                      animationDelay: `${Math.min(idx, 6) * 35}ms`,
                    }}>
                    {/* Left: name + change pill stacked over proxy byline. */}
                    <div style={{
                      display: 'flex', flexDirection: 'column',
                      alignItems: 'flex-start', gap: 2, minWidth: 0, flex: '1 1 auto',
                    }}>
                      <div style={{
                        display: 'flex', alignItems: 'center', gap: 6,
                        flexWrap: 'wrap',
                      }}>
                        <span style={{
                          fontSize: 13, color: 'var(--text)', fontWeight: 600,
                        }}>
                          {g.response === 'waitlist' && (
                            <span style={{
                              color: '#c084fc', fontSize: 11, fontWeight: 700,
                              padding: '0 6px', borderRadius: 6,
                              background: 'rgba(168, 85, 247, 0.18)',
                              border: '1px solid rgba(168, 85, 247, 0.45)',
                              marginInlineEnd: 6,
                            }}>
                              #{v.waitlistPos ?? idx + 1}
                            </span>
                          )}
                          {name}
                          {v.isPreferred && (
                            <span style={{
                              color: '#fbbf24', fontSize: 10, fontWeight: 700,
                              padding: '0 6px', borderRadius: 6,
                              background: 'rgba(251, 191, 36, 0.16)',
                              border: '1px solid rgba(251, 191, 36, 0.4)',
                              marginInlineStart: 6,
                            }}>
                              {t('schedule.preference.voterTag')}
                            </span>
                          )}
                        </span>
                        {v.isProxy && (
                          <span style={{ color: '#facc15', fontSize: 11 }} aria-hidden>★</span>
                        )}
                        {wasChanged && (
                          <span style={{
                            color: '#60a5fa', fontSize: 10, fontWeight: 600,
                            padding: '0 6px', borderRadius: 6,
                            background: 'rgba(96, 165, 250, 0.15)',
                            border: '1px solid rgba(96, 165, 250, 0.3)',
                          }}>
                            ✎ {t('schedule.voters.changed')}
                          </span>
                        )}
                        {highlightPlayerId === v.playerId && youLabel && (
                          <span style={{
                            color: '#a5b4fc', fontSize: 10, fontWeight: 700,
                            padding: '0 6px', borderRadius: 6,
                            background: 'rgba(99, 102, 241, 0.15)',
                            border: '1px solid rgba(99, 102, 241, 0.40)',
                          }}>
                            {youLabel}
                          </span>
                        )}
                      </div>
                      {proxyByline && (
                        <span style={{
                          color: '#facc15', fontSize: 10, fontWeight: 500,
                        }}>
                          ★ {proxyByline}
                        </span>
                      )}
                    </div>
                    {/* Right: vote timestamp, muted. */}
                    {time && (
                      <span style={{
                        color: 'var(--text-muted)', fontSize: 11,
                        whiteSpace: 'nowrap', flexShrink: 0,
                      }}>
                        {time}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── PollShareCard helpers ─────────────────────────────

// Strip seconds from a "HH:MM:SS" stored time so the share card shows
// "21:00" rather than "21:00:00". Returns the original string if it
// doesn't match the HH:MM(:SS) shape, so legacy data isn't dropped.
function fmtShareTime(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  const m = /^(\d{1,2}):(\d{2})/.exec(trimmed);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : trimmed;
}

// Hebrew locale's full weekday name returns "יום שבת". When we already
// label the column as "יום" we'd be saying it twice — strip the prefix
// so the value reads as just "שבת".
function shortHebrewWeekday(d: Date): string {
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('he-IL', { weekday: 'long' })
    .replace(/^יום\s+/, '');
}

// Current half-year window (H1 = Jan–Jun, H2 = Jul–Dec) used for the
// share-card period leaderboard. Mirrors the H1/H2 logic in
// StatisticsScreen.getDateFilter so the table matches what users see in
// the stats tab. Returns the same {start, end} shape getPlayerStats
// expects, with end inclusive of the entire last day.
function getCurrentHalfYearFilter(): { start: Date; end: Date; isH1: boolean; year: number } {
  const now = new Date();
  const year = now.getFullYear();
  const isH1 = now.getMonth() < 6;
  return {
    start: new Date(year, isH1 ? 0 : 6, 1, 0, 0, 0, 0),
    end: new Date(year, isH1 ? 5 : 11, isH1 ? 30 : 31, 23, 59, 59, 999),
    isH1,
    year,
  };
}

// Compact date+time label used in the invitation and cancellation
// per-date rows. Day-of-week, date, and time share a single bold
// headline ("שלישי · 5 במאי · 21:00") so the "when" reads as one
// unit. Earlier iterations split time onto its own muted line, but
// the user feedback was clear: the hour deserves the same prominence
// as the date — there's no other "when" detail competing for it.
// Falls back gracefully when any piece is missing (parse failure on
// the date, or no time set on the poll).
function ShareDateLabel({
  date, color, muted: _muted,
}: { date: GamePollDate; color: string; muted: string }) {
  const d = new Date(date.proposedDate);
  const dayOfWeek = shortHebrewWeekday(d);
  const dayMonth = isNaN(d.getTime())
    ? date.proposedDate
    : d.toLocaleDateString('he-IL', { day: 'numeric', month: 'long' });
  const time = fmtShareTime(date.proposedTime);
  const headlineParts = [dayOfWeek, dayMonth, time].filter(Boolean);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      {headlineParts.length > 0 && (
        <span style={{
          fontSize: 30, fontWeight: 700, color, letterSpacing: 0.2, lineHeight: 1.15,
        }}>{headlineParts.join(' · ')}</span>
      )}
    </div>
  );
}

// Confirmation hero — boarding-pass layout. Four IDENTICAL columns
// (day · date · time · location), each with a small uppercase label on
// top and a same-sized value below, separated by hairline dividers.
// The accent stripe (top inner shadow + tinted gradient) carries all
// the color so the data values stay typographically uniform — that
// uniformity is what makes the four facts read as a single horizontal
// strip rather than four competing focal points.
function ShareBoardingHero({
  date, location, accent, accentTint, tokens,
}: {
  date: GamePollDate;
  location: string | null;
  accent: string;
  accentTint: string;
  tokens: { TEXT: string; TEXT_MUTED: string };
}) {
  const { TEXT, TEXT_MUTED } = tokens;
  const d = new Date(date.proposedDate);
  const valid = !isNaN(d.getTime());
  const dayOfWeek = shortHebrewWeekday(d);
  const dayMonth = valid
    ? d.toLocaleDateString('he-IL', { day: 'numeric', month: 'long' })
    : date.proposedDate;
  const time = fmtShareTime(date.proposedTime);

  const Segment = ({ label, value }: { label: string; value: string }) => (
    <div style={{
      flex: 1, display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center', gap: 10,
      padding: '0 10px', minWidth: 0,
    }}>
      <span style={{
        fontSize: 18, color: TEXT_MUTED, letterSpacing: 1.5,
        textTransform: 'uppercase', fontWeight: 600,
      }}>{label}</span>
      <span style={{
        fontSize: 30, fontWeight: 700, color: TEXT,
        lineHeight: 1.15, letterSpacing: 0.1,
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        maxWidth: '100%',
      }}>{value}</span>
    </div>
  );

  const Divider = () => (
    <div style={{
      width: 1, alignSelf: 'stretch',
      background: 'rgba(148, 163, 184, 0.20)',
      margin: '8px 0',
    }} />
  );

  return (
    <div style={{
      position: 'relative',
      padding: '30px 12px 28px',
      marginBottom: 26,
      background: `linear-gradient(180deg, ${accentTint}, rgba(15, 23, 42, 0.35))`,
      border: `1px solid ${accent}55`,
      borderRadius: 20,
      display: 'flex', alignItems: 'stretch',
      // Subtle accent stripe along the top inner edge — reads as the
      // boarding-pass "stub" cut without competing with the main border.
      boxShadow: `inset 0 1px 0 0 ${accent}33`,
    }}>
      <Segment label="יום" value={dayOfWeek || '—'} />
      <Divider />
      <Segment label="תאריך" value={dayMonth} />
      <Divider />
      <Segment label="שעה" value={time || '—'} />
      <Divider />
      <Segment label="מיקום" value={location ? `📍 ${location}` : 'נעדכן'} />
    </div>
  );
}

// Phase + deadline pill row for the invitation card. The phase indicator
// is THE most actionable piece of info for non-permanent players who get
// the share in a group chat: it tells them whether they can vote yet.
// Hidden entirely when the group has no guest tier — the "permanents
// only / open to all" distinction has no recipient who would care.
function SharePhaseBadge({
  poll, t, tokens, hasGuestTier = true,
}: {
  poll: GamePoll;
  t: PollShareCardProps['t'];
  tokens: { TEXT: string; TEXT_MUTED: string; ACCENT_BLUE: string; ACCENT_GREEN: string };
  hasGuestTier?: boolean;
}) {
  if (!hasGuestTier) return null;
  const { TEXT_MUTED, ACCENT_BLUE, ACCENT_GREEN } = tokens;
  // Derived voting phase. For confirmed-below-target polls (rendered as
  // invitation cards via the visualStatus pivot), poll.status is
  // 'confirmed' but voting is effectively in its prior phase — use
  // expandedAt to pick the right label so the recipient sees an
  // accurate "open to all" / "permanents only" caption.
  const isExpandedPhase =
    poll.status === 'expanded'
    || (poll.status === 'confirmed' && !!poll.expandedAt);
  const phaseColor = isExpandedPhase ? ACCENT_GREEN : ACCENT_BLUE;
  const phaseLabel = isExpandedPhase
    ? t('schedule.share.phaseExpanded')
    : t('schedule.share.phaseOpen');
  // Absolute opens-to-all timestamp — recipients see a static image, so
  // a relative "in X hours" countdown would go stale immediately. Shown
  // whenever the poll is still in the permanents-only window: that
  // covers `'open'` AND a poll pinned during the open phase
  // (`'confirmed'` with `expandedAt` still NULL — see migration 086).
  // Suppressed once the poll has actually expanded (timestamp would be
  // in the past).
  let opensToAllAt: string | null = null;
  const stillPermsOnly = !poll.expandedAt
    && (poll.status === 'open' || poll.status === 'confirmed');
  if (stillPermsOnly) {
    const t0 = new Date(poll.createdAt).getTime();
    const tExpand = t0 + (poll.expansionDelayHours * 3600_000);
    const dt = new Date(tExpand);
    if (!isNaN(dt.getTime()) && tExpand > Date.now()) {
      opensToAllAt = dt.toLocaleString('he-IL', {
        weekday: 'short', day: 'numeric', month: 'numeric',
        hour: '2-digit', minute: '2-digit',
      });
    }
  }
  return (
    <div style={{
      display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 26,
    }}>
      <span style={{
        padding: '10px 22px', borderRadius: 999,
        background: `${phaseColor}1f`, color: phaseColor,
        border: `1px solid ${phaseColor}55`,
        fontSize: 23, fontWeight: 700, letterSpacing: 0.3,
      }}>
        {isExpandedPhase ? '🌐' : '⭐'} {phaseLabel}
      </span>
      {opensToAllAt && (
        <span style={{
          padding: '10px 22px', borderRadius: 999,
          background: 'rgba(148, 163, 184, 0.10)', color: TEXT_MUTED,
          border: `1px solid rgba(148, 163, 184, 0.25)`,
          fontSize: 23, fontWeight: 600,
        }}>
          ⏰ {t('schedule.share.opensToAllOn', { date: opensToAllAt })}
        </span>
      )}
    </div>
  );
}

// ─── PollShareCard ─────────────────────────────────────
// Premium-styled card rendered off-screen and converted to PNG by html2canvas
// for WhatsApp sharing. Mirrors the dark-navy aesthetic of GameSummaryScreen.

export type VoterRow = {
  playerId: string;
  response: RsvpResponse;
  isProxy: boolean;
  votedAt: string;
  createdAt: string;
  // user_id of the actor who last cast / edited this row (auth.uid()
  // captured server-side). Used by VoterGroups to render the proxy
  // byline ("נוסף ע״י <name>") instead of a generic "admin" label.
  // null for legacy rows or self-cast votes where attribution is moot.
  castByUserId: string | null;
  isPreferred?: boolean;
  waitlistPos?: number;
};
export type DateStat = { yes: number; waitlist: number; maybe: number; no: number; preferred: number; voters: VoterRow[]; proxyCount: number };

interface PollShareCardProps {
  mode: 'invitation' | 'confirmation' | 'cancellation';
  poll: GamePoll;
  dateStats: Map<string, DateStat>;
  playerById: Map<string, Player>;
  players?: Player[];
  confirmedDate: GamePollDate | undefined;
  confirmedPlayers: Player[];
  // App origin (e.g. https://poker-manager.vercel.app). Used in the
  // invitation card's "registered members only" footnote so recipients
  // who don't have the app yet have a URL to type in. Passed in from
  // the call site (typically window.location.origin) so the card stays
  // pure / SSR-safe.
  appUrl?: string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  // Suppresses the "Permanents only / Open to all" phase pill row on
  // the invitation card when the group has no guest tier — see
  // SharePhaseBadge for the rationale.
  hasGuestTier?: boolean;
}

export function PollShareCard({ mode, poll, dateStats, playerById, players, confirmedDate, confirmedPlayers, appUrl, t, hasGuestTier = true }: PollShareCardProps) {
  const allPlayers = players ?? Array.from(playerById.values());
  // Shared visual tokens
  const BG_OUTER = '#0f172a';        // slate-900 — page background
  const BG_CARD = '#1e293b';         // slate-800 — card surface
  const BORDER = 'rgba(148, 163, 184, 0.18)';
  const TEXT = '#f8fafc';
  const TEXT_MUTED = '#94a3b8';
  const ACCENT_BLUE = '#3b82f6';
  const ACCENT_GREEN = '#10b981';
  const ACCENT_RED = '#ef4444';

  // Best-vote count for invitation progress bar (also used in the
  // header subtitle so the title strip carries meaningful status).
  let bestYes = 0;
  for (const s of dateStats.values()) if (s.yes > bestYes) bestYes = s.yes;
  const targetPct = Math.min(100, Math.round((bestYes / Math.max(1, poll.targetPlayerCount)) * 100));

  // Header palette + per-mode meta. Confirmation needs no subtitle —
  // the title and the date hero already tell the whole story. Invitation
  // and cancellation keep a short subtitle since their state is more
  // ambiguous from the title alone. The previous status pill ("✓ סגור"
  // / "✕ בוטל" / "🗳 הצביעו") doubled what the title already says, so
  // it's gone — the colored emoji badge on the leading edge carries the
  // mode color cleanly without textual repetition.
  type HeaderMeta = { emoji: string; title: string; color: string; subtitle?: string };
  const headerByMode: Record<typeof mode, HeaderMeta> = {
    invitation: {
      emoji: '🃏',
      title: t('schedule.share.invitationTitle'),
      color: ACCENT_BLUE,
      subtitle: t('schedule.share.headerSubtitleInvitation'),
    },
    confirmation: {
      emoji: '🥳',
      title: t('schedule.share.confirmationTitle'),
      color: ACCENT_GREEN,
    },
    cancellation: {
      emoji: '❌',
      title: t('schedule.share.cancellationTitle'),
      color: ACCENT_RED,
      subtitle: t('schedule.share.headerSubtitleCancellation'),
    },
  };
  const header = headerByMode[mode];

  return (
    <div style={{
      // 900 px gives WhatsApp a tall portrait card with room for a real
      // typographic hierarchy. With html2canvas's default scale of 2 the
      // output is 1800 px wide — comfortably above retina densities and
      // still inside the size budget WhatsApp recompresses to.
      width: 900,
      padding: 32,
      background: BG_OUTER,
      direction: 'rtl',
      fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
      color: TEXT,
      lineHeight: 1.4,
    }}>
      <div style={{
        background: BG_CARD,
        border: `1px solid ${BORDER}`,
        borderRadius: 22,
        padding: 32,
        boxShadow: '0 14px 36px rgba(0, 0, 0, 0.42)',
      }}>
        {/* Header — centered "stamp" layout. Tile uses a gentle linear
            gradient + a faint top-edge highlight to feel like a glossy
            badge instead of a flat tint, but stays restrained (no
            outer glow, no tilt, no halo on the title). The divider is
            a short centered hairline split by a small accent dot —
            just enough personality to break up the wall-to-wall
            border without screaming. Title color/size unchanged. */}
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center',
          gap: 16,
          marginBottom: 28,
        }}>
          <div style={{
            width: 92, height: 92, borderRadius: 24,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: `linear-gradient(160deg, ${header.color}33 0%, ${header.color}14 100%)`,
            fontSize: 50,
            boxShadow: [
              `inset 0 0 0 1px ${header.color}55`,
              `inset 0 1px 0 rgba(255, 255, 255, 0.14)`,
              `0 4px 14px rgba(0, 0, 0, 0.32)`,
            ].join(', '),
          }}>{header.emoji}</div>
          <div style={{
            fontSize: 36, fontWeight: 800, color: TEXT,
            letterSpacing: 0.2, lineHeight: 1.2, textAlign: 'center',
          }}>{header.title}</div>
          {header.subtitle && (
            <div style={{
              fontSize: 23, color: TEXT_MUTED, lineHeight: 1.35,
              textAlign: 'center',
            }}>
              {header.subtitle}
            </div>
          )}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 10,
            marginTop: 10,
          }}>
            <span style={{ height: 1, width: 80, background: `${header.color}40` }} />
            <span style={{
              width: 6, height: 6, borderRadius: 999,
              background: header.color,
            }} />
            <span style={{ height: 1, width: 80, background: `${header.color}40` }} />
          </div>
        </div>

        {/* Body — varies by mode. Invitation mode is reused for both
            truly-open polls AND confirmed-below-target ones (where the
            visualStatus pivot makes voting effectively reopen). The
            invitation body deliberately renders both states the same
            way — no ✅ marker, no date collapse — so recipients always
            see the full slate of proposed dates with live counts and
            understand voting is back in play. */}
        {mode === 'invitation' && (
          <PollShareInvitationBody
            poll={poll}
            dateStats={dateStats}
            playerById={playerById}
            players={allPlayers}
            bestYes={bestYes}
            targetPct={targetPct}
            appUrl={appUrl}
            t={t}
            tokens={{ TEXT, TEXT_MUTED, BORDER, ACCENT_BLUE, ACCENT_GREEN }}
            hasGuestTier={hasGuestTier}
          />
        )}

        {mode === 'confirmation' && confirmedDate && (
          <PollShareConfirmationBody
            poll={poll}
            confirmedDate={confirmedDate}
            confirmedPlayers={confirmedPlayers}
            playerById={playerById}
            t={t}
            tokens={{ TEXT, TEXT_MUTED, BORDER, ACCENT_GREEN }}
          />
        )}

        {mode === 'cancellation' && (
          <PollShareCancellationBody
            poll={poll}
            t={t}
            tokens={{ TEXT, TEXT_MUTED, BORDER, ACCENT_RED }}
          />
        )}

        {/* Footer — single-line branded wordmark. The old uppercase
            tagline ("Schedule · Track · Train") read like a marketing
            slogan in a friend-group share, so it's gone — the wordmark
            alone is enough to identify the source. */}
        <div style={{
          marginTop: 30,
          paddingTop: 20,
          borderTop: `1px solid ${BORDER}`,
          textAlign: 'center',
        }}>
          <div style={{
            display: 'inline-flex', alignItems: 'center', gap: 10,
            fontSize: 22, fontWeight: 700, color: TEXT_MUTED,
            letterSpacing: 1.8, textTransform: 'uppercase',
          }}>
            <span style={{ fontSize: 24 }}>🃏</span>
            <span>{t('schedule.share.footer')}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── PollShareCard — body subcomponents ────────────────

type ShareTokens = {
  TEXT: string; TEXT_MUTED: string; BORDER: string;
  ACCENT_BLUE?: string; ACCENT_GREEN?: string; ACCENT_RED?: string;
};

// ─── ShareDateCompetitionStrip ─────────────────────────
// Multi-date poll scoreboard for the WhatsApp share image. Renders one
// row per proposed date with the date label, ✓/?/✕ count pills, and a
// thin progress bar. Same shape/intent as the in-app DateCompetitionStrip
// but tuned for the 900-wide rasterised card. See that component's
// header for the full leader/glyph rules — both strips share the
// pinned-date override + ✅-only-at-target semantics.

function ShareDateCompetitionStrip({
  poll, dateStats, playerById, confirmedDateId, t, tokens,
}: {
  poll: GamePoll;
  dateStats: Map<string, DateStat>;
  playerById: Map<string, Player>;
  // When set, this date is treated as the leader regardless of the
  // yes-count tie-break. Used for confirmed-below-target polls so the
  // locked-in date stays highlighted with ✅ even if a runner-up has
  // briefly caught up on yes-votes.
  confirmedDateId?: string | null;
  t: PollShareCardProps['t'];
  tokens: ShareTokens;
}) {
  const { TEXT, TEXT_MUTED, BORDER, ACCENT_GREEN = '#10b981' } = tokens;

  // Mirror the in-app DateCompetitionStrip leader rules:
  //   1. Pinned-date override — if the poll is confirmed and has a
  //      pinned date, that row is the leader regardless of yes-count
  //      ties or below-target slips. Uses the raw poll value so the
  //      pin stays highlighted even when the prop is null (below
  //      target / invitation share).
  //   2. Otherwise the unique vote leader wins; ties produce no
  //      leader row.
  //   3. Excluded dates (migration 086) never lead — even if they
  //      retain a stale top yes-count from before being disabled,
  //      they're not in the running and must not steal the highlight
  //      from a live runner-up. Excluded dates still RENDER in the
  //      strip below (per-date row map iterates raw poll.dates) so the
  //      viewer can see "these used to be options" — they just lose
  //      the leader rail.
  let leaderId: string | null = null;
  let topYes = 0;
  const enabledDates = poll.dates.filter(d => !d.disabledAt);
  for (const d of enabledDates) {
    const y = dateStats.get(d.id)?.yes ?? 0;
    if (y > topYes) topYes = y;
  }
  if (topYes > 0) {
    let count = 0;
    for (const d of enabledDates) {
      const y = dateStats.get(d.id)?.yes ?? 0;
      if (y === topYes) { count++; leaderId = d.id; }
    }
    if (count !== 1) {
      let bestPref = -1;
      let prefWinner: string | null = null;
      let prefCount = 0;
      for (const d of enabledDates) {
        const y = dateStats.get(d.id)?.yes ?? 0;
        if (y !== topYes) continue;
        const pr = dateStats.get(d.id)?.preferred ?? 0;
        if (pr > bestPref) { bestPref = pr; prefWinner = d.id; prefCount = 1; }
        else if (pr === bestPref) { prefCount++; }
      }
      leaderId = (prefCount === 1 && bestPref > 0) ? prefWinner : null;
    }
  }
  if (poll.status === 'confirmed'
      && poll.confirmedDateId
      && poll.dates.some(d => d.id === poll.confirmedDateId)) {
    leaderId = poll.confirmedDateId;
  }

  return (
    <div style={{ marginBottom: 22 }}>
      <div style={{
        fontSize: 24, color: TEXT_MUTED, fontWeight: 700,
        letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 12,
      }}>
        🗳 {t('schedule.competition.heading')}
      </div>
      <div style={{
        display: 'flex', flexDirection: 'column', gap: 8,
        padding: '14px 18px',
        background: 'rgba(15, 23, 42, 0.55)',
        border: `1px solid ${BORDER}`,
        borderRadius: 14,
      }}>
        {poll.dates.map(d => {
          const s = dateStats.get(d.id) || { yes: 0, waitlist: 0, maybe: 0, no: 0, preferred: 0, voters: [], proxyCount: 0 };
          const isLeader = d.id === leaderId;
          const pct = Math.min(100, Math.round((s.yes / Math.max(1, poll.targetPlayerCount)) * 100));
          // Excluded dates (migration 086 — set_game_poll_date_disabled)
          // are not votable. The share card is a WhatsApp screenshot
          // recipients will tap to vote on, so a normal-looking row on
          // a closed date is misleading: recipients open the app,
          // tap "yes", and bounce off the `date_disabled` server
          // error. Render the row dimmed + struck + with an explicit
          // ❌ הוצא pill so the screenshot tells the truth. The yes /
          // maybe / no pill row collapses to a single excluded-badge
          // so the geometry stays compact (one pill, not four), and
          // the leader rail is force-cleared so an excluded date with
          // a stale top yes-count doesn't show a green rail.
          const isConfirmedHere = confirmedDateId === d.id;
          const isDisabled = !!d.disabledAt;
          const leaderGlyph: string | null = isConfirmedHere ? '✅' : null;
          const yesVoters = isDisabled ? [] : s.voters.filter(v => v.response === 'yes');
          const waitlistVoters = isDisabled
            ? []
            : [...s.voters.filter(v => v.response === 'waitlist')].sort(
                (a, b) => new Date(a.votedAt).getTime() - new Date(b.votedAt).getTime(),
              );
          return (
            // data-share-split lets the rasterised image splitter cut
            // between strip rows when a long-date list pushes the
            // overall share past the slice height cap. Without an
            // anchor here the splitter would default to a flat-pixel
            // boundary which can land mid-row and chop a date off.
            <div key={d.id} data-share-split="true" style={{
              display: 'flex', flexDirection: 'column', gap: 8,
              padding: '10px 14px',
              borderRadius: 10,
              borderInlineStart: (isLeader && !isDisabled)
                ? `4px solid ${ACCENT_GREEN}`
                : '4px solid transparent',
              background: (isLeader && !isDisabled) ? `${ACCENT_GREEN}14` : 'transparent',
              opacity: isDisabled ? 0.5 : 1,
            }}>
              <div style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                gap: 12,
              }}>
                <div style={{
                  display: 'flex', alignItems: 'center', gap: 10, minWidth: 0,
                  textDecoration: isDisabled ? 'line-through' : 'none',
                }}>
                  {leaderGlyph && !isDisabled && (
                    <span style={{ fontSize: 22 }} aria-label={t('schedule.competition.leader')}>
                      {leaderGlyph}
                    </span>
                  )}
                  <ShareDateLabel date={d} color={TEXT} muted={TEXT_MUTED} />
                </div>
                <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                  {isDisabled ? (
                    <span style={{
                      padding: '7px 16px', borderRadius: 999, fontSize: 22, fontWeight: 700,
                      background: 'rgba(148, 163, 184, 0.16)',
                      color: TEXT_MUTED,
                      border: '1px solid rgba(148, 163, 184, 0.40)',
                    }}>❌ הוצא</span>
                  ) : (
                    <>
                      <span style={{
                        padding: '7px 16px', borderRadius: 999, fontSize: 22, fontWeight: 700,
                        background: `${ACCENT_GREEN}26`, color: ACCENT_GREEN,
                        border: `1px solid ${ACCENT_GREEN}55`,
                      }}>✓ {s.yes}</span>
                      {s.waitlist > 0 && (
                        <span style={{
                          padding: '7px 16px', borderRadius: 999, fontSize: 22, fontWeight: 700,
                          background: 'rgba(168, 85, 247, 0.18)', color: '#c084fc',
                          border: '1px solid rgba(168, 85, 247, 0.45)',
                        }}>⏳ {s.waitlist}</span>
                      )}
                      {s.preferred > 0 && (
                        <span style={{
                          padding: '7px 16px', borderRadius: 999, fontSize: 22, fontWeight: 700,
                          background: 'rgba(251, 191, 36, 0.16)', color: '#fbbf24',
                          border: '1px solid rgba(251, 191, 36, 0.45)',
                        }}>⭐ {s.preferred}</span>
                      )}
                      {poll.allowMaybe && (
                        <span style={{
                          padding: '7px 16px', borderRadius: 999, fontSize: 22, fontWeight: 700,
                          background: 'rgba(234, 179, 8, 0.18)', color: '#eab308',
                          border: '1px solid rgba(234, 179, 8, 0.45)',
                        }}>? {s.maybe}</span>
                      )}
                      <span style={{
                        padding: '7px 16px', borderRadius: 999, fontSize: 22, fontWeight: 700,
                        background: 'rgba(239, 68, 68, 0.16)', color: '#f87171',
                        border: '1px solid rgba(239, 68, 68, 0.40)',
                      }}>✕ {s.no}</span>
                    </>
                  )}
                </div>
              </div>
              {/* Progress bar is omitted on excluded rows — the bar
                  visually implies "still filling toward target", which
                  is contradictory on a date that's been closed. The
                  ❌ הוצא pill above is the dominant signal. */}
              {!isDisabled && (
                <div style={{
                  height: 5, background: 'rgba(148, 163, 184, 0.18)',
                  borderRadius: 999, overflow: 'hidden',
                }}>
                  <div style={{
                    width: `${pct}%`, height: '100%',
                    // Share card is always rendered RTL — gradient direction
                    // is fixed accordingly so green lands on the closure
                    // (target-reached) side of the bar.
                    background: buildProgressGradient(true),
                    backgroundSize: progressBackgroundSize(pct),
                    backgroundPosition: 'right center',
                    borderRadius: 999,
                  }} />
                </div>
              )}
              {/* Confirmed players chips */}
              {yesVoters.length > 0 && (
                <div style={{
                  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8,
                  marginTop: 6, paddingTop: 4,
                }}>
                  <span style={{
                    fontSize: 18, fontWeight: 700, color: ACCENT_GREEN,
                    padding: '4px 12px', borderRadius: 999,
                    background: `${ACCENT_GREEN}22`,
                    border: `1px solid ${ACCENT_GREEN}55`,
                    letterSpacing: 0.3,
                  }}>
                    ✓ {t('schedule.share.confirmedVoters')} · {yesVoters.length}
                  </span>
                  {yesVoters.map(v => {
                    const name = playerById.get(v.playerId)?.name || '—';
                    return (
                      <span
                        key={`yes-${d.id}-${v.playerId}`}
                        style={{
                          fontSize: 22, color: '#6ee7b7',
                          padding: '5px 14px', borderRadius: 12,
                          background: 'rgba(16, 185, 129, 0.12)',
                          border: '1px solid rgba(16, 185, 129, 0.40)',
                          display: 'inline-flex', alignItems: 'center', gap: 6,
                          fontWeight: 600,
                        }}
                      >
                        {name}
                        {v.isPreferred && <span style={{ color: '#fbbf24', fontSize: 16 }}>⭐</span>}
                        {v.isProxy && <span style={{ color: '#eab308', fontSize: 16 }}>★</span>}
                      </span>
                    );
                  })}
                </div>
              )}
              {waitlistVoters.length > 0 && (
                <div style={{
                  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8,
                  marginTop: 4, paddingTop: 2,
                }}>
                  <span style={{
                    fontSize: 18, fontWeight: 700, color: '#c084fc',
                    padding: '4px 12px', borderRadius: 999,
                    background: 'rgba(168, 85, 247, 0.18)',
                    border: '1px solid rgba(168, 85, 247, 0.45)',
                    letterSpacing: 0.3,
                  }}>
                    ⏳ {t('schedule.voters.waitlist')} · {waitlistVoters.length}
                  </span>
                  {waitlistVoters.map((v, idx) => {
                    const name = playerById.get(v.playerId)?.name || '—';
                    return (
                      <span
                        key={`waitlist-${d.id}-${v.playerId}`}
                        style={{
                          fontSize: 21, color: '#d8b4fe',
                          padding: '5px 14px', borderRadius: 12,
                          background: 'rgba(168, 85, 247, 0.12)',
                          border: '1px solid rgba(168, 85, 247, 0.40)',
                          display: 'inline-flex', alignItems: 'center', gap: 6,
                          fontWeight: 600,
                        }}
                      >
                        <span style={{ color: '#c084fc', fontSize: 16, fontWeight: 700 }}>#{v.waitlistPos ?? idx + 1}</span>
                        {name}
                        {v.isPreferred && <span style={{ color: '#fbbf24', fontSize: 15 }}>⭐</span>}
                        {v.isProxy && <span style={{ color: '#eab308', fontSize: 15 }}>★</span>}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PollShareInvitationBody({
  poll, dateStats, playerById, players, bestYes, targetPct, appUrl, t, tokens, hasGuestTier = true,
}: {
  poll: GamePoll;
  dateStats: Map<string, DateStat>;
  playerById: Map<string, Player>;
  players: Player[];
  bestYes: number;
  targetPct: number;
  // App origin URL — appended as a plain-text footnote so recipients
  // who don't have the app yet know where to register. Optional so
  // tests / SSR can omit it.
  appUrl?: string;
  t: PollShareCardProps['t'];
  tokens: ShareTokens;
  // Forwarded from PollShareCard so the SharePhaseBadge can suppress
  // the "Permanents only / Open to all" pill row in single-tier groups.
  hasGuestTier?: boolean;
}) {
  const { TEXT, TEXT_MUTED, BORDER, ACCENT_BLUE = '#3b82f6', ACCENT_GREEN = '#10b981' } = tokens;
  // Multi-date polls drop the per-date voter chip lists entirely. The
  // competition strip already carries the date + count breakdown, and
  // dragging the full voter chips into the rasterised PNG ballooned the
  // height past WhatsApp's slice budget — every multi-date share
  // ended up cut. A single "open the app for voter details" callout is
  // a much better trade: the share stays one image, recipients still
  // see WHO has voted via the strip's vote counts, and the deep link
  // in the footer takes them to full per-date voter lists in-app.
  //
  // Invitation mode is now reserved for truly-open polls (status='open'
  // or 'expanded'). Confirmed polls — including the below-target case
  // where seats have slipped and voting is effectively reopened in-app
  // — route to PollShareConfirmationBody instead, so the share image
  // truthfully reflects "the date is picked" even when more votes are
  // still being collected. See the share-button gates in PollCard.
  const isMultiDate = poll.dates.length >= 2;
  return (
    <>
      {/* Phase + deadline pills — actionable context for recipients who
          might not know whether they can vote yet. */}
      <SharePhaseBadge
        poll={poll}
        t={t}
        tokens={{ TEXT, TEXT_MUTED, ACCENT_BLUE, ACCENT_GREEN }}
        hasGuestTier={hasGuestTier}
      />

      {/* Target progress meter — single-date polls only. For multi-date
          polls this top-level "best yes vs target" bar would just be a
          duplicate of the strongest row inside the competition strip
          (the leader's bar carries the same number, with the same
          gradient palette), so we drop it entirely. The strip's per-
          date bars already make target progress legible and the
          recipients save ~120px of vertical space. Single-date polls
          don't render the strip, so the global meter is still the
          only "how close are we?" signal there. */}
      {!isMultiDate && (
        <div style={{ marginBottom: 28 }}>
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
            marginBottom: 16,
          }}>
            <span style={{
              fontSize: 24, color: TEXT_MUTED, fontWeight: 700,
              letterSpacing: 1.5, textTransform: 'uppercase',
            }}>🎯 {t('schedule.share.target')}</span>
            <span style={{
              padding: '9px 22px', borderRadius: 999,
              background: `${ACCENT_GREEN}1a`, color: ACCENT_GREEN,
              border: `1px solid ${ACCENT_GREEN}55`,
              fontSize: 24, fontWeight: 700, letterSpacing: 0.3,
            }}>
              {t('schedule.share.targetProgress', { count: bestYes, target: poll.targetPlayerCount })}
            </span>
          </div>
          <div style={{
            height: 16, background: 'rgba(148, 163, 184, 0.15)',
            borderRadius: 8, overflow: 'hidden',
          }}>
            <div style={{
              width: `${targetPct}%`, height: '100%',
              background: `linear-gradient(90deg, ${ACCENT_BLUE}, ${ACCENT_GREEN})`,
              borderRadius: 8,
            }} />
          </div>
        </div>
      )}

      {/* Multi-date competition strip — at-a-glance scoreboard so
          recipients can compare dates without scanning the full per-date
          lists below. Renders for every multi-date poll. Invitation
          mode is reserved for open/expanded polls (no pin yet) so we
          deliberately pass confirmedDateId=null — every proposed date
          is still in the running and a ✅ marker would mislead
          recipients into thinking the slate is already settled.
          Confirmed polls render via PollShareConfirmationBody, which
          has its own pinned-date hero treatment. */}
      {isMultiDate && (
        <ShareDateCompetitionStrip
          poll={poll}
          dateStats={dateStats}
          playerById={playerById}
          confirmedDateId={null}
          t={t}
          tokens={tokens}
        />
      )}

      {/* Per-date detail blocks — single-date polls only. Multi-date
          shares drop these entirely (the strip above already carries
          the count breakdown) and surface a CTA pointing recipients
          to the app for the full voter lists. This keeps the share
          short enough to render as a single PNG even with 5+ dates. */}
      {!isMultiDate && (
      <>
      <div style={{
        fontSize: 24, color: TEXT_MUTED, fontWeight: 700,
        letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 16,
      }}>
        📅 {t('schedule.share.proposedDates')}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        {poll.dates.map(d => {
          const s = dateStats.get(d.id) || { yes: 0, waitlist: 0, maybe: 0, no: 0, preferred: 0, voters: [], proxyCount: 0 };
          const loc = d.location || poll.defaultLocation;
          // Group voters by response in display order yes → maybe → no.
          // Empty groups are filtered at render time.
          const voterGroups: { resp: RsvpResponse; color: string; tint: string; symbol: string; label: string; rows: VoterRow[] }[] = [
            { resp: 'yes',      color: ACCENT_GREEN, tint: 'rgba(16, 185, 129, 0.10)', symbol: '✓', label: t('schedule.share.confirmedVoters'), rows: s.voters.filter(v => v.response === 'yes') },
            { resp: 'waitlist', color: '#c084fc',    tint: 'rgba(168, 85, 247, 0.10)',  symbol: '⏳', label: t('schedule.voters.waitlist'),        rows: [...s.voters.filter(v => v.response === 'waitlist')].sort((a, b) => new Date(a.votedAt).getTime() - new Date(b.votedAt).getTime()) },
            { resp: 'maybe', color: '#eab308',    tint: 'rgba(234, 179, 8, 0.10)',  symbol: '?', label: t('schedule.voters.maybe'),           rows: s.voters.filter(v => v.response === 'maybe') },
            { resp: 'no',    color: '#f87171',    tint: 'rgba(239, 68, 68, 0.08)',  symbol: '✕', label: t('schedule.voters.no'),              rows: s.voters.filter(v => v.response === 'no') },
          ];
          return (
            <div
              key={d.id}
              data-share-split="true"
              style={{
                padding: '20px 26px',
                background: 'rgba(15, 23, 42, 0.55)',
                border: `1px dashed ${BORDER}`,
                borderRadius: 18,
                display: 'flex', flexDirection: 'column', gap: 18,
              }}
            >
              {/* Top row — date label (+ location) on the inline-start
                  side, count cluster on the inline-end side. Single-date
                  layout is the only path that renders the per-date block
                  now, so we always show the count cluster and full
                  voter chips below. */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14 }}>
                <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <ShareDateLabel date={d} color={TEXT} muted={TEXT_MUTED} />
                    {loc && (
                      <div style={{ fontSize: 25, color: TEXT_MUTED, marginTop: 10 }}>
                        📍 {loc}
                      </div>
                    )}
                  </div>
                </div>
                <div style={{
                  display: 'flex', flexDirection: 'column', alignItems: 'flex-end',
                  gap: 9, flexShrink: 0,
                }}>
                  <span style={{
                    fontSize: 17, color: TEXT_MUTED, fontWeight: 700,
                    letterSpacing: 1.2, textTransform: 'uppercase',
                  }}>
                    {t('schedule.share.currentStatus')}
                  </span>
                  <div style={{ display: 'flex', gap: 9 }}>
                    <span style={{
                      padding: '9px 18px', borderRadius: 999, fontSize: 24, fontWeight: 700,
                      background: `${ACCENT_GREEN}26`, color: ACCENT_GREEN,
                      border: `1px solid ${ACCENT_GREEN}55`,
                      letterSpacing: 0.2,
                    }}>✓ {s.yes}</span>
                    {s.waitlist > 0 && (
                      <span style={{
                        padding: '9px 18px', borderRadius: 999, fontSize: 24, fontWeight: 700,
                        background: 'rgba(168, 85, 247, 0.18)', color: '#c084fc',
                        border: '1px solid rgba(168, 85, 247, 0.45)',
                        letterSpacing: 0.2,
                      }}>⏳ {s.waitlist}</span>
                    )}
                    {poll.allowMaybe && (
                      <span style={{
                        padding: '9px 18px', borderRadius: 999, fontSize: 24, fontWeight: 700,
                        background: 'rgba(234, 179, 8, 0.18)', color: '#eab308',
                        border: '1px solid rgba(234, 179, 8, 0.45)',
                        letterSpacing: 0.2,
                      }}>? {s.maybe}</span>
                    )}
                    <span style={{
                      padding: '9px 18px', borderRadius: 999, fontSize: 24, fontWeight: 700,
                      background: 'rgba(239, 68, 68, 0.16)', color: '#f87171',
                      border: '1px solid rgba(239, 68, 68, 0.40)',
                      letterSpacing: 0.2,
                    }}>✕ {s.no}</span>
                  </div>
                </div>
              </div>

              {/* Voter chips grouped yes → maybe → no. */}
              {s.voters.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {voterGroups.map(g => {
                    if (g.rows.length === 0) return null;
                    if (g.resp === 'maybe' && !poll.allowMaybe) return null;
                    return (
                      <div key={g.resp} style={{
                        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10,
                        padding: '10px 14px', borderRadius: 12,
                        background: g.tint,
                        border: `1px solid ${g.color}33`,
                      }}>
                        <span style={{
                          fontSize: 19, fontWeight: 700, color: g.color,
                          padding: '6px 16px', borderRadius: 999,
                          background: `${g.color}26`,
                          letterSpacing: 0.4, textTransform: 'uppercase',
                        }}>
                          {g.symbol} {g.label} · {g.rows.length}
                        </span>
                        {g.rows.map((v, idx) => {
                          const name = playerById.get(v.playerId)?.name || '—';
                          const isYes = g.resp === 'yes';
                          return (
                            <span
                              key={`${g.resp}-${v.playerId}`}
                              style={{
                                fontSize: 24,
                                color: isYes ? '#6ee7b7' : TEXT,
                                padding: '7px 18px', borderRadius: 14,
                                background: isYes ? 'rgba(16, 185, 129, 0.12)' : 'rgba(255, 255, 255, 0.05)',
                                border: isYes ? '1px solid rgba(16, 185, 129, 0.40)' : `1px solid ${BORDER}`,
                                display: 'inline-flex', alignItems: 'center', gap: 7,
                                fontWeight: isYes ? 600 : 500,
                              }}>
                              {g.resp === 'waitlist' && (
                            <span style={{
                              color: '#c084fc', fontSize: 18, fontWeight: 700,
                              padding: '2px 10px', borderRadius: 8,
                              background: 'rgba(168, 85, 247, 0.18)',
                              border: '1px solid rgba(168, 85, 247, 0.45)',
                              marginInlineEnd: 6,
                            }}>
                              #{v.waitlistPos ?? idx + 1}
                            </span>
                          )}
                          {name}
                          {v.isPreferred && (
                            <span style={{
                              color: '#fbbf24', fontSize: 17, fontWeight: 700,
                              padding: '2px 10px', borderRadius: 8,
                              background: 'rgba(251, 191, 36, 0.16)',
                              border: '1px solid rgba(251, 191, 36, 0.4)',
                              marginInlineStart: 6,
                            }}>
                              {t('schedule.preference.voterTag')}
                            </span>
                          )}
                              {v.isProxy && <span style={{ color: '#eab308', fontSize: 18 }}>★</span>}
                            </span>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      </>
      )}



      {/* Pending regular players who haven't voted yet */}
      <SharePendingPermanents
        poll={poll}
        players={players}
        tokens={tokens}
        t={t}
      />

      {poll.note && (
        <div style={{
          marginTop: 22, padding: '20px 26px',
          background: 'rgba(59, 130, 246, 0.08)',
          borderInlineStart: `5px solid ${ACCENT_BLUE}`,
          borderRadius: 10, fontSize: 24, color: TEXT, lineHeight: 1.5,
        }}>
          📝 {poll.note}
        </div>
      )}

      {/* Registered-members-only footnote. Sits below the dates / admin
          note so it doesn't compete with the call-to-action above, but
          stays inside the card body (not the brand footer) so it's
          clearly attached to the invitation itself. The URL renders
          with the protocol stripped for readability — the full origin
          stays the underlying value so a recipient typing it works
          either way. The note is dashed-outlined to read as
          "fine print" rather than another action box. */}
      {appUrl && (
        <div style={{
          marginTop: 22, padding: '16px 22px',
          background: 'rgba(148, 163, 184, 0.06)',
          border: `1px dashed ${BORDER}`,
          borderRadius: 12,
          display: 'flex', flexDirection: 'column', gap: 8,
          textAlign: 'center',
        }}>
          <div style={{
            fontSize: 20, color: TEXT_MUTED, lineHeight: 1.45,
          }}>
            🔒 {t('schedule.share.registeredOnlyNote')}
          </div>
          {/* Register label + URL. Label stays in the parent's RTL flow
              so Hebrew reads naturally; the URL itself is force-LTR
              via dir="ltr" so the domain segments don't flip under the
              RTL container. */}
          <div style={{
            display: 'flex', justifyContent: 'center', alignItems: 'center',
            gap: 10, flexWrap: 'wrap',
            fontSize: 23, fontWeight: 700, color: ACCENT_BLUE,
            letterSpacing: 0.3,
          }}>
            <span aria-hidden>👉</span>
            <span>{t('schedule.share.registerLabel')}:</span>
            <span dir="ltr">{appUrl.replace(/^https?:\/\//, '')}</span>
          </div>
        </div>
      )}
    </>
  );
}

// ─── SharePendingPermanents ───────────────────────────
// Renders the list of regular (permanent) players who haven't yet voted on
// this poll into the WhatsApp share card. Shows them as styled chips so recipients
// in WhatsApp can see at a glance who is still expected to answer.
// If all regulars have already cast a vote, renders a clean success badge.
function SharePendingPermanents({
  poll,
  players,
  tokens,
  t,
}: {
  poll: GamePoll;
  players: Player[];
  tokens: ShareTokens;
  t: PollShareCardProps['t'];
}) {
  const { TEXT } = tokens;
  const activeDates = poll.dates.filter(d => !d.disabledAt);
  const targetDateIds = poll.confirmedDateId
    ? [poll.confirmedDateId]
    : (activeDates.length ? activeDates.map(d => d.id) : poll.dates.map(d => d.id));
  const answered = new Set(
    poll.votes.filter(v => targetDateIds.includes(v.dateId)).map(v => v.playerId)
  );
  const permanents = players.filter(p => p.type === 'permanent');
  if (permanents.length === 0) return null;

  const pending = permanents
    .filter(p => !answered.has(p.id))
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));

  if (pending.length === 0) {
    return (
      <div
        data-share-split="true"
        style={{
          marginTop: 20,
          padding: '16px 24px',
          background: 'rgba(16, 185, 129, 0.08)',
          border: '1px solid rgba(16, 185, 129, 0.28)',
          borderRadius: 14,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          fontSize: 22,
          fontWeight: 700,
          color: '#34d399',
        }}
      >
        <span style={{ fontSize: 24 }}>✅</span>
        <span>{t('schedule.share.allPermanentsVoted')}</span>
      </div>
    );
  }

  return (
    <div
      data-share-split="true"
      style={{
        marginTop: 20,
        padding: '20px 26px',
        background: 'rgba(15, 23, 42, 0.55)',
        border: '1px dashed rgba(239, 68, 68, 0.35)',
        borderRadius: 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
      }}
    >
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
      }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          fontSize: 24,
          fontWeight: 700,
          color: TEXT,
        }}>
          <span style={{ fontSize: 24 }}>⏳</span>
          <span>{t('schedule.share.pendingPermanents')}</span>
        </div>
        <span
          style={{
            padding: '6px 16px',
            borderRadius: 999,
            fontSize: 20,
            fontWeight: 700,
            background: 'rgba(239, 68, 68, 0.16)',
            color: '#f87171',
            border: '1px solid rgba(239, 68, 68, 0.40)',
            letterSpacing: 0.2,
          }}
        >
          {pending.length}
        </span>
      </div>

      <div style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 10,
      }}>
        {pending.map(p => (
          <span
            key={p.id}
            style={{
              fontSize: 24,
              color: '#fca5a5',
              padding: '7px 18px',
              borderRadius: 14,
              background: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid rgba(239, 68, 68, 0.45)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              fontWeight: 600,
            }}
          >
            <span style={{ color: '#f87171', fontSize: 18 }}>•</span>
            {p.name}
          </span>
        ))}
      </div>
    </div>
  );
}

function PollShareConfirmationBody({
  poll, confirmedDate, confirmedPlayers, playerById, t, tokens,
}: {
  poll: GamePoll;
  confirmedDate: GamePollDate;
  playerById: Map<string, Player>;
  confirmedPlayers: Player[];
  t: PollShareCardProps['t'];
  tokens: ShareTokens;
}) {
  const { TEXT, TEXT_MUTED, BORDER, ACCENT_GREEN = '#10b981' } = tokens;
  const loc = confirmedDate.location || poll.defaultLocation;
  const waitlistVotes = poll.votes
    .filter(v => v.dateId === confirmedDate.id && v.response === 'waitlist')
    .sort((a, b) => new Date(a.votedAt).getTime() - new Date(b.votedAt).getTime());
  return (
    <>
      {/* Boarding-pass hero — four columns (day · date · time · location)
          separated by hairline dividers. Date numeral is the visual
          anchor; everything else is supporting metadata. */}
      <ShareBoardingHero
        date={confirmedDate}
        location={loc || null}
        accent={ACCENT_GREEN}
        accentTint="rgba(16, 185, 129, 0.12)"
        tokens={{ TEXT, TEXT_MUTED }}
      />

      {/* Admin note — sits right under the hero so it reads as a host
          message attached to the booking, not as an afterthought. Keeps
          the boarding-pass aesthetic with the accent stripe on the
          inline-start edge. */}
      {poll.note && (
        <div style={{
          marginBottom: 22, padding: '18px 24px',
          background: 'rgba(16, 185, 129, 0.08)',
          borderInlineStart: `5px solid ${ACCENT_GREEN}`,
          borderRadius: 10, fontSize: 22, color: TEXT, lineHeight: 1.5,
        }}>
          📝 {poll.note}
        </div>
      )}

      {/* Unified attendees table — replaces the old "names manifest" +
          separate stats table. Lists every confirmed player as a row
          with their current half-year stats (rank/medal, profit, avg,
          games, win%). Players who haven't played yet this period
          appear at the bottom with em-dashes. The visual format mirrors
          the StatisticsScreen share-table so recipients see a familiar
          layout. */}
      <PollSharePeriodLeaderboard
        confirmedPlayers={confirmedPlayers}
        t={t}
        tokens={{ TEXT, TEXT_MUTED, BORDER, ACCENT_GREEN }}
      />
      {waitlistVotes.length > 0 && (
        <div
          data-share-split="true"
          style={{
            marginTop: 20,
            padding: '18px 24px',
            background: 'rgba(168, 85, 247, 0.08)',
            border: '1px dashed rgba(168, 85, 247, 0.45)',
            borderRadius: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 22, fontWeight: 700, color: '#c084fc' }}>
            <span>⏳</span>
            <span>{t('schedule.voters.waitlist')} · {waitlistVotes.length}</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {waitlistVotes.map((v, idx) => {
              const name = playerById.get(v.playerId)?.name || '—';
              return (
                <span
                  key={`conf-wl-${v.playerId}`}
                  style={{
                    fontSize: 22,
                    color: '#d8b4fe',
                    padding: '6px 16px',
                    borderRadius: 12,
                    background: 'rgba(168, 85, 247, 0.14)',
                    border: '1px solid rgba(168, 85, 247, 0.45)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    fontWeight: 600,
                  }}
                >
                  <span style={{ color: '#c084fc', fontWeight: 800 }}>#{idx + 1}</span>
                  {name}
                  {Boolean(v.castByUserId && (!v.userId || v.castByUserId !== v.userId)) && (
                    <span style={{ color: '#eab308', fontSize: 17 }}>★</span>
                  )}
                </span>
              );
            })}
          </div>
        </div>
      )}
      <span style={{ display: 'none' }}
      />
    </>
  );
}

// Unified attendees + period stats table — every confirmed player gets
// a row with their current half-year stats (sourced from the same
// PlayerStats the Statistics tab uses so numbers line up). Players who
// haven't played in the current period are shown at the bottom with
// em-dashes for stats, so the table doubles as the "who's coming"
// roster. Visual format mirrors the StatisticsScreen share-table:
// a centered metadata caption with a hairline divider, then a clean
// borderless table with row separators. Returns null only if there
// are no confirmed players (the rest of the share card already has
// no useful content in that case).
function PollSharePeriodLeaderboard({
  confirmedPlayers, t, tokens,
}: {
  confirmedPlayers: Player[];
  t: PollShareCardProps['t'];
  tokens: { TEXT: string; TEXT_MUTED: string; BORDER: string; ACCENT_GREEN: string };
}) {
  const { TEXT, TEXT_MUTED, BORDER, ACCENT_GREEN } = tokens;

  if (confirmedPlayers.length === 0) return null;

  // Compute the rows lazily — this component only mounts while the
  // share card is being captured off-screen (~1 frame) so a plain
  // const is fine; useMemo would just add ceremony.
  const period = getCurrentHalfYearFilter();
  const allPeriodGames = getAllGames().filter(g => {
    if (g.status !== 'completed') return false;
    const d = new Date(g.date || g.createdAt);
    return d >= period.start && d <= period.end;
  });

  const allPeriodStats = getPlayerStats({ start: period.start, end: period.end })
    .filter(s => s.gamesPlayed > 0)
    .sort((a, b) => b.totalProfit - a.totalProfit);

  // Period-overall rank (1-based) — recipients see how each attendee
  // sits in the broader season, not just within the confirmed group.
  // Ranks may therefore not be contiguous in the table, which is the
  // intended signal.
  const rankByPlayer = new Map<string, number>();
  const statsById = new Map<string, typeof allPeriodStats[number]>();
  allPeriodStats.forEach((s, i) => {
    rankByPlayer.set(s.playerId, i + 1);
    statsById.set(s.playerId, s);
  });

  type Row = {
    playerId: string;
    name: string;
    stats: typeof allPeriodStats[number] | null;
    rank: number | null;
  };
  const withStats: Row[] = [];
  const withoutStats: Row[] = [];
  confirmedPlayers.forEach(p => {
    const s = statsById.get(p.id) ?? null;
    const r = rankByPlayer.get(p.id) ?? null;
    (s ? withStats : withoutStats).push({
      playerId: p.id, name: p.name, stats: s, rank: r,
    });
  });
  // Within "with stats" we honor the period leaderboard order
  // (already DESC by profit). "Without stats" stays in confirmed-list
  // order so the host's intended ordering is preserved at the bottom.
  withStats.sort((a, b) => (b.stats!.totalProfit - a.stats!.totalProfit));
  const rows: Row[] = [...withStats, ...withoutStats];

  const periodLabel = formatHebrewHalf(period.isH1 ? 1 : 2, period.year);

  // Medal emoji for top 3 overall in the period; only awarded when
  // the player actually has positive profit (matches StatisticsScreen
  // getMedal — a #1 with negative profit doesn't get a gold medal).
  const medalFor = (rank: number | null, profit: number) => {
    if (rank == null || profit <= 0) return '';
    if (rank === 1) return ' 🥇';
    if (rank === 2) return ' 🥈';
    if (rank === 3) return ' 🥉';
    return '';
  };

  // Signed thousand-separated profit ("+1,432" / "-180"). Single
  // leading LRM mark wraps the sign+digits run so the sign sits on
  // the correct side of the number in an RTL cell (mirrors
  // formatCurrency).
  const fmtSignedProfit = (n: number) => {
    const rounded = Math.round(n);
    const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '';
    return `\u200E${sign}${Math.abs(rounded).toLocaleString('en-US')}`;
  };

  // Header row format mirrors StatisticsScreen exactly: centered
  // muted caption with the timeframe, total games count, and the
  // attendee tally — all separated by middle-dot bullets, with a
  // hairline divider before the table itself.
  const cellPad = '14px 12px';
  const headerCellStyle: CSSProperties = {
    fontSize: 18, color: TEXT_MUTED, fontWeight: 700,
    letterSpacing: 0.6, textTransform: 'uppercase',
    padding: '10px 12px', whiteSpace: 'nowrap',
  };
  const dashCellColor = 'rgba(148, 163, 184, 0.55)';

  return (
    <div>
      {/* Two-side metadata caption: participants pill anchored to the
          inline-start (visually right in RTL) so it's the first thing
          recipients see; period meta on the inline-end (visually left)
          as supporting context. Hairline divider underneath echoes the
          StatisticsScreen share-table rhythm. */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: 16, flexWrap: 'wrap',
        marginBottom: 14,
        paddingBottom: 12,
        borderBottom: `1px solid ${BORDER}`,
      }}>
        <span style={{
          display: 'inline-flex', alignItems: 'center', gap: 8,
          padding: '9px 20px', borderRadius: 999,
          background: `${ACCENT_GREEN}1f`, color: ACCENT_GREEN,
          border: `1px solid ${ACCENT_GREEN}55`,
          fontSize: 23, fontWeight: 700, letterSpacing: 0.3,
        }}>
          ✓ {confirmedPlayers.length} {t('schedule.share.confirmedPlayers')}
        </span>
        <span style={{
          fontSize: 21, color: TEXT_MUTED, fontWeight: 600,
          letterSpacing: 0.2,
        }}>
          📊 {periodLabel}
          {' • '}{t('stats.gamesCount', { count: allPeriodGames.length })}
        </span>
      </div>
      <table style={{
        width: '100%', borderCollapse: 'collapse',
        fontSize: 22, color: TEXT, lineHeight: 1.25,
        tableLayout: 'fixed',
      }}>
        <thead>
          <tr>
            <th style={{ ...headerCellStyle, width: '11%', textAlign: 'right' }}>
              {t('stats.rankCol')}
            </th>
            <th style={{ ...headerCellStyle, textAlign: 'right' }}>
              {t('stats.playerCol')}
            </th>
            <th style={{ ...headerCellStyle, width: '20%', textAlign: 'right' }}>
              {t('stats.profitCol')}
            </th>
            <th style={{ ...headerCellStyle, width: '15%', textAlign: 'right' }}>
              {t('stats.avgCol')}
            </th>
            <th style={{ ...headerCellStyle, width: '11%', textAlign: 'center' }}>
              {t('stats.gamesCol')}
            </th>
            <th style={{ ...headerCellStyle, width: '13%', textAlign: 'center' }}>
              {t('stats.winRateCol')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const profit = row.stats?.totalProfit ?? 0;
            const avg = row.stats?.avgProfit ?? 0;
            const profitColor = !row.stats ? dashCellColor
              : profit > 0 ? ACCENT_GREEN
              : profit < 0 ? '#f87171' : TEXT_MUTED;
            const avgColor = !row.stats ? dashCellColor
              : avg > 0 ? ACCENT_GREEN
              : avg < 0 ? '#f87171' : TEXT_MUTED;
            const winColor = !row.stats ? dashCellColor
              : row.stats.winPercentage >= 50 ? ACCENT_GREEN : '#f87171';
            return (
              <tr key={row.playerId} style={{
                borderTop: i === 0 ? 'none' : `1px solid ${BORDER}`,
              }}>
                <td style={{
                  padding: cellPad, textAlign: 'right',
                  fontWeight: 700, color: TEXT,
                  whiteSpace: 'nowrap',
                }}>
                  {row.rank != null ? (
                    <>{row.rank}{medalFor(row.rank, profit)}</>
                  ) : (
                    <span style={{ color: dashCellColor }}>—</span>
                  )}
                </td>
                <td style={{
                  padding: cellPad, textAlign: 'right',
                  fontWeight: 600, whiteSpace: 'nowrap',
                  overflow: 'hidden', textOverflow: 'ellipsis',
                  color: TEXT,
                }}>
                  {row.name}
                </td>
                <td style={{
                  padding: cellPad, textAlign: 'right',
                  fontWeight: 700, color: profitColor, whiteSpace: 'nowrap',
                }}>
                  {row.stats ? fmtSignedProfit(profit) : '—'}
                </td>
                <td style={{
                  padding: cellPad, textAlign: 'right',
                  fontWeight: 600, color: avgColor, whiteSpace: 'nowrap',
                }}>
                  {row.stats ? fmtSignedProfit(avg) : '—'}
                </td>
                <td style={{
                  padding: cellPad, textAlign: 'center',
                  fontWeight: 600, whiteSpace: 'nowrap',
                  color: row.stats ? TEXT : dashCellColor,
                }}>
                  {row.stats ? row.stats.gamesPlayed : '—'}
                </td>
                <td style={{
                  padding: cellPad, textAlign: 'center',
                  fontWeight: 700, color: winColor, whiteSpace: 'nowrap',
                }}>
                  {row.stats ? `${Math.round(row.stats.winPercentage)}%` : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Rank explanation — small muted footnote so recipients
          understand that the # column reflects each player's overall
          period standing (not their order within the participants
          list). Italics keep it as a subtle clarifying note. */}
      <div style={{
        marginTop: 14,
        fontSize: 18,
        color: TEXT_MUTED,
        fontStyle: 'italic',
        textAlign: 'center',
        lineHeight: 1.4,
        opacity: 0.85,
      }}>
        ℹ️ {t('schedule.share.periodRankNote')}
      </div>
    </div>
  );
}

function PollShareCancellationBody({
  poll, t, tokens,
}: {
  poll: GamePoll;
  t: PollShareCardProps['t'];
  tokens: ShareTokens;
}) {
  const { TEXT, TEXT_MUTED, BORDER, ACCENT_RED = '#ef4444' } = tokens;
  return (
    <>
      {/* Section title — matches the uppercase rhythm used in the
          confirmation/invitation cards so all three feel like family. */}
      <div style={{
        fontSize: 22, color: TEXT_MUTED, fontWeight: 700,
        letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 16,
      }}>
        📅 {t('schedule.share.proposedDates')}
      </div>
      <div style={{
        padding: '18px 24px', marginBottom: 22,
        background: 'rgba(15, 23, 42, 0.55)',
        border: `1px dashed ${BORDER}`,
        borderRadius: 18,
        display: 'flex', flexDirection: 'column', gap: 16,
      }}>
        {poll.dates.map(d => {
          const loc = d.location || poll.defaultLocation;
          return (
            <div key={d.id} style={{
              display: 'flex', justifyContent: 'space-between',
              alignItems: 'center', gap: 18,
              opacity: 0.65,
              textDecoration: 'line-through',
              textDecorationColor: 'rgba(239, 68, 68, 0.55)',
              textDecorationThickness: 2.5,
            }}>
              <ShareDateLabel date={d} color={TEXT} muted={TEXT_MUTED} />
              {loc && (
                <span style={{ fontSize: 22, color: TEXT_MUTED, whiteSpace: 'nowrap' }}>
                  📍 {loc}
                </span>
              )}
            </div>
          );
        })}
      </div>
      {poll.note && (
        <div style={{
          padding: '18px 24px', marginBottom: 18,
          background: 'rgba(148, 163, 184, 0.08)',
          borderInlineStart: `5px solid ${TEXT_MUTED}`,
          borderRadius: 10, fontSize: 22, color: TEXT, lineHeight: 1.5,
        }}>
          📝 {poll.note}
        </div>
      )}
      {poll.cancellationReason && (
        <div style={{
          padding: '20px 26px',
          background: `linear-gradient(135deg, rgba(239, 68, 68, 0.14), rgba(239, 68, 68, 0.04))`,
          border: `1px solid ${ACCENT_RED}55`,
          borderRadius: 18,
        }}>
          <div style={{
            fontSize: 22, color: ACCENT_RED, fontWeight: 700,
            letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 8,
          }}>
            💬 {t('schedule.share.cancellationReason')}
          </div>
          <div style={{ fontSize: 22, color: TEXT, lineHeight: 1.5 }}>
            {poll.cancellationReason}
          </div>
        </div>
      )}
    </>
  );
}

// ─── Create Poll Modal ───
interface CreatePollModalProps {
  onClose: () => void;
  onError: (text: string) => void;
  onSuccess: (text: string) => void;
  handleRpcError: (e: unknown) => string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

function CreatePollModal(props: CreatePollModalProps) {
  const { onClose, onError, onSuccess, handleRpcError, t } = props;

  const settings = getSettings();
  // Group-level defaults (still editable per-poll). Fall back to legacy
  // hardcoded values if the settings columns aren't populated yet.
  const defaultTime = settings.scheduleDefaultTime || DEFAULT_GAME_TIME;
  const [target, setTarget] = useState(settings.scheduleDefaultTarget ?? 7);
  const [delay, setDelay] = useState(settings.scheduleDefaultDelayHours ?? 48);
  const [maybeHold, setMaybeHold] = useState(settings.scheduleDefaultMaybeHoldHours ?? 48);
  const [allowMaybe, setAllowMaybe] = useState(settings.scheduleDefaultAllowMaybe !== false);
  const [reminderEveningTime, setReminderEveningTime] = useState(settings.scheduleReminderEveningTime || '18:00');
  const [defaultLocation, setDefaultLocation] = useState('');
  const [note, setNote] = useState('');
  const [dates, setDates] = useState<DraftDate[]>([
    { proposedDate: nextGameNightIso(settings.gameNightDays), proposedTime: defaultTime },
  ]);
  const [submitting, setSubmitting] = useState(false);

  // Field-level validation state — populated only after the user clicks
  // "Publish" once, so the modal doesn't shout at them while typing.
  interface FieldErrors {
    dateCount?: boolean;
    pastDateIdx?: Set<number>;
    duplicateDateIdx?: Set<number>;
    target?: boolean;
  }
  const [errors, setErrors] = useState<FieldErrors>({});
  const hasErrors = !!(
    errors.dateCount || errors.target
    || (errors.pastDateIdx && errors.pastDateIdx.size > 0)
    || (errors.duplicateDateIdx && errors.duplicateDateIdx.size > 0)
  );

  const knownLocations = settings.locations || [];

  // Single-tier groups (permanents only) skip the expansion-delay
  // field entirely — no guest player exists to "expand" voting to,
  // so configuring a delay is meaningless. Read once per render via
  // the in-memory cache; flips back on as soon as the admin adds a
  // permanent_guest / guest in the Players tab.
  const hasGuestTier = hasGuestTierPlayers(getAllPlayers());

  const updateDate = (idx: number, patch: Partial<DraftDate>) => {
    setDates(prev => prev.map((d, i) => i === idx ? { ...d, ...patch } : d));
    // Clear date-related errors as the user fixes them
    if (errors.pastDateIdx?.has(idx) || errors.duplicateDateIdx?.has(idx) || errors.dateCount) {
      setErrors(prev => {
        const nextPast = new Set(prev.pastDateIdx); nextPast.delete(idx);
        const nextDup = new Set(prev.duplicateDateIdx); nextDup.delete(idx);
        return {
          ...prev,
          dateCount: false,
          pastDateIdx: nextPast.size ? nextPast : undefined,
          duplicateDateIdx: nextDup.size ? nextDup : undefined,
        };
      });
    }
  };

  // No min/max constraint on number of dates — the organizer chooses what
  // makes sense for their group. Server (migration 026) accepts ≥1 date
  // with no upper bound; this UI matches that. DO NOT reintroduce a 2-5
  // (or any other) limit without explicit user request — see
  // .cursor/rules/schedule-poll-dates.mdc.

  const addDate = () => {
    setDates(prev => {
      // Anchor the new date on the latest already-proposed date in the list,
      // so consecutive "Add date" clicks walk forward through the configured
      // game-night days (e.g. Tue → Thu → next Tue → next Thu).
      const lastIso = [...prev]
        .map(d => d.proposedDate)
        .filter(Boolean)
        .sort()
        .pop() || '';
      const nextIso = nextGameNightAfter(lastIso, settings.gameNightDays);
      return [...prev, { proposedDate: nextIso, proposedTime: defaultTime }];
    });
    if (errors.dateCount) setErrors(prev => ({ ...prev, dateCount: false }));
  };

  const removeDate = (idx: number) => {
    if (dates.length <= 1) return;
    setDates(prev => prev.filter((_, i) => i !== idx));
    setErrors({}); // indices shift, simplest is to reset
  };

  const handleSubmit = async () => {
    // Build a structured error map so we can highlight the offending fields
    // and show a single inline banner — the parent toast was hard to spot.
    const next: FieldErrors = {};
    const filledDates = dates.filter(d => d.proposedDate.trim());
    // Only "no dates at all" is invalid — server requires ≥1.
    if (filledDates.length < 1) {
      next.dateCount = true;
    }
    const today = todayIso();
    const pastSet = new Set<number>();
    dates.forEach((d, i) => {
      if (d.proposedDate && d.proposedDate < today) pastSet.add(i);
    });
    if (pastSet.size) next.pastDateIdx = pastSet;

    // Duplicate detection on the (date+time) tuple — leaving date empty is
    // still allowed (only filled rows count for duplicates).
    const seen = new Map<string, number>(); // key -> first index
    const dupSet = new Set<number>();
    dates.forEach((d, i) => {
      if (!d.proposedDate) return;
      const key = `${d.proposedDate}T${d.proposedTime || ''}`;
      if (seen.has(key)) {
        dupSet.add(seen.get(key)!);
        dupSet.add(i);
      } else {
        seen.set(key, i);
      }
    });
    if (dupSet.size) next.duplicateDateIdx = dupSet;

    if (target < 2) next.target = true;

    setErrors(next);
    if (next.dateCount || next.target || next.pastDateIdx || next.duplicateDateIdx) {
      // Stay in the modal; the inline banner + red borders tell the story.
      return;
    }

    setSubmitting(true);
    try {
      await createPoll({
        dates: filledDates.map(d => ({
          proposedDate: d.proposedDate,
          proposedTime: d.proposedTime || null,
          location: null,
        })),
        targetPlayerCount: target,
        expansionDelayHours: delay,
        maybeHoldHours: maybeHold,
        defaultLocation: defaultLocation || null,
        allowMaybe,
        note: note || null,
        reminderEveningTime: reminderEveningTime || '18:00',
      });
      // Notification dispatch: trg_enqueue_poll_notification fires on the
      // INSERT (status='open') and the worker drains the 'creation' job.
      onSuccess(t('schedule.invitationSent'));
      onClose();
    } catch (e) {
      onError(handleRpcError(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalPortal>
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480, direction: 'rtl' }}>
        <div className="modal-header">
          <h3 className="modal-title">{t('schedule.create')}</h3>
          <button className="modal-close" onClick={onClose} aria-label={t('common.close')}>×</button>
        </div>

        {/* Dates */}
        <div style={{ marginBottom: 12 }}>
          <div style={{
            fontSize: 12, marginBottom: 4,
            color: errors.dateCount ? '#ef4444' : 'var(--text-muted)',
            fontWeight: errors.dateCount ? 600 : 400,
          }}>
            {t('schedule.dateRangeHint')}
          </div>
          {dates.map((d, idx) => {
            const isPast = errors.pastDateIdx?.has(idx);
            const isDup = errors.duplicateDateIdx?.has(idx);
            const dateInvalid = isPast || isDup || (errors.dateCount && !d.proposedDate);
            return (
              <div key={idx} style={{ marginBottom: 6 }}>
                {/* flexWrap so the time picker / remove button drop to a
                    second row on narrow viewports (≤340px) instead of
                    squeezing the native date input below ~100px, where
                    iOS truncates "DD/MM/YYYY" inside the field. */}
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    type="date"
                    lang="he-IL"
                    value={d.proposedDate}
                    min={todayIso()}
                    onChange={(e) => updateDate(idx, { proposedDate: e.target.value })}
                    style={{
                      ...inputBase, flex: '1 1 140px', minWidth: 140,
                      borderColor: dateInvalid ? '#ef4444' : 'var(--border)',
                      boxShadow: dateInvalid ? '0 0 0 2px rgba(239,68,68,0.18)' : undefined,
                    }}
                  />
                  <Time24Picker
                    value={d.proposedTime}
                    onChange={(v) => updateDate(idx, { proposedTime: v })}
                  />
                  {dates.length > 1 && (
                    <button onClick={() => removeDate(idx)} style={ghostBtn}>×</button>
                  )}
                </div>
                {(isPast || isDup) && (
                  <div style={{ fontSize: 11, color: '#ef4444', marginTop: 3, paddingInlineStart: 2 }}>
                    {isPast ? t('schedule.errorPastDate') : t('schedule.errorDuplicateDates')}
                  </div>
                )}
              </div>
            );
          })}
          <button onClick={addDate} style={{ ...lightGreenBtn, marginTop: 4 }}>
            {t('schedule.addDate')}
          </button>
        </div>

        {/* Target / Delay / Maybe */}
        <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 130 }}>
            <div style={{
              fontSize: 12, marginBottom: 4,
              color: errors.target ? '#ef4444' : 'var(--text-muted)',
              fontWeight: errors.target ? 600 : 400,
            }}>{t('schedule.targetCount')}</div>
            <NumericInput
              min={2}
              value={target}
              onChange={(n) => {
                setTarget(n);
                if (errors.target) setErrors(prev => ({ ...prev, target: false }));
              }}
              style={{
                ...inputBase,
                borderColor: errors.target ? '#ef4444' : 'var(--border)',
                boxShadow: errors.target ? '0 0 0 2px rgba(239,68,68,0.18)' : undefined,
              }} />
            {errors.target && (
              <div style={{ fontSize: 11, color: '#ef4444', marginTop: 3 }}>
                {t('schedule.errorMinTarget')}
              </div>
            )}
          </div>
          {hasGuestTier && (
            <div style={{ flex: 1, minWidth: 130 }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{t('schedule.expansionDelay')}</div>
              <NumericInput min={0} value={delay}
                onChange={(n) => setDelay(n)} style={inputBase} />
            </div>
          )}
          {hasGuestTier && (
            <div style={{ flex: 1, minWidth: 130 }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{t('schedule.maybeHold')}</div>
              <NumericInput min={0} value={maybeHold}
                onChange={(n) => setMaybeHold(n)} style={inputBase} />
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, lineHeight: 1.4 }}>
                {t('schedule.maybeHoldHelp')}
              </div>
            </div>
          )}
          <div style={{ flex: 1, minWidth: 130 }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
              ⏰ {t('schedule.reminderEveningTime')}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
              <Time24Picker value={reminderEveningTime} onChange={setReminderEveningTime} />
            </div>
          </div>
        </div>

        <div style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text)' }}>
            <ToggleSwitch
              checked={allowMaybe}
              onChange={setAllowMaybe}
              ariaLabel={t('schedule.allowMaybe')}
            />
            <span>{t('schedule.allowMaybe')}</span>
          </div>
        </div>

        {/* Default location */}
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{t('schedule.defaultLocation')}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {knownLocations.map(loc => (
              <button key={loc} onClick={() => setDefaultLocation(defaultLocation === loc ? '' : loc)}
                style={{
                  padding: '4px 10px', borderRadius: 4,
                  border: defaultLocation === loc ? '2px solid var(--primary)' : '1px solid var(--border)',
                  background: defaultLocation === loc ? 'rgba(16, 185, 129, 0.15)' : 'var(--surface)',
                  color: defaultLocation === loc ? 'var(--primary)' : 'var(--text-muted)',
                  fontSize: 12, cursor: 'pointer',
                }}>{loc}</button>
            ))}
            <input type="text" value={knownLocations.includes(defaultLocation) ? '' : defaultLocation}
              onChange={(e) => setDefaultLocation(e.target.value)}
              placeholder={t('schedule.locationPlaceholder')}
              style={{ ...inputBase, flex: 1, minWidth: 120 }} />
          </div>
        </div>

        {/* Note */}
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{t('schedule.note')}</div>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={t('schedule.notePlaceholder')} style={inputBase} />
        </div>

        {/* Inline validation banner */}
        {hasErrors && (
          <div role="alert" style={{
            marginBottom: 12, padding: '8px 12px', borderRadius: 6,
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            color: '#ef4444', fontSize: 12, fontWeight: 600, lineHeight: 1.5,
          }}>
            ⚠️ {t('schedule.formErrorsHeading')}
          </div>
        )}

        {/* Buttons */}
        <div className="actions" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-secondary btn-sm" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button onClick={handleSubmit} disabled={submitting}
            style={{
              ...lightGreenBtn,
              padding: '8px 16px', fontSize: 13, fontWeight: 600,
              cursor: submitting ? 'wait' : 'pointer',
              opacity: submitting ? 0.6 : 1,
            }}>{submitting ? '...' : t('schedule.createSubmit')}</button>
        </div>
      </div>
    </div>
    </ModalPortal>
  );
}

// ─── Cancel Poll Modal ───
interface CancelPollModalProps {
  pollId: string;
  onClose: () => void;
  onError: (text: string) => void;
  onSuccess: (text: string) => void;
  handleRpcError: (e: unknown) => string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

function CancelPollModal(props: CancelPollModalProps) {
  const { pollId, onClose, onError, onSuccess, handleRpcError, t } = props;
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      await cancelPoll(pollId, reason || undefined);
      // Notification dispatch handled by trg_enqueue_poll_notification
      // (migration 061) on the status='cancelled' transition.
      onSuccess(t('schedule.cancellationSent'));
      onClose();
    } catch (e) {
      onError(handleRpcError(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalPortal>
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480, direction: 'rtl' }}>
        <div className="modal-header">
          <h3 className="modal-title">{t('schedule.cancelPoll')}</h3>
          <button className="modal-close" onClick={onClose} aria-label={t('common.close')}>×</button>
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
          {t('schedule.cancellationReasonLabel')}
        </div>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value.slice(0, 280))}
          placeholder={t('schedule.cancellationReasonPlaceholder')}
          rows={3}
          style={{ ...inputBase, resize: 'vertical', marginBottom: 4 }}
        />
        <div className="actions" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-secondary btn-sm" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-danger btn-sm" onClick={handleSubmit} disabled={submitting}
            style={{ opacity: submitting ? 0.6 : 1, cursor: submitting ? 'wait' : 'pointer' }}>
            {submitting ? '...' : t('schedule.cancelConfirm')}
          </button>
        </div>
      </div>
    </div>
    </ModalPortal>
  );
}

// ─── Edit Poll Modal ───
// Single consolidated editor for the safely-editable poll metadata. Replaces
// two separate prompt() flows (target, expansion delay) and exposes editing
// for the previously-uneditable fields (note, default location, allow_maybe).
// The expansion-delay row is hidden on 'expanded' polls since it no longer
// affects behavior at that point.

interface EditPollModalProps {
  poll: GamePoll;
  onClose: () => void;
  onError: (text: string) => void;
  onSuccess: (text: string) => void;
  handleRpcError: (e: unknown) => string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

function EditPollModal(props: EditPollModalProps) {
  const { poll, onClose, onError, onSuccess, handleRpcError, t } = props;

  const [note, setNote] = useState(poll.note || '');
  const [defaultLocation, setDefaultLocation] = useState(poll.defaultLocation || '');
  const [target, setTarget] = useState(poll.targetPlayerCount);
  const [expansionDelay, setExpansionDelay] = useState(poll.expansionDelayHours);
  const [maybeHold, setMaybeHold] = useState(poll.maybeHoldHours ?? 48);
  const [allowMaybe, setAllowMaybe] = useState(poll.allowMaybe);
  const activeDates = useMemo(
    () => poll.dates.filter(d => !d.disabledAt),
    [poll.dates],
  );
  const defaultStartTime = getSettings().scheduleDefaultTime || DEFAULT_GAME_TIME;
  const initialStartTime = useMemo(() => {
    const firstWithTime = activeDates.find(d => d.proposedTime);
    return firstWithTime?.proposedTime
      ? firstWithTime.proposedTime.slice(0, 5)
      : defaultStartTime;
  }, [activeDates, defaultStartTime]);
  const [startTime, setStartTime] = useState(initialStartTime);
  const playerNameById = useMemo(
    () => new Map(getAllPlayers().map(p => [p.id, p.name])),
    [],
  );
  const initialWaitlistByDate = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const d of poll.dates) {
      if (d.disabledAt) continue;
      const wl = poll.votes
        .filter(v => v.dateId === d.id && v.response === 'waitlist')
        .slice()
        .sort((a, b) => new Date(a.votedAt || a.createdAt || 0).getTime() - new Date(b.votedAt || b.createdAt || 0).getTime())
        .map(v => v.playerId);
      if (wl.length >= 2) {
        map[d.id] = wl;
      }
    }
    return map;
  }, [poll.dates, poll.votes]);
  const [waitlistOrderByDate, setWaitlistOrderByDate] = useState<Record<string, string[]>>(() => initialWaitlistByDate);

  const moveWaitlistPlayer = (dId: string, idx: number, dir: -1 | 1) => {
    setWaitlistOrderByDate(prev => {
      const list = prev[dId];
      if (!list) return prev;
      const targetIdx = idx + dir;
      if (targetIdx < 0 || targetIdx >= list.length) return prev;
      const next = list.slice();
      const [item] = next.splice(idx, 1);
      next.splice(targetIdx, 0, item);
      return { ...prev, [dId]: next };
    });
  };
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Group-level location presets (managed in Settings → Locations) — show
  // them as one-click chips so editing matches the CreatePollModal flow
  // and admins don't have to re-type "בית של דני" every time.
  const knownLocations = getSettings().locations || [];

  // Host-rotation suggestion. Setting the location after a date is picked
  // is in practice "whose turn is it to host", so we rank the known hosts
  // by how long it's been — among the people actually coming, since you
  // can't play at the home of someone who isn't there.
  //
  // Attendance is read off the picked date when there is one, otherwise
  // the current front-runner, so the panel is still useful while the
  // group is mid-vote.
  // The single date the ranking is scoped to, plus how firm that choice is.
  // The panel has to state both: "לא מגיע" against an unnamed date reads as
  // "isn't coming at all", when it only ever means "didn't say yes to this
  // particular night" — someone can be a yes on two of three dates and still
  // show as unavailable for the one currently ahead. And "ahead" is worth
  // distinguishing from "decided", because until a date is pinned the whole
  // panel can re-scope itself on the next vote.
  const hostRanking = useMemo((): {
    dateId: string | null;
    status: 'pinned' | 'leading' | 'tied' | 'noVotes';
  } => {
    if (poll.confirmedDateId) return { dateId: poll.confirmedDateId, status: 'pinned' };
    const tallies = poll.dates
      .map(d => ({
        id: d.id,
        yes: poll.votes.reduce(
          (n, v) => n + (v.dateId === d.id && v.response === 'yes' ? 1 : 0),
          0,
        ),
      }))
      .sort((a, b) => b.yes - a.yes);
    const top = tallies[0];
    if (!top) return { dateId: null, status: 'noVotes' };
    // With nothing to separate the dates, "leading" would be dressing up
    // array order as a result. Same for a tie — say so rather than implying
    // this date won something.
    if (top.yes === 0) return { dateId: top.id, status: 'noVotes' };
    const tied = tallies.filter(x => x.yes === top.yes).length > 1;
    return { dateId: top.id, status: tied ? 'tied' : 'leading' };
  }, [poll.confirmedDateId, poll.dates, poll.votes]);

  const hostRankingDateId = hostRanking.dateId;

  // Bare d/M rather than fmtHebrewDateCompact: the weekday form already
  // carries its own "·" separator, which would nest inside the header's and
  // blur where the label ends. The full dates sit a few pixels below anyway.
  const hostRankingDateLabel = useMemo(() => {
    const d = poll.dates.find(x => x.id === hostRankingDateId);
    if (!d) return null;
    const dt = new Date(d.proposedDate);
    return Number.isNaN(dt.getTime()) ? d.proposedDate : `${dt.getDate()}/${dt.getMonth() + 1}`;
  }, [poll.dates, hostRankingDateId]);

  const hostSuggestions = useMemo(() => {
    const yesIds = new Set(
      poll.votes
        .filter(v => v.dateId === hostRankingDateId && v.response === 'yes')
        .map(v => v.playerId),
    );
    return suggestHosts({
      games: getAllGames(),
      players: getAllPlayers(),
      knownLocations,
      // Nobody has committed yet → rank on history alone rather than
      // filtering everyone out.
      attendingPlayerIds: yesIds.size > 0 ? yesIds : null,
      now: Date.now(),
    });
    // knownLocations is a fresh array each render; its contents are what
    // matter, so key off the joined value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostRankingDateId, poll.votes, knownLocations.join('|')]);

  const topHost = hostSuggestions[0] ?? null;
  // Every other known venue, not just the runners-up — picking a host is a
  // negotiation, and truncating the list hid places that were perfectly
  // valid choices. The buttons already dim and annotate anyone who isn't
  // coming, so a long tail stays readable.
  const altHosts = hostSuggestions.slice(1);

  // "Hasn't hosted in N days" reads badly past a fortnight — switch to
  // weeks so the number stays small and scannable.
  const hostGapLabel = (daysSince: number | null): string => {
    if (daysSince === null) return t('schedule.hostSuggestion.neverHosted');
    if (daysSince < 14) return t('schedule.hostSuggestion.lastHostedDays', { n: daysSince });
    return t('schedule.hostSuggestion.lastHostedWeeks', { n: Math.round(daysSince / 7) });
  };

  // Hide the expansion-delay editor in groups with no guest tier:
  // the field controls when guest/permanent_guest players join the
  // pool, so when no such players exist there's nothing to delay.
  // Showing the editor is keyed off the actual gate (`!expandedAt`),
  // not poll.status — a poll can be `'confirmed'` while still in the
  // permanents-only window (admin pinned a date during open phase),
  // and the admin should still be able to shorten / lengthen the
  // expansion delay until guests are unlocked. Once expanded_at is
  // set, the field is moot (the gate has already lifted) so we
  // hide it.
  const hasGuestTier = hasGuestTierPlayers(getAllPlayers());
  const showExpansionDelay = !poll.expandedAt
    && (poll.status === 'open' || poll.status === 'confirmed')
    && hasGuestTier;
  // The maybe-hold window now gates opening to guests (migration 104) and is
  // measured from creation, so it only matters BEFORE the poll opens to
  // guests. Once expanded_at is set the door is already open and the window
  // is moot — hide it, same as the expansion delay.
  const showMaybeHold = !poll.expandedAt
    && (poll.status === 'open' || poll.status === 'confirmed')
    && hasGuestTier;

  const handleSubmit = async () => {
    if (submitting) return;
    setModalError(null);
    if (!Number.isFinite(target) || target < 2) {
      const err = t('schedule.errorMinTarget');
      setModalError(err);
      onError(err);
      return;
    }
    if (!Number.isFinite(expansionDelay) || expansionDelay < 0) {
      const err = t('schedule.errorGeneric');
      setModalError(err);
      onError(err);
      return;
    }
    if (!Number.isFinite(maybeHold) || maybeHold < 0) {
      const err = t('schedule.errorGeneric');
      setModalError(err);
      onError(err);
      return;
    }
    setSubmitting(true);
    try {
      for (const [dId, orderedIds] of Object.entries(waitlistOrderByDate)) {
        const initialIds = initialWaitlistByDate[dId] || [];
        const changed = orderedIds.length === initialIds.length
          && orderedIds.some((id, i) => id !== initialIds[i]);
        if (changed) {
          await adminReorderPollWaitlist(dId, orderedIds);
        }
      }
      const changedDateTimes: Record<string, string> = {};
      if (startTime !== initialStartTime) {
        for (const d of activeDates) {
          changedDateTimes[d.id] = startTime;
        }
      }
      await updatePollMeta(poll.id, {
        target: Math.floor(target),
        expansionDelay: Math.floor(expansionDelay),
        maybeHoldHours: Math.floor(maybeHold),
        note: note.trim() || null,
        defaultLocation: defaultLocation.trim() || null,
        allowMaybe,
        dateTimes: Object.keys(changedDateTimes).length > 0 ? changedDateTimes : undefined,
      });
      // Notification side-effects (status flip to 'confirmed' on lower
      // target, retroactive target_filled when yes_count already meets
      // the new target) are now handled by the database trigger
      // trg_enqueue_poll_notification (migration 062). The notification
      // worker drains those jobs as they're enqueued, so the client
      // doesn't need to dispatch anything here.
      onSuccess(t('schedule.editPollSaved'));
      onClose();
    } catch (e) {
      const err = handleRpcError(e);
      setModalError(err);
      onError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalPortal>
    <div className="modal-overlay" onClick={() => !submitting && onClose()}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480, direction: 'rtl' }}>
        <div className="modal-header">
          <h3 className="modal-title">{t('schedule.editPollTitle')}</h3>
          <button
            className="modal-close"
            onClick={onClose}
            disabled={submitting}
            aria-label={t('common.close')}
          >×</button>
        </div>
        <p className="text-muted" style={{ fontSize: '0.85rem', marginBottom: '1rem', lineHeight: 1.5 }}>
          {t('schedule.editPollSubtitle')}
        </p>

        {/* Note */}
        <div style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
            {t('schedule.fieldNote')}
          </label>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, 280))}
            placeholder={t('schedule.notePlaceholder')}
            rows={3}
            style={{ ...inputBase, resize: 'vertical' }}
          />
        </div>

        {/* Default location — chips from Settings → Locations + free-form
            input. Selecting a chip toggles it; the input clears so the
            chip remains the visible source of truth. Typing into the
            input deselects all chips automatically (since the value no
            longer matches any preset). */}
        <div style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
            {t('schedule.fieldDefaultLocation')}
          </label>

          {/* Host-rotation suggestion. Only rendered when there's actual
              hosting history to reason from — an empty or single-host
              group gets no panel rather than a confident-looking
              suggestion built on one data point. Tapping a name fills
              the location field; nothing is applied until Save. */}
          {topHost && hostSuggestions.length > 1 && (
            <div
              style={{
                marginBottom: 8, padding: '8px 10px', borderRadius: 8,
                background: 'rgba(59, 130, 246, 0.08)',
                border: '1px solid rgba(59, 130, 246, 0.28)',
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
                💡 {t('schedule.hostSuggestion.title')}
                {hostRankingDateLabel && (
                  <> · {t('schedule.hostSuggestion.forDate', {
                    date: hostRankingDateLabel,
                    status: t(`schedule.hostSuggestion.dateStatus.${hostRanking.status}`),
                  })}</>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setDefaultLocation(topHost.location)}
                  disabled={submitting}
                  style={{
                    padding: '4px 12px', borderRadius: 6,
                    border: defaultLocation === topHost.location
                      ? '2px solid #3b82f6' : '1px solid rgba(59, 130, 246, 0.45)',
                    background: defaultLocation === topHost.location
                      ? 'rgba(59, 130, 246, 0.22)' : 'rgba(59, 130, 246, 0.12)',
                    color: '#93c5fd', fontSize: 13, fontWeight: 700,
                    cursor: submitting ? 'wait' : 'pointer',
                    opacity: submitting ? 0.6 : 1,
                  }}
                >{topHost.location}</button>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {hostGapLabel(topHost.daysSince)}
                  {topHost.gamesHosted > 0 && (
                    <> · {t('schedule.hostSuggestion.hostedCount', { n: topHost.gamesHosted })}</>
                  )}
                </span>
              </div>
              {altHosts.length > 0 && (
                <div style={{
                  display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
                  marginTop: 6, paddingTop: 6,
                  borderTop: '1px solid rgba(255,255,255,0.06)',
                }}>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', opacity: 0.85 }}>
                    {t('schedule.hostSuggestion.alternatives')}:
                  </span>
                  {altHosts.map(h => (
                    <button
                      key={h.location}
                      type="button"
                      onClick={() => setDefaultLocation(h.location)}
                      disabled={submitting}
                      title={h.attending || !hostRankingDateLabel
                        ? undefined
                        : t('schedule.hostSuggestion.notAttending', { date: hostRankingDateLabel })}
                      style={{
                        padding: '3px 8px', borderRadius: 5,
                        border: defaultLocation === h.location
                          ? '2px solid var(--primary)' : '1px solid var(--border)',
                        background: defaultLocation === h.location
                          ? 'rgba(16, 185, 129, 0.15)' : 'var(--surface)',
                        color: 'var(--text-muted)', fontSize: 11,
                        cursor: submitting ? 'wait' : 'pointer',
                        opacity: submitting ? 0.6 : (h.attending ? 1 : 0.65),
                      }}
                    >
                      {h.location} · {hostGapLabel(h.daysSince)}
                      {!h.attending && <> · {t('schedule.hostSuggestion.notAttendingShort')}</>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {knownLocations.map(loc => (
              <button
                key={loc}
                type="button"
                onClick={() => setDefaultLocation(defaultLocation === loc ? '' : loc)}
                disabled={submitting}
                style={{
                  padding: '4px 10px', borderRadius: 4,
                  border: defaultLocation === loc ? '2px solid var(--primary)' : '1px solid var(--border)',
                  background: defaultLocation === loc ? 'rgba(16, 185, 129, 0.15)' : 'var(--surface)',
                  color: defaultLocation === loc ? 'var(--primary)' : 'var(--text-muted)',
                  fontSize: 12,
                  cursor: submitting ? 'wait' : 'pointer',
                  opacity: submitting ? 0.6 : 1,
                }}
              >{loc}</button>
            ))}
            <input
              type="text"
              value={knownLocations.includes(defaultLocation) ? '' : defaultLocation}
              onChange={(e) => setDefaultLocation(e.target.value.slice(0, 120))}
              placeholder={t('schedule.fieldDefaultLocationPlaceholder')}
              disabled={submitting}
              style={{ ...inputBase, flex: 1, minWidth: 120 }}
            />
          </div>
        </div>

        {/* Start time + Target + expansion delay + maybe-hold row.
            Bottom-aligned (flex-end) so multi-line Hebrew labels on narrow
            mobile screens keep all input boxes aligned; flex-wrap lets
            fields flow cleanly onto a second row on small viewports. */}
        <div style={{ display: 'flex', gap: 10, marginBottom: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          {activeDates.length > 0 && (
            <div style={{ flex: '0 0 auto' }}>
              <label style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
                {t('schedule.fieldStartTime')}
              </label>
              <Time24Picker value={startTime} onChange={setStartTime} />
            </div>
          )}
          <div style={{ flex: '1 1 84px', minWidth: 80 }}>
            <label style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
              {t('schedule.fieldTarget')}
            </label>
            <NumericInput
              min={2}
              max={20}
              value={target}
              onChange={(n) => setTarget(n)}
              style={inputBase}
            />
          </div>
          {showExpansionDelay && (
            <div style={{ flex: '1 1 90px', minWidth: 80 }}>
              <label style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
                {t('schedule.fieldExpansionDelay')}
              </label>
              <NumericInput
                min={0}
                max={168}
                value={expansionDelay}
                onChange={(n) => setExpansionDelay(n)}
                style={inputBase}
              />
            </div>
          )}
          {showMaybeHold && (
            <div style={{ flex: '1 1 90px', minWidth: 80 }}>
              <label
                title={t('schedule.maybeHoldHelp')}
                style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}
              >
                {t('schedule.maybeHold')}
              </label>
              <NumericInput
                min={0}
                max={240}
                value={maybeHold}
                onChange={(n) => setMaybeHold(n)}
                style={inputBase}
              />
            </div>
          )}
        </div>

        {Object.keys(waitlistOrderByDate).length > 0 && (
          <div style={{
            marginBottom: 14,
            padding: '10px 12px',
            borderRadius: 8,
            background: 'rgba(168, 85, 247, 0.08)',
            border: '1px solid rgba(168, 85, 247, 0.32)',
          }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#c084fc', marginBottom: 2 }}>
              {t('schedule.waitlist.reorderTitle')}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>
              {t('schedule.waitlist.reorderHint')}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {poll.dates
                .filter(d => waitlistOrderByDate[d.id]?.length >= 2)
                .map(d => {
                  const orderedIds = waitlistOrderByDate[d.id] || [];
                  return (
                    <div key={d.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {poll.dates.filter(x => !x.disabledAt).length > 1 && (
                        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text)', marginBottom: 2 }}>
                          📅 {fmtHebrewDate(d)}
                        </div>
                      )}
                      {orderedIds.map((pid, idx) => (
                        <div
                          key={pid}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '5px 8px',
                            borderRadius: 6,
                            background: 'rgba(15, 23, 42, 0.45)',
                            border: '1px solid rgba(168, 85, 247, 0.24)',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <span style={{
                              fontSize: 11,
                              fontWeight: 800,
                              padding: '1px 7px',
                              borderRadius: 999,
                              background: 'rgba(168, 85, 247, 0.22)',
                              color: '#c084fc',
                              border: '1px solid rgba(168, 85, 247, 0.45)',
                              flexShrink: 0,
                            }}>
                              #{idx + 1}
                            </span>
                            <span style={{
                              fontSize: 13,
                              fontWeight: 600,
                              color: 'var(--text)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}>
                              {playerNameById.get(pid) || pid}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                            <button
                              type="button"
                              onClick={() => moveWaitlistPlayer(d.id, idx, -1)}
                              disabled={submitting || idx === 0}
                              title={t('schedule.waitlist.moveUp')}
                              aria-label={t('schedule.waitlist.moveUp')}
                              style={{
                                width: 26,
                                height: 24,
                                borderRadius: 5,
                                border: '1px solid rgba(168, 85, 247, 0.38)',
                                background: idx === 0 ? 'transparent' : 'rgba(168, 85, 247, 0.16)',
                                color: '#c084fc',
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: submitting || idx === 0 ? 'not-allowed' : 'pointer',
                                opacity: submitting || idx === 0 ? 0.35 : 1,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >▲</button>
                            <button
                              type="button"
                              onClick={() => moveWaitlistPlayer(d.id, idx, 1)}
                              disabled={submitting || idx === orderedIds.length - 1}
                              title={t('schedule.waitlist.moveDown')}
                              aria-label={t('schedule.waitlist.moveDown')}
                              style={{
                                width: 26,
                                height: 24,
                                borderRadius: 5,
                                border: '1px solid rgba(168, 85, 247, 0.38)',
                                background: idx === orderedIds.length - 1 ? 'transparent' : 'rgba(168, 85, 247, 0.16)',
                                color: '#c084fc',
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: submitting || idx === orderedIds.length - 1 ? 'not-allowed' : 'pointer',
                                opacity: submitting || idx === orderedIds.length - 1 ? 0.35 : 1,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >▼</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {/* Allow "I'll update" toggle */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          gap: 12, marginBottom: 16,
        }}>
          <span style={{ fontSize: 13, color: 'var(--text)' }}>
            {t('schedule.fieldAllowMaybe')}
          </span>
          <ToggleSwitch
            checked={allowMaybe}
            onChange={setAllowMaybe}
            ariaLabel={t('schedule.fieldAllowMaybe')}
            disabled={submitting}
          />
        </div>

        {modalError && (
          <div style={{
            marginBottom: 14,
            padding: '8px 12px',
            borderRadius: 6,
            background: 'rgba(239, 68, 68, 0.15)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            color: '#ef4444',
            fontSize: 13,
            lineHeight: 1.4,
          }}>
            {modalError}
          </div>
        )}

        <div className="actions" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-secondary btn-sm" onClick={onClose} disabled={submitting}>
            {t('common.cancel')}
          </button>
          <button
            className="btn btn-primary btn-sm"
            onClick={handleSubmit}
            disabled={submitting}
            style={{ opacity: submitting ? 0.6 : 1, cursor: submitting ? 'wait' : 'pointer' }}
          >
            {submitting ? '...' : t('schedule.editPollSave')}
          </button>
        </div>
      </div>
    </div>
    </ModalPortal>
  );
}

// ─── Admin Proxy-Vote Modal ───
// Lets admins / owners / super-admins cast or edit a vote on behalf of any
// player in the group's roster (typically used for unregistered players).

interface ProxyVoteModalProps {
  poll: GamePoll;
  dateId: string;
  players: Player[];
  onClose: () => void;
  onSuccess: (text: string) => void;
  onError: (text: string) => void;
  handleRpcError: (e: unknown) => string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export function ProxyVoteModal(props: ProxyVoteModalProps) {
  const { poll, dateId, players, onClose, onSuccess, onError, handleRpcError, t } = props;
  // Admin's player name — used to attribute the change in the notification
  // body and to skip pinging the actor about their own action.
  const { playerName: actorName } = usePermissions();
  const date = poll.dates.find(d => d.id === dateId);
  const [search, setSearch] = useState('');
  // Multi-select: clicking a player toggles their inclusion. Same response
  // and comment are applied to every selected player on submit. Lets admins
  // sweep "everyone confirmed in WhatsApp" in one shot instead of one click
  // per player.
  const [selectedPlayerIds, setSelectedPlayerIds] = useState<Set<string>>(() => new Set());
  const [response, setResponse] = useState<RsvpResponse>(() =>
    poll.votes.filter(v => v.dateId === dateId && v.response === 'yes').length >= poll.targetPlayerCount
      ? 'waitlist'
      : 'yes'
  );
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Inline-modal flag for the "Delete this vote?" confirmation. Replaces
  // the old native confirm() so the UX matches the rest of the app.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [isPreferredDate, setIsPreferredDate] = useState(false);

  const orderedWaitlistFromPoll = useMemo(
    () =>
      poll.votes
        .filter(v => v.dateId === dateId && v.response === 'waitlist')
        .slice()
        .sort((a, b) => new Date(a.votedAt || a.createdAt || 0).getTime() - new Date(b.votedAt || b.createdAt || 0).getTime())
        .map(v => v.playerId),
    [poll.votes, dateId],
  );
  const [proxyWaitlistOrder, setProxyWaitlistOrder] = useState<string[]>(() => orderedWaitlistFromPoll);
  const [reorderingWaitlist, setReorderingWaitlist] = useState(false);

  useEffect(() => {
    setProxyWaitlistOrder(orderedWaitlistFromPoll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderedWaitlistFromPoll.join(',')]);

  const handleMoveProxyWaitlist = async (idx: number, dir: -1 | 1) => {
    if (reorderingWaitlist || submitting) return;
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= proxyWaitlistOrder.length) return;
    const next = proxyWaitlistOrder.slice();
    const [item] = next.splice(idx, 1);
    next.splice(targetIdx, 0, item);
    setProxyWaitlistOrder(next);
    setReorderingWaitlist(true);
    try {
      await adminReorderPollWaitlist(dateId, next);
    } catch (e) {
      setProxyWaitlistOrder(orderedWaitlistFromPoll);
      onError(handleRpcError(e));
    } finally {
      setReorderingWaitlist(false);
    }
  };

  // Group filtered players by type. Order: permanent → permanent_guest → guest,
  // matching the convention used in SettingsScreen and other admin lists.
  // Within each group, players are sorted alphabetically (Hebrew collation).
  const groupedPlayers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? players.filter(p => p.name.toLowerCase().includes(q))
      : players;
    const order: Player['type'][] = ['permanent', 'permanent_guest', 'guest'];
    const labels: Record<Player['type'], string> = {
      permanent: t('schedule.proxy.typePermanent'),
      permanent_guest: t('schedule.proxy.typeGuest'),
      guest: t('schedule.proxy.typeOccasional'),
    };
    return order
      .map(type => ({
        type,
        label: labels[type],
        items: list
          .filter(p => p.type === type)
          .sort((a, b) => a.name.localeCompare(b.name, 'he')),
      }))
      .filter(g => g.items.length > 0);
  }, [players, search, t]);

  const totalShown = groupedPlayers.reduce((n, g) => n + g.items.length, 0);
  const selectedCount = selectedPlayerIds.size;
  const onlySelectedId = selectedCount === 1
    ? selectedPlayerIds.values().next().value as string
    : null;

  // ─── Slot-cap logic ─────────────────────────────────────
  // Target headcount is a 'yes' quota: only 'yes' votes consume slots.
  // 'no' / 'maybe' have no cap. The cap is computed against the CURRENT
  // server state (existing yes votes for this date) plus how many
  // currently-selected players would become NEW yes votes after submit
  // (selected players who don't already have a 'yes' on this date).
  // A selected player who already has 'yes' is a no-op — selecting them
  // again doesn't increase the count, so they don't count against the cap.
  const currentYesCount = useMemo(
    () => poll.votes.filter(v => v.dateId === dateId && v.response === 'yes').length,
    [poll.votes, dateId],
  );
  // Cap is enforced in every active state — including 'confirmed'.
  // Target is the seat cap, not just the auto-confirm trigger: a poll
  // with target=8 and yes=7 has exactly one open seat, and the admin
  // can fill that 8th seat via proxy but should not be able to push
  // the roster past target. If the admin needs more capacity (e.g.
  // a late-arriving guest beyond plan), they raise the target via
  // the Edit button (migration 034 allows editing confirmed polls)
  // and then proxy-vote. 'cancelled' / 'expired' don't expose the
  // proxy button at all, so the gate doesn't need to handle them.
  const enforceCap = poll.status === 'open'
    || poll.status === 'expanded'
    || poll.status === 'confirmed';
  const slotsRemaining = Math.max(0, poll.targetPlayerCount - currentYesCount);
  const selectedNewYesCount = useMemo(() => {
    let n = 0;
    for (const id of selectedPlayerIds) {
      const existing = poll.votes.find(v => v.dateId === dateId && v.playerId === id);
      if (existing?.response !== 'yes') n++;
    }
    return n;
  }, [selectedPlayerIds, poll.votes, dateId]);
  // Spots left to add — only meaningful when bulk-casting 'yes' AND
  // the poll is still in its active phase.
  const isYesResponse = response === 'yes';
  const projectedYesCount = currentYesCount + selectedNewYesCount;
  const targetWillExpand = enforceCap && isYesResponse && projectedYesCount > poll.targetPlayerCount;
  const newTarget = targetWillExpand ? projectedYesCount : poll.targetPlayerCount;

  // When exactly ONE player is selected and they already have a vote, the
  // form prefills with that vote so the admin can quickly edit it. With
  // multi-select active, prefill is skipped — there's no single "current"
  // vote to show, and the admin's intent is to bulk-set a new value.
  const singleExistingVote = useMemo(() => {
    if (!onlySelectedId) return null;
    return poll.votes.find(v => v.dateId === dateId && v.playerId === onlySelectedId) ?? null;
  }, [onlySelectedId, poll.votes, dateId]);

  // Selected players who currently have a vote on this date — drives the
  // "Delete N votes" CTA in the footer when multi-select is active.
  // (Players selected without an existing vote are silently skipped from
  // the delete list — there's nothing to delete for them — but they don't
  // block the delete: the admin can pick "5 selected, 3 with votes" and
  // the button cleanly removes only the 3.)
  const selectedExistingVotes = useMemo(() => {
    return poll.votes.filter(v =>
      v.dateId === dateId && selectedPlayerIds.has(v.playerId),
    );
  }, [selectedPlayerIds, poll.votes, dateId]);

  // Track which player's existing vote (if any) currently drives the form
  // prefill. We use a ref so transitions like "select A (had 'yes' + comment)
  // → switch to B (no existing vote)" can clear the carry-over without
  // wiping mid-typing edits during pure multi-select expansion.
  const canSetPreferredInProxy = useMemo(() => {
    if (!onlySelectedId || poll.confirmedDateId) return false;
    if (response !== 'yes' && response !== 'waitlist') return false;
    const enabledDateIds = new Set(poll.dates.filter(d => !d.disabledAt).map(d => d.id));
    if (enabledDateIds.size < 2 || !enabledDateIds.has(dateId)) return false;
    return poll.votes.some(
      v => v.playerId === onlySelectedId
        && v.dateId !== dateId
        && enabledDateIds.has(v.dateId)
        && (v.response === 'yes' || v.response === 'waitlist'),
    );
  }, [onlySelectedId, poll.confirmedDateId, poll.dates, poll.votes, dateId, response]);
  const lastPrefillFromPlayerIdRef = useRef<string | null>(null);

  useEffect(() => {
    // Case 1: single-select with an existing vote → prefill from it.
    if (singleExistingVote) {
      setResponse(singleExistingVote.response);
      setComment(singleExistingVote.comment || '');
      setComment(singleExistingVote.comment || '');
      setIsPreferredDate(!!singleExistingVote.isPreferred);
      lastPrefillFromPlayerIdRef.current = singleExistingVote.playerId;
      return;
    }
    // Case 2: single-select with NO existing vote, but the form was
    // previously prefilled from a different player's existing vote. Reset
    // so the admin doesn't accidentally inherit A's "yes" + comment when
    // they switched to B who never voted.
    if (onlySelectedId && lastPrefillFromPlayerIdRef.current
        && lastPrefillFromPlayerIdRef.current !== onlySelectedId) {
      setResponse('yes');
      setComment('');
      setResponse(slotsRemaining === 0 ? 'waitlist' : 'yes');
      setComment('');
      setIsPreferredDate(false);
      lastPrefillFromPlayerIdRef.current = null;
      return;
    }
    // Case 3: nothing selected → forget the carry-over so the next
    // selection makes its own decision via the rules above.
    if (selectedCount === 0) {
      setResponse(slotsRemaining === 0 ? 'waitlist' : 'yes');
      setComment('');
      setIsPreferredDate(false);
      lastPrefillFromPlayerIdRef.current = null;
    }
    // Case 4: multi-select active (≥2). Preserve whatever the admin typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [singleExistingVote?.id, onlySelectedId, selectedCount]);

  const togglePlayer = (id: string) => {
    setSelectedPlayerIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        return next;
      }
      next.add(id);
      return next;
    });
  };

  const clearSelection = () => setSelectedPlayerIds(new Set());

  const handleSubmit = async () => {
    if (selectedCount === 0) return;
    setSubmitting(true);
    // Snapshot per-player previous (response, comment) BEFORE the bulk cast.
    // We need this so vote_change notifications fire only for rows whose
    // response actually changed — not for re-confirms (admin re-bulks
    // "yes" for 8 players who already had yes). The server bumps voted_at
    // on every cast; the response/comment delta is the only reliable
    // "real change" signal.
    const ids = Array.from(selectedPlayerIds);
    const previousByPlayer = new Map<string, { response: RsvpResponse; comment: string | null } | null>();
    for (const id of ids) {
      const prev = poll.votes.find(v => v.dateId === dateId && v.playerId === id);
      previousByPlayer.set(id, prev ? { response: prev.response, comment: prev.comment ?? null } : null);
    }
    try {
      // Sequential by design: keeps RLS / auto-close trigger ordering
      // predictable, and any single failure surfaces with full context.
      // For typical N=1..15 selections this is well under a second total.
      for (const id of ids) {
        await adminCastVote(dateId, id, response, comment || undefined);
        if (onlySelectedId && canSetPreferredInProxy) {
          const wasPreferred = !!singleExistingVote?.isPreferred;
          if (isPreferredDate !== wasPreferred) {
            await adminSetPollPreferredDate(poll.id, onlySelectedId, isPreferredDate ? dateId : null);
          }
        }
      }
      // Fire vote-event notifications for:
      //   - Fresh proxy votes (no `prev` in the snapshot) — INSERTs, sent
      //     with `isNewVote: true` so the push title reads "🗳️ הצבעה חדשה".
      //   - Updates whose response or comment actually changed.
      // Skipped: re-confirms with identical response/comment (silent no-op).
      const refreshed = getAllPolls().find(p => p.id === poll.id);
      const newComment = comment || null;
      if (refreshed) {
        for (const id of ids) {
          const prev = previousByPlayer.get(id);
          const isNewVote = !prev;
          if (!isNewVote && prev!.response === response && prev!.comment === newComment) continue;
          const refreshedVote = refreshed.votes.find(
            v => v.dateId === dateId && v.playerId === id,
          );
          const player = players.find(p => p.id === id);
          if (refreshedVote && player) {
            sendVoteChangeNotifications(refreshed, refreshedVote, player.name, actorName, { isNewVote })
              .catch(err => console.warn('sendVoteChangeNotifications failed:', err));
          }
        }
      }
      // Confirmation and target_filled side-effects are handled by
      // database triggers (migrations 061/062): the auto-close trigger
      // flips status to 'confirmed' (enqueues 'confirmed' job), and the
      // game_poll_votes trigger enqueues 'target_filled' when a yes
      // vote tips the seat count. The notification worker picks both up.
      onSuccess(
        selectedCount > 1
          ? t('schedule.proxy.savedBulk', { count: selectedCount })
          : (singleExistingVote ? t('schedule.proxy.savedUpdated') : t('schedule.proxy.savedAdded'))
      );
      onClose();
    } catch (e) {
      onError(handleRpcError(e));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = () => {
    if (selectedExistingVotes.length === 0) return;
    setConfirmingDelete(true);
  };

  const performDelete = async () => {
    if (selectedExistingVotes.length === 0) return;
    setSubmitting(true);
    try {
      // `adminDeleteVote` is a per-row RPC — there's no bulk variant —
      // so we serialize the deletions to keep error reporting clear.
      // Failures stop on first error so partial deletes are obvious.
      let deleted = 0;
      for (const v of selectedExistingVotes) {
        await adminDeleteVote(dateId, v.playerId);
        deleted++;
      }
      onSuccess(
        deleted > 1
          ? t('schedule.proxy.deletedBulk', { count: deleted })
          : t('schedule.proxy.deleted')
      );
      onClose();
    } catch (e) {
      onError(handleRpcError(e));
      setSubmitting(false);
      setConfirmingDelete(false);
    }
  };

  const responseLabels: Record<RsvpResponse, { label: string; color: string }> = {
    yes:      { label: t('schedule.rsvpYes'),                color: '#10b981' },
    waitlist: { label: `⏳ ${t('schedule.rsvpWaitlist')}`,    color: '#a855f7' },
    maybe: { label: t('schedule.rsvpMaybe'), color: '#eab308' },
    no:    { label: t('schedule.rsvpNo'),    color: '#ef4444' },
  };

  return (
    <ModalPortal>
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: 480,
          direction: 'rtl',
          // Pin the footer: convert the modal into a column flex with a
          // scrolling middle section. The .modal CSS sets max-height: 90vh
          // and overflow-y: auto — we override overflow here so the footer
          // stays put while only the body scrolls.
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Static header */}
        <div className="modal-header" style={{ flexShrink: 0 }}>
          <h3 className="modal-title">{t('schedule.proxy.modalTitle')}</h3>
          <button className="modal-close" onClick={onClose} aria-label={t('common.close')}>×</button>
        </div>

        {/* Scrollable body — grows to fill available space; everything that
            could overflow lives in here. */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8, lineHeight: 1.5 }}>
            {t('schedule.proxy.modalHelper')}
          </div>
          {date && (
            <div style={{ fontSize: 13, color: 'var(--text)', marginBottom: 10, fontWeight: 600 }}>
              📅 {fmtHebrewDate(date)}
            </div>
          )}

          {proxyWaitlistOrder.length >= 2 && (
            <div style={{
              marginBottom: 12,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(168, 85, 247, 0.08)',
              border: '1px solid rgba(168, 85, 247, 0.32)',
            }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#c084fc', marginBottom: 2 }}>
                {t('schedule.waitlist.reorderTitle')}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
                {t('schedule.waitlist.reorderHint')}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {proxyWaitlistOrder.map((pid, idx) => {
                  const pName = players.find(x => x.id === pid)?.name || pid;
                  return (
                    <div
                      key={pid}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '4px 8px',
                        borderRadius: 6,
                        background: 'rgba(15, 23, 42, 0.45)',
                        border: '1px solid rgba(168, 85, 247, 0.24)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <span style={{
                          fontSize: 11,
                          fontWeight: 800,
                          padding: '1px 7px',
                          borderRadius: 999,
                          background: 'rgba(168, 85, 247, 0.22)',
                          color: '#c084fc',
                          border: '1px solid rgba(168, 85, 247, 0.45)',
                          flexShrink: 0,
                        }}>
                          #{idx + 1}
                        </span>
                        <span style={{
                          fontSize: 12.5,
                          fontWeight: 600,
                          color: 'var(--text)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}>
                          {pName}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          onClick={() => handleMoveProxyWaitlist(idx, -1)}
                          disabled={reorderingWaitlist || submitting || idx === 0}
                          title={t('schedule.waitlist.moveUp')}
                          aria-label={t('schedule.waitlist.moveUp')}
                          style={{
                            width: 24,
                            height: 22,
                            borderRadius: 5,
                            border: '1px solid rgba(168, 85, 247, 0.38)',
                            background: idx === 0 ? 'transparent' : 'rgba(168, 85, 247, 0.16)',
                            color: '#c084fc',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: reorderingWaitlist || submitting || idx === 0 ? 'not-allowed' : 'pointer',
                            opacity: reorderingWaitlist || submitting || idx === 0 ? 0.35 : 1,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >▲</button>
                        <button
                          type="button"
                          onClick={() => handleMoveProxyWaitlist(idx, 1)}
                          disabled={reorderingWaitlist || submitting || idx === proxyWaitlistOrder.length - 1}
                          title={t('schedule.waitlist.moveDown')}
                          aria-label={t('schedule.waitlist.moveDown')}
                          style={{
                            width: 24,
                            height: 22,
                            borderRadius: 5,
                            border: '1px solid rgba(168, 85, 247, 0.38)',
                            background: idx === proxyWaitlistOrder.length - 1 ? 'transparent' : 'rgba(168, 85, 247, 0.16)',
                            color: '#c084fc',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: reorderingWaitlist || submitting || idx === proxyWaitlistOrder.length - 1 ? 'not-allowed' : 'pointer',
                            opacity: reorderingWaitlist || submitting || idx === proxyWaitlistOrder.length - 1 ? 0.35 : 1,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >▼</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Player picker */}
          <div style={{ marginBottom: 10 }}>
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              gap: 8, marginBottom: 4, flexWrap: 'wrap',
            }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {t('schedule.proxy.selectPlayer')}
              </div>
              {selectedCount > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{
                    fontSize: 11, fontWeight: 700,
                    padding: '2px 8px', borderRadius: 10,
                    background: 'rgba(16, 185, 129, 0.15)', color: '#34d399',
                    border: '1px solid rgba(16, 185, 129, 0.4)',
                  }}>
                    {t('schedule.proxy.selectedCount', { count: selectedCount })}
                  </span>
                  <button
                    onClick={clearSelection}
                    style={{
                      padding: '2px 8px', borderRadius: 10, fontSize: 11,
                      border: '1px solid var(--border)', background: 'transparent',
                      color: 'var(--text-muted)', cursor: 'pointer',
                    }}>
                    {t('schedule.proxy.clearSelection')}
                  </button>
                </div>
              )}
            </div>
            {/* Slot hint — only relevant for the 'yes' response since
                target headcount caps yes-votes only. Switches color on
                full so the admin sees the constraint at a glance.
                Shown in every active phase including 'confirmed' —
                target is the seat cap, so admins can fill the
                remaining spots up to target but not beyond. To exceed
                target, raise it via the poll's Edit button first. */}
            {enforceCap && isYesResponse && (
              <div style={{
                fontSize: 11, fontWeight: 600,
                marginBottom: 6,
                color: targetWillExpand ? '#38bdf8' : (slotsRemaining === 0 ? '#eab308' : 'var(--text-muted)'),
              }}>
                {targetWillExpand
                  ? t('schedule.proxy.autoTargetExpand', { from: poll.targetPlayerCount, to: newTarget })
                  : (slotsRemaining === 0
                    ? t('schedule.proxy.slotsFullAutoExpand')
                    : t('schedule.proxy.slotsRemaining', { count: slotsRemaining - selectedNewYesCount }))}
              </div>
            )}
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('schedule.proxy.searchPlaceholder')}
              style={{ ...inputBase, marginBottom: 6 }}
            />
            <div style={{
              maxHeight: 220, overflowY: 'auto', border: '1px solid var(--border)',
              borderRadius: 6, background: 'var(--surface)',
            }}>
              {totalShown === 0 && (
                <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)', textAlign: 'center' }}>
                  {t('schedule.proxy.noPlayers')}
                </div>
              )}
              {groupedPlayers.map(group => (
                <div key={group.type}>
                  <div style={{
                    position: 'sticky', top: 0, zIndex: 1,
                    padding: '6px 10px', fontSize: 11, fontWeight: 700,
                    color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5,
                    background: 'var(--surface-elevated, var(--surface))',
                    borderBottom: '1px solid var(--border)',
                  }}>
                    {group.label} <span style={{ fontWeight: 400, opacity: 0.7 }}>({group.items.length})</span>
                  </div>
                  {group.items.map(p => {
                    const has = poll.votes.find(v => v.dateId === dateId && v.playerId === p.id);
                    const selected = selectedPlayerIds.has(p.id);
                    // When response='yes' and the cap is reached, additional
                    // players that don't already have a 'yes' vote can't be
                    // added — visually disable them. Selected rows and rows
                    // for players already at 'yes' (toggling them is a
                    // no-op for the cap) remain interactive.
                    return (
                      <button
                        key={p.id}
                        onClick={() => togglePlayer(p.id)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                          width: '100%', padding: '8px 10px', gap: 8,
                          border: 'none', borderBottom: '1px solid var(--border)',
                          background: selected ? 'rgba(16, 185, 129, 0.15)' : 'transparent',
                          color: selected ? '#34d399' : 'var(--text)',
                          fontSize: 13,
                          cursor: 'pointer',
                          opacity: 1,
                          textAlign: 'right',
                          // minWidth: 0 lets the name text shrink/ellipsis
                          // instead of pushing the response label off-screen
                          // on narrow viewports.
                          minWidth: 0,
                        }}>
                        <span style={{
                          display: 'inline-flex', alignItems: 'center', gap: 8,
                          flex: 1, minWidth: 0,
                          // Long Hebrew names (e.g. "פלוני אלמוני המבוגר")
                          // get truncated rather than wrapping — keeps each
                          // row a clean single line.
                          overflow: 'hidden', whiteSpace: 'nowrap',
                          textOverflow: 'ellipsis',
                        }}>
                          {/* Visual checkbox — clearer than relying on
                              row tint alone for multi-select state. */}
                          <span
                            aria-hidden="true"
                            style={{
                              width: 16, height: 16, borderRadius: 4,
                              border: `1.5px solid ${selected ? '#10b981' : 'var(--border)'}`,
                              background: selected ? '#10b981' : 'transparent',
                              color: '#fff', fontSize: 11, fontWeight: 700,
                              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                              flexShrink: 0,
                            }}>
                            {selected ? '✓' : ''}
                          </span>
                          <span style={{
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                            minWidth: 0,
                          }}>{p.name}</span>
                        </span>
                        {has && (
                          <span style={{
                            fontSize: 11, color: responseLabels[has.response].color, fontWeight: 600,
                            flexShrink: 0,
                          }}>
                            {responseLabels[has.response].label}
                            {has.response === 'waitlist' && proxyWaitlistOrder.indexOf(p.id) >= 0 ? ` #${proxyWaitlistOrder.indexOf(p.id) + 1}` : ''}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          {/* Response picker — visible whenever ≥1 player is selected. */}
          {selectedCount > 0 && (
            <>
              {/* "Current vote" hint only makes sense for a single-edit. */}
              {singleExistingVote && (
                <div style={{
                  fontSize: 12, color: 'var(--text-muted)', marginBottom: 6,
                  padding: '6px 10px', borderRadius: 6,
                  background: 'rgba(234, 179, 8, 0.08)',
                }}>
                  {t('schedule.proxy.currentVote', { response: responseLabels[singleExistingVote.response].label })}
                </div>
              )}
              {/* Cap-exceeded inline error: shown when the admin pre-selected
                  players with a non-'yes' response and then switched the
                  response to 'yes' such that the projected count would
                  break the target. We don't auto-prune the selection —
                  the admin chooses whom to deselect. */}
              {targetWillExpand && (
                <div style={{
                  fontSize: 12, fontWeight: 600, marginBottom: 6,
                  padding: '6px 10px', borderRadius: 6,
                  background: 'rgba(56, 189, 248, 0.12)',
                  color: '#38bdf8',
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                }}>
                  {t('schedule.proxy.autoTargetExpand', { from: poll.targetPlayerCount, to: newTarget })}
                </div>
              )}

              <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
                {(['yes', 'waitlist', 'maybe', 'no'] as RsvpResponse[]).map(resp => {
                  if (resp === 'maybe' && !poll.allowMaybe) return null;
                  const active = response === resp;
                  const c = responseLabels[resp].color;
                  return (
                    <button
                      key={resp}
                      onClick={() => setResponse(resp)}
                      style={{
                        padding: '8px 14px', borderRadius: 6,
                        border: active ? `2px solid ${c}` : '1px solid var(--border)',
                        background: active ? `${c}22` : 'transparent',
                        color: active ? c : 'var(--text)',
                        fontWeight: active ? 700 : 500, fontSize: 13, cursor: 'pointer',
                      }}>{responseLabels[resp].label}</button>
                  );
                })}
              </div>

              {canSetPreferredInProxy && (
                <label style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '8px 10px', borderRadius: 6, marginBottom: 10,
                  background: isPreferredDate ? 'rgba(251, 191, 36, 0.14)' : 'rgba(148, 163, 184, 0.08)',
                  border: isPreferredDate ? '1px solid rgba(251, 191, 36, 0.45)' : '1px solid var(--border)',
                  cursor: 'pointer', fontSize: 12, fontWeight: 600,
                  color: isPreferredDate ? '#fbbf24' : 'var(--text)',
                }}>
                  <input
                    type="checkbox"
                    checked={isPreferredDate}
                    onChange={(e) => setIsPreferredDate(e.target.checked)}
                    style={{ accentColor: '#fbbf24' }}
                  />
                  <span>{t('schedule.preference.proxyToggle')}</span>
                </label>
              )}
              <div style={{ marginBottom: 12 }}>
                <input
                  type="text"
                  value={comment}
                  onChange={(e) => setComment(e.target.value.slice(0, 280))}
                  placeholder={t('schedule.commentPlaceholder')}
                  style={inputBase}
                />
              </div>
            </>
          )}
        </div>

        {/* Pinned footer — always visible, never scrolls off.
            flexWrap lets Cancel/Delete/Save spill onto a second line
            on very narrow viewports (≤340px wide) instead of forcing
            a horizontal scroll inside the modal. */}
        <div className="actions" style={{
          flexShrink: 0,
          marginTop: 12,
          paddingTop: 12,
          borderTop: '1px solid var(--border)',
          justifyContent: 'flex-end',
          flexWrap: 'wrap',
          rowGap: 8,
        }}>
          <button className="btn btn-secondary btn-sm" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {/* Delete shows up whenever any selected player has an
              existing vote on this date. Single-select reads "Delete
              vote", bulk-select reads "Delete N votes" — selected
              players without a current vote are silently skipped at
              perform time (nothing to delete for them). */}
          {selectedExistingVotes.length > 0 && (
            <button
              className="btn btn-danger btn-sm"
              onClick={handleDelete}
              disabled={submitting}
              style={{ opacity: submitting ? 0.6 : 1 }}>
              {selectedExistingVotes.length === 1
                ? t('schedule.proxy.deleteVote')
                : t('schedule.proxy.deleteVotesBulk', { count: selectedExistingVotes.length })}
            </button>
          )}
          <button
            onClick={handleSubmit}
            disabled={submitting || selectedCount === 0}
            style={{
              ...lightGreenBtn,
              padding: '8px 16px', fontSize: 13, fontWeight: 600,
              cursor: submitting ? 'wait' : 'pointer',
              opacity: (submitting || selectedCount === 0) ? 0.5 : 1,
            }}>
            {submitting ? '...' : t('common.save')}
          </button>
        </div>
      </div>
    </div>
    {/* Nested confirm-delete modal — stacks above the proxy modal via a
        second ModalPortal so the .modal-overlay's fixed positioning
        keeps it anchored to the viewport regardless of the parent's
        overflow/transform context. */}
    {confirmingDelete && selectedExistingVotes.length > 0 && (() => {
      const isBulk = selectedExistingVotes.length > 1;
      const singlePlayer = !isBulk
        ? players.find(p => p.id === selectedExistingVotes[0].playerId)
        : null;
      // For bulk we list player names so the admin sees exactly which
      // votes will go. The list collapses gracefully on narrow modals
      // — names wrap with comma separators rather than each on a line.
      const bulkNames = isBulk
        ? selectedExistingVotes
            .map(v => players.find(p => p.id === v.playerId)?.name || '?')
            .join(', ')
        : '';
      return (
        <ModalPortal>
          <div className="modal-overlay" onClick={() => !submitting && setConfirmingDelete(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 380, direction: 'rtl' }}>
              <div className="modal-header">
                <h3 className="modal-title">
                  {isBulk ? t('schedule.proxy.confirmDeleteTitleBulk') : t('schedule.proxy.confirmDeleteTitle')}
                </h3>
                <button
                  className="modal-close"
                  onClick={() => setConfirmingDelete(false)}
                  disabled={submitting}
                  aria-label={t('common.close')}
                >×</button>
              </div>
              <p className="text-muted" style={{ fontSize: '0.9rem', marginBottom: isBulk ? '0.5rem' : '1rem', lineHeight: 1.5 }}>
                {isBulk
                  ? t('schedule.proxy.confirmDeleteBulk', { count: selectedExistingVotes.length })
                  : t('schedule.proxy.confirmDelete', { name: singlePlayer?.name || '' })}
              </p>
              {isBulk && (
                <div style={{
                  fontSize: '0.78rem', color: 'var(--text)',
                  marginBottom: '1rem', lineHeight: 1.5,
                  padding: '0.5rem 0.65rem', borderRadius: 6,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  wordBreak: 'break-word',
                }}>
                  {bulkNames}
                </div>
              )}
              <div className="actions">
                <button
                  className="btn btn-secondary"
                  onClick={() => setConfirmingDelete(false)}
                  disabled={submitting}
                >
                  {t('common.cancel')}
                </button>
                <button
                  className="btn"
                  onClick={performDelete}
                  disabled={submitting}
                  style={{
                    background: '#ef4444', color: '#fff', fontWeight: 600,
                    opacity: submitting ? 0.7 : 1,
                    cursor: submitting ? 'wait' : 'pointer',
                  }}
                >
                  {submitting
                    ? '...'
                    : isBulk
                      ? t('schedule.proxy.deleteVotesBulk', { count: selectedExistingVotes.length })
                      : t('schedule.proxy.deleteVote')}
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      );
    })()}
    </ModalPortal>
  );
}

// ─── Reminder Modal ───
// Admin-only nudge for non-voters on open / expanded polls. Recipients
// are scoped to "registered group members": users who actually signed
// up for the group (have an auth account with email) AND are linked to
// a player. Plain roster entries that no real account is linked to are
// excluded — they can't receive a push or an email anyway, and showing
// them in the picker just inflated the list with names admins would
// have to manually untick on every reminder.
//
// On top of registration we also gate by the poll's invitation phase,
// since polls in 'open' state only allow permanents to vote and pinging
// a permanent_guest who literally can't cast a vote yet would be noise:
//   * open      → registered + permanent
//   * expanded  → registered + any tier
//
// All non-voters are pre-checked; admins can untick names to send a
// targeted ping. Send fans out push + email through the existing
// dispatch path, which respects the group's Push / Email toggles in
// the Schedule config panel — no override here so the admin's global
// channel preferences stay authoritative.

interface ReminderModalProps {
  poll: GamePoll;
  players: Player[];
  onClose: () => void;
  onSuccess: (text: string) => void;
  onError: (text: string) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export function ReminderModal(props: ReminderModalProps) {
  const { poll, players, onClose, onSuccess, onError, t } = props;

  // Set of player IDs whose linked auth user has an email — i.e. a
  // real registered member of this group. `null` = still loading,
  // empty Set = fetch resolved but found nobody (or RPC failed; we
  // surface that as the same "no eligible recipients" state since
  // there's nothing to send to either way).
  const [registeredIds, setRegisteredIds] = useState<Set<string> | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Admin-only RPC (the modal itself is gated to admins, so the
        // call always lands on a row the caller is permitted to see).
        // The RPC joins auth.users on group_members.user_id, so a row
        // with both player_id AND email tells us this player slot is
        // actually backed by a registered account.
        const { data, error } = await supabase.rpc('fetch_group_members_with_email', {
          p_group_id: poll.groupId,
        });
        if (cancelled) return;
        if (error) throw error;
        const set = new Set<string>();
        if (Array.isArray(data)) {
          for (const row of data as Array<{ player_id: string | null; email: string | null }>) {
            if (row.player_id && row.email) set.add(row.player_id);
          }
        }
        setRegisteredIds(set);
      } catch (e) {
        console.warn('[reminder] fetch_group_members_with_email failed:', e);
        if (!cancelled) setRegisteredIds(new Set());
      }
    })();
    return () => { cancelled = true; };
  }, [poll.groupId]);

  // Eligible voters at the poll's CURRENT phase. We don't snapshot the
  // phase at modal-open because the modal lives only for the duration
  // of a single send action — by the time the admin clicks send, the
  // displayed list still matches what they saw.
  //
  // `expandedAt` is the authoritative "open to every tier" signal rather
  // than the status string: a poll pinned during the permanents-only
  // window sits at status 'confirmed' while still being permanents-only,
  // and migration 086 stamps `expandedAt` on it once the window passes.
  const eligiblePlayers = useMemo(() => {
    if (poll.status === 'expanded' || poll.expandedAt) return players;
    // Still in the permanents-only window, matching the original 48h
    // invitation window's recipient set.
    return players.filter(p => p.type === 'permanent');
  }, [players, poll.status, poll.expandedAt]);

  // The dates a reminder can legitimately ask about. Once a date is
  // picked it's the only votable one (migration 106), so the tally below
  // must ignore the rest — otherwise every member who never voted on a
  // now-frozen rival date looks "partial" and gets pinged for an answer
  // the server would refuse. Excluded dates drop out for the same reason.
  const relevantDateIds = useMemo(() => {
    if (poll.confirmedDateId) return [poll.confirmedDateId];
    return poll.dates.filter(d => !d.disabledAt).map(d => d.id);
  }, [poll.confirmedDateId, poll.dates]);

  // "Hasn't given a final answer" set: registered eligible members who
  // are missing a decisive yes/no on at least one poll date. A 'maybe'
  // ("אעדכן") response is treated as still-pending — the voter
  // explicitly told the group "I'll get back to you", so they qualify
  // for the same nudge as a ghost or partial voter. A row joins the
  // list when at least one date is unanswered (missing) OR answered
  // with 'maybe'.
  //
  // Each entry breaks the response down so the picker can render a per-
  // row status badge:
  //   * ghost   — zero vote rows of any kind
  //   * maybe   — every date is answered but at least one is 'maybe'
  //   * partial — some dates are still missing (with or without maybes)
  //
  // The badge reading off this breakdown is computed at render time so
  // we keep both `decisiveCount` (yes/no) and `maybeCount` here. Sorted
  // alphabetically by Hebrew collation. Returns [] while `registeredIds`
  // is still loading so the picker shows the loading shell rather than
  // a flash of unfiltered names.
  const nonVoters = useMemo<Array<{ player: Player; decisiveCount: number; maybeCount: number; totalDates: number }>>(() => {
    if (!registeredIds) return [];
    const dateIds = relevantDateIds;
    const totalDates = dateIds.length;
    // Map of playerId → (dateId → response). Built once per poll-state
    // change so the per-player tally below is O(dates) not O(votes).
    const votesByPlayer = new Map<string, Map<string, RsvpResponse>>();
    for (const v of poll.votes) {
      let m = votesByPlayer.get(v.playerId);
      if (!m) { m = new Map(); votesByPlayer.set(v.playerId, m); }
      m.set(v.dateId, v.response);
    }
    const rows: Array<{ player: Player; decisiveCount: number; maybeCount: number; totalDates: number }> = [];
    for (const p of eligiblePlayers) {
      if (!registeredIds.has(p.id)) continue;
      const responses = votesByPlayer.get(p.id);
      let decisiveCount = 0;
      let maybeCount = 0;
      if (responses) {
        for (const id of dateIds) {
          const r = responses.get(id);
          if (r === 'yes' || r === 'no' || r === 'waitlist') decisiveCount++;
          else if (r === 'maybe') maybeCount++;
        }
      }
      // Qualify for reminder when at least one date is non-decisive —
      // either missing entirely (decisive + maybe < total) or marked
      // with 'maybe' (maybe > 0). Both reduce to: decisive < total.
      if (decisiveCount < totalDates) {
        rows.push({ player: p, decisiveCount, maybeCount, totalDates });
      }
    }
    rows.sort((a, b) => a.player.name.localeCompare(b.player.name, 'he'));
    return rows;
  }, [eligiblePlayers, poll.votes, relevantDateIds, registeredIds]);

  // Selection state. Starts empty; we populate it once when the
  // registered-member fetch resolves (so the default "everyone checked"
  // matches the same filtered list the picker is about to render).
  // Admins ticking off names afterwards lands them in the manual-pick
  // flow without a mode switch.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);

  // One-shot population: when `registeredIds` transitions null → Set
  // we seed `selectedIds` with the resolved non-voter list. After that
  // the user owns the selection — incoming realtime votes that prune
  // the list are already harmless because send-time filters by the
  // current `nonVoters` array, but we don't churn the user's manual
  // unticks by re-syncing on every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (registeredIds) {
      setSelectedIds(new Set(nonVoters.map(x => x.player.id)));
    }
  }, [registeredIds]);

  const allChecked = selectedIds.size === nonVoters.length && nonVoters.length > 0;
  const noneChecked = selectedIds.size === 0;

  const toggleAll = () => {
    if (allChecked) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(nonVoters.map(x => x.player.id)));
    }
  };

  const toggleOne = (playerId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(playerId)) next.delete(playerId);
      else next.add(playerId);
      return next;
    });
  };

  const handleSend = async () => {
    if (selectedIds.size === 0 || submitting) return;
    setSubmitting(true);
    try {
      const names = nonVoters
        .filter(x => selectedIds.has(x.player.id))
        .map(x => x.player.name);
      await sendReminderNotifications(poll, names);
      onSuccess(t('schedule.reminder.success', { count: names.length }));
      onClose();
    } catch (e) {
      console.warn('sendReminderNotifications failed:', e);
      onError(t('schedule.reminder.error'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalPortal>
      <div className="modal-overlay" onClick={onClose}>
        <div
          className="modal"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: 480, direction: 'rtl' }}
        >
          <div className="modal-header">
            <h3 className="modal-title">📣 {t('schedule.reminder.modalTitle')}</h3>
            <button className="modal-close" onClick={onClose} aria-label={t('common.close')}>×</button>
          </div>

          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 10, lineHeight: 1.5 }}>
            {t(poll.confirmedDateId ? 'schedule.reminder.helperPicked' : 'schedule.reminder.helper')}
          </div>

          {registeredIds === null ? (
            <div
              style={{
                padding: '14px 12px',
                background: 'var(--surface-elevated, var(--surface))',
                border: '1px solid var(--border)',
                borderRadius: 8,
                fontSize: 13,
                color: 'var(--text-muted)',
                marginBottom: 12,
                textAlign: 'center',
              }}
            >
              {t('schedule.reminder.loading')}
            </div>
          ) : nonVoters.length === 0 ? (
            <div
              style={{
                padding: '14px 12px',
                background: 'var(--surface-elevated, var(--surface))',
                border: '1px solid var(--border)',
                borderRadius: 8,
                fontSize: 13,
                color: 'var(--text)',
                marginBottom: 12,
                textAlign: 'center',
              }}
            >
              ✅ {t(poll.confirmedDateId ? 'schedule.reminder.allVotedPicked' : 'schedule.reminder.allVoted')}
            </div>
          ) : (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                  gap: 8,
                }}
              >
                <button
                  type="button"
                  onClick={toggleAll}
                  style={{
                    background: 'transparent',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '4px 10px',
                    fontSize: 12,
                    color: 'var(--text)',
                    cursor: 'pointer',
                  }}
                >
                  {allChecked ? t('schedule.reminder.deselectAll') : t('schedule.reminder.selectAll')}
                </button>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {t('schedule.reminder.selectedCount', {
                    selected: selectedIds.size,
                    total: nonVoters.length,
                  })}
                </div>
              </div>

              <div
                style={{
                  maxHeight: 280,
                  overflowY: 'auto',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  background: 'var(--surface-elevated, var(--surface))',
                  marginBottom: 12,
                }}
              >
                {nonVoters.map(({ player, decisiveCount, maybeCount, totalDates }) => {
                  const checked = selectedIds.has(player.id);
                  // Three buckets — wording + color hint differentiated so
                  // the admin can triage at a glance without reading every
                  // row. Priority order: ghost (zero engagement) > maybe
                  // (engaged on every date but at least one is "אעדכן") >
                  // partial (some dates still unanswered).
                  const missing = totalDates - decisiveCount - maybeCount;
                  const isGhost = decisiveCount === 0 && maybeCount === 0;
                  const isMaybeOnly = !isGhost && missing === 0 && maybeCount > 0;
                  let badgeLabel: string;
                  let badgeColor: string;
                  let badgeBg: string;
                  if (isGhost) {
                    badgeLabel = t('schedule.reminder.statusGhost');
                    badgeColor = '#ef4444';
                    badgeBg = 'rgba(239, 68, 68, 0.12)';
                  } else if (isMaybeOnly) {
                    badgeLabel = t('schedule.reminder.statusMaybe');
                    badgeColor = '#eab308';
                    badgeBg = 'rgba(234, 179, 8, 0.14)';
                  } else {
                    // Partial — show total engagement (decisive + maybe)
                    // out of total dates. Counting maybe toward the X here
                    // matches the voter list's "X voters" tally so the
                    // numbers don't mysteriously disagree across screens.
                    const voted = decisiveCount + maybeCount;
                    badgeLabel = t('schedule.reminder.statusPartial', { voted, total: totalDates });
                    badgeColor = '#f59e0b';
                    badgeBg = 'rgba(245, 158, 11, 0.14)';
                  }
                  return (
                    <label
                      key={player.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '10px 12px',
                        borderBottom: '1px solid var(--border)',
                        cursor: 'pointer',
                        userSelect: 'none',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleOne(player.id)}
                        style={{ cursor: 'pointer' }}
                      />
                      <span style={{ fontSize: 14, color: 'var(--text)', flex: 1, minWidth: 0 }}>
                        {player.name}
                      </span>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: badgeColor,
                          background: badgeBg,
                          border: `1px solid ${badgeColor}40`,
                          borderRadius: 999,
                          padding: '2px 8px',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        {badgeLabel}
                      </span>
                    </label>
                  );
                })}
              </div>
            </>
          )}

          <div className="actions" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-secondary btn-sm" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button
              className="btn btn-primary btn-sm"
              onClick={handleSend}
              disabled={submitting || noneChecked || nonVoters.length === 0}
              style={{
                opacity: submitting || noneChecked || nonVoters.length === 0 ? 0.6 : 1,
                cursor: submitting ? 'wait' : (noneChecked || nonVoters.length === 0 ? 'not-allowed' : 'pointer'),
              }}
            >
              {submitting
                ? '...'
                : t('schedule.reminder.sendCta', { count: selectedIds.size })}
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

// ─── Schedule Config Panel (admin-only group settings) ───

interface ScheduleConfigPanelProps {
  onSuccess: (text: string) => void;
  onError: (text: string) => void;
  // Vote-change preference is owned by ScheduleTab so this panel and the
  // poll-card bell always show the same value.
  voteChangeOn: boolean;
  onToggleVoteChange: () => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

// Ordered list drives both the persisted shape and the UI row order so
// the toggles read in lifecycle order: invitation → expanded → confirmed
// → target_filled → cancellation → reminder.
const EMAIL_KIND_ORDER: ScheduleEmailKind[] = [
  'creation',
  'expanded',
  'confirmed',
  'target_filled',
  'cancellation',
  'reminder',
];

// Translation key + emoji for each kind. Kept tight on purpose — the
// helper text per row would crowd the panel; the master "✉️ שלח מייל"
// header already establishes the section is about email control.
const EMAIL_KIND_META: Record<ScheduleEmailKind, { emoji: string; labelKey: TranslationKey }> = {
  creation:       { emoji: '🃏', labelKey: 'schedule.config.emailKind.creation' },
  expanded:       { emoji: '🎯', labelKey: 'schedule.config.emailKind.expanded' },
  confirmed:      { emoji: '✅', labelKey: 'schedule.config.emailKind.confirmed' },
  target_filled:  { emoji: '🎉', labelKey: 'schedule.config.emailKind.target_filled' },
  cancellation:   { emoji: '❌', labelKey: 'schedule.config.emailKind.cancellation' },
  reminder:       { emoji: '📣', labelKey: 'schedule.config.emailKind.reminder' },
};

// Resolve the persisted partial into a fully-defined record so the UI
// always renders every toggle with a concrete boolean. A missing key falls
// back to true (the DB default), matching `isEmailKindAllowed` server
// + client behavior — "absent ⇒ on".
function readEmailKinds(stored: Partial<Record<ScheduleEmailKind, boolean>> | undefined): Record<ScheduleEmailKind, boolean> {
  const out = {} as Record<ScheduleEmailKind, boolean>;
  for (const k of EMAIL_KIND_ORDER) {
    out[k] = stored?.[k] !== false;
  }
  return out;
}

function ScheduleConfigPanel(props: ScheduleConfigPanelProps) {
  const { onSuccess, onError, voteChangeOn, onToggleVoteChange, t } = props;
  const initial = getSettings();
  // Single-tier groups skip the default-expansion-delay field for the
  // same reason as Create / Edit Poll modals — there's no guest tier
  // for the delay to gate.
  const hasGuestTier = hasGuestTierPlayers(getAllPlayers());
  const [pushEnabled, setPushEnabled] = useState<boolean>(initial.schedulePushEnabled !== false);
  const [emailsEnabled, setEmailsEnabled] = useState<boolean>(initial.scheduleEmailsEnabled === true);
  // Per-event email allowlist (migration 090). Default every key to true
  // when the settings object lacks one — matches the DB-side default and
  // preserves prior behavior. The setter writes the full object so the
  // persisted JSONB column stays well-formed.
  const [emailKinds, setEmailKinds] = useState<Record<ScheduleEmailKind, boolean>>(() => readEmailKinds(initial.scheduleEmailKinds));
  const [defaultTarget, setDefaultTarget] = useState<number>(initial.scheduleDefaultTarget ?? 7);
  const [defaultDelay, setDefaultDelay] = useState<number>(initial.scheduleDefaultDelayHours ?? 48);
  const [defaultMaybeHold, setDefaultMaybeHold] = useState<number>(initial.scheduleDefaultMaybeHoldHours ?? 48);
  const [defaultTime, setDefaultTime] = useState<string>(initial.scheduleDefaultTime ?? '21:00');
  const [defaultAllowMaybe, setDefaultAllowMaybe] = useState<boolean>(initial.scheduleDefaultAllowMaybe !== false);
  const [reminders, setReminders] = useState<PollReminderRule[]>(() => {
    if (Array.isArray(initial.scheduleRemindersConfig) && initial.scheduleRemindersConfig.length > 0) {
      return initial.scheduleRemindersConfig;
    }
    return DEFAULT_POLL_REMINDERS.map(r => {
      if (r.id === 'no_vote_noon' && initial.scheduleReminderNoonTime) {
        return { ...r, time: initial.scheduleReminderNoonTime };
      }
      if ((r.id === 'no_vote_evening' || r.kind === 'reminder_maybe') && initial.scheduleReminderEveningTime) {
        return { ...r, time: initial.scheduleReminderEveningTime };
      }
      return r;
    });
  });
  const [showAddReminder, setShowAddReminder] = useState(false);
  const [newKind, setNewKind] = useState<PollReminderKind>('reminder_no_vote');
  const [newDays, setNewDays] = useState<number>(1);
  const [newTime, setNewTime] = useState<string>('18:00');
  const [newLabel, setNewLabel] = useState<string>('');
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState<string>('');

  const daysOptions = useMemo<StyledSelectOption<string>[]>(() => [
    { value: '0', label: t('schedule.config.daysBefore0') },
    { value: '1', label: t('schedule.config.daysBefore1') },
    { value: '2', label: t('schedule.config.daysBefore2') },
    { value: '3', label: t('schedule.config.daysBefore3') },
  ], [t]);

  const kindOptions = useMemo<StyledSelectOption<string>[]>(() => [
    { value: 'reminder_no_vote', label: t('schedule.config.reminderKindNoVote') },
    { value: 'reminder_maybe', label: t('schedule.config.reminderKindMaybe') },
  ], [t]);

  // Auto-create-poll schedule (migration 050). Default off; the day +
  // time fields stay editable even when disabled so admins can pre-fill
  // them before flipping the toggle on.
  const [autoCreateEnabled, setAutoCreateEnabled] = useState<boolean>(initial.scheduleAutoCreateEnabled === true);
  const [autoCreateDay, setAutoCreateDay] = useState<number>(initial.scheduleAutoCreateDay ?? 0);
  const [autoCreateTime, setAutoCreateTime] = useState<string>(initial.scheduleAutoCreateTime ?? '18:00');
  // Re-sync local state when the underlying settings change (e.g. after a
  // realtime refresh) so the toggles never silently revert without telling
  // the user that the persist round-trip failed.
  useEffect(() => {
    const sync = () => {
      const fresh = getSettings();
      setPushEnabled(fresh.schedulePushEnabled !== false);
      setEmailsEnabled(fresh.scheduleEmailsEnabled === true);
      setEmailKinds(readEmailKinds(fresh.scheduleEmailKinds));
      setDefaultTarget(fresh.scheduleDefaultTarget ?? 7);
      setDefaultDelay(fresh.scheduleDefaultDelayHours ?? 48);
      setDefaultMaybeHold(fresh.scheduleDefaultMaybeHoldHours ?? 48);
      setDefaultTime(fresh.scheduleDefaultTime ?? '21:00');
      setDefaultAllowMaybe(fresh.scheduleDefaultAllowMaybe !== false);
      if (Array.isArray(fresh.scheduleRemindersConfig) && fresh.scheduleRemindersConfig.length > 0) {
        setReminders(fresh.scheduleRemindersConfig);
      }
      setAutoCreateEnabled(fresh.scheduleAutoCreateEnabled === true);
      setAutoCreateDay(fresh.scheduleAutoCreateDay ?? 0);
      setAutoCreateTime(fresh.scheduleAutoCreateTime ?? '18:00');
    };
    window.addEventListener('supabase-cache-updated', sync);
    return () => window.removeEventListener('supabase-cache-updated', sync);
  }, []);

  type Patch = Partial<Pick<Settings,
    | 'schedulePushEnabled' | 'scheduleEmailsEnabled' | 'scheduleEmailKinds'
    | 'scheduleDefaultTarget' | 'scheduleDefaultDelayHours'
    | 'scheduleDefaultMaybeHoldHours'
    | 'scheduleDefaultTime' | 'scheduleDefaultAllowMaybe'
    | 'scheduleReminderEveningTime' | 'scheduleReminderNoonTime'
    | 'scheduleRemindersConfig'
    | 'scheduleAutoCreateEnabled' | 'scheduleAutoCreateDay'
    | 'scheduleAutoCreateTime' | 'scheduleAutoCreatedAt'
  >>;
  const persist = async (next: Patch) => {
    saveSettings({ ...getSettings(), ...next });
    onSuccess(t('schedule.config.saved'));
  };

  const handlePushToggle = (checked: boolean) => {
    setPushEnabled(checked);
    void persist({ schedulePushEnabled: checked });
  };

  const handleEmailsToggle = (checked: boolean) => {
    setEmailsEnabled(checked);
    void persist({ scheduleEmailsEnabled: checked });
  };

  // Flip one per-event email kind via the dedicated atomic RPC
  // (`update_schedule_email_kind`, migration 092). The RPC does a
  // server-side `jsonb_set` on a single key, so two admins editing the
  // panel concurrently can't lose each other's choices — the previous
  // path used the generic settings upsert which serialised the FULL
  // 7-key blob from local state on every save, allowing a stale cache
  // to silently overwrite another admin's per-kind toggle (suspected
  // cause of the May 21 IL creation-email blast Lior reported).
  //
  // UI is optimistic: flip the switch immediately, await the round-trip,
  // revert + show the standard error toast on failure so the panel never
  // lies about what's actually persisted. The realtime echo from the DB
  // refreshes the in-memory cache for any other readers.
  const handleEmailKindToggle = async (kind: ScheduleEmailKind, checked: boolean) => {
    const groupId = getGroupId();
    if (!groupId) return;
    const prev = emailKinds[kind];
    setEmailKinds({ ...emailKinds, [kind]: checked });
    try {
      const { error } = await supabase.rpc('update_schedule_email_kind', {
        p_group_id: groupId,
        p_kind: kind,
        p_value: checked,
      });
      if (error) throw error;
      // Also patch the in-memory Settings cache so client-side gates
      // (scheduleNotifications.isEmailKindAllowed) see the new value
      // before the realtime echo lands. saveSettings will trigger a
      // debounced settings upsert, but settingsToRow no longer includes
      // schedule_email_kinds — the RPC above is the sole writer.
      const fresh = getSettings();
      saveSettings({
        ...fresh,
        scheduleEmailKinds: { ...(fresh.scheduleEmailKinds || {}), [kind]: checked },
      });
      onSuccess(t('schedule.config.saved'));
    } catch (err) {
      console.warn('update_schedule_email_kind failed:', err);
      setEmailKinds({ ...emailKinds, [kind]: prev });
      onError(t('schedule.errorGeneric'));
    }
  };

  // Number inputs persist on blur to avoid writing on every keystroke.
  // We compare against the CURRENT persisted value (read fresh from cache),
  // not the snapshot taken at mount — otherwise typing 10 → blur (saves) →
  // typing 8 → blur would silently no-op because 8 still matches the stale
  // mount-time `initial.scheduleDefaultTarget`, and the change wouldn't be
  // persisted.
  const commitDefaultTarget = () => {
    const clamped = Math.max(2, Math.min(12, defaultTarget || 7));
    if (clamped !== defaultTarget) setDefaultTarget(clamped);
    const persisted = getSettings().scheduleDefaultTarget ?? 7;
    if (clamped !== persisted) {
      void persist({ scheduleDefaultTarget: clamped });
    }
  };

  const commitDefaultDelay = () => {
    const clamped = Math.max(0, Math.min(240, defaultDelay || 0));
    if (clamped !== defaultDelay) setDefaultDelay(clamped);
    const persisted = getSettings().scheduleDefaultDelayHours ?? 48;
    if (clamped !== persisted) {
      void persist({ scheduleDefaultDelayHours: clamped });
    }
  };

  const commitDefaultMaybeHold = () => {
    const clamped = Math.max(0, Math.min(240, defaultMaybeHold || 0));
    if (clamped !== defaultMaybeHold) setDefaultMaybeHold(clamped);
    const persisted = getSettings().scheduleDefaultMaybeHoldHours ?? 48;
    if (clamped !== persisted) {
      void persist({ scheduleDefaultMaybeHoldHours: clamped });
    }
  };

  const handleDefaultTime = (next: string) => {
    setDefaultTime(next);
    void persist({ scheduleDefaultTime: next });
  };

  const handleDefaultAllowMaybe = (checked: boolean) => {
    setDefaultAllowMaybe(checked);
    void persist({ scheduleDefaultAllowMaybe: checked });
  };

  const handleToggleReminder = (ruleId: string, checked: boolean) => {
    const updated = reminders.map(r => r.id === ruleId ? { ...r, enabled: checked } : r);
    setReminders(updated);
    void persist({ scheduleRemindersConfig: updated });
  };

  const handleReminderTimeChange = (ruleId: string, nextTime: string) => {
    const updated = reminders.map(r => r.id === ruleId ? { ...r, time: nextTime } : r);
    setReminders(updated);
    void persist({
      scheduleRemindersConfig: updated,
      ...(ruleId === 'no_vote_evening' ? { scheduleReminderEveningTime: nextTime } : {}),
    });
  };

  const handleReminderDaysChange = (ruleId: string, nextDays: number) => {
    const updated = reminders.map(r => r.id === ruleId ? { ...r, daysBefore: nextDays } : r);
    setReminders(updated);
    void persist({ scheduleRemindersConfig: updated });
  };

  const handleDeleteReminder = (ruleId: string) => {
    if (!window.confirm(t('schedule.config.deleteReminderConfirm'))) return;
    const updated = reminders.filter(r => r.id !== ruleId);
    setReminders(updated);
    void persist({ scheduleRemindersConfig: updated });
  };

  const handleStartEdit = (rule: PollReminderRule) => {
    setEditingRuleId(rule.id);
    const fallback = rule.kind === 'reminder_no_vote' ? 'תזכורת לקבועים' : 'תזכורת למתלבטים';
    setEditingLabel(rule.label || fallback);
  };

  const handleSaveEdit = (ruleId: string) => {
    const nextText = editingLabel.trim();
    const updated = reminders.map(r => r.id === ruleId ? { ...r, label: nextText } : r);
    setReminders(updated);
    void persist({ scheduleRemindersConfig: updated });
    setEditingRuleId(null);
  };

  const handleCancelEdit = () => {
    setEditingRuleId(null);
  };

  const handleCreateReminder = () => {
    const highestSlot = reminders
      .filter(r => r.kind === newKind)
      .reduce((max, r) => Math.max(max, r.slot || 1), 0);

    const defaultLabel = newKind === 'reminder_no_vote'
      ? (newDays === 0 ? 'תזכורת ביום הפתיחה' : `תזכורת ${newDays} ימים לפני פתיחה`)
      : (newDays === 0 ? 'תזכורת ביום השחרור' : `תזכורת ${newDays} ימים לפני שחרור`);

    const created: PollReminderRule = {
      id: `rule_${Date.now()}`,
      slot: highestSlot + 1,
      kind: newKind,
      daysBefore: newDays,
      time: newTime || '18:00',
      enabled: true,
      label: newLabel.trim() || defaultLabel,
    };

    const updated = [...reminders, created];
    setReminders(updated);
    setShowAddReminder(false);
    setNewLabel('');
    void persist({ scheduleRemindersConfig: updated });
  };

  const handleAutoCreateEnabled = (checked: boolean) => {
    setAutoCreateEnabled(checked);
    void persist({
      scheduleAutoCreateEnabled: checked,
      ...(checked ? { scheduleAutoCreatedAt: new Date().toISOString() } : {}),
    });
  };

  const handleAutoCreateDay = (day: number) => {
    setAutoCreateDay(day);
    void persist({
      scheduleAutoCreateDay: day,
      scheduleAutoCreatedAt: new Date().toISOString(),
    });
  };

  const handleAutoCreateTime = (next: string) => {
    setAutoCreateTime(next);
    void persist({
      scheduleAutoCreateTime: next,
      scheduleAutoCreatedAt: new Date().toISOString(),
    });
  };

  const rowStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 12,
    padding: '8px 0',
  };

  return (
    <div style={{
      marginTop: 10, padding: 12, borderRadius: 8,
      background: 'var(--surface-elevated, var(--surface))',
      border: '1px solid var(--border)',
    }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)', marginBottom: 10 }}>
        ⚙️ {t('schedule.config.title')}
      </div>

      <div style={rowStyle}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
            🔔 {t('schedule.config.pushEnabled')}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.5 }}>
            {t('schedule.config.pushHelper')}
          </div>
        </div>
        <ToggleSwitch
          checked={pushEnabled}
          onChange={handlePushToggle}
          ariaLabel={t('schedule.config.pushEnabled')}
        />
      </div>

      <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />

      <div style={rowStyle}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
            ✉️ {t('schedule.config.emailsEnabled')}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.5 }}>
            {t('schedule.config.emailsHelper')}
          </div>
        </div>
        <ToggleSwitch
          checked={emailsEnabled}
          onChange={handleEmailsToggle}
          ariaLabel={t('schedule.config.emailsEnabled')}
        />
      </div>

      {/* Per-event email allowlist (migration 090). Mirrors the visual
          pattern of the autoCreate sub-section below — dimmed +
          non-interactive when the master toggle is off, with a tight
          header explaining that these are sub-controls of the master.
          Per-row helpers are intentionally omitted; the section header
          + the row label is enough context. */}
      <div style={{
        marginTop: 4, marginBottom: 4,
        padding: '8px 10px 6px',
        borderRadius: 8,
        background: 'rgba(255,255,255,0.02)',
        border: '1px solid rgba(255,255,255,0.06)',
        opacity: emailsEnabled ? 1 : 0.5,
        pointerEvents: emailsEnabled ? 'auto' : 'none',
        transition: 'opacity 0.15s ease',
      }}>
        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4, lineHeight: 1.5 }}>
          {t('schedule.config.emailKindsHelper')}
        </div>
        {EMAIL_KIND_ORDER.map(kind => {
          const meta = EMAIL_KIND_META[kind];
          return (
            <div key={kind} style={{
              display: 'flex', alignItems: 'center', gap: 12,
              padding: '6px 0',
            }}>
              <div style={{ flex: 1, fontSize: 13, color: 'var(--text)' }}>
                {meta.emoji} {t(meta.labelKey)}
              </div>
              <ToggleSwitch
                checked={emailKinds[kind]}
                onChange={(checked) => handleEmailKindToggle(kind, checked)}
                ariaLabel={t(meta.labelKey)}
              />
            </div>
          );
        })}
      </div>

      <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />

      {/* Personal opt-out for vote_change pings. Group-wide push and
          email toggles above gate the channel for everyone; this row
          is the personal "should the chatty vote-change notifications
          ping me specifically" preference. Per (user, group), and the
          same switch as the bell on every poll card. */}
      <div style={rowStyle}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
            {t('schedule.config.voteChangeNotifs')}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.5 }}>
            {t('schedule.config.voteChangeNotifsHelper')}
          </div>
        </div>
        <ToggleSwitch
          checked={voteChangeOn}
          onChange={onToggleVoteChange}
          ariaLabel={t('schedule.config.voteChangeNotifs')}
        />
      </div>

      <div style={{ height: 1, background: 'var(--border)', margin: '12px 0 8px' }} />

      {/* Defaults for new polls */}
      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>
        🎯 {t('schedule.config.defaultsTitle')}
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10, lineHeight: 1.5 }}>
        {t('schedule.config.defaultsHelper')}
      </div>

      {/* Fixed two-column grid. Always two columns (even on narrow phones,
          where auto-fit would otherwise collapse to one) so the four fields
          lay out as a tidy 2×2 instead of a tall stack. Cells are bottom-
          aligned so the inputs line up across a row even when one label
          wraps to two lines (e.g. the long maybe-hold label vs. the short
          expansion-delay one). */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: 12, alignItems: 'end', marginBottom: 12,
      }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
            {t('schedule.config.defaultTarget')}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <NumericInput
              min={2}
              max={12}
              value={defaultTarget}
              onChange={(n) => setDefaultTarget(n)}
              onBlur={commitDefaultTarget}
              style={compactInput}
            />
          </div>
        </div>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
            {t('schedule.config.defaultTime')}
          </div>
          {/* Wrapper keeps the LTR HH:MM picker aligned to the cell's start
              edge (right, in RTL) so it stacks under its right-aligned label
              like the compact number inputs in the other cells. */}
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <Time24Picker value={defaultTime} onChange={handleDefaultTime} />
          </div>
        </div>
        {hasGuestTier && (
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
              {t('schedule.config.defaultDelayHours')}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
              <NumericInput
                min={0}
                max={240}
                value={defaultDelay}
                onChange={(n) => setDefaultDelay(n)}
                onBlur={commitDefaultDelay}
                style={compactInput}
              />
            </div>
          </div>
        )}
        {hasGuestTier && (
          <div>
            <div
              title={t('schedule.maybeHoldHelp')}
              style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}
            >
              {t('schedule.config.defaultMaybeHoldHours')}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
              <NumericInput
                min={0}
                max={240}
                value={defaultMaybeHold}
                onChange={(n) => setDefaultMaybeHold(n)}
                onBlur={commitDefaultMaybeHold}
                style={compactInput}
              />
            </div>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 13, color: 'var(--text)' }}>
        <span style={{ flex: 1 }}>{t('schedule.config.defaultAllowMaybe')}</span>
        <ToggleSwitch
          checked={defaultAllowMaybe}
          onChange={handleDefaultAllowMaybe}
          ariaLabel={t('schedule.config.defaultAllowMaybe')}
        />
      </div>

      <div style={{ height: 1, background: 'var(--border)', margin: '14px 0 10px' }} />

      {/* Automated Poll Reminders section (Migration 137) */}
      <div style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>
            {t('schedule.config.remindersTitle')}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              onClick={() => setShowAddReminder(!showAddReminder)}
              style={{
                background: 'rgba(59, 130, 246, 0.15)',
                border: '1px solid rgba(59, 130, 246, 0.4)',
                borderRadius: 4,
                padding: '3px 10px',
                fontSize: 11,
                fontWeight: 600,
                color: '#93c5fd',
                cursor: 'pointer',
              }}
            >
              {t('schedule.config.addReminder')}
            </button>
          </div>
        </div>

        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 10, lineHeight: 1.45 }}>
          {t('schedule.config.remindersHelper')}
        </div>

        {/* Add reminder panel */}
        {showAddReminder && (
          <div style={{
            background: 'rgba(59, 130, 246, 0.06)',
            border: '1px solid rgba(59, 130, 246, 0.25)',
            borderRadius: 8,
            padding: 12,
            marginBottom: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#93c5fd' }}>
              ➕ {t('schedule.config.addReminder')}
            </div>

            <div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
                קהל יעד / סוג תזכורת:
              </span>
              <StyledSelect<string>
                value={newKind}
                onChange={(val) => setNewKind(val as PollReminderKind)}
                options={kindOptions}
                size="sm"
                fullWidth
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'end' }}>
              <div>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
                  מועד שליחה:
                </span>
                <StyledSelect<string>
                  value={String(newDays)}
                  onChange={(val) => setNewDays(Number(val))}
                  options={daysOptions}
                  size="sm"
                  fullWidth
                />
              </div>

              <div>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
                  שעה:
                </span>
                <Time24Picker value={newTime} onChange={setNewTime} />
              </div>
            </div>

            <div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
                תווית / תיאור (אופציונלי):
              </span>
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="למשל: תזכורת בוקר נוספת"
                style={{
                  ...inputBase,
                  padding: '7px 10px',
                  fontSize: 12,
                  background: '#1f2937',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button
                type="button"
                onClick={() => setShowAddReminder(false)}
                style={{
                  background: 'transparent',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: '5px 12px',
                  fontSize: 12,
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                }}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={handleCreateReminder}
                style={{
                  background: 'rgba(16, 185, 129, 0.2)',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  borderRadius: 6,
                  padding: '5px 16px',
                  fontSize: 12,
                  fontWeight: 600,
                  color: '#34d399',
                  cursor: 'pointer',
                }}
              >
                ✓ שמור תזכורת
              </button>
            </div>
          </div>
        )}

        {/* Existing reminders list */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {reminders.map((rule) => {
            const isNoVote = rule.kind === 'reminder_no_vote';
            const isEditing = editingRuleId === rule.id;
            const selectedDayLabel = daysOptions.find(o => o.value === String(rule.daysBefore ?? 1))?.label || '';
            const fallbackLabel = isNoVote ? 'תזכורת לקבועים' : 'תזכורת למתלבטים';
            const currentLabel = rule.label || fallbackLabel;
            return (
              <div
                key={rule.id}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: 'rgba(255, 255, 255, 0.025)',
                  border: isEditing ? '1px solid rgba(59, 130, 246, 0.5)' : '1px solid var(--border)',
                  opacity: rule.enabled ? 1 : 0.55,
                  transition: 'opacity 0.2s',
                }}
              >
                {/* Top header row: Toggle, Target Audience Badge, Title / Edit Input, Edit & Delete */}
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: isEditing ? 0 : 1, minWidth: 0 }}>
                    <ToggleSwitch
                      checked={rule.enabled}
                      onChange={(checked) => handleToggleReminder(rule.id, checked)}
                      ariaLabel={currentLabel}
                    />
                    <span style={{
                      fontSize: 10,
                      padding: '2px 6px',
                      borderRadius: 4,
                      background: isNoVote ? 'rgba(59, 130, 246, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                      color: isNoVote ? '#93c5fd' : '#fcd34d',
                      fontWeight: 600,
                      flexShrink: 0,
                    }}>
                      {isNoVote ? 'לא הצביעו' : 'אעדכן'}
                    </span>
                    {!isEditing && (
                      <span style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: 'var(--text)',
                        lineHeight: 1.35,
                        wordBreak: 'break-word',
                      }}>
                        {currentLabel}
                      </span>
                    )}
                  </div>

                  {isEditing ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                      <input
                        type="text"
                        value={editingLabel}
                        onChange={(e) => setEditingLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleSaveEdit(rule.id);
                          if (e.key === 'Escape') handleCancelEdit();
                        }}
                        autoFocus
                        placeholder="שם תזכורת..."
                        style={{
                          flex: 1,
                          minWidth: 0,
                          background: '#111827',
                          border: '1px solid #3b82f6',
                          borderRadius: 6,
                          padding: '3px 8px',
                          fontSize: 12,
                          color: '#fff',
                          outline: 'none',
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveEdit(rule.id)}
                        style={{
                          background: 'rgba(16, 185, 129, 0.2)',
                          border: '1px solid rgba(16, 185, 129, 0.5)',
                          borderRadius: 6,
                          padding: '3px 8px',
                          fontSize: 11,
                          fontWeight: 600,
                          color: '#34d399',
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                        title="שמור שם"
                        aria-label="שמור שם"
                      >
                        ✓
                      </button>
                      <button
                        type="button"
                        onClick={handleCancelEdit}
                        style={{
                          background: 'rgba(255, 255, 255, 0.05)',
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                          padding: '3px 8px',
                          fontSize: 11,
                          color: 'var(--text-muted)',
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                        title="בטל עריכה"
                        aria-label="בטל עריכה"
                      >
                        ✕
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        onClick={() => handleStartEdit(rule)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--text-muted)',
                          cursor: 'pointer',
                          fontSize: 13,
                          padding: '4px',
                          borderRadius: 4,
                          lineHeight: 1,
                        }}
                        title="ערוך שם"
                        aria-label="ערוך שם"
                      >
                        ✏️
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteReminder(rule.id)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--text-muted)',
                          cursor: 'pointer',
                          fontSize: 15,
                          padding: '4px',
                          borderRadius: 4,
                          lineHeight: 1,
                        }}
                        title="מחק תזכורת"
                        aria-label="מחק תזכורת"
                      >
                        🗑️
                      </button>
                    </div>
                  )}
                </div>

                {/* Bottom timing controls row: Days before (StyledSelect) and Time24Picker */}
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  paddingTop: 6,
                  borderTop: '1px solid rgba(255, 255, 255, 0.05)',
                }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <StyledSelect<string>
                      value={String(rule.daysBefore ?? 1)}
                      onChange={(nextVal) => handleReminderDaysChange(rule.id, Number(nextVal))}
                      options={daysOptions}
                      size="sm"
                      triggerLabel={`📅 ${selectedDayLabel}`}
                      fullWidth
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>שעה:</span>
                    <Time24Picker
                      value={rule.time}
                      onChange={(nextTime) => handleReminderTimeChange(rule.id, nextTime)}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ height: 1, background: 'var(--border)', margin: '12px 0 8px' }} />

      {/* Auto-create-poll schedule (migration 050). Off by default. When
          on, the next admin to load the Schedule tab at-or-after the
          configured weekly time will see the poll auto-open with this
          group's defaults. */}
      <div style={rowStyle}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
            🗓 {t('schedule.config.autoCreateEnabled')}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.5 }}>
            {t('schedule.config.autoCreateHelper')}
          </div>
        </div>
        <ToggleSwitch
          checked={autoCreateEnabled}
          onChange={handleAutoCreateEnabled}
          ariaLabel={t('schedule.config.autoCreateEnabled')}
        />
      </div>

      <div style={{
        opacity: autoCreateEnabled ? 1 : 0.55,
        pointerEvents: autoCreateEnabled ? 'auto' : 'none',
        transition: 'opacity 0.15s ease',
      }}>
        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
          {t('schedule.config.autoCreateDay')}
        </div>
        {/* Single-row day picker — flex:1 on each chip plus flexWrap:nowrap
            guarantees all 7 chips share the width evenly on any viewport,
            even narrow phones where ש (the widest Hebrew weekday letter)
            previously pushed the last chip onto a second row. */}
        <div style={{ display: 'flex', flexWrap: 'nowrap', gap: 4, marginBottom: 10 }}>
          {[0, 1, 2, 3, 4, 5, 6].map(day => {
            const labelKey = (
              ['settings.game.sun', 'settings.game.mon', 'settings.game.tue',
                'settings.game.wed', 'settings.game.thu', 'settings.game.fri',
                'settings.game.sat'] as const
            )[day];
            const isSelected = autoCreateDay === day;
            return (
              <button
                key={day}
                onClick={() => handleAutoCreateDay(day)}
                style={{
                  flex: 1,
                  padding: '6px 4px', borderRadius: 8,
                  fontSize: 13, fontWeight: isSelected ? 700 : 500,
                  background: isSelected ? 'var(--primary)' : 'rgba(255,255,255,0.04)',
                  color: isSelected ? '#fff' : 'var(--text-muted)',
                  border: `1px solid ${isSelected ? 'var(--primary)' : 'rgba(255,255,255,0.08)'}`,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                  minWidth: 0,
                  textAlign: 'center',
                }}
              >
                {t(labelKey)}
              </button>
            );
          })}
        </div>

        <div style={{
          display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
        }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {t('schedule.config.autoCreateTime')}
          </div>
          <Time24Picker value={autoCreateTime} onChange={handleAutoCreateTime} />
        </div>
      </div>
    </div>
  );
}

// ─── 24-hour Time Picker ───
// Native <input type="time"> falls back to OS locale on Chromium/Edge and
// happily renders 12-hour AM/PM regardless of the `lang` attribute. This
// component forces a guaranteed 24-hour HH:MM picker via two free-typed
// number inputs (clamped + padded on blur).

interface Time24PickerProps {
  value: string; // "HH:MM" 24h
  onChange: (next: string) => void;
}

function Time24Picker({ value, onChange }: Time24PickerProps) {
  const pad = (n: number) => n.toString().padStart(2, '0');
  const [hStr = '21', mStr = '00'] = (value || '21:00').split(':');
  const validHour = Math.max(0, Math.min(23, parseInt(hStr, 10) || 0));
  const validMinute = Math.max(0, Math.min(59, parseInt(mStr, 10) || 0));

  // Local draft state lets the user type freely (e.g. type "1" then "9" to
  // mean 19 — without React snapping the field to "01" mid-stream). We
  // also emit valid values immediately on change (tracking our own emit
  // via ref so the sync effect doesn't snap the draft mid-typing) so
  // clicking Save without blurring first still submits the typed time.
  const [hourDraft, setHourDraft] = useState(pad(validHour));
  const [minuteDraft, setMinuteDraft] = useState(pad(validMinute));
  const lastEmittedRef = useRef<string | null>(null);

  // Re-sync drafts when the parent's value changes externally (e.g. a
  // settings reload). We deliberately depend only on `value`.
  useEffect(() => {
    if (lastEmittedRef.current === value) {
      lastEmittedRef.current = null;
      return;
    }
    setHourDraft(pad(validHour));
    setMinuteDraft(pad(validMinute));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const emit = (h: number, m: number) => {
    const next = `${pad(h)}:${pad(m)}`;
    lastEmittedRef.current = next;
    onChange(next);
  };

  const commitHour = () => {
    const n = Math.max(0, Math.min(23, parseInt(hourDraft, 10) || 0));
    setHourDraft(pad(n));
    if (n !== validHour) emit(n, validMinute);
  };
  const commitMinute = () => {
    const n = Math.max(0, Math.min(59, parseInt(minuteDraft, 10) || 0));
    setMinuteDraft(pad(n));
    if (n !== validMinute) emit(validHour, n);
  };

  const numInputStyle: React.CSSProperties = {
    ...inputBase,
    width: 44, padding: '8px 6px', textAlign: 'center',
  };

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 4, flex: 'none',
      direction: 'ltr', // time renders as HH:MM regardless of parent direction
    }}>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={2}
        value={hourDraft}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^0-9]/g, '');
          setHourDraft(raw);
          if (raw.length > 0) {
            const h = Math.max(0, Math.min(23, parseInt(raw, 10) || 0));
            const m = Math.max(0, Math.min(59, parseInt(minuteDraft, 10) || 0));
            emit(h, m);
          }
        }}
        onBlur={commitHour}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        onFocus={(e) => e.target.select()}
        style={numInputStyle}
        aria-label="שעה"
        placeholder="00"
      />
      <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>:</span>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={2}
        value={minuteDraft}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^0-9]/g, '');
          setMinuteDraft(raw);
          if (raw.length > 0) {
            const h = Math.max(0, Math.min(23, parseInt(hourDraft, 10) || 0));
            const m = Math.max(0, Math.min(59, parseInt(raw, 10) || 0));
            emit(h, m);
          }
        }}
        onBlur={commitMinute}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        onFocus={(e) => e.target.select()}
        style={numInputStyle}
        aria-label="דקה"
        placeholder="00"
      />
    </div>
  );
}

// ─── Shared inline styles ───

const inputBase: React.CSSProperties = {
  padding: '8px 10px', borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--surface)', color: 'var(--text)', fontSize: 13, width: '100%',
};

// Narrow variant for 1–3 digit numeric fields (target, delay, maybe-hold) so
// they don't render as oversized full-width boxes in the config grid.
const compactInput: React.CSSProperties = { ...inputBase, width: 90 };

// Soft / light-green outlined button — matches the existing pill style
// used elsewhere in the app (e.g. the Schedule tab pill in the settings nav).
const lightGreenBtn: React.CSSProperties = {
  padding: '6px 12px', borderRadius: 6,
  border: '1px solid rgba(16, 185, 129, 0.4)',
  background: 'rgba(16, 185, 129, 0.15)',
  color: '#34d399',
  fontSize: 13, fontWeight: 500, cursor: 'pointer',
};
