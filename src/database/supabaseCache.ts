import { supabase } from './supabaseClient';
import type { RealtimeChannel } from '@supabase/supabase-js';
import type { Player, Game, GamePlayer, ChipValue, Settings, SharedExpense, GameForecast, PendingForecast, PaidSettlement, AppNotification, PlayerTraits, GamePoll, GamePollDate, GamePollVote, GamePollStatus, RsvpResponse, ComicScript, ComicStyleKey, ScheduleEmailKind, PollReminderRule } from '../types';
import type { ChronicleEntry, GraphInsightsEntry } from './storage';
import { isObserverMode } from '../auth/observerMode';

// ── Cache state ──

interface CacheState {
  groupId: string;
  data: Map<string, unknown>;
  ttsPools: Map<string, { pool: unknown; model?: string }>;
  playerTraits: Map<string, PlayerTraits>;
  initialized: boolean;
}

let state: CacheState | null = null;
let realtimeChannel: RealtimeChannel | null = null;
let realtimeRefreshTimer: ReturnType<typeof setTimeout> | null = null;

// ── Supabase → App format mappers ──

function toPlayer(row: Record<string, unknown>): Player {
  return {
    id: row.id as string,
    name: row.name as string,
    type: (row.type as Player['type']) || 'permanent',
    gender: (row.gender as Player['gender']) || 'male',
    createdAt: row.created_at as string,
  };
}

function toGame(row: Record<string, unknown>): Game {
  const game: Game = {
    id: row.id as string,
    date: row.date as string,
    status: row.status as Game['status'],
    createdAt: row.created_at as string,
  };
  if (row.location) {
    game.location = (row.location as string).trim();
  }
  if (row.chip_gap != null) game.chipGap = Number(row.chip_gap);
  if (row.chip_gap_per_player != null) game.chipGapPerPlayer = Number(row.chip_gap_per_player);
  if (row.ai_summary) game.aiSummary = row.ai_summary as string;
  if (row.ai_summary_model) game.aiSummaryModel = row.ai_summary_model as string;
  if (row.pre_game_teaser) game.preGameTeaser = row.pre_game_teaser as string;
  if (row.forecast_comment) game.forecastComment = row.forecast_comment as string;
  if (row.forecast_accuracy) game.forecastAccuracy = row.forecast_accuracy as Game['forecastAccuracy'];
  if (row.comic_url) game.comicUrl = row.comic_url as string;
  if (row.comic_script) game.comicScript = row.comic_script as ComicScript;
  if (row.comic_style) game.comicStyle = row.comic_style as ComicStyleKey;
  if (row.comic_generated_at) game.comicGeneratedAt = row.comic_generated_at as string;
  return game;
}

function toGamePlayer(row: Record<string, unknown>): GamePlayer {
  // entry_mode + total_chip_count come from migration 080. Default
  // entryMode to 'color' so cached snapshots taken before the column
  // existed (e.g. older PWA install resuming) still hydrate cleanly
  // — they'll just see today's color flow until the next refresh.
  const rawEntryMode = row.entry_mode as string | undefined;
  const entryMode: 'color' | 'total' = rawEntryMode === 'total' ? 'total' : 'color';
  const rawTotal = row.total_chip_count as number | string | null | undefined;
  return {
    id: row.id as string,
    gameId: row.game_id as string,
    playerId: row.player_id as string,
    playerName: row.player_name as string,
    rebuys: Number(row.rebuys),
    chipCounts: (row.chip_counts as Record<string, number>) || {},
    finalValue: Number(row.final_value),
    profit: Number(row.profit),
    entryMode,
    totalChipCount: rawTotal == null ? null : Number(rawTotal),
  };
}

function toChipValue(row: Record<string, unknown>): ChipValue {
  return {
    id: row.id as string,
    color: row.color as string,
    value: Number(row.value),
    displayColor: row.display_color as string,
    selfieBase64: (row.selfie_base64 as string | null | undefined) ?? null,
    selfieDominantHex: (row.selfie_dominant_hex as string | null | undefined) ?? null,
  };
}

function toSettings(row: Record<string, unknown>): Settings {
  const rawLocs = (row.locations as string[]) || [];
  const locations = Array.from(new Set(rawLocs.map(l => l.trim())));
  const s: Settings = {
    rebuyValue: Number(row.rebuy_value),
    chipsPerRebuy: Number(row.chips_per_rebuy),
    minTransfer: Number(row.min_transfer),
    gameNightDays: (row.game_night_days as number[]) || [4, 6],
    locations,
    blockedTransfers: (row.blocked_transfers as Settings['blockedTransfers']) || [],
  };
  // location_addresses (migration 094) — name→address map. Tolerate the
  // key being missing on older cache snapshots / pre-094 reads.
  if (row.location_addresses && typeof row.location_addresses === 'object') {
    s.locationAddresses = { ...(row.location_addresses as Record<string, string>) };
  }
  // location_notes (migration 095) — name→free-text arrival details map.
  if (row.location_notes && typeof row.location_notes === 'object') {
    s.locationNotes = { ...(row.location_notes as Record<string, string>) };
  }
  if (row.gemini_api_key) s.geminiApiKey = row.gemini_api_key as string;
  if (row.elevenlabs_api_key) s.elevenlabsApiKey = row.elevenlabs_api_key as string;
  if (row.language) s.language = row.language as 'he' | 'en';
  if (row.schedule_emails_enabled != null) s.scheduleEmailsEnabled = row.schedule_emails_enabled === true;
  // Default push to true if column is missing/null (matches DB default)
  s.schedulePushEnabled = row.schedule_push_enabled == null ? true : row.schedule_push_enabled === true;
  // schedule_email_kinds (migration 090) — JSONB per-event allowlist.
  // Tolerate missing key on pre-090 deployments (older cache snapshots).
  // Only treat explicit `false` as off so a missing key defaults to ON,
  // matching the DB-side default of `{all true}`. Layered on top of the
  // master toggle in scheduleNotifications.ts / notification-worker.ts.
  if (row.schedule_email_kinds && typeof row.schedule_email_kinds === 'object') {
    const raw = row.schedule_email_kinds as Record<string, unknown>;
    const kinds: Partial<Record<ScheduleEmailKind, boolean>> = {};
    const allKinds: ScheduleEmailKind[] = [
      'creation', 'expanded', 'confirmed', 'target_filled',
      'cancellation', 'reminder',
    ];
    for (const k of allKinds) {
      if (typeof raw[k] === 'boolean') kinds[k] = raw[k] as boolean;
    }
    s.scheduleEmailKinds = kinds;
  }
  // Schedule defaults — fall back to hardcoded constants when columns are
  // missing (older DB) so the UI never crashes during migration windows.
  if (row.schedule_default_target != null) s.scheduleDefaultTarget = Number(row.schedule_default_target);
  if (row.schedule_default_delay_hours != null) s.scheduleDefaultDelayHours = Number(row.schedule_default_delay_hours);
  if (row.schedule_default_maybe_hold_hours != null) s.scheduleDefaultMaybeHoldHours = Number(row.schedule_default_maybe_hold_hours);
  if (row.schedule_default_time != null) s.scheduleDefaultTime = String(row.schedule_default_time);
  if (row.schedule_default_allow_maybe != null) s.scheduleDefaultAllowMaybe = row.schedule_default_allow_maybe === true;
  if (row.schedule_reminder_evening_time != null) s.scheduleReminderEveningTime = String(row.schedule_reminder_evening_time);
  if (row.schedule_reminder_noon_time != null) s.scheduleReminderNoonTime = String(row.schedule_reminder_noon_time);
  if (Array.isArray(row.schedule_reminders_config)) {
    s.scheduleRemindersConfig = row.schedule_reminders_config as PollReminderRule[];
  }
  // Auto-create-poll schedule (migration 050). All columns NOT NULL with
  // server-side defaults, but tolerate missing keys so the mapper works
  // during the migration window.
  if (row.schedule_auto_create_enabled != null) s.scheduleAutoCreateEnabled = row.schedule_auto_create_enabled === true;
  if (row.schedule_auto_create_day != null) s.scheduleAutoCreateDay = Number(row.schedule_auto_create_day);
  if (row.schedule_auto_create_time != null) s.scheduleAutoCreateTime = String(row.schedule_auto_create_time);
  if (row.schedule_auto_created_at != null) s.scheduleAutoCreatedAt = String(row.schedule_auto_created_at);
  // chip_color_order (migration 060) — nullable JSONB array of chip_values.id.
  // Tolerate missing keys so the mapper works during pre-060 deployments.
  if (Array.isArray(row.chip_color_order)) {
    s.chipColorOrder = (row.chip_color_order as unknown[])
      .filter((id): id is string => typeof id === 'string');
  }
  // share_chip_photos (migration 069) — owner opt-in for uploading
  // chip-counting feedback photos to private storage. Tolerate
  // missing key on pre-069 deployments (defaults to false at the
  // DB level but the column may not exist if the cache loaded
  // before the migration applied).
  if (typeof row.share_chip_photos === 'boolean') {
    s.shareChipPhotos = row.share_chip_photos;
  }
  // chip_entry_default_mode (migration 080) — group default for the
  // BIG-tap mode on each player tile in chip entry. Tolerate
  // missing key on pre-080 deployments (mapper falls through to
  // 'color' which is the DB-side default and today's behavior).
  if (row.chip_entry_default_mode === 'total' || row.chip_entry_default_mode === 'color') {
    s.chipEntryDefaultMode = row.chip_entry_default_mode;
  }
  return s;
}

function toSharedExpense(row: Record<string, unknown>): SharedExpense {
  return {
    id: row.id as string,
    description: row.description as string,
    paidBy: (row.paid_by as string) || '',
    paidByName: (row.paid_by_name as string) || '',
    amount: Number(row.amount),
    participants: (row.participants as string[]) || [],
    participantNames: (row.participant_names as string[]) || [],
    createdAt: row.created_at as string,
  };
}

function toForecast(row: Record<string, unknown>): GameForecast {
  return {
    playerName: row.player_name as string,
    expectedProfit: Number(row.expected_profit),
    highlight: row.highlight as string | undefined,
    sentence: row.sentence as string | undefined,
    isSurprise: row.is_surprise as boolean | undefined,
  };
}

function toGamePollDate(row: Record<string, unknown>): GamePollDate {
  return {
    id: row.id as string,
    pollId: row.poll_id as string,
    proposedDate: row.proposed_date as string,
    proposedTime: (row.proposed_time as string | null) ?? null,
    location: (row.location as string | null) ?? null,
    createdAt: row.created_at as string,
    // Migration 086: nullable. Pre-086 deployments simply lack this
    // column on the row → defaults to null and the disabled-tile UI
    // stays off, matching old behavior.
    disabledAt: (row.disabled_at as string | null) ?? null,
  };
}

function toGamePollVote(row: Record<string, unknown>): GamePollVote {
  // created_at fell back to voted_at if the column hasn't been migrated
  // yet (pre-029 deployments). Once 029 is applied this branch never hits.
  const createdAt = (row.created_at as string | null) ?? (row.voted_at as string);
  return {
    id: row.id as string,
    pollId: row.poll_id as string,
    dateId: row.date_id as string,
    playerId: row.player_id as string,
    userId: (row.user_id as string | null) ?? null,
    response: row.response as RsvpResponse,
    comment: (row.comment as string | null) ?? null,
    votedAt: row.voted_at as string,
    createdAt,
    castByUserId: (row.cast_by_user_id as string | null) ?? null,
    isPreferred: row.is_preferred === true,
  };
}

function toGamePoll(row: Record<string, unknown>): GamePoll {
  return {
    id: row.id as string,
    groupId: row.group_id as string,
    createdBy: row.created_by as string,
    createdAt: row.created_at as string,
    status: row.status as GamePollStatus,
    targetPlayerCount: Number(row.target_player_count),
    expansionDelayHours: Number(row.expansion_delay_hours),
    maybeHoldHours: row.maybe_hold_hours != null ? Number(row.maybe_hold_hours) : 48,
    expandedAt: (row.expanded_at as string | null) ?? null,
    confirmedDateId: (row.confirmed_date_id as string | null) ?? null,
    confirmedAt: (row.confirmed_at as string | null) ?? null,
    confirmedGameId: (row.confirmed_game_id as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    defaultLocation: row.default_location
      ? (row.default_location as string).trim()
      : null,
    allowMaybe: row.allow_maybe !== false,
    cancellationReason: (row.cancellation_reason as string | null) ?? null,
    votingLockedAt: (row.voting_locked_at as string | null) ?? null,
    shareSlug: (row.share_slug as string | null) ?? null,
    creationNotificationsSentAt: (row.creation_notifications_sent_at as string | null) ?? null,
    expandedNotificationsSentAt: (row.expanded_notifications_sent_at as string | null) ?? null,
    confirmedNotificationsSentAt: (row.confirmed_notifications_sent_at as string | null) ?? null,
    cancellationNotificationsSentAt: (row.cancellation_notifications_sent_at as string | null) ?? null,
    targetFilledNotificationsSentAt: (row.target_filled_notifications_sent_at as string | null) ?? null,
    createdSource: (row.created_source as 'admin' | 'auto') ?? 'admin',
    createdByName: (row.created_by_name as string | null) ?? null,
    reminderEveningTime: (row.reminder_evening_time as string | null) ?? '18:00',
    dates: [],
    votes: [],
  };
}

function toPendingForecast(row: Record<string, unknown>): PendingForecast {
  const pf: PendingForecast = {
    id: row.id as string,
    createdAt: row.created_at as string,
    playerIds: (row.player_ids as string[]) || [],
    forecasts: (row.forecasts as GameForecast[]) || [],
  };
  if (row.linked_game_id) pf.linkedGameId = row.linked_game_id as string;
  if (row.pre_game_teaser) pf.preGameTeaser = row.pre_game_teaser as string;
  if (row.ai_model) pf.aiModel = row.ai_model as string;
  if (row.published != null) pf.published = row.published as boolean;
  if (row.location) {
    pf.location = (row.location as string).trim();
  }
  return pf;
}

// ── App → Supabase format mappers ──

function playerToRow(p: Player, groupId: string) {
  return {
    id: p.id,
    group_id: groupId,
    name: p.name,
    type: p.type,
    gender: p.gender,
    created_at: p.createdAt,
  };
}

function gameToRow(g: Game, groupId: string): Record<string, unknown> {
  // Always-present columns: identity + status fields every game has from
  // the moment of creation. Safe to always include.
  const row: Record<string, unknown> = {
    id: g.id,
    group_id: groupId,
    date: g.date,
    status: g.status,
    created_at: g.createdAt,
  };

  // CRITICAL — multi-device safety: optional columns are only included
  // when the local Game object actually has them set. If we wrote `null`
  // whenever local was undefined, a stale cache on another device/tab
  // could clobber a freshly-saved AI summary (or location, chip_gap, etc.)
  // just by upserting some unrelated game change. Postgres-on-conflict
  // UPDATE only touches columns present in the payload, so omitting them
  // keeps the existing DB value intact.
  //
  // `toGame` sets these only when DB has a non-null value, so:
  //   - undefined locally  ⇒  not loaded yet  ⇒  omit (preserve DB)
  //   - empty string/null  ⇒  user cleared    ⇒  send null
  //   - real value         ⇒  send value
  if (g.location !== undefined) {
    row.location = g.location ? g.location.trim() : null;
  }
  if (g.chipGap !== undefined) row.chip_gap = g.chipGap ?? null;
  if (g.chipGapPerPlayer !== undefined) row.chip_gap_per_player = g.chipGapPerPlayer ?? null;
  if (g.aiSummary !== undefined) row.ai_summary = g.aiSummary || null;
  if (g.aiSummaryModel !== undefined) row.ai_summary_model = g.aiSummaryModel || null;
  if (g.preGameTeaser !== undefined) row.pre_game_teaser = g.preGameTeaser || null;
  if (g.forecastComment !== undefined) row.forecast_comment = g.forecastComment || null;
  if (g.forecastAccuracy !== undefined) row.forecast_accuracy = g.forecastAccuracy || null;
  if (g.comicUrl !== undefined) row.comic_url = g.comicUrl || null;
  if (g.comicScript !== undefined) row.comic_script = g.comicScript || null;
  if (g.comicStyle !== undefined) row.comic_style = g.comicStyle || null;
  if (g.comicGeneratedAt !== undefined) row.comic_generated_at = g.comicGeneratedAt || null;
  return row;
}

function gamePlayerToRow(gp: GamePlayer) {
  return {
    id: gp.id,
    game_id: gp.gameId,
    player_id: gp.playerId,
    player_name: gp.playerName,
    rebuys: gp.rebuys,
    chip_counts: gp.chipCounts,
    final_value: gp.finalValue,
    profit: gp.profit,
    // Migration 080. Default to 'color' if a stale in-memory object
    // ever reaches the writer without entryMode set — protects from
    // partial-shape migration bugs (would otherwise hit the CHECK
    // constraint on the column).
    entry_mode: gp.entryMode === 'total' ? 'total' : 'color',
    total_chip_count: gp.totalChipCount ?? null,
  };
}

function chipValueToRow(cv: ChipValue, groupId: string) {
  return {
    id: cv.id,
    group_id: groupId,
    color: cv.color,
    value: cv.value,
    display_color: cv.displayColor,
    selfie_base64: cv.selfieBase64 ?? null,
    selfie_dominant_hex: cv.selfieDominantHex ?? null,
  };
}

function settingsToRow(s: Settings, groupId: string) {
  const normLocations = s.locations
    ? Array.from(new Set(s.locations.map(l => l.trim())))
    : s.locations;
  const normAddresses = s.locationAddresses ? { ...s.locationAddresses } : {};
  const normNotes = s.locationNotes ? { ...s.locationNotes } : {};

  return {
    group_id: groupId,
    rebuy_value: s.rebuyValue,
    chips_per_rebuy: s.chipsPerRebuy,
    min_transfer: s.minTransfer,
    game_night_days: s.gameNightDays,
    locations: normLocations,
    // location_addresses (migration 094). Send '{}' rather than null so
    // the column always holds a valid object; PostgREST on-conflict only
    // touches it when present, matching the locations/blocked_transfers
    // pattern above.
    location_addresses: normAddresses,
    // location_notes (migration 095) — same pattern as addresses above.
    location_notes: normNotes,
    blocked_transfers: s.blockedTransfers,
    gemini_api_key: s.geminiApiKey || null,
    elevenlabs_api_key: s.elevenlabsApiKey || null,
    language: s.language || 'he',
    schedule_emails_enabled: s.scheduleEmailsEnabled ?? false,
    schedule_push_enabled: s.schedulePushEnabled ?? true,
    // schedule_email_kinds (migration 090) is INTENTIONALLY OMITTED here.
    //
    // Until v6.8.7 this row used to include the full 7-key JSONB blob from
    // the in-memory Settings snapshot. That serialised local state on every
    // settings upsert (push toggle, default target, auto-create time, …),
    // which meant a stale admin session — e.g. an admin who opened Settings
    // before another admin's per-kind toggle had echoed via realtime — would
    // silently overwrite the freshly-flipped JSONB on their next save. Two
    // admins both editing settings concurrently could cancel each other's
    // per-kind choices with no error, no warning, no audit trail. We
    // suspect this caused the 19:48 IL May-21 `creation` email blast Lior
    // received despite his recollection that `creation` was off.
    //
    // Migration 092 introduces `update_schedule_email_kind(group_id, kind,
    // value)`, an atomic single-key RPC that does `jsonb_set` server-side.
    // ScheduleTab calls that RPC directly for per-kind toggles. The generic
    // settings upsert no longer touches the column at all, so unrelated
    // settings writes cannot stomp it under any circumstance — even if a
    // brand-new field is added to Settings tomorrow.
    //
    // Note: omitting a column from an UPSERT payload means PostgREST simply
    // doesn't include it in the UPDATE part of the ON CONFLICT — the
    // existing value on the row is preserved. (Verified empirically on the
    // live DB before shipping.)
    schedule_default_target: s.scheduleDefaultTarget ?? 7,
    schedule_default_delay_hours: s.scheduleDefaultDelayHours ?? 48,
    schedule_default_maybe_hold_hours: s.scheduleDefaultMaybeHoldHours ?? 48,
    schedule_default_time: s.scheduleDefaultTime ?? '21:00',
    schedule_default_allow_maybe: s.scheduleDefaultAllowMaybe ?? true,
    schedule_reminder_evening_time: s.scheduleReminderEveningTime ?? '18:00',
    schedule_reminder_noon_time: s.scheduleReminderNoonTime ?? '12:00',
    schedule_reminders_config: s.scheduleRemindersConfig ?? null,
    schedule_auto_create_enabled: s.scheduleAutoCreateEnabled ?? false,
    schedule_auto_create_day: s.scheduleAutoCreateDay ?? 0,
    schedule_auto_create_time: s.scheduleAutoCreateTime ?? '18:00',
    schedule_auto_created_at: s.scheduleAutoCreatedAt ?? null,
    // chip_color_order (migration 060) — null when not configured;
    // empty array also serialises to null so we don't store noise.
    chip_color_order: s.chipColorOrder && s.chipColorOrder.length > 0 ? s.chipColorOrder : null,
    // share_chip_photos (migration 069) — owner opt-in. Default false
    // matches the DB column default; explicit `false` is sent so an
    // owner who toggles it OFF after having toggled ON actually
    // persists the OFF state.
    share_chip_photos: s.shareChipPhotos === true,
    // chip_entry_default_mode (migration 080) — group default for the
    // BIG-tap mode in chip entry. Always send a concrete value so the
    // CHECK constraint on the column is satisfied even when the
    // in-memory Settings object came from a pre-080 cache snapshot.
    chip_entry_default_mode: s.chipEntryDefaultMode === 'total' ? 'total' : 'color',
  };
}

// ── Storage key mapping ──

const STORAGE_KEYS = {
  PLAYERS: 'poker_players',
  GAMES: 'poker_games',
  GAME_PLAYERS: 'poker_game_players',
  CHIP_VALUES: 'poker_chip_values',
  SETTINGS: 'poker_settings',
  PENDING_FORECAST: 'poker_pending_forecast',
  GAME_POLLS: 'poker_game_polls',
};

const CHRONICLE_KEY = 'poker_chronicle_profiles';
const GRAPH_INSIGHTS_KEY = 'poker_graph_insights';

// ── Local-write tracking (race protection) ──
//
// Realtime echoes of `games` upserts trigger a full refetch which then
// REPLACES local memory wholesale. If a user has just made a local write
// (e.g. saveGameAiSummary, saveGameComic) that hasn't yet been flushed to
// Supabase, the refetch can race and overwrite the not-yet-synced fields
// — the user sees their AI summary / comic vanish back to the old value.
//
// Fix: every save that modifies a single game row registers a timestamp
// here, and refreshGroups({games}) preserves local copies of any game
// whose last-local-write is within the protection window. After a successful
// upsert the timestamps are cleared, so subsequent realtime echoes can
// authoritatively replace local memory.
const PRESERVE_WINDOW_MS = 15_000;
const gameLocalWriteAt = new Map<string, number>();

/**
 * Mark a single game row as having a pending local write. Call this from
 * any save fn in storage.ts that mutates a specific game's column(s).
 */
export function markGameLocallyWritten(gameId: string): void {
  gameLocalWriteAt.set(gameId, Date.now());
}

function clearLocalWriteMarker(gameId: string): void {
  gameLocalWriteAt.delete(gameId);
}

function hasRecentLocalWrite(gameId: string): boolean {
  const at = gameLocalWriteAt.get(gameId);
  if (!at) return false;
  return Date.now() - at < PRESERVE_WINDOW_MS;
}

// ── Per-game GAME_PLAYERS write tracking (v6.8.9) ──
//
// History: the GAME_PLAYERS sync used to upsert EVERY game_player in
// local memory on every flush — 1,741 rows for an established Poker
// Night account. On a mobile network, that batch reliably failed (size
// + 1,741 zero-sum trigger invocations); the failure was silently
// console-logged via logSyncError; and the user navigated on with a
// game in DB but no roster. Two consecutive weekly games (May 20 + May
// 31) hit this path → "0 שחקנים • 0 קניות" in History. Restoration
// from the auto game-end backup got the data back, but the underlying
// reliability bug stayed.
//
// Fix: track per-gameId timestamps for any local GAME_PLAYERS write,
// and scope the upsert in pushToSupabase to only those games. A new-
// game flush goes from 1,741 rows to ~7. Chip-entry submit goes from
// 1,741 rows to ~7. Smaller batch = orders-of-magnitude lower failure
// rate, AND failures now propagate (the GAME_PLAYERS push now throws
// on Supabase error like the GAMES push, so flushGameCompletion /
// flushGameCreation can be properly awaited & error-handled by the
// UI). Defense in depth: migration 091 blocks completion with 0
// players at the DB layer.
const gamePlayersLocalWriteAt = new Map<string, number>();

/**
 * Mark a game's game_players rows as having a pending local write.
 * Call this from any storage.ts function that mutates the game_players
 * array (createGame, addPlayerToGame, updateGamePlayerChips, etc.).
 * Without this marker the scoped upsert in pushToSupabase will skip
 * the game's rows on the next flush → silent data loss.
 */
export function markGamePlayersLocallyWritten(gameId: string): void {
  gamePlayersLocalWriteAt.set(gameId, Date.now());
}

function clearGamePlayersLocalWriteMarker(gameId: string): void {
  gamePlayersLocalWriteAt.delete(gameId);
}

function hasRecentGamePlayersLocalWrite(gameId: string): boolean {
  const at = gamePlayersLocalWriteAt.get(gameId);
  if (!at) return false;
  return Date.now() - at < PRESERVE_WINDOW_MS;
}

/**
 * Race protection for state.data.GAME_PLAYERS during realtime refresh.
 *
 * A realtime echo of an unrelated games-table change triggers a full
 * refresh which would otherwise REPLACE state.data.GAME_PLAYERS with
 * the server's view. If chip entry (or any other gp mutator) is mid-
 * flight on the local device, the not-yet-synced rows get clobbered
 * by the older server snapshot.
 *
 * This helper merges the fetched rows with locally-preserved copies
 * for any gameId with a recent local write. Same idea as the games-
 * row preservation block below it — extended to the gp array so the
 * v6.8.9 scoped-upsert flow can't race the realtime refresh.
 */
function mergeGamePlayersPreservingLocal(fetched: GamePlayer[]): GamePlayer[] {
  if (!state || gamePlayersLocalWriteAt.size === 0) return fetched;
  const protectedIds = new Set<string>();
  for (const gameId of gamePlayersLocalWriteAt.keys()) {
    if (hasRecentGamePlayersLocalWrite(gameId)) protectedIds.add(gameId);
  }
  if (protectedIds.size === 0) return fetched;
  const oldGps = (state.data.get(STORAGE_KEYS.GAME_PLAYERS) as GamePlayer[] | undefined) || [];
  const localProtected = oldGps.filter(gp => protectedIds.has(gp.gameId));
  if (localProtected.length === 0) return fetched;
  const filteredFetched = fetched.filter(gp => !protectedIds.has(gp.gameId));
  console.log(`[cache] Preserving ${localProtected.length} local game_players across ${protectedIds.size} games (pending sync within ${PRESERVE_WINDOW_MS}ms)`);
  return [...filteredFetched, ...localProtected];
}

// ── Debounced sync ──

const syncTimers = new Map<string, ReturnType<typeof setTimeout>>();

function debouncedSync(key: string) {
  const existing = syncTimers.get(key);
  if (existing) clearTimeout(existing);
  syncTimers.set(key, setTimeout(() => {
    syncTimers.delete(key);
    pushToSupabase(key).catch(err => console.warn(`Supabase sync failed for ${key}:`, err));
  }, 300));
}

export async function flushSync(key: string): Promise<void> {
  const existing = syncTimers.get(key);
  if (existing) {
    clearTimeout(existing);
    syncTimers.delete(key);
  }
  await pushToSupabase(key);
}

/**
 * Flush ALL pending debounced syncs immediately. Designed to be called
 * from `pagehide` / `visibilitychange:hidden` so a backgrounded mobile
 * tab can persist any in-flight writes before the OS suspends us.
 *
 * Returns once every pending sync has either succeeded or failed —
 * callers should NOT await this (browsers won't wait), they should fire
 * it and let it complete in the background.
 */
export function flushAllPendingSyncs(): void {
  if (syncTimers.size === 0) return;
  const keys = Array.from(syncTimers.keys());
  for (const key of keys) {
    const t = syncTimers.get(key);
    if (t) {
      clearTimeout(t);
      syncTimers.delete(key);
    }
  }
  // Fire-and-forget: pagehide doesn't reliably await async work, but the
  // request will still go out via the normal fetch path.
  for (const key of keys) {
    pushToSupabase(key).catch(err =>
      console.warn(`[cache] flush-on-hide failed for ${key}:`, err),
    );
  }
}

// ── Push changes to Supabase ──

function logSyncError(table: string, op: string, error: { message: string }) {
  console.warn(`Sync failed [${table}/${op}]:`, error.message);
}

async function pushToSupabase(key: string) {
  if (!state) return;
  // Observer-mode kill switch — defence in depth against a class of
  // silent data-destruction bugs where a super admin observing a
  // group via GroupSwitcher inadvertently writes to that group.
  // The `super_admins_full_access` RLS policy grants ALL operations
  // on every group-isolated table to super admins, so RLS is NOT
  // the safety net here — the only thing keeping cross-group writes
  // from happening is what the client chooses to send. Everything
  // that mutates Supabase from the client funnels through this
  // function (the cache is the single write path), so blocking
  // here guarantees no STORAGE_KEYS-driven write reaches Supabase
  // in observer mode regardless of which screen / hook / handler
  // initiated the cacheSet that triggered it. Read paths
  // (fetchAllRows, supabase.from().select(), RPC reads) are
  // unaffected — observers still see real values, they just can't
  // write them back. See migration 082 header for the original
  // settings-wipe regression that motivated this layer.
  if (isObserverMode()) {
    console.warn(`[cache] write skipped (${key}) — observer mode is read-only`);
    return;
  }
  const gid = state.groupId;

  switch (key) {
    case STORAGE_KEYS.PLAYERS: {
      // Upsert-only sync — never garbage-collect server rows from the local
      // list. Local cache is allowed to be incomplete (partial fetch / stale
      // tab / pre-init device / a 1000-row PostgREST clamp on a child query),
      // and using "anything on the server I don't recognise is garbage"
      // semantics turns every such window into a destructive cascade for
      // everyone in the group. Explicit deletes ride directly on the user
      // action that asked for the delete (`deletePlayer`) — see storage.ts.
      const players = (state.data.get(key) as Player[]) || [];
      const rows = players.map(p => playerToRow(p, gid));
      if (rows.length === 0) break;
      const { error } = await supabase.from('players').upsert(rows, { onConflict: 'id' });
      if (error) logSyncError('players', 'upsert', error);
      break;
    }
    case STORAGE_KEYS.GAMES: {
      // Upsert-only sync, scoped to games the user has actually touched.
      //
      // History of this path's bugs:
      //   - Pre-v5.34: "LOCAL is the source of truth" — upserted local list
      //     AND deleted every server row not in local. Stale tabs with
      //     partial caches wiped completed games for everyone. Killed by
      //     migration 043 / v5.34.2 + the "no delete in flush" rewrite.
      //   - v5.34..v5.60: upsert-only but BLANKET — we'd push every game in
      //     local memory regardless of whether the user had touched it. The
      //     `gameLocalWriteAt` marker scoped child-table reconciliation but
      //     not the games row itself. A stale tab whose cache still had
      //     status='live' for a game that had been completed elsewhere
      //     would, on any unrelated games sync (creating another game,
      //     editing forecasts, the realtime debounce coalescing several
      //     writes), upsert the WHOLE games array — flipping the status of
      //     the now-completed game from 'completed' BACK to 'live' on the
      //     server. With status='live' the BEFORE-DELETE row guard
      //     (migration 050) read the now-stale parent status and let
      //     subsequent single-row deletes through. Net effect: completed-
      //     game roster wiped, same shape as the pre-v5.34 bug, even
      //     though both DB guards (043/050/051) were doing their job.
      //
      // v5.61 fix (this commit): upsert ONLY games whose
      // `gameLocalWriteAt` marker is set. A purely-passive stale tab —
      // no local writes, just rendering — pushes nothing and can no
      // longer revive a stale status. Every legit write path
      // (createGame, updateGameStatus, updateGame, updateGameChipGap,
      // addSharedExpense, removeSharedExpense, updateSharedExpense,
      // saveForecastAccuracy, saveForecastComment, saveGameAiSummary,
      // saveGameComic, clearGameComic, linkForecastToGame) already calls
      // markGameLocallyWritten, so legitimate flows are unaffected.
      // Migration 077 adds the DB-level belt-and-suspenders.
      const games = (state.data.get(key) as Game[]) || [];

      const locallyTouchedGameIds = new Set(
        games.map(g => g.id).filter(id => gameLocalWriteAt.has(id)),
      );
      const touchedGames = games.filter(g => locallyTouchedGameIds.has(g.id));
      const rows = touchedGames.map(g => gameToRow(g, gid));

      if (rows.length > 0) {
        const { error } = await supabase.from('games').upsert(rows, { onConflict: 'id' });
        if (error) {
          logSyncError('games', 'upsert', error);
          // CRITICAL: surface the failure so users (and devs) see *why*
          // a save didn't stick. Without this, AI summary / comic writes
          // can silently fail (e.g. missing migration column) and then
          // get clobbered by the next realtime refresh, leading to the
          // confusing "the new format keeps falling back to the old"
          // bug. Subscribed UI can show a toast.
          window.dispatchEvent(new CustomEvent('supabase-sync-error', {
            detail: { table: 'games', op: 'upsert', message: error.message },
          }));
          // v6.8.9: also THROW so awaiting callers (flushGameCreation /
          // flushGameCompletion → NewGameScreen / ChipEntryScreen) can
          // detect the failure, rollback local state, and reprompt the
          // user. Without the throw, a silently-failing GAMES upsert
          // would let game creation proceed to LiveGameScreen with a
          // game that only exists locally — the same family of bugs
          // that hid the May 31 game_players issue from us for weeks.
          throw new Error(`games upsert failed: ${error.message}`);
        }
        // Successful upsert — clear local-write markers for synced rows
        // so subsequent realtime echoes can authoritatively refresh them.
        for (const g of touchedGames) clearLocalWriteMarker(g.id);
      }

      // Child-table reconciliation runs ONLY on games whose marker was
      // present when this flush started. For everything else we trust
      // the server (any realtime refresh will pick up the latest).
      const touchedGameIds = touchedGames.map(g => g.id);
      const expRowsByGame = new Map<string, Record<string, unknown>[]>();
      const expIdsByGame = new Map<string, Set<string>>();
      const fcRowsByGame = new Map<string, Record<string, unknown>[]>();
      const psRowsByGame = new Map<string, Record<string, unknown>[]>();
      const pmRowsByGame = new Map<string, Record<string, unknown>>();

      for (const game of games) {
        const exps = (game.sharedExpenses || []).map(e => ({
          id: e.id, game_id: game.id, description: e.description,
          paid_by: e.paidBy, paid_by_name: e.paidByName, amount: e.amount,
          participants: e.participants, participant_names: e.participantNames,
          created_at: e.createdAt,
        }));
        expRowsByGame.set(game.id, exps);
        expIdsByGame.set(game.id, new Set(exps.map(r => r.id as string)));

        fcRowsByGame.set(game.id, (game.forecasts || []).map(f => ({
          game_id: game.id, player_name: f.playerName,
          expected_profit: f.expectedProfit, highlight: f.highlight || null,
          sentence: f.sentence || null, is_surprise: f.isSurprise || false,
        })));

        psRowsByGame.set(game.id, (game.paidSettlements || []).map(ps => ({
          game_id: game.id, from_player: ps.from, to_player: ps.to,
          paid_at: ps.paidAt, amount: ps.amount ?? null,
          auto_closed: ps.autoClosed ?? false,
        })));

        if (game.periodMarkers) {
          pmRowsByGame.set(game.id, {
            game_id: game.id,
            is_first_game_of_month: game.periodMarkers.isFirstGameOfMonth,
            is_last_game_of_month: game.periodMarkers.isLastGameOfMonth,
            is_first_game_of_half: game.periodMarkers.isFirstGameOfHalf,
            is_last_game_of_half: game.periodMarkers.isLastGameOfHalf,
            is_first_game_of_year: game.periodMarkers.isFirstGameOfYear,
            is_last_game_of_year: game.periodMarkers.isLastGameOfYear,
            month_name: game.periodMarkers.monthName,
            half_label: game.periodMarkers.halfLabel,
            year: game.periodMarkers.year,
          });
        }
      }

      // Batch sync child tables in parallel, scoped per-game so a write to
      // game A can never touch game B's children.
      const UPSERT_BATCH = 200;

      // Per-game shared_expenses reconciliation: upsert local + delete
      // server orphans for THAT game only (a removed expense lands here).
      const reconcileExpensesForGame = async (gameId: string): Promise<void> => {
        const localRows = expRowsByGame.get(gameId) || [];
        const localIds = expIdsByGame.get(gameId) || new Set<string>();
        if (localRows.length > 0) {
          for (let i = 0; i < localRows.length; i += UPSERT_BATCH) {
            const { error: ue } = await supabase.from('shared_expenses')
              .upsert(localRows.slice(i, i + UPSERT_BATCH), { onConflict: 'id' });
            if (ue) logSyncError('shared_expenses', 'upsert', ue);
          }
        }
        const { data: existingExps, error: selErr } = await supabase
          .from('shared_expenses').select('id').eq('game_id', gameId);
        if (selErr) { logSyncError('shared_expenses', 'select', selErr); return; }
        const orphanIds = (existingExps || []).filter(r => !localIds.has(r.id as string)).map(r => r.id);
        if (orphanIds.length > 0) {
          const { error: de } = await supabase.from('shared_expenses').delete().in('id', orphanIds);
          if (de) logSyncError('shared_expenses', 'delete', de);
        }
      };

      // Per-game forecasts: no UNIQUE on (game_id, player_name), so we
      // replace this game's forecasts wholesale. Scoped to one game_id —
      // a stale tab can no longer wipe forecasts for unrelated games.
      const reconcileForecastsForGame = async (gameId: string): Promise<void> => {
        const localRows = fcRowsByGame.get(gameId) || [];
        const { error: de } = await supabase.from('game_forecasts').delete().eq('game_id', gameId);
        if (de) { logSyncError('game_forecasts', 'delete', de); return; }
        if (localRows.length > 0) {
          for (let i = 0; i < localRows.length; i += UPSERT_BATCH) {
            const { error: ie } = await supabase.from('game_forecasts')
              .insert(localRows.slice(i, i + UPSERT_BATCH));
            if (ie) logSyncError('game_forecasts', 'insert', ie);
          }
        }
      };

      // Per-game paid_settlements: same shape as forecasts.
      const reconcileSettlementsForGame = async (gameId: string): Promise<void> => {
        const localRows = psRowsByGame.get(gameId) || [];
        const { error: de } = await supabase.from('paid_settlements').delete().eq('game_id', gameId);
        if (de) { logSyncError('paid_settlements', 'delete', de); return; }
        if (localRows.length > 0) {
          for (let i = 0; i < localRows.length; i += UPSERT_BATCH) {
            const { error: ie } = await supabase.from('paid_settlements')
              .insert(localRows.slice(i, i + UPSERT_BATCH));
            if (ie) logSyncError('paid_settlements', 'insert', ie);
          }
        }
      };

      // Per-game period_markers: 0-or-1 row per game, UNIQUE(game_id).
      const reconcilePeriodMarkersForGame = async (gameId: string): Promise<void> => {
        const row = pmRowsByGame.get(gameId);
        if (row) {
          const { error: ue } = await supabase.from('period_markers')
            .upsert(row, { onConflict: 'game_id' });
          if (ue) logSyncError('period_markers', 'upsert', ue);
        } else {
          const { error: de } = await supabase.from('period_markers').delete().eq('game_id', gameId);
          if (de) logSyncError('period_markers', 'delete', de);
        }
      };

      // Run per-game reconciliations in parallel across games + child types.
      // Cap concurrency loosely via Promise.all over the games array — for
      // typical groups (≤ a few hundred games) this is well under the
      // PostgREST connection budget.
      await Promise.all(touchedGameIds.flatMap(gameId => [
        reconcileExpensesForGame(gameId),
        reconcileForecastsForGame(gameId),
        reconcileSettlementsForGame(gameId),
        reconcilePeriodMarkersForGame(gameId),
      ]));

      // No "delete games not in local" tail anymore — that path was the
      // primary cause of full-game wipes (cascade FK deleted game_players
      // and friends for the cascade-completed games). `deleteGame` in
      // storage.ts now issues an explicit `supabase.from('games').delete()`
      // call, so a real user deletion still propagates correctly.
      break;
    }
    case STORAGE_KEYS.GAME_PLAYERS: {
      // Upsert-only sync, scoped per-game (v6.8.9).
      //
      // History:
      //   - Pre-v5.34: "delete every server row whose id isn't in local"
      //     wiped Sunday morning rosters. Killed by the upsert-only rewrite.
      //   - v5.34..v6.8.8: upsert-only but BLANKET — every flush uploaded
      //     the entire game_players array in one batch (1,741 rows for an
      //     established Poker Night account). On mobile networks the batch
      //     reliably timed out / 502'd / dropped mid-upload; the failure
      //     was console-only via logSyncError; the user navigated on with
      //     a game in DB but no roster (two confirmed incidents: May 20,
      //     May 31). The auto game-end backup captured the missing 7
      //     players from local cache, proving they NEVER reached the DB
      //     — this was not a wipe.
      //
      // v6.8.9 fix:
      //   - Scope the upsert to only game_ids in gamePlayersLocalWriteAt.
      //     A new-game flush goes from 1,741 rows to ~7.
      //   - THROW on Supabase error (not just logSyncError + break). This
      //     propagates through flushSync → flushGameCreation /
      //     flushGameCompletion → UI try/catch, so the user sees a toast
      //     and the local game can be rolled back. Mirrors the dispatch
      //     pattern the GAMES case already had — but going further by
      //     also rejecting the promise, since silently dispatching while
      //     the caller assumes success is exactly the failure mode that
      //     hid the May 31 bug.
      //   - Keep markers ON failure (don't clear), so the next debounced
      //     sync attempt retries automatically.
      //
      // Real deletes still happen on `removeGamePlayer` in storage.ts via
      // an explicit `supabase.from('game_players').delete().eq('id', id)`.
      // Cascade deletes (whole-game removal) are covered by the FK from
      // game_players.game_id → games(id) ON DELETE CASCADE.
      if (gamePlayersLocalWriteAt.size === 0) break;
      const touchedGameIds = new Set(gamePlayersLocalWriteAt.keys());
      const allGps = (state.data.get(key) as GamePlayer[]) || [];
      const rows = allGps
        .filter(gp => touchedGameIds.has(gp.gameId))
        .map(gamePlayerToRow);
      if (rows.length === 0) {
        // Local cache no longer has rows for the touched games — nothing
        // to upsert. Clear markers so we don't busy-loop.
        for (const id of touchedGameIds) clearGamePlayersLocalWriteMarker(id);
        break;
      }
      const { error } = await supabase.from('game_players').upsert(rows, { onConflict: 'id' });
      if (error) {
        logSyncError('game_players', 'upsert', error);
        window.dispatchEvent(new CustomEvent('supabase-sync-error', {
          detail: { table: 'game_players', op: 'upsert', message: error.message },
        }));
        // Keep markers so the next flush retries.
        throw new Error(`game_players upsert failed: ${error.message}`);
      }
      // Success — clear markers for synced games.
      for (const id of touchedGameIds) clearGamePlayersLocalWriteMarker(id);
      break;
    }
    case STORAGE_KEYS.CHIP_VALUES: {
      const cvs = (state.data.get(key) as ChipValue[]) || [];
      const { error: delErr } = await supabase.from('chip_values').delete().eq('group_id', gid);
      if (delErr) { logSyncError('chip_values', 'delete', delErr); break; }
      if (cvs.length > 0) {
        const { error } = await supabase.from('chip_values').insert(cvs.map(cv => chipValueToRow(cv, gid)));
        if (error) logSyncError('chip_values', 'insert', error);
      }
      break;
    }
    case STORAGE_KEYS.SETTINGS: {
      // Observer-mode write guard moved to the top of
      // pushToSupabase (covers every STORAGE_KEYS case in one
      // place) — see header of pushToSupabase for full rationale.
      const settings = state.data.get(key) as Settings;
      if (settings) {
        const { error } = await supabase.from('settings').upsert(settingsToRow(settings, gid), { onConflict: 'group_id' });
        if (error) logSyncError('settings', 'upsert', error);
      }
      break;
    }
    case STORAGE_KEYS.PENDING_FORECAST: {
      const pf = state.data.get(key) as PendingForecast | null;
      const { error: delErr } = await supabase.from('pending_forecasts').delete().eq('group_id', gid);
      if (delErr) { logSyncError('pending_forecasts', 'delete', delErr); break; }
      if (pf) {
        const { error } = await supabase.from('pending_forecasts').insert({
          id: pf.id,
          group_id: gid,
          player_ids: pf.playerIds,
          forecasts: pf.forecasts,
          linked_game_id: pf.linkedGameId || null,
          pre_game_teaser: pf.preGameTeaser || null,
          ai_model: pf.aiModel || null,
          published: pf.published || false,
          location: pf.location || null,
          created_at: pf.createdAt,
        });
        if (error) logSyncError('pending_forecasts', 'insert', error);
      }
      break;
    }
    case CHRONICLE_KEY: {
      const all = state.data.get(key) as Record<string, ChronicleEntry> | null;
      if (!all) {
        const { error } = await supabase.from('chronicle_profiles').delete().eq('group_id', gid);
        if (error) logSyncError('chronicle_profiles', 'delete', error);
        break;
      }
      for (const [periodKey, entry] of Object.entries(all)) {
        const { error } = await supabase.from('chronicle_profiles').upsert({
          group_id: gid,
          period_key: periodKey,
          profiles: entry.profiles,
          generated_at: entry.generatedAt,
          model: entry.model || null,
        }, { onConflict: 'group_id,period_key' });
        if (error) logSyncError('chronicle_profiles', 'upsert', error);
      }
      break;
    }
    case GRAPH_INSIGHTS_KEY: {
      const all = state.data.get(key) as Record<string, GraphInsightsEntry> | null;
      if (!all) {
        const { error } = await supabase.from('graph_insights').delete().eq('group_id', gid);
        if (error) logSyncError('graph_insights', 'delete', error);
        break;
      }
      for (const [periodKey, entry] of Object.entries(all)) {
        const { error } = await supabase.from('graph_insights').upsert({
          group_id: gid,
          period_key: periodKey,
          text: entry.text,
          generated_at: entry.generatedAt,
          model: entry.model || null,
        }, { onConflict: 'group_id,period_key' });
        if (error) logSyncError('graph_insights', 'upsert', error);
      }
      break;
    }
  }
}

// ── Data fetching helpers ──
// PostgREST defaults to max 1000 rows per request.

async function fetchAllRows(
  table: string,
  filter?: { column: string; value: string },
): Promise<Record<string, unknown>[]> {
  const PAGE = 1000;
  const all: Record<string, unknown>[] = [];
  let from = 0;
  for (; ;) {
    let q = supabase.from(table).select('*');
    if (filter) q = q.eq(filter.column, filter.value);
    const { data, error } = await q.range(from, from + PAGE - 1);
    if (error) { console.warn(`fetchAllRows(${table}):`, error.message); break; }
    if (!data || data.length === 0) break;
    all.push(...(data as Record<string, unknown>[]));
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return all;
}

// Fetch + assemble all polls for a group (with their dates and votes attached).
// Returns sorted newest-first by created_at.
async function loadGamePolls(groupId: string): Promise<GamePoll[]> {
  try {
    const pollsRows = await fetchAllRows('game_polls', { column: 'group_id', value: groupId });
    if (pollsRows.length === 0) return [];
    const polls = pollsRows.map(r => toGamePoll(r));
    const pollIds = polls.map(p => p.id);

    const [dateRows, voteRows] = await Promise.all([
      fetchByGameIds('game_poll_dates', pollIds, 'poll_id'),
      fetchByGameIds('game_poll_votes', pollIds, 'poll_id'),
    ]);

    const datesByPoll = new Map<string, GamePollDate[]>();
    for (const row of dateRows) {
      const pid = row.poll_id as string;
      if (!datesByPoll.has(pid)) datesByPoll.set(pid, []);
      datesByPoll.get(pid)!.push(toGamePollDate(row));
    }
    const votesByPoll = new Map<string, GamePollVote[]>();
    for (const row of voteRows) {
      const pid = row.poll_id as string;
      if (!votesByPoll.has(pid)) votesByPoll.set(pid, []);
      votesByPoll.get(pid)!.push(toGamePollVote(row));
    }

    for (const poll of polls) {
      poll.dates = (datesByPoll.get(poll.id) || []).sort((a, b) =>
        a.proposedDate.localeCompare(b.proposedDate));
      poll.votes = votesByPoll.get(poll.id) || [];
    }

    return polls.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    console.warn('loadGamePolls failed:', err);
    return [];
  }
}

// Fetch child rows by game_id in batches — avoids RLS subquery performance issues
// and the 1000-row global limit for tables without a group_id column.
//
// Each batch is paginated with `.range(from, from+PAGE-1)` because PostgREST
// returns at most 1000 rows per request (default cap, not configurable from
// the client). Without this, a sufficiently popular group (≈100 games × ≈10
// players/game = 1000 rows in a single batch) would silently truncate the
// returned set — and the caller would then treat the truncated subset as
// authoritative. Combined with the old "delete server rows not in local"
// flush logic this caused completed-game rosters to vanish without warning.
async function fetchByGameIds(
  table: string,
  gameIds: string[],
  column = 'game_id',
): Promise<Record<string, unknown>[]> {
  if (gameIds.length === 0) return [];
  const ID_BATCH = 100;
  const PAGE = 1000;
  const idBatches: string[][] = [];
  for (let i = 0; i < gameIds.length; i += ID_BATCH) {
    idBatches.push(gameIds.slice(i, i + ID_BATCH));
  }
  const results = await Promise.all(idBatches.map(async (batch, idx) => {
    const collected: Record<string, unknown>[] = [];
    let from = 0;
    for (; ;) {
      const { data, error } = await supabase.from(table).select('*')
        .in(column, batch).range(from, from + PAGE - 1);
      if (error) {
        console.warn(`${table} batch ${idx} page @${from}:`, error.message);
        break;
      }
      if (!data || data.length === 0) break;
      collected.push(...(data as Record<string, unknown>[]));
      if (data.length < PAGE) break;
      from += PAGE;
    }
    return collected;
  }));
  return results.flat();
}

// ── Public API ──

export async function initSupabaseCache(groupId: string): Promise<void> {
  const data = new Map<string, unknown>();
  const ttsPools = new Map<string, { pool: unknown; model?: string }>();

  // Phase 1: fetch essential tables in parallel (players, games, settings, chips)
  const [
    playersRows, gamesRows, chipValuesRes, settingsRes, pendingRes,
  ] = await Promise.all([
    fetchAllRows('players', { column: 'group_id', value: groupId }),
    fetchAllRows('games', { column: 'group_id', value: groupId }),
    supabase.from('chip_values').select('*').eq('group_id', groupId),
    supabase.rpc('get_group_settings', { p_group_id: groupId }) as unknown as { data: Record<string, unknown> | null; error: { message: string } | null },
    supabase.from('pending_forecasts').select('*').eq('group_id', groupId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ]);

  if (chipValuesRes.error) console.warn('chip_values:', chipValuesRes.error.message);
  if (settingsRes.error) console.warn('settings (RPC):', settingsRes.error.message);
  if (pendingRes.error) console.warn('pending_forecasts:', pendingRes.error.message);

  // Players
  const players = playersRows.map(r => toPlayer(r));
  data.set(STORAGE_KEYS.PLAYERS, players);

  // Build game ID set for child table filtering
  const games = gamesRows.map(r => toGame(r));
  const groupGameIds = new Set(games.map(g => g.id));
  const gameIds = Array.from(groupGameIds);
  const playerIds = players.map(p => p.id);

  // Phase 2: fetch child tables AND player traits AND game polls in parallel
  const [
    gamePlayersRows, sharedExpRows, forecastsRows, settlementsRows, periodMarkersRows,
    traitsRows, polls,
  ] = await Promise.all([
    fetchByGameIds('game_players', gameIds),
    fetchByGameIds('shared_expenses', gameIds),
    fetchByGameIds('game_forecasts', gameIds),
    fetchByGameIds('paid_settlements', gameIds),
    fetchByGameIds('period_markers', gameIds),
    playerIds.length > 0 ? fetchByGameIds('player_traits', playerIds, 'player_id') : Promise.resolve([]),
    loadGamePolls(groupId),
  ]);

  // Player traits (keyed by player name for quick lookup)
  const playerTraits = new Map<string, PlayerTraits>();
  const idToName = new Map(players.map(p => [p.id, p.name]));
  for (const row of traitsRows) {
    const name = idToName.get(row.player_id as string);
    if (name) {
      playerTraits.set(name, {
        nickname: (row.nickname as string) || undefined,
        job: (row.job as string) || undefined,
        team: (row.team as string) || undefined,
        style: (row.style as string[]) || [],
        quirks: (row.quirks as string[]) || [],
      });
    }
  }

  // Seed traits from hardcoded data if DB is empty (one-time migration)
  if (playerTraits.size === 0 && players.length > 0) {
    try {
      const { SEED_TRAITS } = await import('../utils/playerTraits');
      const nameToId = new Map(players.map(p => [p.name, p.id]));
      const seedRows: Array<{ player_id: string; nickname: string | null; job: string | null; team: string | null; style: string[]; quirks: string[] }> = [];
      for (const [name, traits] of Object.entries(SEED_TRAITS)) {
        const pid = nameToId.get(name);
        if (pid) {
          playerTraits.set(name, traits);
          seedRows.push({
            player_id: pid,
            nickname: traits.nickname || null,
            job: traits.job || null,
            team: traits.team || null,
            style: traits.style,
            quirks: traits.quirks,
          });
        }
      }
      if (seedRows.length > 0) {
        const { error: seedErr } = await supabase.from('player_traits').upsert(seedRows, { onConflict: 'player_id' });
        if (seedErr) console.warn('Trait seed failed:', seedErr);
        else console.log(`Seeded ${seedRows.length} player traits from hardcoded data`);
      }
    } catch (err) {
      console.warn('Trait seed import failed:', err);
    }
  }

  // Games (with embedded shared_expenses, forecasts, paidSettlements, periodMarkers)
  const sharedExpByGame = new Map<string, SharedExpense[]>();
  for (const row of sharedExpRows) {
    const gameId = row.game_id as string;
    if (!sharedExpByGame.has(gameId)) sharedExpByGame.set(gameId, []);
    sharedExpByGame.get(gameId)!.push(toSharedExpense(row));
  }
  const forecastsByGame = new Map<string, GameForecast[]>();
  for (const row of forecastsRows) {
    const gameId = row.game_id as string;
    if (!forecastsByGame.has(gameId)) forecastsByGame.set(gameId, []);
    forecastsByGame.get(gameId)!.push(toForecast(row));
  }
  const settlementsByGame = new Map<string, PaidSettlement[]>();
  for (const row of settlementsRows) {
    const gameId = row.game_id as string;
    if (!settlementsByGame.has(gameId)) settlementsByGame.set(gameId, []);
    settlementsByGame.get(gameId)!.push({
      from: row.from_player as string,
      to: row.to_player as string,
      paidAt: row.paid_at as string,
      amount: row.amount != null ? Number(row.amount) : undefined,
      autoClosed: row.auto_closed === true,
    });
  }
  const periodMarkersByGame = new Map<string, Game['periodMarkers']>();
  for (const row of periodMarkersRows) {
    periodMarkersByGame.set(row.game_id as string, {
      isFirstGameOfMonth: !!row.is_first_game_of_month,
      isLastGameOfMonth: !!row.is_last_game_of_month,
      isFirstGameOfHalf: !!row.is_first_game_of_half,
      isLastGameOfHalf: !!row.is_last_game_of_half,
      isFirstGameOfYear: !!row.is_first_game_of_year,
      isLastGameOfYear: !!row.is_last_game_of_year,
      monthName: (row.month_name as string) || '',
      halfLabel: (row.half_label as string) || '',
      year: Number(row.year) || 0,
    });
  }
  for (const game of games) {
    const se = sharedExpByGame.get(game.id);
    if (se && se.length > 0) game.sharedExpenses = se;
    const fc = forecastsByGame.get(game.id);
    if (fc && fc.length > 0) game.forecasts = fc;
    const ps = settlementsByGame.get(game.id);
    if (ps && ps.length > 0) game.paidSettlements = ps;
    const pm = periodMarkersByGame.get(game.id);
    if (pm) game.periodMarkers = pm;
  }
  data.set(STORAGE_KEYS.GAMES, games);

  // Game players — already filtered to group's games by fetchByGameIds
  const gps = gamePlayersRows.map(r => toGamePlayer(r));
  data.set(STORAGE_KEYS.GAME_PLAYERS, gps);

  // Chip values (empty array → caller uses DEFAULT_CHIP_VALUES via storage.ts)
  const chipValues = (chipValuesRes.data || []).map(r => toChipValue(r as Record<string, unknown>));
  data.set(STORAGE_KEYS.CHIP_VALUES, chipValues);

  // Auto-repair: if any game_player chip_counts keys don't match chip_value IDs, fix them
  if (chipValues.length > 0 && gps.length > 0) {
    const cvIds = new Set(chipValues.map(cv => cv.id));
    const needsRepair = gps.some(gp =>
      Object.keys(gp.chipCounts).length > 0 && !Object.keys(gp.chipCounts).some(k => cvIds.has(k))
    );
    if (needsRepair) {
      console.warn('Auto-repair: chip_counts keys mismatch detected, triggering fixChipCountIds...');
      import('./migrateToSupabase').then(m => m.fixChipCountIds(groupId)).then(result => {
        console.warn('Auto-repair done:', result);
        if (result.updated > 0) window.location.reload();
      }).catch(err => console.warn('Auto-repair failed:', err));
    }
  }

  // Settings — always set the key so getSettings() merges with defaults consistently
  if (settingsRes.data) {
    data.set(STORAGE_KEYS.SETTINGS, toSettings(settingsRes.data as Record<string, unknown>));
  } else {
    data.set(STORAGE_KEYS.SETTINGS, {});
  }

  // Pending forecast
  if (pendingRes.data) {
    data.set(STORAGE_KEYS.PENDING_FORECAST, toPendingForecast(pendingRes.data as Record<string, unknown>));
  }

  // Game polls (with embedded dates + votes)
  data.set(STORAGE_KEYS.GAME_POLLS, polls);

  // Set empty defaults for deferred data so the cache is usable immediately
  data.set(CHRONICLE_KEY, {});
  data.set(GRAPH_INSIGHTS_KEY, {});

  console.log(`Supabase cache loaded: ${games.length} games, ${gps.length} game-players, ${playersRows.length} players`);
  state = { groupId, data, ttsPools, playerTraits, initialized: true };

  // Phase 3 (deferred): load non-essential data in background after UI renders
  loadDeferredData(groupId, gameIds);
}

async function loadDeferredData(groupId: string, gameIds: string[]): Promise<void> {
  try {
    const [chroniclesRes, insightsRes, ttsRows] = await Promise.all([
      supabase.from('chronicle_profiles').select('*').eq('group_id', groupId),
      supabase.from('graph_insights').select('*').eq('group_id', groupId),
      fetchByGameIds('tts_pools', gameIds),
    ]);

    if (!state || state.groupId !== groupId) return;

    if (!chroniclesRes.error) {
      const chronicles: Record<string, ChronicleEntry> = {};
      for (const row of chroniclesRes.data || []) {
        chronicles[row.period_key as string] = {
          profiles: row.profiles as Record<string, string>,
          generatedAt: row.generated_at as string,
          model: row.model as string | undefined,
        };
      }
      state.data.set(CHRONICLE_KEY, chronicles);
    }

    if (!insightsRes.error) {
      const insights: Record<string, GraphInsightsEntry> = {};
      for (const row of insightsRes.data || []) {
        insights[row.period_key as string] = {
          text: row.text as string,
          generatedAt: row.generated_at as string,
          model: row.model as string | undefined,
        };
      }
      state.data.set(GRAPH_INSIGHTS_KEY, insights);
    }

    for (const row of ttsRows) {
      state.ttsPools.set(row.game_id as string, {
        pool: row.pool,
        model: row.model as string | undefined,
      });
    }

    window.dispatchEvent(new CustomEvent('supabase-cache-updated'));
  } catch (err) {
    console.warn('Deferred data load failed:', err);
  }
}

export function isInitialized(): boolean {
  return state?.initialized === true;
}

export function isCacheForGroup(groupId: string): boolean {
  return state?.initialized === true && state?.groupId === groupId;
}

export function resetCache(): void {
  if (state) {
    state.initialized = false;
    state.data.clear();
    state.playerTraits.clear();
  }
  state = null;
}

export function getGroupId(): string | null {
  return state?.groupId ?? null;
}

export function cacheGet<T>(key: string, defaultValue: T): T {
  if (!state) return defaultValue;
  const val = state.data.get(key);
  return val !== undefined ? (val as T) : defaultValue;
}

export function cacheSet<T>(key: string, value: T): void {
  if (!state) return;
  state.data.set(key, value);
  debouncedSync(key);
}

export function cacheRemove(key: string): void {
  if (!state) return;
  state.data.delete(key);
  debouncedSync(key);
}

export function cacheGetItem(key: string): string | null {
  if (!state) return null;
  const val = state.data.get(key);
  if (val === undefined) return null;
  return JSON.stringify(val);
}

export function cacheSetItem(key: string, value: string): void {
  if (!state) return;
  try {
    state.data.set(key, JSON.parse(value));
  } catch {
    state.data.set(key, value);
  }
  debouncedSync(key);
}

export function cacheRemoveItem(key: string): void {
  cacheRemove(key);
}

// TTS pool operations (per-game keys)
export function cacheSaveTTS(gameId: string, pool: unknown, model?: string): void {
  if (!state) return;
  // Observer-mode write block — TTS persistence shouldn't happen
  // when a super admin observes a group. Same rationale as the
  // pushToSupabase top-level guard. We still update the in-memory
  // cache so the observed-group's playback works during this
  // session, but no DB write occurs.
  if (isObserverMode()) {
    state.ttsPools.set(gameId, { pool, model });
    return;
  }
  state.ttsPools.set(gameId, { pool, model });
  supabase.from('tts_pools').upsert({
    game_id: gameId,
    pool,
    model: model || null,
  }, { onConflict: 'game_id' }).then(null, err => console.warn('TTS sync failed:', err));
}

export function cacheLoadTTS(gameId: string): unknown | null {
  return state?.ttsPools.get(gameId)?.pool ?? null;
}

export function cacheLoadTTSModel(gameId: string): string | null {
  return state?.ttsPools.get(gameId)?.model ?? null;
}

export function cacheDeleteTTS(gameId: string): void {
  if (!state) return;
  if (isObserverMode()) {
    state.ttsPools.delete(gameId);
    return;
  }
  state.ttsPools.delete(gameId);
  supabase.from('tts_pools').delete().eq('game_id', gameId).then(null, () => { });
}

// ── Player Traits ──

export function getPlayerTraitsByName(playerName: string): PlayerTraits | undefined {
  return state?.playerTraits.get(playerName);
}

export function getAllPlayerTraits(): Map<string, PlayerTraits> {
  return state?.playerTraits ?? new Map();
}

export async function savePlayerTraits(playerId: string, playerName: string, traits: PlayerTraits): Promise<void> {
  if (!state) return;
  state.playerTraits.set(playerName, traits);
  if (isObserverMode()) return;
  const { error } = await supabase.from('player_traits').upsert({
    player_id: playerId,
    nickname: traits.nickname || null,
    job: traits.job || null,
    team: traits.team || null,
    style: traits.style,
    quirks: traits.quirks,
  }, { onConflict: 'player_id' });
  if (error) console.warn('Failed to save player traits:', error);
}

// ── Notifications ──

let cachedNotifications: AppNotification[] = [];

export async function fetchNotifications(): Promise<AppNotification[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) { console.warn('Failed to fetch notifications:', error); return []; }
  cachedNotifications = (data || []).map(r => ({
    id: r.id as string,
    groupId: r.group_id as string,
    userId: r.user_id as string,
    type: r.type as string,
    title: r.title as string,
    body: r.body as string,
    data: r.data as Record<string, unknown> | undefined,
    read: r.read as boolean,
    createdAt: r.created_at as string,
  }));
  return cachedNotifications;
}

export function getCachedNotifications(): AppNotification[] {
  return cachedNotifications;
}

export function getUnreadNotificationCount(): number {
  return cachedNotifications.filter(n => !n.read).length;
}

export async function markNotificationRead(notifId: string): Promise<void> {
  const idx = cachedNotifications.findIndex(n => n.id === notifId);
  if (idx >= 0) cachedNotifications[idx] = { ...cachedNotifications[idx], read: true };
  const { error } = await supabase.from('notifications').update({ read: true }).eq('id', notifId);
  if (error) console.warn('Failed to mark notification read:', error);
  window.dispatchEvent(new CustomEvent('supabase-cache-updated'));
}

export async function createNotification(
  groupId: string, targetUserId: string,
  type: string, title: string, body: string,
  data?: Record<string, unknown>
): Promise<void> {
  const { error } = await supabase.from('notifications').insert({
    group_id: groupId,
    user_id: targetUserId,
    type, title, body,
    data: data || null,
  });
  if (error) console.warn('Failed to create notification:', error);
}

export async function resolvePlayerUserId(groupId: string, playerName: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('get_user_id_for_player', {
    p_group_id: groupId,
    p_player_name: playerName,
  });
  if (error) { console.warn('Failed to resolve player user_id:', error); return null; }
  return data as string | null;
}

export async function getPlayerEmailForNotification(groupId: string, playerName: string): Promise<{ userId: string; email: string } | null> {
  const { data, error } = await supabase.rpc('get_player_email_for_notification', {
    p_group_id: groupId,
    p_player_name: playerName,
  });
  if (error || !data || (data as unknown[]).length === 0) return null;
  const row = (data as unknown[])[0] as { target_user_id: string; email: string };
  return { userId: row.target_user_id, email: row.email };
}

// ── Realtime subscriptions ──

type RefreshGroup = 'players' | 'games' | 'game_players' | 'game_children' | 'settings' | 'forecast' | 'ai' | 'tts' | 'notifications' | 'training' | 'polls';

const TABLE_TO_GROUP: Record<string, RefreshGroup> = {
  players: 'players',
  games: 'games',
  game_players: 'game_players',
  shared_expenses: 'game_players',
  game_forecasts: 'game_children',
  paid_settlements: 'game_children',
  period_markers: 'game_children',
  settings: 'settings',
  chip_values: 'settings',
  pending_forecasts: 'forecast',
  chronicle_profiles: 'ai',
  graph_insights: 'ai',
  tts_pools: 'tts',
  group_members: 'players',
  groups: 'settings',
  notifications: 'notifications',
  player_traits: 'players',
  training_answers: 'training',
  training_pool: 'training',
  training_insights: 'training',
  game_polls: 'polls',
  game_poll_dates: 'polls',
  game_poll_votes: 'polls',
};

const pendingGroups = new Set<RefreshGroup>();

function scheduleRealtimeRefresh(group: RefreshGroup) {
  pendingGroups.add(group);
  if (realtimeRefreshTimer) clearTimeout(realtimeRefreshTimer);
  realtimeRefreshTimer = setTimeout(async () => {
    realtimeRefreshTimer = null;
    if (!state) return;
    const groups = new Set(pendingGroups);
    pendingGroups.clear();
    try {
      await refreshGroups(groups);
      window.dispatchEvent(new CustomEvent('supabase-cache-updated'));
    } catch (err) {
      console.warn('Realtime cache refresh failed:', err);
    }
  }, 500);
}

async function refreshGroups(groups: Set<RefreshGroup>): Promise<void> {
  if (!state) return;
  const gid = state.groupId;

  if (groups.has('players')) {
    const rows = await fetchAllRows('players', { column: 'group_id', value: gid });
    const refreshedPlayers = rows.map(r => toPlayer(r));
    state.data.set(STORAGE_KEYS.PLAYERS, refreshedPlayers);
    const pIds = refreshedPlayers.map(p => p.id);
    if (pIds.length > 0) {
      const traitRows = await fetchByGameIds('player_traits', pIds, 'player_id');
      const idToName = new Map(refreshedPlayers.map(p => [p.id, p.name]));
      state.playerTraits.clear();
      for (const row of traitRows) {
        const name = idToName.get(row.player_id as string);
        if (name) {
          state.playerTraits.set(name, {
            nickname: (row.nickname as string) || undefined,
            job: (row.job as string) || undefined,
            team: (row.team as string) || undefined,
            style: (row.style as string[]) || [],
            quirks: (row.quirks as string[]) || [],
          });
        }
      }
    }
  }

  // Lightweight refresh: only game_players + shared_expenses changed (e.g. rebuy during live game)
  if (groups.has('game_players') && !groups.has('games')) {
    const existingGames = (state.data.get(STORAGE_KEYS.GAMES) as Game[]) || [];
    const gameIds = existingGames.map(g => g.id);
    if (gameIds.length > 0) {
      const [gpRows, seRows] = await Promise.all([
        fetchByGameIds('game_players', gameIds),
        fetchByGameIds('shared_expenses', gameIds),
      ]);
      state.data.set(STORAGE_KEYS.GAME_PLAYERS, mergeGamePlayersPreservingLocal(gpRows.map(r => toGamePlayer(r))));
      const seByGame = new Map<string, SharedExpense[]>();
      for (const row of seRows) {
        const id = row.game_id as string;
        if (!seByGame.has(id)) seByGame.set(id, []);
        seByGame.get(id)!.push(toSharedExpense(row));
      }
      for (const game of existingGames) {
        const se = seByGame.get(game.id);
        game.sharedExpenses = se && se.length > 0 ? se : undefined;
      }
    }
  }

  // Lightweight refresh: only forecasts/settlements/markers changed (no game_players refetch)
  if (groups.has('game_children') && !groups.has('games')) {
    const existingGames = (state.data.get(STORAGE_KEYS.GAMES) as Game[]) || [];
    const gameIds = existingGames.map(g => g.id);
    if (gameIds.length > 0) {
      const [fcRows, psRows, pmRows] = await Promise.all([
        fetchByGameIds('game_forecasts', gameIds),
        fetchByGameIds('paid_settlements', gameIds),
        fetchByGameIds('period_markers', gameIds),
      ]);
      const fcByGame = new Map<string, GameForecast[]>();
      for (const row of fcRows) {
        const id = row.game_id as string;
        if (!fcByGame.has(id)) fcByGame.set(id, []);
        fcByGame.get(id)!.push(toForecast(row));
      }
      const psByGame = new Map<string, PaidSettlement[]>();
      for (const row of psRows) {
        const id = row.game_id as string;
        if (!psByGame.has(id)) psByGame.set(id, []);
        psByGame.get(id)!.push({
          from: row.from_player as string,
          to: row.to_player as string,
          paidAt: row.paid_at as string,
          amount: row.amount != null ? Number(row.amount) : undefined,
          autoClosed: row.auto_closed === true,
        });
      }
      const pmByGame = new Map<string, Game['periodMarkers']>();
      for (const row of pmRows) {
        pmByGame.set(row.game_id as string, {
          isFirstGameOfMonth: !!row.is_first_game_of_month,
          isLastGameOfMonth: !!row.is_last_game_of_month,
          isFirstGameOfHalf: !!row.is_first_game_of_half,
          isLastGameOfHalf: !!row.is_last_game_of_half,
          isFirstGameOfYear: !!row.is_first_game_of_year,
          isLastGameOfYear: !!row.is_last_game_of_year,
          monthName: (row.month_name as string) || '',
          halfLabel: (row.half_label as string) || '',
          year: Number(row.year) || 0,
        });
      }
      for (const game of existingGames) {
        game.forecasts = fcByGame.get(game.id) || undefined;
        game.paidSettlements = psByGame.get(game.id) || undefined;
        game.periodMarkers = pmByGame.get(game.id);
      }
    }
  }

  // Full game refresh: games table changed (new/deleted/status transition)
  if (groups.has('games')) {
    const gamesRows = await fetchAllRows('games', { column: 'group_id', value: gid });
    const games = gamesRows.map(r => toGame(r));
    const gameIds = games.map(g => g.id);

    const [gpRows, seRows, fcRows, psRows, pmRows] = await Promise.all([
      fetchByGameIds('game_players', gameIds),
      fetchByGameIds('shared_expenses', gameIds),
      fetchByGameIds('game_forecasts', gameIds),
      fetchByGameIds('paid_settlements', gameIds),
      fetchByGameIds('period_markers', gameIds),
    ]);

    const seByGame = new Map<string, SharedExpense[]>();
    for (const row of seRows) {
      const id = row.game_id as string;
      if (!seByGame.has(id)) seByGame.set(id, []);
      seByGame.get(id)!.push(toSharedExpense(row));
    }
    const fcByGame = new Map<string, GameForecast[]>();
    for (const row of fcRows) {
      const id = row.game_id as string;
      if (!fcByGame.has(id)) fcByGame.set(id, []);
      fcByGame.get(id)!.push(toForecast(row));
    }
    const psByGame = new Map<string, PaidSettlement[]>();
    for (const row of psRows) {
      const id = row.game_id as string;
      if (!psByGame.has(id)) psByGame.set(id, []);
      psByGame.get(id)!.push({
        from: row.from_player as string,
        to: row.to_player as string,
        paidAt: row.paid_at as string,
        amount: row.amount != null ? Number(row.amount) : undefined,
        autoClosed: row.auto_closed === true,
      });
    }
    const pmByGame = new Map<string, Game['periodMarkers']>();
    for (const row of pmRows) {
      pmByGame.set(row.game_id as string, {
        isFirstGameOfMonth: !!row.is_first_game_of_month,
        isLastGameOfMonth: !!row.is_last_game_of_month,
        isFirstGameOfHalf: !!row.is_first_game_of_half,
        isLastGameOfHalf: !!row.is_last_game_of_half,
        isFirstGameOfYear: !!row.is_first_game_of_year,
        isLastGameOfYear: !!row.is_last_game_of_year,
        monthName: (row.month_name as string) || '',
        halfLabel: (row.half_label as string) || '',
        year: Number(row.year) || 0,
      });
    }
    for (const game of games) {
      const se = seByGame.get(game.id);
      if (se && se.length > 0) game.sharedExpenses = se;
      const fc = fcByGame.get(game.id);
      if (fc && fc.length > 0) game.forecasts = fc;
      const ps = psByGame.get(game.id);
      if (ps && ps.length > 0) game.paidSettlements = ps;
      const pm = pmByGame.get(game.id);
      if (pm) game.periodMarkers = pm;
    }

    // Race protection: preserve local copies of any games with a pending
    // local write that hasn't yet been flushed to Supabase. Without this,
    // realtime echo of an unrelated upsert can wipe an in-flight aiSummary
    // / comic save before sync completes, causing the user-visible "old
    // format keeps coming back" regression.
    const oldGames = (state.data.get(STORAGE_KEYS.GAMES) as Game[] | undefined) || [];
    if (oldGames.length > 0 && gameLocalWriteAt.size > 0) {
      const oldById = new Map(oldGames.map(g => [g.id, g]));
      for (let i = 0; i < games.length; i++) {
        const id = games[i].id;
        if (hasRecentLocalWrite(id)) {
          const local = oldById.get(id);
          if (local) {
            console.log(`[cache] Preserving local copy of game ${id} (pending sync within ${PRESERVE_WINDOW_MS}ms)`);
            games[i] = local;
          }
        }
      }
    }

    state.data.set(STORAGE_KEYS.GAMES, games);
    state.data.set(STORAGE_KEYS.GAME_PLAYERS, mergeGamePlayersPreservingLocal(gpRows.map(r => toGamePlayer(r))));
  }

  if (groups.has('settings')) {
    const [cvRes, sRes] = await Promise.all([
      supabase.from('chip_values').select('*').eq('group_id', gid),
      supabase.rpc('get_group_settings', { p_group_id: gid }) as unknown as { data: Record<string, unknown> | null; error: { message: string } | null },
    ]);
    if (!cvRes.error) {
      state.data.set(STORAGE_KEYS.CHIP_VALUES, (cvRes.data || []).map(r => toChipValue(r as Record<string, unknown>)));
    }
    if (!sRes.error && sRes.data) {
      state.data.set(STORAGE_KEYS.SETTINGS, toSettings(sRes.data as Record<string, unknown>));
    }
  }

  if (groups.has('forecast')) {
    const pfRes = await supabase.from('pending_forecasts').select('*').eq('group_id', gid)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (!pfRes.error) {
      if (pfRes.data) {
        state.data.set(STORAGE_KEYS.PENDING_FORECAST, toPendingForecast(pfRes.data as Record<string, unknown>));
      } else {
        state.data.delete(STORAGE_KEYS.PENDING_FORECAST);
      }
    }
  }

  if (groups.has('ai')) {
    const [cRes, iRes] = await Promise.all([
      supabase.from('chronicle_profiles').select('*').eq('group_id', gid),
      supabase.from('graph_insights').select('*').eq('group_id', gid),
    ]);
    if (!cRes.error) {
      const chronicles: Record<string, ChronicleEntry> = {};
      for (const row of cRes.data || []) {
        chronicles[row.period_key as string] = {
          profiles: row.profiles as Record<string, string>,
          generatedAt: row.generated_at as string,
          model: row.model as string | undefined,
        };
      }
      state.data.set(CHRONICLE_KEY, chronicles);
    }
    if (!iRes.error) {
      const insights: Record<string, GraphInsightsEntry> = {};
      for (const row of iRes.data || []) {
        insights[row.period_key as string] = {
          text: row.text as string,
          generatedAt: row.generated_at as string,
          model: row.model as string | undefined,
        };
      }
      state.data.set(GRAPH_INSIGHTS_KEY, insights);
    }
  }

  if (groups.has('tts')) {
    const games = (state.data.get(STORAGE_KEYS.GAMES) as Game[]) || [];
    const gameIds = games.map(g => g.id);
    const ttsRows = await fetchByGameIds('tts_pools', gameIds);
    state.ttsPools.clear();
    for (const row of ttsRows) {
      state.ttsPools.set(row.game_id as string, {
        pool: row.pool,
        model: row.model as string | undefined,
      });
    }
  }

  if (groups.has('notifications')) {
    await fetchNotifications();
  }

  if (groups.has('polls')) {
    const polls = await loadGamePolls(gid);
    state.data.set(STORAGE_KEYS.GAME_POLLS, polls);
  }
}

export function subscribeToRealtime(): void {
  if (realtimeChannel || !state) return;

  const channel = supabase.channel('group-data-changes');

  for (const [table, group] of Object.entries(TABLE_TO_GROUP)) {
    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table } as { event: '*'; schema: 'public'; table: string },
      () => scheduleRealtimeRefresh(group)
    );
  }

  // Notification queue (migration 061): every INSERT or UPDATE on
  // notification_jobs wakes the worker. Doesn't go through the cache-
  // refresh path because the worker doesn't read from in-memory
  // notification state — it claims directly from the DB. Kept on the
  // SAME channel so we don't burn a second WebSocket subscription per
  // tab; fires on inserts (new jobs from peer transitions) and updates
  // (e.g. lease expiry → status flips back to pending → another tab
  // can re-claim).
  channel.on(
    'postgres_changes',
    { event: '*', schema: 'public', table: 'notification_jobs' } as { event: '*'; schema: 'public'; table: string },
    () => {
      // Lazy import to avoid circular deps in this module's static graph.
      void import('../utils/notificationWorker').then(m =>
        m.processNotificationJobs().catch(err =>
          console.warn('[realtime/notification_jobs] worker failed:', err))
      );
    }
  );

  channel.subscribe((status) => {
    if (status === 'SUBSCRIBED') {
      console.log('Realtime: subscribed to group data changes');
    }
  });

  realtimeChannel = channel;
}

export function unsubscribeFromRealtime(): void {
  if (realtimeChannel) {
    supabase.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
  if (realtimeRefreshTimer) {
    clearTimeout(realtimeRefreshTimer);
    realtimeRefreshTimer = null;
  }
}

// Force a fresh re-fetch of the polls cache from Supabase, bypassing the
// in-memory cache. Used by screens that need to recover from a Realtime
// WebSocket gap — e.g. the schedule/vote tab when the user returns to the
// app after the phone slept and the WS missed a vote event. Reuses the
// same debounced pipeline as realtime-driven refreshes so the resulting
// `supabase-cache-updated` event will fire once the new data is in cache,
// and any screen registered with `useRealtimeRefresh` will pick it up.
export function forceRefreshPollsFromDb(): void {
  if (!state) return;
  scheduleRealtimeRefresh('polls');
}

// Force a fresh re-fetch of the players + group_members + player_traits
// caches from Supabase. Used by the group management and home dashboard
// flows so that joins, role changes, or player edits made by another
// admin while this client's WebSocket was suspended become visible on
// tab return — instead of staying stuck on stale cache until close+reopen.
export function forceRefreshPlayersFromDb(): void {
  if (!state) return;
  scheduleRealtimeRefresh('players');
}

// ─── Game Polls (RPC-driven) ───

export function getAllPolls(): GamePoll[] {
  return cacheGet<GamePoll[]>(STORAGE_KEYS.GAME_POLLS, []);
}

export function getPollById(pollId: string): GamePoll | undefined {
  return getAllPolls().find(p => p.id === pollId);
}

export function getConfirmedPlayerIds(pollId: string): string[] {
  const poll = getPollById(pollId);
  if (!poll || !poll.confirmedDateId) return [];
  return poll.votes
    .filter(v => v.dateId === poll.confirmedDateId && v.response === 'yes')
    .map(v => v.playerId);
}

export function getAnyResponseVoterIds(pollId: string): string[] {
  const poll = getPollById(pollId);
  if (!poll) return [];
  const ids = new Set<string>();
  for (const v of poll.votes) ids.add(v.playerId);
  return Array.from(ids);
}

// Exported so utils/notificationWorker.ts can ensure a fresh poll snapshot
// before processing a job (a job that just enqueued may reference a poll
// whose realtime tick hasn't landed in this tab yet).
export async function refreshPollsNow(): Promise<void> {
  if (!state) return;
  const polls = await loadGamePolls(state.groupId);
  state.data.set(STORAGE_KEYS.GAME_POLLS, polls);
  window.dispatchEvent(new CustomEvent('supabase-cache-updated'));
}

export interface CreatePollRpcInput {
  dates: { proposedDate: string; proposedTime?: string | null; location?: string | null }[];
  targetPlayerCount?: number;
  expansionDelayHours?: number;
  maybeHoldHours?: number;
  defaultLocation?: string | null;
  allowMaybe?: boolean;
  note?: string | null;
  source?: 'admin' | 'auto';
  reminderEveningTime?: string | null;
}

export async function createPollRpc(input: CreatePollRpcInput): Promise<GamePoll> {
  if (!state) throw new Error('cache_not_initialized');
  const datesPayload = input.dates.map(d => ({
    proposed_date: d.proposedDate,
    proposed_time: d.proposedTime || null,
    location: d.location || null,
  }));
  const { data, error } = await supabase.rpc('create_game_poll', {
    p_group_id: state.groupId,
    p_dates: datesPayload,
    p_target: input.targetPlayerCount ?? 7,
    p_expansion_delay: input.expansionDelayHours ?? 48,
    p_default_location: input.defaultLocation || null,
    p_allow_maybe: input.allowMaybe ?? true,
    p_note: input.note || null,
    p_source: input.source ?? 'admin',
    p_maybe_hold_hours: input.maybeHoldHours ?? 48,
    p_reminder_evening_time: input.reminderEveningTime || null,
  });
  if (error) throw error;
  const newId = data as string;
  await refreshPollsNow();
  const poll = getPollById(newId);
  if (!poll) throw new Error('poll_not_loaded_after_create');
  return poll;
}

export async function castPollVoteRpc(
  dateId: string,
  response: RsvpResponse,
  comment?: string | null,
): Promise<GamePoll> {
  const { data, error } = await supabase.rpc('cast_poll_vote', {
    p_date_id: dateId,
    p_response: response,
    p_comment: comment || null,
  });
  if (error) throw error;
  const rows = data as Record<string, unknown>[] | null;
  if (!rows || rows.length === 0) throw new Error('poll_not_returned');
  const poll = toGamePoll(rows[0]);
  await refreshPollsNow();
  // Return refreshed copy with dates+votes attached
  return getPollById(poll.id) ?? poll;
}

// Admin / owner / super-admin: cast or edit a vote on behalf of any
// player in the group's roster (typically used for unregistered players).
export async function adminCastPollVoteRpc(
  dateId: string,
  voterPlayerId: string,
  response: RsvpResponse,
  comment?: string | null,
): Promise<GamePoll> {
  const { data, error } = await supabase.rpc('admin_cast_poll_vote', {
    p_date_id: dateId,
    p_voter_player_id: voterPlayerId,
    p_response: response,
    p_comment: comment || null,
  });
  if (error) throw error;
  const rows = data as Record<string, unknown>[] | null;
  if (!rows || rows.length === 0) throw new Error('poll_not_returned');
  const poll = toGamePoll(rows[0]);
  await refreshPollsNow();
  return getPollById(poll.id) ?? poll;
}

export async function adminDeletePollVoteRpc(
  dateId: string,
  voterPlayerId: string,
): Promise<GamePoll> {
  const { data, error } = await supabase.rpc('admin_delete_poll_vote', {
    p_date_id: dateId,
    p_voter_player_id: voterPlayerId,
  });
  if (error) throw error;
  const rows = data as Record<string, unknown>[] | null;
  if (!rows || rows.length === 0) throw new Error('poll_not_returned');
  const poll = toGamePoll(rows[0]);
  await refreshPollsNow();
  return getPollById(poll.id) ?? poll;
}

export async function setPollPreferredDateRpc(
  pollId: string,
  dateId: string | null,
): Promise<GamePoll> {
  const { data, error } = await supabase.rpc('set_poll_preferred_date', {
    p_poll_id: pollId,
    p_date_id: dateId ?? null,
  });
  if (error) throw error;
  const rows = data as Record<string, unknown>[] | null;
  if (!rows || rows.length === 0) throw new Error('poll_not_returned');
  const poll = toGamePoll(rows[0]);
  await refreshPollsNow();
  return getPollById(poll.id) ?? poll;
}

export async function adminSetPollPreferredDateRpc(
  pollId: string,
  voterPlayerId: string,
  dateId: string | null,
): Promise<GamePoll> {
  const { data, error } = await supabase.rpc('admin_set_poll_preferred_date', {
    p_poll_id: pollId,
    p_voter_player_id: voterPlayerId,
    p_date_id: dateId ?? null,
  });
  if (error) throw error;
  const rows = data as Record<string, unknown>[] | null;
  if (!rows || rows.length === 0) throw new Error('poll_not_returned');
  const poll = toGamePoll(rows[0]);
  await refreshPollsNow();
  return getPollById(poll.id) ?? poll;
}

export async function adminReorderPollWaitlistRpc(
  dateId: string,
  playerIds: string[],
): Promise<void> {
  const { error } = await supabase.rpc('admin_reorder_poll_waitlist', {
    p_date_id: dateId,
    p_player_ids: playerIds,
  });
  if (error) throw error;
  await refreshPollsNow();
}

export async function cancelPollRpc(pollId: string, reason?: string | null): Promise<void> {
  const { error } = await supabase.rpc('cancel_game_poll', {
    p_poll_id: pollId,
    p_reason: reason || null,
  });
  if (error) throw error;
  await refreshPollsNow();
}

// Permanently remove a poll and all its dates + votes. Admin-only via
// the underlying RPC. Cascades on the FKs handle child cleanup.
export async function deletePollRpc(pollId: string): Promise<void> {
  const { error } = await supabase.rpc('delete_game_poll', {
    p_poll_id: pollId,
  });
  if (error) throw error;
  await refreshPollsNow();
}

export async function manuallyClosePollRpc(pollId: string, dateId: string): Promise<void> {
  const { error } = await supabase.rpc('manual_close_game_poll', {
    p_poll_id: pollId,
    p_date_id: dateId,
  });
  if (error) throw error;
  await refreshPollsNow();
}

// Migration 084: release a manually-pinned poll back to its prior
// recruitment phase (open / expanded). Clears confirmed_date_id /
// confirmed_at and resets the notification claim slots so a future
// pin can re-notify cleanly. Rejects polls that already have a linked
// game (server raises 'game_already_started').
export async function releasePollPinRpc(pollId: string): Promise<void> {
  const { error } = await supabase.rpc('release_game_poll_pin', {
    p_poll_id: pollId,
  });
  if (error) throw error;
  await refreshPollsNow();
}

// Migration 086: toggle per-date exclude. Setting `disabled=true`
// hides the date from voting (server rejects new votes with
// 'date_disabled' and the auto-close trigger skips it). Setting
// `disabled=false` re-includes the date with its existing votes
// intact. Server-side guards: admin only, not currently-pinned,
// not the last enabled date, no linked game.
export async function setPollDateDisabledRpc(dateId: string, disabled: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_game_poll_date_disabled', {
    p_date_id: dateId,
    p_disabled: disabled,
  });
  if (error) throw error;
  await refreshPollsNow();
}

// Migration 039: admin-toggleable soft lock on voting. Independent of
// poll.status — locks a still-active poll (open/expanded/confirmed) so
// no further votes (member self-RSVP or admin proxy) can land until
// admin unlocks. Idempotent at the SQL level: locking an already-locked
// poll refreshes the timestamp, unlocking an already-unlocked poll is
// a no-op. Throws on cancelled/expired polls (the lock would be
// meaningless on a terminal status).
export async function setPollVotingLockRpc(pollId: string, locked: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_poll_voting_lock', {
    p_poll_id: pollId,
    p_locked: locked,
  });
  if (error) throw error;
  await refreshPollsNow();
}

// Migration 040: resolve a short share slug (the 6-char code embedded
// in the WhatsApp `/p/<slug>` deep link) to the canonical poll UUID.
// Returns null when the slug is unknown so the caller can route to
// a graceful "poll not found" fallback. The RPC is granted to both
// `authenticated` and `anon` so this works during the brief post-
// OAuth window before the supabase session is fully restored.
export async function resolvePollShareSlugRpc(slug: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('resolve_poll_share_slug', { p_slug: slug });
  if (error) throw error;
  return (data as string | null) ?? null;
}

export async function expandPollRpc(pollId: string): Promise<void> {
  const { error } = await supabase.rpc('expand_game_poll', { p_poll_id: pollId });
  if (error) throw error;
  await refreshPollsNow();
}

export async function updatePollTargetRpc(pollId: string, target: number): Promise<void> {
  const { error } = await supabase.rpc('update_poll_target', {
    p_poll_id: pollId,
    p_new_target: target,
  });
  if (error) throw error;
  await refreshPollsNow();
}

export async function updatePollExpansionDelayRpc(pollId: string, hours: number): Promise<void> {
  const { error } = await supabase.rpc('update_poll_expansion_delay', {
    p_poll_id: pollId,
    p_new_delay: hours,
  });
  if (error) throw error;
  await refreshPollsNow();
}

export interface PollMetaPatch {
  target: number;
  expansionDelay: number;
  maybeHoldHours: number;
  note: string | null;
  defaultLocation: string | null;
  allowMaybe: boolean;
  reminderEveningTime?: string | null;
  dateTimes?: Record<string, string>;
}

export async function updatePollMetaRpc(pollId: string, patch: PollMetaPatch): Promise<void> {
  const { error } = await supabase.rpc('update_game_poll_meta', {
    p_poll_id: pollId,
    p_target: patch.target,
    p_expansion_delay: patch.expansionDelay,
    // Empty strings are normalized to NULL on the SQL side so the user
    // can clear note/location by submitting an empty field.
    p_note: patch.note ?? '',
    p_default_location: patch.defaultLocation ?? '',
    p_allow_maybe: patch.allowMaybe,
    p_maybe_hold_hours: patch.maybeHoldHours,
    p_reminder_evening_time: patch.reminderEveningTime ?? null,
  });
  if (error) throw error;
  if (patch.dateTimes && Object.keys(patch.dateTimes).length > 0) {
    const { error: timeErr } = await supabase.rpc('update_poll_date_times', {
      p_poll_id: pollId,
      p_date_times: patch.dateTimes,
    });
    if (timeErr) throw timeErr;
  }
  await refreshPollsNow();
}

// ─── Vote-change notifications opt-in ───────────────────
// Per-poll subscriptions stored in game_poll_change_subscribers. Admins,
// owners, and super-admins are implicitly always notified — only members
// need to opt in via the poll card toggle.

export async function subscribeToPollChangesRpc(pollId: string): Promise<void> {
  const { error } = await supabase.rpc('subscribe_to_poll_changes', { p_poll_id: pollId });
  if (error) throw error;
}

export async function unsubscribeFromPollChangesRpc(pollId: string): Promise<void> {
  const { error } = await supabase.rpc('unsubscribe_from_poll_changes', { p_poll_id: pollId });
  if (error) throw error;
}

export async function getMyPollChangeSubscriptionsRpc(): Promise<string[]> {
  const { data, error } = await supabase.rpc('get_my_poll_change_subscriptions');
  if (error) {
    console.warn('get_my_poll_change_subscriptions failed:', error);
    return [];
  }
  const rows = (data as { poll_id: string }[] | null) ?? [];
  return rows.map(r => r.poll_id);
}

export interface PollChangeRecipient {
  playerName: string;
  role: 'admin' | 'super_admin' | 'subscriber';
}

export async function getPollChangeRecipientsRpc(pollId: string): Promise<PollChangeRecipient[]> {
  const { data, error } = await supabase.rpc('get_poll_change_recipients', { p_poll_id: pollId });
  if (error) {
    console.warn('get_poll_change_recipients failed:', error);
    return [];
  }
  const rows = (data as { player_name: string; role: string }[] | null) ?? [];
  return rows.map(r => ({
    playerName: r.player_name,
    role: (r.role as PollChangeRecipient['role']),
  }));
}

// Per-(user, group) preference for receiving vote-change push pings.
// Defaults to TRUE server-side; admins use this to mute the chatty
// vote_change channel without losing the four major-update channels
// (creation / expansion / confirmation / cancellation). Migration 032.
export async function getMyVoteChangeNotifsRpc(groupId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('get_my_vote_change_notifs', {
    p_group_id: groupId,
  });
  if (error) {
    console.warn('get_my_vote_change_notifs failed:', error);
    return true;
  }
  return data !== false;
}

export async function setMyVoteChangeNotifsRpc(groupId: string, enabled: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_my_vote_change_notifs', {
    p_group_id: groupId,
    p_enabled: enabled,
  });
  if (error) throw error;
}

// Returns the push-subscriber player names of every super-admin who has
// a registered subscription in the given group. Used by the training
// notification helpers to address super-admins on report submissions
// and on 100-question milestones. Defined in migrations 055 and 056
// (idempotent CREATE OR REPLACE — both files install the same function).
export async function getSuperAdminPlayerNamesInGroupRpc(groupId: string): Promise<string[]> {
  const { data, error } = await supabase.rpc('get_super_admin_player_names_in_group', {
    p_group_id: groupId,
  });
  if (error) {
    console.warn('get_super_admin_player_names_in_group failed:', error);
    return [];
  }
  if (!Array.isArray(data)) return [];
  return (data as unknown[]).filter((n): n is string => typeof n === 'string' && n.length > 0);
}

export async function claimPollNotificationsRpc(
  pollId: string,
  kind: 'creation' | 'expanded' | 'confirmed' | 'cancellation' | 'target_filled',
): Promise<boolean> {
  const { data, error } = await supabase.rpc('claim_poll_notifications', {
    p_poll_id: pollId,
    p_kind: kind,
  });
  if (error) { console.warn('claim_poll_notifications failed:', error); return false; }
  return data === true;
}

// Idempotent enqueue (used by runSchedulerSweep backfill for legacy polls
// whose lifecycle trigger never fired). The DB enforces uniqueness on
// (poll_id, kind) where status IN ('pending','running'), so callers can
// fire freely without dedup logic.
export async function enqueuePollNotificationRpc(
  pollId: string,
  kind: 'creation' | 'expanded' | 'confirmed' | 'cancellation' | 'target_filled',
): Promise<void> {
  const { error } = await supabase.rpc('enqueue_poll_notification', {
    p_poll_id: pollId,
    p_kind: kind,
  });
  if (error) {
    console.warn(`enqueue_poll_notification(${kind}) failed:`, error);
  }
}

// Generic enqueue (migration 066) — for kinds that don't have a DB trigger
// because the dispatch context (recipient list, custom message, scenario
// data) is only known on the client. The server-side worker
// (`/api/notification-worker`) reads the payload as-is and forwards it
// to /api/send-push and /api/send-email.
//
// Payload conventions (worker reads these keys):
//   * push_title, push_body — push notification text
//   * email_subject, email_body — email text (RTL wrapping is applied by
//     /api/send-email; just pass plain Hebrew)
//   * recipient_player_names — string[] of player names to dispatch to.
//     The worker resolves push subscriptions and emails server-side.
//   * url — deep-link URL; defaults to '/' if omitted
//
// Used for: reminders (admin-initiated, time-based), training-report
// notifications (batched per quiz session), training milestones
// (per-100Q crossing). Poll lifecycle, vote-change, and trivia reports
// auto-enqueue via DB triggers and don't need this client path.
export async function enqueueNotificationRpc(
  // Kinds that the client enqueues directly (vs. DB-trigger-enqueued
  // lifecycle kinds like 'creation' / 'expanded' / 'confirmed' that
  // flow through `enqueue_poll_notification`). Each kind's CHECK
  // value lives in `notification_jobs.kind` (constraint
  // notification_jobs_kind_check — see migrations 066 + 087).
  kind: 'reminder' | 'training_report_filed' | 'training_report_resolved' | 'training_milestone' | 'date_excluded',
  groupId: string,
  payload: Record<string, unknown>,
  pollId?: string | null,
): Promise<void> {
  const { error } = await supabase.rpc('enqueue_notification', {
    p_kind: kind,
    p_group_id: groupId,
    p_poll_id: pollId ?? null,
    p_payload: payload,
  });
  if (error) {
    console.warn(`enqueue_notification(${kind}) failed:`, error);
  }
}

// ─── Notification job queue (migration 061) ───
//
// Replaces the legacy claim-then-deliver pattern. Lifecycle transitions
// on game_polls / game_poll_votes auto-enqueue jobs via DB triggers; any
// online group member's browser drains the queue via these RPCs. See
// supabase/061-notification-job-queue.sql for the full design.

export type NotificationJobKind =
  | 'creation' | 'expanded' | 'confirmed' | 'cancellation' | 'target_filled';

export type ClaimedNotificationJob = {
  id: string;
  pollId: string;
  kind: NotificationJobKind;
  attempts: number;
};

// Returned instead of a job when the queue handed us a kind this build
// can't dispatch. Distinct from `null` (queue empty) because the caller
// must keep draining rather than stop — see the release call below.
export const UNHANDLED_JOB = 'unhandled' as const;

// Atomic SELECT FOR UPDATE SKIP LOCKED claim. Returns null when the queue
// is empty for this group. The RPC enforces group-membership via auth.uid()
// and (since migration 108) only hands out the kinds `runJob` implements —
// server-only kinds like vote_change stay for /api/notification-worker.
//
// The UNHANDLED_JOB path is version-skew insurance: a kind added to the
// RPC's allowlist before this client learns it would otherwise be claimed
// and stranded in 'running' forever, and the partial unique index on
// (poll_id, kind) would then mute that channel for the poll permanently.
// Releasing hands it straight back with its retry budget intact.
export async function claimNotificationJobRpc(
  groupId: string,
): Promise<ClaimedNotificationJob | typeof UNHANDLED_JOB | null> {
  const { data, error } = await supabase.rpc('claim_notification_job', {
    p_group_id: groupId,
  });
  if (error) {
    console.warn('claim_notification_job failed:', error);
    return null;
  }
  if (!Array.isArray(data) || data.length === 0) return null;
  const row = data[0] as { id: string; poll_id: string; kind: string; attempts: number };
  if (
    row.kind !== 'creation' && row.kind !== 'expanded' &&
    row.kind !== 'confirmed' && row.kind !== 'cancellation' &&
    row.kind !== 'target_filled'
  ) {
    console.warn('claim_notification_job: unhandled kind, releasing', row.kind);
    await releaseNotificationJobRpc(row.id);
    return UNHANDLED_JOB;
  }
  return {
    id: row.id,
    pollId: row.poll_id,
    kind: row.kind,
    attempts: row.attempts,
  };
}

// Hand a claimed job back to the queue without consuming an attempt, so
// the worker that CAN dispatch it still has its full retry budget.
// Migration 108.
export async function releaseNotificationJobRpc(jobId: string): Promise<void> {
  const { error } = await supabase.rpc('release_notification_job', {
    p_job_id: jobId,
  });
  if (error) {
    // Not thrown: the job keeps its 5-min lease, so the server worker
    // picks it up once that expires. Slower, not lost.
    console.warn('release_notification_job failed:', error);
  }
}

// Mark a claimed job done OR failed. On failure with attempts < 3 the RPC
// reverts status to 'pending' for retry; on attempts >= 3 it marks 'failed'
// (terminal). On success the legacy *_notifications_sent_at sentinel on
// game_polls is mirrored too, keeping UI labels and the recovery sweep
// consistent with the new flow.
export async function completeNotificationJobRpc(
  jobId: string,
  success: boolean,
  errorMessage?: string,
): Promise<void> {
  const { error } = await supabase.rpc('complete_notification_job', {
    p_job_id: jobId,
    p_success: success,
    p_error: errorMessage ?? null,
  });
  if (error) {
    // Logged but not thrown — losing a complete-RPC call would just mean
    // the job sits in 'running' until the 5-min lease expires and a
    // future worker re-claims it. Self-healing by design.
    console.warn('complete_notification_job failed:', error);
  }
}

// Clears target_filled_notifications_sent_at so a game that refills can
// announce again. Called after a worker skips a stale 'game is full' job,
// since completing that job stamps the sentinel that would otherwise mute
// the channel permanently. The RPC refuses while the game really is full,
// so this can't be used to force a repeat. Migration 119.
export async function reopenTargetFilledChannelRpc(pollId: string): Promise<void> {
  const { error } = await supabase.rpc('reopen_target_filled_channel', {
    p_poll_id: pollId,
  });
  if (error) console.warn('reopen_target_filled_channel failed:', error);
}

// Preempt a 'target_filled' job when the worker just processed an at-target
// 'confirmed' job. Mirrors the original "המשחק נסגר!" / "המשחק מלא"
// dedup semantics — without this preemption the recipient would get the
// "table is full" message immediately after "the date is locked" for the
// same fill state.
export async function preemptTargetFilledJobRpc(pollId: string): Promise<void> {
  const { error } = await supabase.rpc('preempt_target_filled_job', {
    p_poll_id: pollId,
  });
  if (error) console.warn('preempt_target_filled_job failed:', error);
}

export async function linkPollToGameRpc(pollId: string, gameId: string): Promise<void> {
  const { error } = await supabase.rpc('link_poll_to_game', {
    p_poll_id: pollId,
    p_game_id: gameId,
  });
  if (error) throw error;
  await refreshPollsNow();
}

// ─── Push Notification Subscriptions ───

export async function isPushSubscriptionStored(
  groupId: string,
  endpoint: string
): Promise<boolean> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;
  const { data, error } = await supabase
    .from('push_subscriptions')
    .select('id')
    .eq('group_id', groupId)
    .eq('user_id', user.id)
    .eq('endpoint', endpoint)
    .maybeSingle();
  if (error) return true; // On transient network error, assume stored so we don't churn
  return !!data;
}

export async function savePushSubscription(
  groupId: string,
  playerName: string | null,
  subscription: PushSubscription
): Promise<void> {
  if (isObserverMode()) return;
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  const keys = subscription.toJSON().keys;
  if (!keys?.p256dh || !keys?.auth) return;

  // Use the server-side RPC to upsert for the active group AND sync the
  // device endpoint across all other groups where the user is a member.
  // Previously, upserting on (user_id, endpoint) moved a multi-group user's
  // row to whichever group they viewed last, breaking pushes in their
  // primary group.
  const { error: rpcError } = await supabase.rpc('sync_user_push_subscription', {
    p_group_id: groupId,
    p_player_name: playerName,
    p_endpoint: subscription.endpoint,
    p_keys_p256dh: keys.p256dh,
    p_keys_auth: keys.auth,
  });

  if (rpcError) {
    const { error: upsertError } = await supabase.from('push_subscriptions').upsert({
      group_id: groupId,
      user_id: user.id,
      player_name: playerName,
      endpoint: subscription.endpoint,
      keys_p256dh: keys.p256dh,
      keys_auth: keys.auth,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'group_id,user_id,endpoint' });
    if (upsertError) {
      console.warn('Failed to save push subscription:', upsertError);
      return;
    }
  }
}

export async function deletePushSubscription(endpoint: string): Promise<void> {
  const { error } = await supabase.from('push_subscriptions')
    .delete().eq('endpoint', endpoint);
  if (error) console.warn('Failed to delete push subscription:', error);
}

export async function getGroupPushSubscribers(groupId: string): Promise<{ userId: string | null; playerName: string | null; endpoint: string }[]> {
  const { data, error } = await supabase.from('push_subscriptions')
    .select('user_id, player_name, endpoint')
    .eq('group_id', groupId);
  if (error) { console.warn('Failed to fetch push subs:', error); return []; }
  return (data || []).map(r => ({
    userId: (r.user_id as string | null) ?? null,
    playerName: r.player_name as string | null,
    endpoint: r.endpoint as string,
  }));
}
