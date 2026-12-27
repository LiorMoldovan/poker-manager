/**
 * Google Gemini AI Integration for Poker Forecasts
 * Get your API key at: https://aistudio.google.com/app/apikey
 */

import { generateMilestones as generateMilestonesEngine, nextCareerGameMilestone } from './milestones';
import { formatHebrewHalf } from './calculations';
import { Game, PeriodMarkers, PlayerStats, LiveGameTTSPool, TTSPlayerMessages, TTSMessage, TTSRivalry, PlayerTraits, TTSPlaceholder, TTSAnticipatedCategory, ChipValue, PhotoChipCountResult, PhotoChipCountStack, PhotoChipCountErrorCode } from '../types';
import { getTraitsForPlayer } from './playerTraits';
import { getAllPlayerTraits } from '../database/storage';
import { getRebuyRecords, isPlayerFemale, getAllPlayers, getAllGames, getAllGamePlayers, getSettings } from '../database/storage';
import { getComboHistory } from './comboHistory';
import { fetchTrainingAnswers } from '../database/trainingData';
import { recordSuccess, recordRateLimit, readRateLimitHeaders } from './aiUsageTracker';
import { proxyGeminiGenerate, proxyGeminiGenerateWithSignal, proxyGeminiModels, pollinationsImage } from './apiProxy';
import { isGeminiEnabledForCurrentGroup } from './aiEligibility';
import { getLocalGeminiKey } from './localApiKey';
import { getComicStyle } from './comicStyles';
import type { ComicScript, ComicStyleKey, ComicPanel } from '../types';
import { logChipCountAttempt, type ChipCountDebugContext, type ChipCountDebugOutcome } from './chipCountDebug';
import { TEXT_PRIMARY, TEXT_SECONDARY, TEXT_FALLBACK_PREVIEW, TEXT_FALLBACK_25, TEXT_FALLBACK_LITE, CHIP_COUNT_MODEL, STRUCTURED_FAST } from './geminiModels';
// `ChipCountDebugOutcome` is used inside `runWholePhotoShot.logAttempt`'s
// signature. The import is type-only so it has no runtime cost.

// v5.62 — DownscaledImage, RGB, HSL, DetectStackRegionsResult imports
// removed alongside the per-stack pipeline they served. The whole-photo
// counter operates directly on the base64 the modal hands us.

/** Clamp a numeric value to a closed range. Locally re-introduced after
 *  the per-stack pipeline (where it lived) was deleted. */
function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

// Models ordered by quality — cascading fallback from best to lightest.
// On rate-limit (429) or not-found (404), the next model is tried automatically.
// Ids come from `geminiModels.ts` so the Settings model checker can see
// what we depend on; see that file for why each slot holds what it does.
export const API_CONFIGS = [
  { version: 'v1beta', model: TEXT_PRIMARY },
  { version: 'v1beta', model: TEXT_SECONDARY },
  { version: 'v1beta', model: TEXT_FALLBACK_PREVIEW },
  { version: 'v1beta', model: TEXT_FALLBACK_25 },
  { version: 'v1beta', model: TEXT_FALLBACK_LITE },
];

// 3-minute in-memory cooldown for models that return 503 / timeout so retries
// and back-to-back calls skip a temporarily overloaded model instead of waiting.
const modelCooldownUntil = new Map<string, number>();
function getOrderedApiConfigs() {
  const now = Date.now();
  const ready = API_CONFIGS.filter(c => (modelCooldownUntil.get(c.model) || 0) <= now);
  const cooled = API_CONFIGS.filter(c => (modelCooldownUntil.get(c.model) || 0) > now);
  return [...ready, ...cooled];
}

// Friendly display names for UI badge. Retired models stay listed: stored
// records (forecast.aiModel, chip-count modelUsed) still name them, and a
// game from last spring should not start rendering a raw model id.
export const MODEL_DISPLAY_NAMES: Record<string, string> = {
  'gemini-4-hydrogen': '4 Hydrogen',
  'gemini-3.8-flash': '3.8 Flash',
  'gemini-3-flash-preview': '3 Flash',
  'gemini-3.1-flash-lite': '3.1 Flash-Lite',
  'gemini-3.5-flash': '3.5 Flash',
  'gemini-3.5-flash-lite': '3.5 Flash-Lite',
  'gemini-2.5-flash': '2.5 Flash',
  'gemini-2.5-flash-lite': '2.5 Flash-Lite',
  'gemini-2.5-pro': '2.5 Pro',
  // Comic image provider — Pollinations (anonymous, free).
  'pollinations/flux': 'FLUX',
  'pollinations/zimage': 'Pollinations',
};

export const getModelDisplayName = (model: string): string =>
  MODEL_DISPLAY_NAMES[model] || model;

// Track which model last succeeded (readable by UI for display)
let lastUsedModel = '';
export const getLastUsedModel = () => lastUsedModel;

interface FallbackCallOptions {
  prompt: string;
  apiKey: string;
  temperature?: number;
  maxOutputTokens?: number;
  topP?: number;
  topK?: number;
  responseMimeType?: string;
  label?: string;
}

// Gemini 3.x models spend output tokens on internal reasoning before writing
// a single word, and those thinking tokens count against `maxOutputTokens` —
// the same mechanism that cut chip-count JSON mid-string in v5.62.5. Chip
// counting solved it with `thinkingBudget: 0`, which is right for extraction
// and wrong here: forecasts and summaries are the text members actually read,
// and taking away the model's reasoning to save tokens trades the wrong thing.
// So give the answer room instead — retry the same model with a larger budget
// before falling through to a weaker one. Unused budget costs nothing; you are
// billed for tokens produced, not tokens allowed.
const TOKEN_ESCALATION = [1, 4];
const MAX_OUTPUT_TOKEN_CEILING = 32768;

/**
 * Cut a truncated response back to its last complete sentence.
 *
 * A summary that stops mid-word ("...בעוד אורן ביצע קאמבק של") reads as
 * broken; the same text ending one sentence earlier just reads as short.
 * Only used as a last resort, once every retry has still come back truncated.
 * Returns the input unchanged when there is no sentence break to fall back to,
 * or when trimming would throw away more than half the text.
 */
const trimToCompleteSentence = (text: string): string => {
  const trimmed = text.trimEnd();
  // Lookahead for whitespace/end so a decimal ("ממוצע 3.5") is not mistaken
  // for a sentence break.
  const breaks = [...trimmed.matchAll(/[.!?](?=\s|$)/g)];
  if (!breaks.length) return trimmed;
  const last = breaks[breaks.length - 1];
  const end = (last.index ?? 0) + 1;
  if (end === trimmed.length) return trimmed;
  return end >= trimmed.length * 0.5 ? trimmed.slice(0, end) : trimmed;
};

/**
 * Centralized Gemini API call with automatic model fallback.
 * Tries each model in API_CONFIGS order; on 429/404/503/SAFETY/empty, falls back to the next.
 * On a truncated response, retries the same model with a larger token budget.
 * Returns { text, model } on success, throws on total failure.
 */
const callWithFallback = async (opts: FallbackCallOptions): Promise<{ text: string; model: string; usage?: Record<string, number> }> => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('אין חיבור לאינטרנט — לא ניתן להפעיל AI');
  }
  // No default temperature. Google's guidance for the whole Gemini 3.x
  // line is explicit: "temperature, top_p and top_k are no longer
  // recommended — Gemini 3's reasoning capabilities are optimized for
  // the default settings. Remove these parameters from all requests."
  // Every model in API_CONFIGS is 3.x, so a caller that says nothing now
  // gets the model's own defaults (temperature 1.0) instead of the 0.7
  // we used to force. Callers that genuinely need determinism — JSON
  // extraction, vision — still pass an explicit value and are honoured.
  const { prompt, apiKey, temperature, maxOutputTokens = 4096, topP, topK, responseMimeType, label = 'AI' } = opts;
  let lastError = '';
  let fallbackFrom: string | undefined;

  // Longest truncated answer seen across every model and budget. Kept only as
  // a last resort, so a bad night degrades to a short summary rather than an
  // error screen.
  let bestPartial: { text: string; model: string; usage?: Record<string, number> } | null = null;

  for (const config of getOrderedApiConfigs()) {
    for (let attempt = 0; attempt < TOKEN_ESCALATION.length; attempt++) {
      const budget = Math.min(maxOutputTokens * TOKEN_ESCALATION[attempt], MAX_OUTPUT_TOKEN_CEILING);
      // Already at the ceiling — a retry would send the identical request.
      if (attempt > 0 && budget <= Math.min(maxOutputTokens * TOKEN_ESCALATION[attempt - 1], MAX_OUTPUT_TOKEN_CEILING)) break;
      console.log(`   ${label}: trying ${config.model}${attempt > 0 ? ` (retry, ${budget} tokens)` : ''}...`);

      try {
        const genConfig: Record<string, unknown> = { maxOutputTokens: budget };
        if (temperature !== undefined) genConfig.temperature = temperature;
        if (topP !== undefined) genConfig.topP = topP;
        if (topK !== undefined) genConfig.topK = topK;
        if (responseMimeType) genConfig.responseMimeType = responseMimeType;
        if (config.model.startsWith('gemini-4-')) {
          // Gemini 4 Hydrogen defaults to `high` thinking, which can exceed
          // mobile patience / function budgets; `medium` preserves accuracy at Flash speed.
          genConfig.thinkingConfig = { thinkingLevel: 'medium' };
        }

        const response = await proxyGeminiGenerate(config.version, config.model, apiKey, {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: genConfig,
        });

        if (!response.ok) {
          const errData = await response.json().catch(() => ({}));
          const errMsg = errData?.error?.message || `Status ${response.status}`;
          const errCode = errData?.error?.code;
          console.warn(`   ${label}: ${config.model} failed: ${errMsg}`);
          lastError = errMsg;
          // Server-side gate: this group has no Gemini key configured AND
          // isn't the platform-owner group, so the proxy refused the call
          // (see `api/gemini.ts` v5.60.3+). Every fallback model would fail
          // the same way — fail fast with the canonical NO_API_KEY sentinel
          // so the calling screen renders the friendly "set your key" notice
          // instead of cycling through retries and surfacing a red error.
          if (response.status === 403 && (errCode === 'aiKeyRequired' || errMsg.includes('Gemini API key'))) {
            throw new Error('NO_API_KEY');
          }
          // Synthesized 503 from `apiProxy.ts` when the /api/* Edge Function
          // route doesn't exist in this environment (typically: localhost dev
          // server). Every fallback model would hit the same wall — fail fast
          // with a clean sentinel so the calling screen renders the
          // "AI proxy unavailable" notice instead of cycling through retries.
          if (response.status === 503 && errCode === 'aiProxyUnavailable') {
            throw new Error('AI_PROXY_UNAVAILABLE');
          }
          if (response.status === 429) {
            const rlHeaders = readRateLimitHeaders(response);
            recordRateLimit(config.model, rlHeaders, errMsg);
            if (!fallbackFrom) fallbackFrom = config.model;
            break;
          }
          if (response.status === 404 || response.status === 503 || response.status === 504) {
            if (response.status === 503 || response.status === 504) {
              modelCooldownUntil.set(config.model, Date.now() + 3 * 60_000);
            }
            if (!fallbackFrom) fallbackFrom = config.model;
            break;
          }
          if (response.status === 400 && errMsg.includes('API key')) throw new Error('INVALID_API_KEY');
          break;
        }

        const data = await response.json();
        const candidate = data?.candidates?.[0];
        const finishReason = candidate?.finishReason;

        if (finishReason === 'SAFETY') {
          console.warn(`   ${label}: ${config.model} blocked by safety filter`);
          lastError = 'Safety filter';
          continue;
        }

        const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
        const text = parts
          .map((p: { text?: string }) => (typeof p?.text === 'string' ? p.text : ''))
          .join('')
          .trim();

        const usage = data?.usageMetadata ? {
          promptTokens: data.usageMetadata.promptTokenCount || 0,
          outputTokens: data.usageMetadata.candidatesTokenCount || 0,
          thinkingTokens: data.usageMetadata.thoughtsTokenCount || 0,
          totalTokens: data.usageMetadata.totalTokenCount || 0,
        } : undefined;

        // Truncated. This used to ship as-is whenever 60+ characters had made it
        // through, which is how members ended up reading a summary that stopped
        // mid-word. Keep it aside and retry with more room instead.
        if (finishReason === 'MAX_TOKENS') {
          if (text.length > (bestPartial?.text.length ?? 0)) {
            bestPartial = { text, model: config.model, usage };
          }
          console.warn(`   ${label}: ${config.model} truncated at ${budget} tokens (${usage?.thinkingTokens ?? '?'} spent thinking, ${text.length} chars written)`);
          lastError = 'Token limit exceeded';
          continue;
        }

        if (!text) {
          console.warn(`   ${label}: ${config.model} returned empty response`);
          lastError = 'Empty response';
          continue;
        }

        console.log(`   ${label}: ✅ ${config.model} responded (${text.length} chars)`);
        lastUsedModel = config.model;

        const rlHeaders = readRateLimitHeaders(response);
        recordSuccess(config.model, label, usage?.totalTokens, fallbackFrom, rlHeaders);

        return { text, model: config.model, usage };
      } catch (err) {
        if (err instanceof Error && (
          err.message === 'INVALID_API_KEY' ||
          err.message === 'NO_API_KEY' ||
          err.message === 'AI_PROXY_UNAVAILABLE'
        )) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`   ${label}: ${config.model} error: ${msg}`);
        lastError = msg;
        continue;
      }
    }
  }

  // Every model at every budget came back truncated. A short answer that ends
  // cleanly still beats an error, so ship the longest one — trimmed back to a
  // full sentence, because a dangling fragment is what this whole path exists
  // to prevent. JSON callers are left untrimmed: a partial object cannot be
  // repaired by cutting it, and they have their own fallbacks.
  if (bestPartial && bestPartial.text.length >= 60) {
    const text = responseMimeType ? bestPartial.text : trimToCompleteSentence(bestPartial.text);
    console.warn(`   ${label}: every model truncated — shipping ${text.length} chars from ${bestPartial.model}`);
    lastUsedModel = bestPartial.model;
    recordSuccess(bestPartial.model, label, bestPartial.usage?.totalTokens, fallbackFrom);
    return { ...bestPartial, text };
  }

  throw new Error(`ALL_MODELS_FAILED: ${lastError}`);
};

export interface RunGeminiTextOptions {
  temperature?: number;
  maxOutputTokens?: number;
  label?: string;
  /** כשמוגדר (למשל application/json) — מכוון את המודל לפלט מובנה; עובר ל-callWithFallback */
  responseMimeType?: string;
  topP?: number;
  topK?: number;
}

/** Probability that ANY trait block is included on a given AI call.
 * Lower = AI text anchored less often on player personality, more on game data. */
const TRAIT_BLOCK_INCLUSION_PROBABILITY = 0.7;

/** Probability that the trait subset includes 2 players instead of 1, when traits ARE included.
 * Lower = each trait surfacing is lighter (1 player getting flavor, not 2). */
const TRAIT_BLOCK_TWO_PLAYER_PROBABILITY = 0.4;

/** Pick which players (if any) should have their traits surfaced for this AI call.
 * Returns null when traits should be skipped entirely so AI text varies week-to-week
 * instead of leaning on the same personality blurbs every time. */
export function selectTraitPlayers(playerNames: string[]): string[] | null {
  if (Math.random() >= TRAIT_BLOCK_INCLUSION_PROBABILITY) return null;
  const allTraits = getAllPlayerTraits();
  if (allTraits.size === 0) return null;
  const withTraits = playerNames.filter(n => allTraits.has(n));
  if (withTraits.length === 0) return null;
  const wantTwo = Math.random() < TRAIT_BLOCK_TWO_PLAYER_PROBABILITY;
  const count = Math.min(withTraits.length, wantTwo ? 2 : 1);
  const shuffled = [...withTraits].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}

/** Build a compact trait block for AI prompts. Returns empty string most of the time —
 * when present, only includes 1-2 random players' traits as light flavor, never the full roster.
 * This deliberately under-supplies the AI so personality blurbs don't dominate every generation. */
function buildTraitBlock(playerNames: string[]): string {
  const selected = selectTraitPlayers(playerNames);
  if (!selected) return '';
  const allTraits = getAllPlayerTraits();
  const lines: string[] = [];
  for (const name of selected) {
    const t = allTraits.get(name);
    if (!t) continue;
    const parts: string[] = [];
    if (t.nickname) parts.push(`כינוי "${t.nickname}"`);
    if (t.job) parts.push(t.job);
    if (t.team) parts.push(`אוהד ${t.team}`);
    if (t.style.length > 0) parts.push(`סגנון: ${t.style.join('/')}`);
    if (t.quirks.length > 0) parts.push(`תכונות: ${t.quirks.join(', ')}`);
    if (parts.length > 0) lines.push(`${name}: ${parts.join(', ')}`);
  }
  if (lines.length === 0) return '';
  return `\n--- רמז אופציונלי על שחקן/ים (השתמש רק אם זה באמת מוסיף ערך, אחרת התעלם) ---\n${lines.join('\n')}\n---\n`;
}

/** Plain-text Gemini call with model fallback (used by training admin, coaching, etc.). */
export async function runGeminiTextPrompt(
  apiKey: string,
  prompt: string,
  options?: RunGeminiTextOptions,
): Promise<string> {
  const result = await callWithFallback({
    prompt,
    apiKey,
    ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
    maxOutputTokens: options?.maxOutputTokens ?? 8192,
    topP: options?.topP,
    topK: options?.topK,
    responseMimeType: options?.responseMimeType,
    label: options?.label ?? 'gemini_text',
  });
  return result.text;
}

export const isOnline = (): boolean => navigator.onLine;

// Returns a usable signal that AI calls will work for the CURRENT group:
//   - The group's own per-group key when set (trimmed, non-empty).
//   - The sentinel `'server-managed'` when the current group is the
//     platform-owner group (`VITE_OWNER_GROUP_ID`) — in that case the
//     proxy can omit the key and the server falls back to the platform
//     `GEMINI_API_KEY` env var.
//   - `null` for every other group without its own key — AI affordances
//     across the UI must hide/disable, because the server will refuse
//     the call. (Pre-v5.60.3 this returned `'server-managed'` for ALL
//     groups, which silently drained the platform owner's quota for any
//     group that hadn't set its own key — the bug this comment was
//     written to remember not to reintroduce.)
export const getGeminiApiKey = (): string | null => {
  // Device-local personal key takes priority over the shared group key.
  const local = getLocalGeminiKey();
  if (local) return local;
  const key = getSettings()?.geminiApiKey;
  if (key && key.trim()) return key;
  return isGeminiEnabledForCurrentGroup() ? 'server-managed' : null;
};

export interface PlayerForecastData {
  name: string;
  isFemale: boolean;
  gamesPlayed: number;
  totalProfit: number;
  avgProfit: number;
  winCount: number;
  lossCount: number;
  winPercentage: number;
  currentStreak: number; // positive = wins, negative = losses
  bestWin: number;
  worstLoss: number;
  // All game results with dates and game IDs (most recent first)
  gameHistory: { profit: number; date: string; gameId: string; location?: string }[];
  daysSinceLastGame: number;
  isActive: boolean; // played in last 2 months
}

export interface ForecastResult {
  name: string;
  expectedProfit: number;
  highlight: string;
  sentence: string;
  isSurprise: boolean;
  preGameTeaser?: string;
}

export type { MilestoneItem } from '../types';
export { generateMilestones, adaptForecastData, getSentimentColors } from './milestones';

const HEBREW_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

export const detectPeriodMarkers = (
  gameDate: Date,
  allGames: Game[],
  gameNightDays: number[] = [4, 6]
): PeriodMarkers => {
  const year = gameDate.getFullYear();
  const month = gameDate.getMonth();
  const half: 1 | 2 = month < 6 ? 1 : 2;
  const halfEndMonth = half === 1 ? 5 : 11;

  const completedGames = allGames.filter(g => g.status === 'completed');

  const isSameMonth = (d: Date) => d.getFullYear() === year && d.getMonth() === month;
  const isSameHalf = (d: Date) => d.getFullYear() === year && (d.getMonth() < 6 ? 1 : 2) === half;
  const isSameYear = (d: Date) => d.getFullYear() === year;

  const gamesBeforeInMonth = completedGames.filter(g => {
    const d = new Date(g.date || g.createdAt);
    return isSameMonth(d) && d < gameDate;
  });
  const gamesBeforeInHalf = completedGames.filter(g => {
    const d = new Date(g.date || g.createdAt);
    return isSameHalf(d) && d < gameDate;
  });
  const gamesBeforeInYear = completedGames.filter(g => {
    const d = new Date(g.date || g.createdAt);
    return isSameYear(d) && d < gameDate;
  });

  const hasRemainingGameNight = (afterDate: Date, endMonth: number, endYear: number): boolean => {
    const d = new Date(afterDate);
    d.setDate(d.getDate() + 1);
    const endDate = new Date(endYear, endMonth + 1, 0, 23, 59, 59);
    while (d <= endDate) {
      if (gameNightDays.includes(d.getDay())) return true;
      d.setDate(d.getDate() + 1);
    }
    return false;
  };

  return {
    isFirstGameOfMonth: gamesBeforeInMonth.length === 0,
    isLastGameOfMonth: !hasRemainingGameNight(gameDate, month, year),
    isFirstGameOfHalf: gamesBeforeInHalf.length === 0,
    isLastGameOfHalf: !hasRemainingGameNight(gameDate, halfEndMonth, year),
    isFirstGameOfYear: gamesBeforeInYear.length === 0,
    isLastGameOfYear: !hasRemainingGameNight(gameDate, 11, year),
    monthName: HEBREW_MONTHS[month],
    halfLabel: formatHebrewHalf(half, year),
    year,
  };
};

export const isHostPlayer = (pName: string, loc?: string): boolean => {
  if (!loc || !pName) return false;
  const cleanLoc = loc.trim().replace(/^אצל\s+/i, '');
  return cleanLoc === pName.trim() || loc.includes(pName.trim()) || pName.includes(cleanLoc);
};

/**
 * Global ranking context for accurate table rankings
 * Rankings should be calculated among ACTIVE players only (33% threshold)
 */
export interface GlobalRankingContext {
  // All-time rankings (among active players with 33% of all games)
  allTime: {
    totalActivePlayers: number;
    totalGames: number;
    threshold: number; // minimum games to be "active"
    rankings: { name: string; rank: number; profit: number; gamesPlayed: number }[];
  };
  // Current year rankings (among active players with 33% of this year's games)
  currentYear: {
    year: number;
    totalActivePlayers: number;
    totalGames: number;
    threshold: number;
    rankings: { name: string; rank: number; profit: number; gamesPlayed: number }[];
  };
  // Current half rankings
  currentHalf: {
    half: 1 | 2;
    year: number;
    totalActivePlayers: number;
    totalGames: number;
    threshold: number;
    rankings: { name: string; rank: number; profit: number; gamesPlayed: number }[];
  };
}


/**
 * Game dates reach this module in two shapes: ISO from the games table, and
 * the DD/MM/YYYY strings the screens pre-format onto `gameHistory`. `new Date`
 * reads the latter as MM/DD/YYYY, so 03/09/2026 became 9 March and anything
 * past the 12th of a month became Invalid Date — which wrecked both the sort
 * and the day count below. The forecast teaser opened with "back at אייל after
 * 184 days" on a night when the group had played there six days earlier.
 */
const parseHistoryDate = (dateStr: string): Date => {
  const parts = dateStr.split('/');
  if (parts.length >= 3) {
    const day = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    let year = parseInt(parts[2], 10);
    if (year < 100) year += 2000;
    return new Date(year, month, day);
  }
  return new Date(dateStr);
};

/**
 * Analyze location data and return insights only when genuinely interesting.
 * Returns an empty string if location is absent, insufficient data, or nothing notable.
 */
export const buildLocationInsights = (
  players: { name: string; gameHistory: { profit: number; date: string; location?: string }[]; avgProfit: number }[],
  location?: string,
  allGamesWithLocations?: { location?: string; date: string }[]
): string => {
  if (!location) return '';

  const insights: string[] = [];

  // Per-player: compare performance at this location vs overall (need >= 3 games)
  for (const p of players) {
    const gamesHere = p.gameHistory.filter(g => g.location === location);
    if (gamesHere.length < 3) continue;
    const avgHere = Math.round(gamesHere.reduce((s, g) => s + g.profit, 0) / gamesHere.length);
    const overallAvg = Math.round(p.avgProfit);
    const diff = avgHere - overallAvg;
    if (Math.abs(diff) >= 20) {
      const tag = diff > 0 ? 'קמע' : 'מקולל';
      insights.push(`${p.name} ${tag} אצל ${location}: ממוצע ${avgHere >= 0 ? '+' : ''}${avgHere} ב-${gamesHere.length} משחקים (לעומת ${overallAvg >= 0 ? '+' : ''}${overallAvg} כלל)`);
    }
  }

  // Group-level: haven't played here in a while?
  if (allGamesWithLocations) {
    const gamesAtLoc = allGamesWithLocations
      .filter(g => g.location === location)
      .sort((a, b) => parseHistoryDate(b.date).getTime() - parseHistoryDate(a.date).getTime());
    if (gamesAtLoc.length > 0) {
      const lastDate = parseHistoryDate(gamesAtLoc[0].date);
      const daysSince = Math.round((Date.now() - lastDate.getTime()) / (1000 * 60 * 60 * 24));
      if (daysSince > 30) {
        insights.push(`חזרה אצל ${location} אחרי ${daysSince} יום! פעם אחרונה: ${lastDate.toLocaleDateString('he-IL', { day: 'numeric', month: 'short' })}`);
      }
    } else {
      insights.push(`פעם ראשונה שהקבוצה משחקת אצל ${location}!`);
    }

  }

  if (insights.length === 0) return '';
  return `🏠 תובנות מיקום (אצל ${location}):\n${insights.join('\n')}`;
};

/**
 * Same logic as Graphs → Impact: avg profit when another tonight's player was in the game vs not.
 * Used only as prompt context (does not change locked numeric forecasts — keeps zero-sum stable).
 */
const buildTonightRosterImpactLines = (tonightNames: string[]): string => {
  const allPlayers = getAllPlayers();
  const idByName = new Map(allPlayers.map(p => [p.name, p.id]));
  const tonightIds = [...new Set(tonightNames.map(n => idByName.get(n)).filter(Boolean) as string[])];
  if (tonightIds.length < 2) return '';

  const games = getAllGames().filter(g => g.status === 'completed');
  const allGp = getAllGamePlayers();

  const lines: string[] = [];
  const minSide = 2;
  const minAbsImpact = 12;

  for (const pid of tonightIds) {
    const pname = allPlayers.find(p => p.id === pid)?.name;
    if (!pname) continue;

    const rows: { other: string; impact: number; avgWith: number; avgWithout: number; wg: number; wog: number }[] = [];

    for (const oid of tonightIds) {
      if (oid === pid) continue;
      const oname = allPlayers.find(p => p.id === oid)?.name;
      if (!oname) continue;

      let withSum = 0, withG = 0, withoutSum = 0, withoutG = 0;
      for (const g of games) {
        const gps = allGp.filter(gp => gp.gameId === g.id);
        const self = gps.find(gp => gp.playerId === pid);
        if (!self) continue;
        const otherPlayed = gps.some(gp => gp.playerId === oid);
        if (otherPlayed) {
          withSum += self.profit;
          withG++;
        } else {
          withoutSum += self.profit;
          withoutG++;
        }
      }
      if (withG < minSide || withoutG < minSide) continue;
      const avgWith = withSum / withG;
      const avgWithout = withoutSum / withoutG;
      const impact = Math.round(avgWith - avgWithout);
      if (Math.abs(impact) < minAbsImpact) continue;
      rows.push({ other: oname, impact, avgWith: Math.round(avgWith), avgWithout: Math.round(avgWithout), wg: withG, wog: withoutG });
    }

    rows.sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
    const top = rows.slice(0, 2);
    if (top.length === 0) continue;

    const parts = top.map(t => {
      const sign = t.impact >= 0 ? '+' : '';
      return `${sign}${t.impact}₪ מול ${t.other} (ממוצע ${t.avgWith >= 0 ? '+' : ''}${t.avgWith} ב-${t.wg} משחקים יחד לעומת ${t.avgWithout >= 0 ? '+' : ''}${t.avgWithout} ב-${t.wog} בלי)`;
    });
    lines.push(`• ${pname}: ${parts.join(' | ')}`);
  }

  if (lines.length === 0) return '';
  return `\n📎 השפעת נוכחות מול משתתפי הערב (נתון היסטורי בלבד — לא מחליף את חיזוי הסכום הנעול):\n${lines.join('\n')}\nאפשר לשלב משפט קצר אם זה חזק; אסור לסתור את כיוון ועוצמת החיזוי הנעול.`;
};

/**
 * Targeted retry for players the main forecast call skipped (or returned a
 * too-short/empty sentence for). Those players would otherwise fall back to a
 * canned template line, which reads as "the old static forecast" next to the
 * rich AI sentences the rest of the table got. The locked prediction numbers
 * are NOT touched here — we only ask the model for fresh highlight+sentence
 * text for the named players, using the exact same per-player data card the
 * main prompt used. Returns the parsed entries (best-effort); on any failure
 * it returns [] so the caller keeps the existing fallback behaviour.
 */
/** Turns an internal fact-check reason code into an instruction the model can
 *  act on. Without this a retry is just a re-roll of the same dice. */
const REJECTION_GUIDANCE: Array<[RegExp, string]> = [
  [/tone_mismatch: optimistic/, 'הניסיון הקודם נפסל: הוא נכתב כחגיגה מול חיזוי שלילי. כתוב אתגר או עידוד-קאמבק, בלי מומנטום/הצלחה/ניצחון'],
  [/tone_mismatch: pessimistic/, 'הניסיון הקודם נפסל: הוא נכתב בטון פסימי מול חיזוי חיובי. כתוב בביטחון'],
  [/last_game: claimed loss but actually won/, 'הניסיון הקודם נפסל: הוא טען שהשחקן הפסיד במשחק האחרון — הוא ניצח'],
  [/last_game: claimed win but actually lost/, 'הניסיון הקודם נפסל: הוא טען שהשחקן ניצח במשחק האחרון — הוא הפסיד'],
  [/record_scope/, 'הניסיון הקודם נפסל: הוא קרא לתוצאה "שיא" בלי לציין את התקופה'],
  [/rank/, 'הניסיון הקודם נפסל: הוא טעה בדירוג. קח את הדירוג מהכרטיס בלבד'],
  [/streak/, 'הניסיון הקודם נפסל: הוא טעה ברצף. קח את הרצף מהכרטיס בלבד'],
];

const buildRejectionBlock = (
  names: string[],
  rejectionByName?: Map<string, string[]>,
): string => {
  if (!rejectionByName) return '';
  const lines: string[] = [];
  for (const name of names) {
    const reasons = rejectionByName.get(name);
    if (!reasons?.length) continue;
    const guidance = REJECTION_GUIDANCE
      .filter(([re]) => reasons.some(r => re.test(r)))
      .map(([, text]) => text);
    lines.push(`• ${name}: ${guidance.length ? guidance.join('. ') : 'הניסיון הקודם נפסל בבדיקת העובדות — הישען רק על מספרים שמופיעים בכרטיס'}`);
  }
  return lines.length ? `\n\n⚠️ תקן בדיוק את מה שנכשל:\n${lines.join('\n')}\n` : '';
};

/**
 * Check whether a player's name is mentioned in text, accounting for Hebrew prefixes
 * and possible aliases/parentheses in the player name (e.g. "דן2 (שכן של ליאור)").
 */
const isPlayerMentioned = (text: string, playerName: string): boolean => {
  if (!text || !playerName) return false;
  if (text.includes(playerName)) return true;
  const cleanName = playerName.replace(/\s*\([^)]*\)/g, '').trim();
  if (cleanName && text.includes(cleanName)) return true;
  return false;
};

/**
 * Automatically cleans common Hebrew LLM grammatical errors:
 * 1. "רצף של ניצחון/הפסד אחד" -> A single game is never a streak!
 * 2. "מצטרף אליהם X ו-Y" -> If multiple players join, verb must be plural ("מצטרפים אליהם").
 */
const sanitizeHebrewGrammar = (text: string, isReturningCombo: boolean = false): string => {
  if (!text) return '';
  let res = text
    // A single win/loss is not a streak
    .replace(/(?:ב)?רצף של (?:ניצחון|נצחון) (?:אחד|בודד|יחיד)/g, 'אחרי ניצחון במשחק הקודם')
    .replace(/(?:ב)?רצף של הפסד (?:אחד|בודד|יחיד)/g, 'אחרי הפסד במשחק הקודם')
    .replace(/(?:ב)?רצף של משחק אחד/g, 'משחק בודד')
    .replace(/(?:ב)?רצף של 1 (?:נצחונות|ניצחונות)/g, 'ניצחון במשחק הקודם')
    .replace(/(?:ב)?רצף של 1 הפסדים/g, 'הפסד במשחק הקודם')
    .replace(/ברצף של 1\b/g, 'אחרי משחק אחד')
    .replace(/רצף של 1\b/g, 'משחק בודד')
    // Plural verb agreement when multiple players join a lineup
    .replace(/מצטרף אליהם ([^,.!?]+ ו[^,.!?]+)/g, 'מצטרפים אליהם $1')
    .replace(/כשאליהם מצטרף ([^,.!?]+ ו[^,.!?]+)/g, 'כשאליהם מצטרפים $1')
    .replace(/מצטרף לשולחן ([^,.!?]+ ו[^,.!?]+)/g, 'מצטרפים לשולחן $1')
    .replace(/כשלשולחן מצטרף ([^,.!?]+ ו[^,.!?]+)/g, 'כשלשולחן מצטרפים $1');

  // Prevent false whole-table reunion claims ONLY when the full table didn't actually play together before
  if (!isReturningCombo) {
    res = res
      .replace(/(?:(?:זאת|זו|ב)\s+)?(?:לראשונה|פעם ראשונה)\s+מזה\s+(\d+)\s+חודשים\s+ש(?:כל\s+)?(?:השחקנים|החבורה|השולחן|כולם)\s+נפגש(?:ים)?/g, 'לראשונה מזה $1 חודשים שהשלד המרכזי נפגש')
      .replace(/(?:(?:זאת|זו|ב)\s+)?(?:לראשונה|פעם ראשונה)\s+מזה\s+(\d+)\s+חודשים\s+ש([^,.!?]+(?:\s*,\s*[^,.!?]+){2,}\s+ו?[^,.!?]+)\s+נפגש(?:ים)?/g, 'לראשונה מזה $1 חודשים שהשלד המרכזי נפגש')
      .replace(/אחרי\s+(\d+)\s+חודשים\s+ש(?:כל\s+)?(?:השחקנים|החבורה|השולחן|כולם)\s+לא\s+נפגשו/g, 'אחרי $1 חודשים שהשלד המרכזי לא ישב יחד');
  }

  return res.replace(/\s+/g, ' ').trim();
};

/**
 * Ensures preGameTeaser gives a narrative touchpoint to all participants without dumping lists of names.
 */
const ensureTeaserMentionsAllPlayers = async (
  teaser: string,
  players: PlayerForecastData[],
  apiKey: string,
  isReturningCombo: boolean = false,
): Promise<string> => {
  const missing = players.filter(p => !isPlayerMentioned(teaser, p.name));
  if (missing.length === 0) return sanitizeHebrewGrammar(teaser, isReturningCombo);

  console.log(`⚠️ preGameTeaser missed touchpoint for ${missing.length} player(s):`, missing.map(p => p.name).join(', '));

  const prompt = `הטיזר הבא נכתב לפתיחת ערב פוקר, אך השמיט נגיעה עלילתית ב-${missing.length} שחקנים: ${missing.map(p => p.name).join(', ')}.
הרשימה המלאה של כל שחקני הערב: ${players.map(p => p.name).join(', ')}.

הטיזר הקיים:
"${teaser}"

ערוך או הרחב קלות את הטיזר כך שישלב בצורה חלקה וזורמת נגיעה עלילתית גם בשחקנים החסרים (${missing.map(p => p.name).join(', ')}).
דרישות ברזל:
1. שלב נגיעה עלילתית טבעית בכל אחד מהשחקנים החסרים (כחלק מיריבות, הגנה או חיפוש הזדמנות).
2. 🚫 איסור מוחלט על שרשור שמות יבש ברשימה ("X, Y ו-Z").
3. 🚫 איסור מוחלט על קישור שמות למפגש עבר ("פעם ראשונה מזה X חודשים ש...").
4. דקדוק: כשיותר משחקן אחד מצטרף לשולחן, כתוב "מצטרפים אליהם" ברבים. איסור על "רצף של ניצחון אחד".
5. אל תשתמש במילים "הערב/היום/הלילה" (השתמש ב"הפעם", "במשחק הקרוב").
6. החזר אך ורק את טקסט הטיזר המעודכן (פסקה אחת רציפה).`;

  try {
    const { text } = await callWithFallback({
      prompt,
      apiKey,
      maxOutputTokens: 2048,
      label: 'Teaser-player-touchpoint',
    });
    const cleaned = text
      .replace(/\*\*/g, '')
      .replace(/\*/g, '')
      .replace(/^#{1,3}\s+/gm, '')
      .replace(/^["']|["']$/g, '')
      .trim();
    return sanitizeHebrewGrammar(cleaned, isReturningCombo);
  } catch (err) {
    console.warn('⚠️ Teaser touchpoint repair call failed, keeping existing teaser:', err);
    return sanitizeHebrewGrammar(teaser, isReturningCombo);
  }
};

/**
 * Fallback teaser generator when AI response lacked preGameTeaser entirely.
 */
const generateMissingTeaser = async (
  players: PlayerForecastData[],
  styleDesc: string,
  periodContext: string,
  apiKey: string,
  comboHistoryText?: string,
  isReturningCombo: boolean = false,
): Promise<string> => {
  const prompt = `אתה ${styleDesc}. כתוב טיזר טרום-משחק מרתק וזורם (70-110 מילים) לפתיחת ערב פוקר.
${periodContext ? `אירוע: ${periodContext}\n` : ''}${comboHistoryText ? `היסטוריית הרכב: ${comboHistoryText}\n` : ''}
רשימת שחקני הערב (${players.length} שחקנים): ${players.map(p => p.name).join(', ')}.

דרישות:
1. שלב נגיעה עלילתית בכל אחד מהשחקנים (קרבות צמרת, הגנה במרכז, מארח או הפתעה).
2. 🚫 איסור מוחלט על שרשור שמות יבש ברשימה ("X, Y ו-Z"), ובפרט איסור על שרשור שמות בהקשר של מפגש עבר ("פעם ראשונה מזה X חודשים שכולם נפגשים").
3. אם מופיע גרעין ותיק אך ההרכב המלא מעולם לא נפגש, אסור לטעון שכל השולחן נפגש בעבר!
4. דקדוק: כשיותר משחקן אחד מצטרף לשולחן, כתוב "מצטרפים אליהם" ברבים. איסור מוחלט על "רצף של ניצחון אחד".
5. אל תשתמש במילים "הערב/היום/הלילה" (הטיזר נקרא מראש — השתמש ב"הפעם", "במשחק הקרוב").
6. החזר אך ורק את טקסט הטיזר (פסקה אחת רציפה).`;

  try {
    const { text } = await callWithFallback({
      prompt,
      apiKey,
      maxOutputTokens: 2048,
      label: 'Teaser-generate-fallback',
    });
    const cleaned = text
      .replace(/\*\*/g, '')
      .replace(/\*/g, '')
      .replace(/^#{1,3}\s+/gm, '')
      .replace(/^["']|["']$/g, '')
      .trim();
    return sanitizeHebrewGrammar(cleaned, isReturningCombo);
  } catch (e) {
    console.warn('⚠️ Fallback teaser generation failed:', e);
    return `השולחן מוכן לקראת מפגש מרתק בהשתתפות ${players.map(p => p.name).join(', ')} — כולם מגיעים להילחם על מקומם ולהשפיע על הטבלה.`;
  }
};

const retryMissingForecastText = async (
  missingNames: string[],
  playerCardByName: Map<string, string>,
  apiKey: string,
  rejectionByName?: Map<string, string[]>,
): Promise<{ name: string; highlight: string; sentence: string }[]> => {
  const cards = missingNames
    .map(n => playerCardByName.get(n))
    .filter((c): c is string => !!c)
    .join('\n\n');
  if (!cards) return [];

  const prompt = `אתה כתב פוקר חד. כתוב טקסט טרי לשחקנים הבאים בלבד על סמך הכרטיסים שלהם, והחזר JSON תקין בלבד:
{"players":[{"name":"שם","highlight":"כותרת","sentence":"משפט"}]}

📊 כרטיסי שחקנים:
${cards}${buildRejectionBlock(missingNames, rejectionByName)}

לכל שחקן כתוב כפרשן ספורט פנימי (ללא מטא-טקסט כמו "מחזק את המספר" או "לפי המודל"):
• highlight (3–5 מילים): כותרת קולעת שמתאימה לכיוון החיזוי הנעול (רווח = עוצמה/פריצה; הפסד = אתגר/מגננה).
• sentence (35–55 מילים, 2–3 משפטים): שלב 2–3 נתונים בולטים מהכרטיס (מומנטום/רצף, כושר בתקופה, קרבה לשיא/אבן דרך, או מצ'אפ חריג אם מופיע), בהתאמה מלאה לכיוון החיזוי הנעול (🔒) — רווח משדר תנופה ועמדת כוח; הפסד משדר זהירות ובלימה מול שולחן קשוח (ללא הבטחת קאמבק או שבירת בצורת).
• כל נתון ומספר חייבים להגיע מהכרטיס בלבד; הצמד שם תקופה לכל שיא או ממוצע (כל הזמנים / שנתי / חציוני), והשמט את מספר החיזוי הנעול. שחקן מארח (🏠) מנותח כשחקן פוקר מלא.
• עברית תקנית וניטרלית בזמן ("הפעם", "במשחק הקרוב" — ללא "הערב/היום/הלילה"), מספרים בספרות, התאמת מין מדויקת ושם שחקן זהה לכרטיס.`;

  try {
    const { text } = await callWithFallback({
      prompt,
      apiKey,
      maxOutputTokens: 8192,
      responseMimeType: 'application/json',
      label: 'Forecast-retry',
    });
    let jsonText = text;
    if (text.includes('```json')) jsonText = text.split('```json')[1].split('```')[0];
    else if (text.includes('```')) jsonText = text.split('```')[1].split('```')[0];
    const parsed = JSON.parse(jsonText.trim());
    const arr = Array.isArray(parsed) ? parsed : parsed.players;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((e: any) => e && typeof e.name === 'string')
      .map((e: any) => ({ name: e.name, highlight: e.highlight || '', sentence: e.sentence || '' }));
  } catch (e) {
    console.warn('⚠️ Forecast retry for skipped players failed:', e);
    return [];
  }
};

/**
 * Generate AI-powered forecasts for selected players only
 */
export const generateAIForecasts = async (
  players: PlayerForecastData[],
  globalRankings?: GlobalRankingContext,
  periodMarkers?: PeriodMarkers,
  location?: string,
  comboHistoryText?: string
): Promise<ForecastResult[]> => {
  const apiKey = getGeminiApiKey();

  if (!apiKey) {
    throw new Error('NO_API_KEY');
  }

  // Standout stats AMONG TONIGHT'S PLAYERS ONLY — these are NOT group
  // records. The true group-wide all-time rank is fed per-player below
  // (via globalRankings → "דירוג כללי"). Labeling these as absolute
  // "records" would contradict that and could crown a non-leader (e.g.
  // when the real all-time leader isn't playing tonight), so every line
  // is explicitly scoped to "מבין משתתפי הערב".
  const participantHighlights: string[] = [];

  // Find the standouts among tonight's players
  const sortedByTotalProfit = [...players].sort((a, b) => b.totalProfit - a.totalProfit);
  const sortedByBestWin = [...players].sort((a, b) => b.bestWin - a.bestWin);
  const sortedByWorstLoss = [...players].sort((a, b) => a.worstLoss - b.worstLoss);
  const sortedByWinRate = [...players].filter(p => p.gamesPlayed >= 5).sort((a, b) => b.winPercentage - a.winPercentage);
  const sortedByGames = [...players].sort((a, b) => b.gamesPlayed - a.gamesPlayed);
  const sortedByAvg = [...players].filter(p => p.gamesPlayed >= 3).sort((a, b) => b.avgProfit - a.avgProfit);

  // Rounded like every other figure in the prompt. Raw profits carry float
  // noise from the chip split, and the model echoes what it is given — the
  // group leader was being fed to it as "+14165.016428571424".
  if (sortedByTotalProfit[0]?.totalProfit > 0) {
    participantHighlights.push(`🥇 הכי רווחי מבין משתתפי הערב: ${sortedByTotalProfit[0].name} (סה"כ \u200E+${Math.round(sortedByTotalProfit[0].totalProfit)})`);
  }

  if (sortedByBestWin[0]?.bestWin > 0) {
    participantHighlights.push(`💰 הניצחון הגדול ביותר בערב בודד מבין המשתתפים: ${sortedByBestWin[0].name} (\u200E+${Math.round(sortedByBestWin[0].bestWin)})`);
  }

  if (sortedByWorstLoss[0]?.worstLoss < 0) {
    participantHighlights.push(`📉 ההפסד הגדול ביותר בערב בודד מבין המשתתפים: ${sortedByWorstLoss[0].name} (${Math.round(sortedByWorstLoss[0].worstLoss)})`);
  }

  if (sortedByWinRate.length > 0) {
    participantHighlights.push(`🎯 אחוז הנצחון הגבוה ביותר מבין המשתתפים: ${sortedByWinRate[0].name} — ${Math.round(sortedByWinRate[0].winPercentage)}% (${sortedByWinRate[0].winCount}/${sortedByWinRate[0].gamesPlayed})`);
  }

  if (sortedByGames[0]?.gamesPlayed > 0) {
    participantHighlights.push(`🎮 הכי הרבה משחקים מבין המשתתפים: ${sortedByGames[0].name} (${sortedByGames[0].gamesPlayed})`);
  }

  if (sortedByAvg.length > 0 && sortedByAvg[0].avgProfit > 0) {
    participantHighlights.push(`📊 הממוצע הגבוה ביותר מבין המשתתפים: ${sortedByAvg[0].name} (\u200E+${Math.round(sortedByAvg[0].avgProfit)} למשחק)`);
  }

  // Longest current winning streak (active streak — a fact, not a record)
  const longestWinStreak = players.reduce((max, p) => p.currentStreak > max.streak ? { name: p.name, streak: p.currentStreak } : max, { name: '', streak: 0 });
  if (longestWinStreak.streak >= 2) {
    participantHighlights.push(`🔥 הרצף החם ביותר כרגע: ${longestWinStreak.name} — ${longestWinStreak.streak} נצחונות ברצף`);
  }

  // Longest current losing streak
  const longestLoseStreak = players.reduce((max, p) => p.currentStreak < max.streak ? { name: p.name, streak: p.currentStreak } : max, { name: '', streak: 0 });
  if (longestLoseStreak.streak <= -2) {
    participantHighlights.push(`❄️ הרצף הקר ביותר כרגע: ${longestLoseStreak.name} — ${Math.abs(longestLoseStreak.streak)} הפסדים ברצף`);
  }

  const participantHighlightsText = participantHighlights.length > 0 ? participantHighlights.join('\n') : '';

  // Superlatives were landing on ordinary facts — "רצף של שלושה נצחונות
  // מרשימים", "ניצחון אדיר" on +70 — because the rule asserted thresholds in
  // the abstract ("רצף 5+, פער 150+") without telling the model what a win in
  // this group actually looks like. Derive the bar from the same history the
  // cards are built from, so "big" means big here rather than big in general.
  const winSizes = players.flatMap(p => p.gameHistory.map(g => g.profit)).filter(v => v > 0).sort((a, b) => a - b);
  const quantile = (q: number) => winSizes.length ? Math.round(winSizes[Math.min(winSizes.length - 1, Math.floor(winSizes.length * q))]) : 0;
  const scaleText = winSizes.length >= 20
    ? `\n📏 קנה מידה של הקבוצה: ניצחון חציוני ${quantile(0.5)} ש"ח, ניצחון גדול מתחיל ב-${quantile(0.9)} ש"ח, רצף נחשב ארוך מ-4 נצחונות ומעלה`
    : '';

  // ========== CALCULATE MILESTONES (via shared engine) ==========
  const milestonePlayersForPrompt = players.map(p => ({
    id: p.name, name: p.name, gamesPlayed: p.gamesPlayed, totalProfit: p.totalProfit,
    avgProfit: p.avgProfit, winCount: p.winCount, lossCount: p.lossCount,
    winPercentage: p.winPercentage, currentStreak: p.currentStreak,
    longestWinStreak: 0, longestLossStreak: 0, biggestWin: p.bestWin, biggestLoss: p.worstLoss,
    avgRebuysPerGame: 0, totalRebuys: 0, avgWin: 0, avgLoss: 0, gameHistory: p.gameHistory,
  }));
  const milestoneItems = generateMilestonesEngine(milestonePlayersForPrompt, { mode: 'tonight' });
  const milestonesText = milestoneItems.map(m => `${m.emoji} ${m.title}: ${m.description}`).join('\n');

  // Helper: Parse date from game history (handles multiple formats)
  const parseGameDate = (dateStr: string): Date => {
    let parts = dateStr.split('/');
    if (parts.length >= 3) {
      const day = parseInt(parts[0]);
      const month = parseInt(parts[1]) - 1;
      let year = parseInt(parts[2]);
      if (year < 100) year += 2000;
      return new Date(year, month, day);
    }
    parts = dateStr.split('.');
    if (parts.length >= 3) {
      const day = parseInt(parts[0]);
      const month = parseInt(parts[1]) - 1;
      let year = parseInt(parts[2]);
      if (year < 100) year += 2000;
      return new Date(year, month, day);
    }
    return new Date(dateStr);
  };

  // Current date info
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  const currentHalf = currentMonth < 6 ? 1 : 2; // H1 = Jan-Jun, H2 = Jul-Dec
  const halfStartMonth = currentHalf === 1 ? 0 : 6;

  // Calculate period-specific stats for each player
  const playerPeriodStats = players.map(p => {
    const thisYearGames = p.gameHistory.filter(g => {
      const d = parseGameDate(g.date);
      return d.getFullYear() === currentYear;
    });
    const thisHalfGames = p.gameHistory.filter(g => {
      const d = parseGameDate(g.date);
      return d.getFullYear() === currentYear && d.getMonth() >= halfStartMonth && d.getMonth() < halfStartMonth + 6;
    });
    const thisMonthGames = p.gameHistory.filter(g => {
      const d = parseGameDate(g.date);
      return d.getFullYear() === currentYear && d.getMonth() === currentMonth;
    });
    const last5Games = p.gameHistory.slice(0, 5);

    return {
      // Original data first
      ...p,
      // This year (calculated stats)
      yearProfit: thisYearGames.reduce((sum, g) => sum + g.profit, 0),
      yearGames: thisYearGames.length,
      yearWins: thisYearGames.filter(g => g.profit > 0).length,
      // This half
      halfProfit: thisHalfGames.reduce((sum, g) => sum + g.profit, 0),
      halfGames: thisHalfGames.length,
      halfWins: thisHalfGames.filter(g => g.profit > 0).length,
      // This month
      monthProfit: thisMonthGames.reduce((sum, g) => sum + g.profit, 0),
      monthGames: thisMonthGames.length,
      monthWins: thisMonthGames.filter(g => g.profit > 0).length,
      // Last 5 games
      last5Profit: last5Games.reduce((sum, g) => sum + g.profit, 0),
      last5Wins: last5Games.filter(g => g.profit > 0).length,
    };
  });

  // Old milestone generators removed — using shared engine above


  // ========== TONIGHT'S STORYLINES - Deep pool of head-to-head matchups & narratives ==========
  const storylines: string[] = [];

  // Build a map: gameId → list of { name, profit } for tonight's players
  const gameParticipation: Record<string, { name: string; profit: number }[]> = {};
  for (const p of players) {
    for (const g of p.gameHistory) {
      if (!gameParticipation[g.gameId]) gameParticipation[g.gameId] = [];
      gameParticipation[g.gameId].push({ name: p.name, profit: g.profit });
    }
  }

  // Head-to-head: for each pair, compute shared game records + money flow + consecutive wins
  const h2hResults: {
    a: string; b: string; aWins: number; bWins: number; sharedGames: number;
    aTotalProfit: number; bTotalProfit: number;
    aAvgWhenTogether: number; bAvgWhenTogether: number;
    aConsecutiveWins: number; bConsecutiveWins: number;
    lastGameAProfit: number; lastGameBProfit: number;
  }[] = [];

  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const pA = players[i], pB = players[j];
      const aGameIds = new Set(pA.gameHistory.map(g => g.gameId));
      const sharedGameIds = pB.gameHistory.filter(g => aGameIds.has(g.gameId)).map(g => g.gameId);
      if (sharedGameIds.length < 2) continue;

      let aWins = 0, bWins = 0, aTotalProfit = 0, bTotalProfit = 0;
      const results: { aWon: boolean; bWon: boolean; aProfit: number; bProfit: number; date: string }[] = [];

      for (const gid of sharedGameIds) {
        const aGame = pA.gameHistory.find(g => g.gameId === gid);
        const bGame = pB.gameHistory.find(g => g.gameId === gid);
        if (!aGame || !bGame) continue;
        const aWon = aGame.profit > bGame.profit;
        const bWon = bGame.profit > aGame.profit;
        if (aWon) aWins++;
        if (bWon) bWins++;
        aTotalProfit += aGame.profit;
        bTotalProfit += bGame.profit;
        results.push({ aWon, bWon, aProfit: aGame.profit, bProfit: bGame.profit, date: aGame.date });
      }

      // Sort by date (most recent first) and compute consecutive wins
      results.sort((a, b) => parseGameDate(b.date).getTime() - parseGameDate(a.date).getTime());
      let aConsec = 0, bConsec = 0;
      for (const r of results) {
        if (r.aWon) { aConsec++; } else break;
      }
      if (aConsec === 0) {
        for (const r of results) {
          if (r.bWon) { bConsec++; } else break;
        }
      }

      h2hResults.push({
        a: pA.name, b: pB.name, aWins, bWins,
        sharedGames: sharedGameIds.length,
        aTotalProfit, bTotalProfit,
        aAvgWhenTogether: Math.round(aTotalProfit / sharedGameIds.length),
        bAvgWhenTogether: Math.round(bTotalProfit / sharedGameIds.length),
        aConsecutiveWins: aConsec, bConsecutiveWins: bConsec,
        lastGameAProfit: results[0]?.aProfit || 0,
        lastGameBProfit: results[0]?.bProfit || 0,
      });
    }
  }

  // === STORYLINE TYPE 1: Dramatic H2H dominance (sporting record only, strictly capped at 1) ===
  const h2hDominancePairs = h2hResults
    .filter(h => h.sharedGames >= 6 && (h.aWins >= h.sharedGames * 0.72 || h.bWins >= h.sharedGames * 0.72))
    .sort((a, b) => Math.max(b.aWins, b.bWins) / b.sharedGames - Math.max(a.aWins, a.bWins) / a.sharedGames);
  if (h2hDominancePairs.length > 0) {
    const h = h2hDominancePairs[0];
    const stronger = h.aWins > h.bWins ? h.a : h.b;
    const weaker = h.aWins > h.bWins ? h.b : h.a;
    const strongerWins = Math.max(h.aWins, h.bWins);
    const weakerWins = Math.min(h.aWins, h.bWins);
    storylines.push(`🥊 עליונות מובהקת: במפגשים ביניהם בכל הזמנים (${h.sharedGames} משחקים), ${stronger} מוביל במאזן ${strongerWins}:${weakerWins} מול ${weaker}`);
  }

  // === STORYLINE TYPE 2: Close rivalry (capped at 1, long history) ===
  const rivalries = h2hResults
    .filter(h => h.sharedGames >= 7 && Math.abs(h.aWins - h.bWins) <= 1)
    .sort((a, b) => b.sharedGames - a.sharedGames);
  if (rivalries.length > 0) {
    const r = rivalries[0];
    storylines.push(`⚔️ יריבות צמודה: ${r.a} ו${r.b} כמעט שווים - ${r.aWins}:${r.bWins} ב-${r.sharedGames} משחקים משותפים. מי ישבור שוויון?`);
  }

  // === STORYLINE TYPE 3: Revenge game (capped at 1) ===
  const revengePairs = h2hResults
    .filter(h => h.sharedGames >= 3
      && Math.min(h.lastGameAProfit, h.lastGameBProfit) < 0
      && Math.max(h.lastGameAProfit, h.lastGameBProfit) > 0
      && Math.abs(h.lastGameAProfit - h.lastGameBProfit) >= 100)
    .sort((a, b) => Math.abs(b.lastGameAProfit - b.lastGameBProfit) - Math.abs(a.lastGameAProfit - a.lastGameBProfit));
  if (revengePairs.length > 0) {
    const h = revengePairs[0];
    const loser = h.lastGameAProfit < h.lastGameBProfit ? h.a : h.b;
    const winner = h.lastGameAProfit < h.lastGameBProfit ? h.b : h.a;
    const loserProfit = Math.round(Math.min(h.lastGameAProfit, h.lastGameBProfit));
    const winnerProfit = Math.round(Math.max(h.lastGameAProfit, h.lastGameBProfit));
    storylines.push(`🔥 נקמה: ${loser} סיים עם ${loserProfit} בזמן ש${winner} סגר על \u200E+${winnerProfit} במשחק האחרון - הפעם משחק הנקמה?`);
  }

  // === STORYLINE TYPE 4: Lucky charm / bad luck (capped at 1 each) ===
  let bestCharm: { diff: number; line: string } | null = null;
  let worstJinx: { diff: number; line: string } | null = null;
  for (const p of players) {
    if (p.gamesPlayed < 5) continue;
    for (const other of players) {
      if (other.name === p.name) continue;
      const h = h2hResults.find(r =>
        (r.a === p.name && r.b === other.name) || (r.b === p.name && r.a === other.name)
      );
      if (!h || h.sharedGames < 5) continue;
      const avgTogether = h.a === p.name ? h.aAvgWhenTogether : h.bAvgWhenTogether;
      const diff = avgTogether - p.avgProfit;
      if (diff >= 30 && (!bestCharm || diff > bestCharm.diff)) {
        bestCharm = {
          diff,
          line: `🍀 קמע: ${p.name} מרוויח בממוצע ${avgTogether >= 0 ? '+' : ''}${avgTogether} כש${other.name} משחק (לעומת ${Math.round(p.avgProfit) >= 0 ? '+' : ''}${Math.round(p.avgProfit)} בד"כ)`
        };
      } else if (diff <= -30 && (!worstJinx || diff < worstJinx.diff)) {
        worstJinx = {
          diff,
          line: `😈 עין הרע: ${p.name} בממוצע ${avgTogether} כש${other.name} בשולחן (לעומת ${Math.round(p.avgProfit) >= 0 ? '+' : ''}${Math.round(p.avgProfit)} בד"כ)`
        };
      }
    }
  }
  if (bestCharm) storylines.push(bestCharm.line);
  if (worstJinx) storylines.push(worstJinx.line);

  // === STORYLINE TYPE 5: Group dynamics (capped at 1) ===
  let bestGroupDyn: { diff: number; line: string } | null = null;
  for (const p of players) {
    if (p.gamesPlayed < 8) continue;
    const fewOverlap: number[] = [], manyOverlap: number[] = [];
    for (const g of p.gameHistory) {
      const count = gameParticipation[g.gameId]?.length || 1;
      if (count <= 3) fewOverlap.push(g.profit);
      else if (count >= 5) manyOverlap.push(g.profit);
    }
    if (fewOverlap.length >= 3 && manyOverlap.length >= 3) {
      const fewAvg = Math.round(fewOverlap.reduce((a, b) => a + b, 0) / fewOverlap.length);
      const manyAvg = Math.round(manyOverlap.reduce((a, b) => a + b, 0) / manyOverlap.length);
      const diff = Math.abs(fewAvg - manyAvg);
      if (diff >= 35 && (!bestGroupDyn || diff > bestGroupDyn.diff)) {
        const better = manyAvg > fewAvg;
        bestGroupDyn = {
          diff,
          line: `📊 ${better ? 'חברה טובה' : 'צר בשולחן'}: ${p.name} בממוצע ${better ? (manyAvg >= 0 ? '+' : '') + manyAvg : (fewAvg >= 0 ? '+' : '') + fewAvg} ${better ? 'כשרוב החבר\'ה ביחד' : 'עם פחות שחקנים'} לעומת ${better ? (fewAvg >= 0 ? '+' : '') + fewAvg : (manyAvg >= 0 ? '+' : '') + manyAvg}`
        };
      }
    }
  }
  if (bestGroupDyn) storylines.push(bestGroupDyn.line);

  // === STORYLINE TYPE 6: H2H win streak (only dramatic 4+ streaks, capped at 1) ===
  const h2hStreaks = h2hResults
    .filter(h => Math.max(h.aConsecutiveWins, h.bConsecutiveWins) >= 4)
    .sort((a, b) => Math.max(b.aConsecutiveWins, b.bConsecutiveWins) - Math.max(a.aConsecutiveWins, a.bConsecutiveWins));
  if (h2hStreaks.length > 0) {
    const h = h2hStreaks[0];
    const consec = Math.max(h.aConsecutiveWins, h.bConsecutiveWins);
    const streaker = h.aConsecutiveWins > h.bConsecutiveWins ? h.a : h.b;
    const victim = h.aConsecutiveWins > h.bConsecutiveWins ? h.b : h.a;
    storylines.push(`🔥 רצף מול: ${streaker} ניצח את ${victim} ${consec} פעמים ברצף! ישבור את הרצף הפעם?`);
  }

  // === STORYLINE TYPE 7: First encounter (capped at 1) ===
  let firstEncounterAdded = false;
  for (let i = 0; i < players.length && !firstEncounterAdded; i++) {
    for (let j = i + 1; j < players.length && !firstEncounterAdded; j++) {
      if (players[i].gamesPlayed === 0 || players[j].gamesPlayed === 0) continue;
      const hasH2H = h2hResults.some(h =>
        (h.a === players[i].name && h.b === players[j].name) ||
        (h.b === players[i].name && h.a === players[j].name)
      );
      if (!hasH2H) {
        const aIds = new Set(players[i].gameHistory.map(g => g.gameId));
        const shared = players[j].gameHistory.filter(g => aIds.has(g.gameId));
        if (shared.length === 0) {
          storylines.push(`🤝 פגישה ראשונה: ${players[i].name} ו${players[j].name} מעולם לא שיחקו ביחד! ערב היסטורי`);
          firstEncounterAdded = true;
        }
      }
    }
  }

  // === STORYLINE TYPE 8: Tightest ranking duel (capped at 1) ===
  const sortedByYearProfitStory = [...playerPeriodStats].sort((a, b) => b.yearProfit - a.yearProfit);
  let tightestDuel: { gap: number; line: string } | null = null;
  for (let i = 0; i < sortedByYearProfitStory.length - 1; i++) {
    const gap = sortedByYearProfitStory[i].yearProfit - sortedByYearProfitStory[i + 1].yearProfit;
    if (gap >= 0 && gap <= 50 && sortedByYearProfitStory[i].yearGames >= 2) {
      if (!tightestDuel || gap < tightestDuel.gap) {
        tightestDuel = {
          gap,
          line: `🏆 קרב דירוג: ${sortedByYearProfitStory[i].name} ו${sortedByYearProfitStory[i + 1].name} צמודים בטבלת ${currentYear} — רק ${Math.round(gap)} הפרש ביניהם!`
        };
      }
    }
  }
  if (tightestDuel) storylines.push(tightestDuel.line);

  // === STORYLINE TYPE 10: Comeback trail ===
  for (const p of players) {
    if (p.gamesPlayed < 8 || p.totalProfit >= 0) continue;
    const last5 = p.gameHistory.slice(0, 5);
    const last5Profit = last5.reduce((s, g) => s + g.profit, 0);
    if (last5Profit > 50 && p.totalProfit < -100) {
      // Leads with the recovery, not the hole. Handing over the career
      // deficit here invited the model to print the one number the writing
      // rules forbid — "אתה על מינוס 807 כולל" is not a story anyone enjoys.
      storylines.push(`💪 קאמבק: ${p.name} ב-5 המשחקים האחרונים \u200E+${Math.round(last5Profit)} אחרי תקופה ארוכה במינוס. המגמה מתהפכת!`);
    }
  }

  // === STORYLINE TYPE 11: Location insights (only when genuinely interesting) ===
  // Aggregate all game history for group-level location analysis
  const allGameHistories = new Map<string, { location?: string; date: string }>();
  for (const p of players) {
    for (const g of p.gameHistory) {
      if (!allGameHistories.has(g.gameId)) {
        allGameHistories.set(g.gameId, { location: g.location, date: g.date });
      }
    }
  }
  const locationInsightsText = buildLocationInsights(players, location, Array.from(allGameHistories.values()));

  // === STORYLINE TYPE 12: Milestone chase ===
  for (const p of players) {
    if (p.gamesPlayed < 5) continue;
    const currentWinRate = p.winPercentage;
    if (currentWinRate >= 45 && currentWinRate < 50) {
      const winsNeeded = Math.ceil(0.50 * (p.gamesPlayed + 1)) - p.winCount;
      if (winsNeeded === 1) {
        storylines.push(`🎯 אבן דרך: ${p.name} על ${Math.round(currentWinRate)}% נצחונות - עוד נצחון אחד = חציית 50%!`);
      }
    }
    if (p.currentStreak >= 3) {
      storylines.push(`📈 שיא אישי: ${p.name} ברצף של ${p.currentStreak} נצחונות. עוד נצחון = ${p.currentStreak + 1} ברצף!`);
    }
  }

  // === STORYLINE TYPE 13: Polar opposites ===
  const playersWithVolatility = players.filter(p => p.gamesPlayed >= 5).map(p => {
    const recent = p.gameHistory.slice(0, 10).map(g => g.profit);
    const mean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const variance = recent.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / recent.length;
    return { name: p.name, stdDev: Math.sqrt(variance), avgProfit: p.avgProfit };
  }).sort((a, b) => b.stdDev - a.stdDev);
  if (playersWithVolatility.length >= 2) {
    const wildest = playersWithVolatility[0];
    const calmest = playersWithVolatility[playersWithVolatility.length - 1];
    if (wildest.stdDev > calmest.stdDev * 2) {
      storylines.push(`🎭 ניגודים: ${wildest.name} תנודתי (סטייה ${Math.round(wildest.stdDev)}) מול ${calmest.name} יציב (סטייה ${Math.round(calmest.stdDev)}) - שני סגנונות שונים לגמרי`);
    }
  }


  // === STORYLINE TYPE 15: Hot/cold group trend ===
  const groupLast3 = players.filter(p => p.gameHistory.length >= 3);
  if (groupLast3.length >= 4) {
    const onHotStreak = groupLast3.filter(p => p.currentStreak >= 2).length;
    const onColdStreak = groupLast3.filter(p => p.currentStreak <= -2).length;
    if (onHotStreak >= 3) {
      const names = groupLast3.filter(p => p.currentStreak >= 2).map(p => p.name).join(', ');
      storylines.push(`🌡️ גל חום: ${onHotStreak} שחקנים ברצף נצחונות (${names}) - ערב של מנצחים!`);
    } else if (onColdStreak >= 3) {
      const names = groupLast3.filter(p => p.currentStreak <= -2).map(p => p.name).join(', ');
      storylines.push(`❄️ גל קור: ${onColdStreak} שחקנים ברצף הפסדים (${names}) - מי ישבור את הסדרה?`);
    }
  }

  // Shuffle and pick up to 8 storylines, trying to cover as many players as possible
  const allStorylines = [...storylines];
  const pickedStorylines: string[] = [];
  const coveredPlayers = new Set<string>();
  const shuffled = allStorylines.sort(() => Math.random() - 0.5);
  const maxStorylines = Math.min(8, Math.max(players.length, 5));

  // First pass: pick storylines that cover uncovered players
  for (const s of shuffled) {
    if (pickedStorylines.length >= maxStorylines) break;
    const mentionedPlayers = players.filter(p => s.includes(p.name));
    const coversNew = mentionedPlayers.some(p => !coveredPlayers.has(p.name));
    if (coversNew) {
      pickedStorylines.push(s);
      mentionedPlayers.forEach(p => coveredPlayers.add(p.name));
    }
  }
  // Second pass: fill remaining slots
  for (const s of shuffled) {
    if (pickedStorylines.length >= maxStorylines) break;
    if (!pickedStorylines.includes(s)) {
      pickedStorylines.push(s);
    }
  }

  const storylinesText = pickedStorylines.length > 0 ? pickedStorylines.join('\n') : '';
  console.log(`📖 Storylines: ${pickedStorylines.length} picked from ${allStorylines.length} available`);

  // ========== SIMPLIFIED PREDICTION ALGORITHM ==========
  // Robust, data-informed: uses median magnitude + group-level clamping to avoid outliers

  // Helper: Get games for a specific half-year period
  const getHalfGames = (player: typeof players[0], year: number, half: 1 | 2) => {
    const startMonth = half === 1 ? 0 : 6;
    const endMonth = half === 1 ? 5 : 11;
    return player.gameHistory.filter(g => {
      const d = parseGameDate(g.date);
      return d.getFullYear() === year && d.getMonth() >= startMonth && d.getMonth() <= endMonth;
    });
  };
  const getPreviousPeriod = () => {
    if (currentHalf === 1) return { year: currentYear - 1, half: 2 as const, label: formatHebrewHalf(2, currentYear - 1) };
    return { year: currentYear, half: 1 as const, label: formatHebrewHalf(1, currentYear) };
  };
  const currentPeriodLabel = formatHebrewHalf(currentHalf, currentYear);
  const prevPeriod = getPreviousPeriod();

  // ========== CALIBRATED GAME SHAPE & WIN PROBABILITY PREDICTION ALGORITHM ==========
  // Combines:
  // 1. Consensus historical game shape (damped by 0.65x to avoid extreme single-game outlier swings)
  // 2. Bayesian-shrunk player skill (career + current half-year)
  // 3. Empirical situational context (host advantage, rest/rust penalty, momentum streaks, H2H matchups)
  // 4. Calibrated stochastic assignment (tau=0.28): strong players win ~75-85% of games (not 100%),
  //    underdogs have legitimate breakout nights, and predicted win rates mirror real-world frequencies.

  const halfGamesMap = new Map(players.map(p => {
    const hg = getHalfGames(p, currentYear, currentHalf);
    const avg = hg.length > 0 ? hg.reduce((s, g) => s + g.profit, 0) / hg.length : 0;
    return [p.name, { games: hg, avg }];
  }));

  const n = players.length;

  // STEP 1: Build consensus game shape across recent completed games (adapts to current stakes/dynamics)
  let templates: number[][] = [];
  try {
    const storedGames = getAllGames()
      .filter(g => g.status === 'completed')
      .sort((a, b) => parseGameDate(b.date).getTime() - parseGameDate(a.date).getTime());
    const storedGPs = getAllGamePlayers();
    const completedIds = new Set(storedGames.map(g => g.id));
    const gameProfits = new Map<string, number[]>();
    for (const gp of storedGPs) {
      if (!completedIds.has(gp.gameId)) continue;
      if (!gameProfits.has(gp.gameId)) gameProfits.set(gp.gameId, []);
      gameProfits.get(gp.gameId)!.push(gp.profit);
    }
    const matchingTemplates: number[][] = [];
    for (const g of storedGames) {
      const profits = gameProfits.get(g.id);
      if (!profits) continue;
      if (profits.length >= n - 1 && profits.length <= n + 1 && profits.length >= 5) {
        const sum = profits.reduce((s, v) => s + v, 0);
        const normalized = profits.map(v => v - sum / profits.length);
        normalized.sort((a, b) => b - a);
        matchingTemplates.push(normalized);
      }
    }
    // Prefer the most recent 40 matching games when enough history exists
    templates = matchingTemplates.length >= 12 ? matchingTemplates.slice(0, 40) : matchingTemplates;
  } catch {
    console.warn('⚠️ Could not load game templates from storage');
  }

  // Fallback: reconstruct templates from tonight's players' game histories
  if (templates.length < 3) {
    const gameMap = new Map<string, number[]>();
    for (const p of players) {
      for (const g of p.gameHistory) {
        if (!gameMap.has(g.gameId)) gameMap.set(g.gameId, []);
        gameMap.get(g.gameId)!.push(g.profit);
      }
    }
    for (const [, profits] of gameMap) {
      if (profits.length >= Math.max(5, n - 2)) {
        const sum = profits.reduce((s, v) => s + v, 0);
        const normalized = profits.map(v => v - sum / profits.length);
        normalized.sort((a, b) => b - a);
        templates.push(normalized);
      }
    }
  }

  // STEP 2: Compute consensus mean shape for N players and damp by 0.65x
  let consensusShape = new Array(n).fill(0);
  if (templates.length >= 3) {
    for (const rawT of templates) {
      const fit = [...rawT];
      while (fit.length < n) fit.splice(Math.floor(fit.length / 2), 0, 0);
      while (fit.length > n) {
        let minIdx = 0;
        fit.forEach((v, i) => { if (Math.abs(v) < Math.abs(fit[minIdx])) minIdx = i; });
        fit.splice(minIdx, 1);
      }
      fit.forEach((v, i) => { consensusShape[i] += v / templates.length; });
    }
  } else {
    // Synthetic fallback based on real group historical distributions (typical 8p: +240, +130, +50...)
    const winnersCount = n <= 7 ? 3 : 4;
    const losersCount = n - winnersCount;
    const topWin = n <= 7 ? 210 : 240;
    for (let i = 0; i < winnersCount; i++) consensusShape[i] = Math.round(topWin / (1 + i * 0.7));
    const posSum = consensusShape.slice(0, winnersCount).reduce((a, b) => a + b, 0);
    const loserWeights = Array.from({ length: losersCount }, (_, i) => 1 + i * 0.4);
    const loserWeightSum = loserWeights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < losersCount; i++) {
      consensusShape[winnersCount + i] = -Math.round(posSum * loserWeights[losersCount - 1 - i] / loserWeightSum);
    }
  }

  const groupScale = Math.max(50, Math.abs(consensusShape[0]) || 80);

  // Dynamic Learning: Calculate empirical situational factors & forecast-residual calibration
  // Self-calibrating without code changes: as new games are completed, host advantage and per-player forecast bias auto-adapt!
  let empiricalHostAdvantage = 0.15; // default +15% of group scale (~+20₪)
  let empiricalHostProbBonus = 0.05; // default +5% win probability
  const playerResidualBias = new Map<string, number>();
  try {
    const storedGames = getAllGames()
      .filter(g => g.status === 'completed')
      .sort((a, b) => parseGameDate(b.date).getTime() - parseGameDate(a.date).getTime());
    const storedGPs = getAllGamePlayers();
    if (storedGames.length >= 10 && storedGPs.length >= 50) {
      const pHistMap = new Map<string, number[]>();
      for (const gp of storedGPs) {
        if (!pHistMap.has(gp.playerName)) pHistMap.set(gp.playerName, []);
        pHistMap.get(gp.playerName)!.push(gp.profit);
      }
      const pAvgMap = new Map<string, number>();
      for (const [name, profits] of pHistMap) {
        pAvgMap.set(name, profits.reduce((a, b) => a + b, 0) / profits.length);
      }

      const hostDeltas: number[] = [];
      let hostWins = 0;
      for (const g of storedGames) {
        if (!g.location) continue;
        const gGps = storedGPs.filter(gp => gp.gameId === g.id);
        for (const gp of gGps) {
          if (isHostPlayer(gp.playerName, g.location)) {
            const base = pAvgMap.get(gp.playerName) ?? 0;
            hostDeltas.push(gp.profit - base);
            if (gp.profit > 0) hostWins++;
          }
        }
      }
      if (hostDeltas.length >= 5) {
        const avgHostDelta = hostDeltas.reduce((a, b) => a + b, 0) / hostDeltas.length;
        empiricalHostAdvantage = Math.max(0.05, Math.min(0.25, (avgHostDelta / groupScale)));
        const hostWinRate = hostWins / hostDeltas.length;
        empiricalHostProbBonus = Math.max(0.01, Math.min(0.08, (hostWinRate - 0.45) * 0.5));
      }

      // Per-player forecast residual calibration across the last 20 games with forecasts
      const gpByGameId = new Map<string, Map<string, number>>();
      for (const gp of storedGPs) {
        if (!gpByGameId.has(gp.gameId)) gpByGameId.set(gp.gameId, new Map());
        gpByGameId.get(gp.gameId)!.set(gp.playerName, gp.profit);
      }
      const recentFcGames = storedGames.filter(g => g.forecasts && g.forecasts.length > 0).slice(0, 20);
      const resAcc = new Map<string, { wSum: number; wErr: number }>();
      recentFcGames.forEach((g, age) => {
        const w = Math.pow(0.85, age);
        const actuals = gpByGameId.get(g.id);
        if (!actuals || !g.forecasts) return;
        for (const fc of g.forecasts) {
          const actual = actuals.get(fc.playerName);
          if (actual === undefined) continue;
          const err = actual - fc.expectedProfit;
          const cur = resAcc.get(fc.playerName) || { wSum: 0, wErr: 0 };
          cur.wSum += w;
          cur.wErr += w * err;
          resAcc.set(fc.playerName, cur);
        }
      });
      for (const [name, { wSum, wErr }] of resAcc) {
        // Bayesian shrinkage toward 0 (prior weight 6) prevents overreacting to 1-2 outlier nights
        playerResidualBias.set(name, wErr / (wSum + 6));
      }
      if (playerResidualBias.size > 0) {
        console.log('🔧 Dynamic residual calibration:', Array.from(playerResidualBias.entries()).map(([k, v]) => `${k}: ${v >= 0 ? '+' : ''}${Math.round(v)}`).join(', '));
      }
    }
  } catch {
    // Keep calibrated defaults if storage is unavailable
  }

  // STEP 3: Holistic Bayesian Evaluation for each player
  const playerEvals = players.map(p => {
    const hist = p.gameHistory || [];
    const gamesPlayed = hist.length;

    if (gamesPlayed === 0) {
      return {
        name: p.name,
        winProb: 0.35,
        strengthScore: -0.25 * groupScale,
        volatility: 80,
        isNew: true,
        careerAvg: 0,
      };
    }

    const careerProfit = p.totalProfit;
    const careerAvg = p.avgProfit;
    const wins = p.winCount;

    // Current half stats
    const halfGames = halfGamesMap.get(p.name)?.games || [];
    const halfProfit = halfGames.reduce((s, g) => s + g.profit, 0);
    const halfWins = halfGames.filter(g => g.profit > 0).length;

    // Exponentially-weighted recent form (last 8 games) so hot/cold streaks register promptly
    const recent8 = hist.slice(0, Math.min(8, hist.length));
    let recW = 0, recP = 0, recWin = 0;
    recent8.forEach((g, idx) => {
      const w = Math.pow(0.82, idx);
      recW += w;
      recP += w * g.profit;
      if (g.profit > 0) recWin += w;
    });

    // Bayesian shrinkage (blends sample stats towards group priors to prevent small-sample distortion)
    const shrunkCareerAvg = careerProfit / (gamesPlayed + 8);
    const shrunkHalfAvg = halfGames.length > 0
      ? (halfProfit + 5 * shrunkCareerAvg) / (halfGames.length + 5)
      : shrunkCareerAvg;
    const shrunkRecentAvg = recW > 0
      ? (recP + 3 * shrunkHalfAvg) / (recW + 3)
      : shrunkHalfAvg;

    const shrunkCareerWinRate = (wins + 0.45 * 10) / (gamesPlayed + 10);
    const shrunkHalfWinRate = halfGames.length > 0
      ? (halfWins + shrunkCareerWinRate * 5) / (halfGames.length + 5)
      : shrunkCareerWinRate;
    const shrunkRecentWinRate = recW > 0
      ? (recWin + 3 * shrunkHalfWinRate) / (recW + 3)
      : shrunkHalfWinRate;

    // Situational Context 1: Dynamically calibrated Host Advantage
    const isHost = isHostPlayer(p.name, location);
    const hostBonus = isHost ? empiricalHostAdvantage * groupScale : 0;
    const hostProbBonus = isHost ? empiricalHostProbBonus : 0;

    // Situational Context 2: Absence / Rust Penalty (>30 days away = -13₪ on average)
    const rustPenalty = p.daysSinceLastGame > 30 ? -0.10 * groupScale : p.daysSinceLastGame > 14 ? -0.04 * groupScale : 0;
    const rustProbPenalty = p.daysSinceLastGame > 30 ? -0.04 : 0;

    // Situational Context 3: Streak Dynamics (streaks >= 2 show genuine momentum; single games regress)
    let streakBonus = 0;
    let streakProbBonus = 0;
    if (p.currentStreak >= 2) {
      streakBonus = Math.min(p.currentStreak, 5) * 0.02 * groupScale;
      streakProbBonus = Math.min(p.currentStreak, 5) * 0.015;
    } else if (p.currentStreak <= -2) {
      streakBonus = Math.max(p.currentStreak, -5) * 0.02 * groupScale;
      streakProbBonus = Math.max(p.currentStreak, -5) * 0.015;
    }

    // Situational Context 4: Head-to-Head roster matchup affinity
    let h2hBonus = 0;
    let h2hProbBonus = 0;
    const relevantH2H = h2hResults.filter(h => (h.a === p.name || h.b === p.name) && h.sharedGames >= 3);
    if (relevantH2H.length > 0) {
      let netH2HWins = 0;
      let totalShared = 0;
      for (const h of relevantH2H) {
        const myWins = h.a === p.name ? h.aWins : h.bWins;
        const oppWins = h.a === p.name ? h.bWins : h.aWins;
        netH2HWins += (myWins - oppWins);
        totalShared += h.sharedGames;
      }
      if (totalShared > 0) {
        const h2hWinDiff = netH2HWins / totalShared;
        h2hBonus = h2hWinDiff * 0.08 * groupScale;
        h2hProbBonus = h2hWinDiff * 0.03;
      }
    }

    // Situational Context 5: Dynamic Forecast-Residual Bias Correction
    const resBias = playerResidualBias.get(p.name) || 0;
    const biasStrengthAdj = Math.max(-0.25 * groupScale, Math.min(0.25 * groupScale, resBias * 0.35));
    const biasProbAdj = Math.max(-0.08, Math.min(0.08, (resBias / groupScale) * 0.12));

    // Combined Win Probability (bounded to [0.15, 0.76] to avoid overconfident lock-ins)
    let winProb = 0.35 * shrunkCareerWinRate + 0.30 * shrunkHalfWinRate + 0.35 * shrunkRecentWinRate + hostProbBonus + rustProbPenalty + streakProbBonus + h2hProbBonus + biasProbAdj;
    winProb = Math.max(0.15, Math.min(0.76, winProb));

    // Combined Strength Score
    const strengthScore = 0.35 * shrunkCareerAvg + 0.30 * shrunkHalfAvg + 0.35 * shrunkRecentAvg + hostBonus + rustPenalty + streakBonus + h2hBonus + biasStrengthAdj;

    // Volatility (std dev of recent results)
    const recent10 = hist.slice(0, Math.min(10, hist.length)).map(g => g.profit);
    const recentMean = recent10.reduce((s, v) => s + v, 0) / (recent10.length || 1);
    const volatility = recent10.length >= 3
      ? Math.sqrt(recent10.reduce((s, v) => s + (v - recentMean) ** 2, 0) / recent10.length)
      : 80;

    return {
      name: p.name,
      winProb,
      strengthScore,
      volatility,
      isNew: false,
      careerAvg,
    };
  });

  // STEP 3b: Dynamic Roster Volatility Scaling
  const rosterAvgVol = playerEvals.reduce((s, pe) => s + pe.volatility, 0) / (n || 1);
  const dynamicScale = Math.max(0.70, Math.min(1.00, 0.80 * Math.sqrt(rosterAvgVol / 115)));

  let template = consensusShape.map(v => Math.round(v * dynamicScale));
  const templateMean = template.reduce((s, v) => s + v, 0) / n;
  template = template.map(v => Math.round(v - templateMean));
  const residualSum = template.reduce((s, v) => s + v, 0);
  if (residualSum !== 0) {
    template[Math.floor(n / 2)] -= residualSum;
  }
  template.sort((a, b) => b - a);

  // STEP 4: Calibrated Stochastic Assignment (Controlled Variance + Strength Blending)
  // Combines Logit(winProb) with normalized strengthScore + controlled logistic noise (tau=0.22).
  // Blending template[idx] (45%) with expected strengthScore (55%) preserves realistic magnitudes
  // while preventing top favorites from being pinned to ~+200 every single night.
  const TAU = 0.22;
  const scoredRoster = playerEvals.map(pe => {
    const logit = Math.log(pe.winProb / (1 - pe.winProb));
    const strZ = pe.strengthScore / (groupScale * 0.35);
    const u = Math.min(1 - 1e-9, Math.max(1e-9, Math.random()));
    const noise = Math.log(u / (1 - u));
    const drawScore = 0.65 * logit + 0.35 * strZ + TAU * noise;
    return { ...pe, drawScore };
  }).sort((a, b) => b.drawScore - a.drawScore);

  const TEMPLATE_BLEND = 0.55;
  const playerSuggestions = scoredRoster.map((pe, idx) => ({
    name: pe.name,
    suggested: Math.round((1 - TEMPLATE_BLEND) * template[idx] + TEMPLATE_BLEND * pe.strengthScore),
  }));

  // Fine-tune slightly for natural variety (+/- 5%)
  playerSuggestions.forEach(p => {
    p.suggested = Math.round(p.suggested * (0.95 + Math.random() * 0.10));
  });

  // Strict Zero-Sum Enforcement (distribute mean shift first, then 1-shekel remainder)
  const rawSum = playerSuggestions.reduce((s, p) => s + p.suggested, 0);
  if (rawSum !== 0 && n > 0) {
    const avgShift = Math.round(rawSum / n);
    playerSuggestions.forEach(p => { p.suggested -= avgShift; });
    const finalSum = playerSuggestions.reduce((s, p) => s + p.suggested, 0);
    if (finalSum !== 0) {
      const smIdx = playerSuggestions.reduce((mi, p, i) =>
        Math.abs(p.suggested) < Math.abs(playerSuggestions[mi].suggested) ? i : mi, 0);
      playerSuggestions[smIdx].suggested -= finalSum;
    }
  }

  // STEP 5: Context-Driven Surprise Detection
  // An outcome is tagged as a surprise when a player achieves a result contrary to their typical baseline
  type SurpriseType = 'underdog_rise' | 'top_dog_fall' | 'wild_card' | 'breakout' | 'streak_breaker' | 'dark_horse';
  const detectedSurprises: { name: string; type: SurpriseType; description: string }[] = [];

  for (const s of playerSuggestions) {
    const pe = playerEvals.find(p => p.name === s.name);
    const pl = players.find(p => p.name === s.name);
    if (!pe || !pl || pe.isNew) continue;

    // Underdog rise: historically negative player forecast to finish with significant profit
    if (s.suggested >= 25 && pe.careerAvg < -15) {
      detectedSurprises.push({
        name: s.name,
        type: 'underdog_rise',
        description: `שחקן עם ממוצע שלילי (${Math.round(pe.careerAvg)}) שמסומן לקפיצה חיובית משמעותית!`
      });
    }
    // Top dog fall: historically strong player forecast to absorb a loss
    else if (s.suggested <= -25 && pe.careerAvg > 20) {
      detectedSurprises.push({
        name: s.name,
        type: 'top_dog_fall',
        description: `שחקן חזק ומוביל (ממוצע ${Math.round(pe.careerAvg)}) שמסומן להתמודד עם שולחן מאתגר והפסד צפוי!`
      });
    }
    // Streak breaker: player on 3+ streak facing a clear turnaround
    else if (pl.currentStreak >= 3 && s.suggested <= -30) {
      detectedSurprises.push({
        name: s.name,
        type: 'streak_breaker',
        description: `רצף מרשים של ${pl.currentStreak} נצחונות שעומד בפני מבחן בלימה קשוח!`
      });
    } else if (pl.currentStreak <= -3 && s.suggested >= 25) {
      detectedSurprises.push({
        name: s.name,
        type: 'streak_breaker',
        description: `הזדמנות מושלמת לשבירת רצף של ${Math.abs(pl.currentStreak)} הפסדים וחזרה למסלול הניצחונות!`
      });
    }
  }

  // Limit surprises to at most 2 per game
  const validSurprises = detectedSurprises.slice(0, 2);
  const surpriseNames = new Set(validSurprises.map(s => s.name));
  const surpriseText = validSurprises.length > 0
    ? `\n🎲 הפתעות (שחקנים אלו מסומנים כהפתעה — הטון שלהם צריך לשקף את זה):\n` + validSurprises.map(s => `- ${s.name}: ${s.description}`).join('\n')
    : '';

  const winners = playerSuggestions.filter(p => p.suggested > 0).length;
  const losers = playerSuggestions.filter(p => p.suggested < 0).length;
  console.log('🎲 Surprises:', validSurprises.map(s => `${s.name}(${s.type})`).join(', '));
  console.log(`📊 Predictions (${winners}W/${losers}L):`, playerSuggestions.map(s => `${s.name}: ${s.suggested >= 0 ? '+' : ''}${s.suggested}`).join(', '));
  console.log(`🎰 Consensus shape: [${template.map(t => t >= 0 ? '+' + t : '' + t).join(', ')}]`);
  console.log(`📏 Strength scores: ${[...playerEvals].sort((a, b) => b.strengthScore - a.strengthScore).map(s => `${s.name}(${Math.round(s.strengthScore)})`).join(' > ')}`);
  console.log(`🎯 Assigned order: ${scoredRoster.map(s => s.name).join(' > ')}`);

  // Pre-calculate year profit for all players to sort by 2026 ranking
  const playersWithYearStats = players.map(p => {
    const thisYearGames = p.gameHistory.filter(g => parseGameDate(g.date).getFullYear() === currentYear);
    return {
      ...p,
      yearProfit: thisYearGames.reduce((sum, g) => sum + g.profit, 0),
      yearGames: thisYearGames.length
    };
  });

  // Sort by YEAR PROFIT (2026) - this is "tonight's" ranking!
  const tonightRanking = [...playersWithYearStats].sort((a, b) => b.yearProfit - a.yearProfit);

  // Neighbourhood in the half-year table. Rank, neighbour name and gap must
  // all be read off the SAME table the card's label names. They used to come
  // from three places — a half rank, a name indexed out of the tonight-only
  // year-sorted list, and a year-sized profit gap — which put lines like
  // "2162 ahead of #4 (ליכטר)" under an H2 heading when the real H2 gap was
  // 428 and ליכטר's own card in the same prompt placed him 5th.
  const halfTable = globalRankings?.currentHalf.rankings || [];
  const halfNeighbourhood = (name: string) => {
    const me = halfTable.find(r => r.name === name);
    if (!me) return null;
    const above = halfTable.find(r => r.rank === me.rank - 1);
    const below = halfTable.find(r => r.rank === me.rank + 1);
    return {
      rank: me.rank,
      above: above ? { name: above.name, gap: Math.round(above.profit - me.profit) } : null,
      below: below ? { name: below.name, gap: Math.round(me.profit - below.profit) } : null,
    };
  };

  // ========== ANGLE ASSIGNMENT ==========
  // Each player gets two independent instructions:
  //   angle — WHICH fact anchors the sentence, picked purely on how much that
  //           fact actually matters tonight
  //   tone  — HOW to frame it, derived purely from the locked prediction
  //
  // These used to be one fused hint, so the only way to stop an upbeat angle
  // clashing with a negative prediction was to overwrite the angle with
  // "N games, X% wins". That threw away the interesting fact along with the
  // wrong tone, and it is why a third of shipped sentences recited career
  // trivia while the very same card carried "5 behind 8th place". A ranking
  // gap is direction-neutral — it reads equally well as a charge or as a last
  // stand — so only the framing ever needed to move.
  type AngleType = 'rivalry' | 'streak' | 'ranking_battle' | 'defending' | 'form' | 'big_last_game' | 'comeback' | 'milestone' | 'dark_horse' | 'newcomer' | 'default';
  type ToneType = 'confident' | 'edge' | 'tilt' | 'underdog';

  const angleUsed = new Map<AngleType, number>();
  // ranking_battle and defending are both "a number separates you from X", so
  // they share one budget (capped at 1 across the table) and rivalry is capped
  // at 1 too, so most players get personal form, streaks, milestones, and comebacks
  // rather than repetitive "leading over X" comparisons.
  const GAP_ANGLES: AngleType[] = ['ranking_battle', 'defending'];
  const gapBudget = 1;
  const gapUsed = () => GAP_ANGLES.reduce((sum, a) => sum + (angleUsed.get(a) || 0), 0);
  const angleCap = (a: AngleType): number => {
    if (a === 'rivalry') return 1;
    if (a === 'form') return 3;
    if (a === 'streak' || a === 'big_last_game' || a === 'comeback' || a === 'milestone' || a === 'dark_horse') return 2;
    return 2;
  };

  // Tone is a pure function of the locked prediction and nothing else.
  const toneFor = (prediction: number): { tone: ToneType; toneHint: string } => {
    const n = `${prediction >= 0 ? '\u200E+' : ''}${prediction}`;
    if (prediction >= 40) return {
      tone: 'confident',
      toneHint: `מגמה חיובית חזקה (${n} ש״ח): הצג עמדת כוח, שליטה, יתרון במצ'אפים הישירים או מומנטום מובהק. כותרת ופסקה של עוצמה/עלייה. (אפס מטא-טקסט!)`
    };
    if (prediction > 0) return {
      tone: 'edge',
      toneHint: `מגמה חיובית מתונה (${n} ש״ח): הצג יתרון טקטי, עליונות קלה במצ'אפים או הזדמנות פריצה בקרב שקול. כותרת ופסקה חיוביות. (אפס מטא-טקסט!)`
    };
    if (prediction > -40) return {
      tone: 'tilt',
      toneHint: `מגמת אתגר והפסד מתון (${n} ש״ח): חובה לשקף לחץ הגנתי, שולחן קשוח או יריבים שמקשים עליו שצפויים לקחת ממנו מחיר כספי. כותרת ופסקה של זהירות/אתגר/ספיגה, ללא שום אופטימיות או דיבור על קאמבק/שבירת בצורת. (אפס מטא-טקסט!)`
    };
    return {
      tone: 'underdog',
      toneHint: `מגמת קושי והפסד מובהק (${n} ש״ח): חובה לשקף הפסד כספי צפוי, שחיקה, מצ'אפים קשים או המשך רצף שלילי שיגבו ממנו מחיר כספי הערב. המאבק של השחקן הוא על מזעור נזקים ובלימת הידרדרות בלבד! איסור מוחלט על ביטויי אופטימיות, קאמבק, שינוי כיוון, נקודת מפנה או "שבירת בצורת"! (אפס מטא-טקסט!)`
    };
  };

  const playerAngles: { name: string; angle: AngleType; angleHint: string; tone: ToneType; toneHint: string }[] = [];
  const tonightNamesSet = new Set(players.map(p => p.name));

  playersWithYearStats.forEach(p => {
    const currentHalfGames = getHalfGames(p, currentYear, currentHalf);
    const periodAvg = currentHalfGames.length > 0
      ? Math.round(currentHalfGames.reduce((sum, g) => sum + g.profit, 0) / currentHalfGames.length) : 0;
    const allTimeAvg = Math.round(p.avgProfit);
    const winRate = p.gamesPlayed > 0 ? Math.round((p.winCount / p.gamesPlayed) * 100) : 0;
    const lastGame = p.gameHistory[0];
    const lastGameProfit = lastGame?.profit || 0;

    const nb = halfNeighbourhood(p.name);
    const halfRank = nb?.rank || tonightRanking.findIndex(sp => sp.name === p.name) + 1;
    const gapToAbove = nb?.above ? nb.above.gap : 999;

    const milestones = [500, 1000, 1500, 2000];
    const nearMilestone = milestones.find(m => p.totalProfit > 0 && m - Math.round(p.totalProfit) > 0 && m - Math.round(p.totalProfit) <= 150);

    // A landmark career game is a one-off — it outranks the weekly gap
    // battles below, and only ever fires on the night it actually lands.
    const careerGameTarget = nextCareerGameMilestone(p.gamesPlayed);
    const isLandmarkGameTonight = careerGameTarget - p.gamesPlayed === 1;

    const gapToBelow = nb?.below ? nb.below.gap : 999;

    const prediction = playerSuggestions.find(s => s.name === p.name)?.suggested || 0;
    const isPositive = prediction > 0;

    // Check for head-to-head rivalry or nemesis with tonight's opponents
    const h2hCandidates = h2hResults
      .filter(h => (h.a === p.name || h.b === p.name) && h.sharedGames >= 3)
      .map(h => {
        const isA = h.a === p.name;
        const oppName = isA ? h.b : h.a;
        const myWins = isA ? h.aWins : h.bWins;
        const oppWins = isA ? h.bWins : h.aWins;
        const myConsec = isA ? h.aConsecutiveWins : h.bConsecutiveWins;
        const oppConsec = isA ? h.bConsecutiveWins : h.aConsecutiveWins;

        let priority = 0;
        let descPositive = '';
        let descNegative = '';

        if (myConsec >= 4) {
          priority = 3;
          descPositive = `שליטה מול ${oppName} עם ${myConsec} נצחונות רצופים במפגשים ביניהם — עליונות מנטלית וביטחון גבוה בשולחן`;
          descNegative = `רצף של ${myConsec} נצחונות על ${oppName} עומד למבחן מול יריב שנחוש לנקום`;
        } else if (oppConsec >= 4) {
          priority = 3;
          descPositive = `הזדמנות לשבור רצף של ${oppConsec} הפסדים מול ${oppName} — נחישות למהפך במצ'אפ הישיר`;
          descNegative = `מוקש מול ${oppName} (${oppConsec} נצחונות רצופים ליריבו) — יריב קשוח שמקשה עליו בשולחן`;
        } else if (h.sharedGames >= 6 && Math.abs(myWins - oppWins) >= 4) {
          priority = 2;
          if (myWins > oppWins) {
            descPositive = `עליונות ספורטיבית מול ${oppName} (מאזן ${myWins}:${oppWins} ב-${h.sharedGames} מפגשים ביניהם) — ביטחון גבוה במצ'אפ הישיר`;
            descNegative = `מאזן עדיף מול ${oppName} (${myWins}:${oppWins}) שעומד למבחן מול יריב שנחוש להגיב`;
          } else {
            descPositive = `הזדמנות לצמצם מאזן נחות מול ${oppName} (${oppWins}:${myWins} לרעתו) — מוטיבציה גבוהה במפגש הישיר`;
            descNegative = `מאזן קשה מול ${oppName} (${oppWins}:${myWins} לרעתו ב-${h.sharedGames} משחקים) — יריב עיקש שמקשה עליו בשולחן`;
          }
        } else if (h.sharedGames >= 8 && Math.abs(myWins - oppWins) <= 1) {
          priority = 1;
          descPositive = `קרב צמוד מול ${oppName} (${myWins}:${oppWins} במשחקים ביניהם) — הזדמנות לשבור שוויון ולהכריע את היריבות`;
          descNegative = `מאבק צמוד ומתוח מול ${oppName} (${myWins}:${oppWins}) — קרב מתיש שמחייב זהירות`;
        }

        return { oppName, priority, descPositive, descNegative };
      })
      .filter(c => c.priority > 0)
      .sort((a, b) => b.priority - a.priority);

    const topRivalry = h2hCandidates[0];

    const canUse = (a: AngleType) =>
      GAP_ANGLES.includes(a) ? gapUsed() < gapBudget : (angleUsed.get(a) || 0) < angleCap(a);
    const assign = (a: AngleType, hint: string) => {
      angleUsed.set(a, (angleUsed.get(a) || 0) + 1);
      const { tone, toneHint } = toneFor(prediction);
      playerAngles.push({ name: p.name, angle: a, angleHint: hint, tone, toneHint });
    };

    // Ordered by how much the fact moves something tonight. Nothing below is
    // ever overridden by the prediction — that is the tone's job.
    const isNewPlayer = p.gamesPlayed === 0 || p.gameHistory.length === 0;
    if (isNewPlayer) {
      assign('newcomer', `שחקן חדש לגמרי — אין נתונים היסטוריים. כניסה ראשונה ומסקרנת לשולחן`);
    } else if (isLandmarkGameTonight) {
      assign('milestone', isPositive
        ? `המשחק ה-${careerGameTarget} בקריירה — מעמד חגיגי וניסיון מצטבר שדוחפים אותו להפגין דומיננטיות בשולחן`
        : `המשחק ה-${careerGameTarget} בקריירה — לחץ סביב הציפיות במשחק ציון הדרך שמחייב משמעת ומשחק מבוקר`);
    } else if (topRivalry && topRivalry.priority >= 3 && canUse('rivalry')) {
      assign('rivalry', isPositive ? topRivalry.descPositive : topRivalry.descNegative);
    } else if (Math.abs(p.currentStreak) >= 3 && canUse('streak')) {
      if (p.currentStreak > 0) {
        assign('streak', isPositive
          ? `רצף מרשים של ${p.currentStreak} נצחונות — ביטחון עצמי גבוה ומומנטום דורס שמעניקים לו שליטה פסיכולוגית בשולחן`
          : `רצף של ${p.currentStreak} נצחונות ניצב בסכנה מול שולחן אגרסיבי — רמת קושי גבוהה שמסכנת את המומנטום`);
      } else {
        assign('streak', isPositive
          ? `התאוששות מרצף של ${Math.abs(p.currentStreak)} הפסדים — זיהוי הזדמנות לשבירת הבצורת וחזרה למסלול הנצחונות`
          : `המשך לחץ ושחיקה מרצף של ${Math.abs(p.currentStreak)} הפסדים — המומנטום השלילי והיריבים הקשים צפויים להמשיך לגבות מחיר כספי בשולחן, כשהמאבק הוא על זהירות מרבית והגבלת הפסדים מול שולחן מאתגר ללא שום הבטחה לשבירת בצורת`);
      }
    } else if (isPositive && gapToAbove <= 80 && gapToAbove > 0 && halfRank > 1 && nb?.above && tonightNamesSet.has(nb.above.name) && canUse('ranking_battle')) {
      assign('ranking_battle', `קרב צמוד על מקום ${halfRank - 1} מול ${nb.above.name} (פער של ${gapToAbove} שקלים בלבד) — עמדת תקיפה נחושה לעקיפה וטיפוס`);
    } else if (!isPositive && gapToBelow <= 80 && gapToBelow > 0 && nb?.below && tonightNamesSet.has(nb.below.name) && canUse('defending')) {
      assign('defending', `הגנה שברירית על מקום ${halfRank} (יתרון של ${gapToBelow} שקלים בלבד על ${nb.below.name}) — לחץ הגנתי כבד וסכנת הידרדרות`);
    } else if (gapToAbove <= 80 && gapToAbove > 0 && halfRank > 1 && nb?.above && tonightNamesSet.has(nb.above.name) && canUse('ranking_battle')) {
      assign('ranking_battle', isPositive
        ? `קרב צמוד על מקום ${halfRank - 1} מול ${nb.above.name} (פער של ${gapToAbove} שקלים בלבד) — עמדת תקיפה נחושה לעקיפה וטיפוס`
        : `קרב צמוד על מקום ${halfRank - 1} מול ${nb.above.name} (פער של ${gapToAbove} שקלים) — קושי לצמצם את המרחק תחת לחץ השולחן`);
    } else if (gapToBelow <= 80 && gapToBelow > 0 && nb?.below && tonightNamesSet.has(nb.below.name) && canUse('defending')) {
      assign('defending', isPositive
        ? `הגנה על מקום ${halfRank} ביתרון של ${gapToBelow} שקלים מעל ${nb.below.name} — שליטה בשולחן ועמדת הובלה שמבצרת את מעמדו`
        : `הגנה שברירית על מקום ${halfRank} (יתרון של ${gapToBelow} שקלים בלבד על ${nb.below.name}) — לחץ הגנתי כבד וסכנת הידרדרות`);
    } else if (topRivalry && canUse('rivalry')) {
      assign('rivalry', isPositive ? topRivalry.descPositive : topRivalry.descNegative);
    } else if (nearMilestone && canUse('milestone')) {
      const dist = nearMilestone - Math.round(p.totalProfit);
      assign('milestone', isPositive
        ? `מרחק של ${dist} שקלים בלבד מרף ${nearMilestone} שקלים רווח מצטבר — דרייב חזק לחציית היעד`
        : `מרחק של ${dist} שקלים מרף ${nearMilestone} שקלים רווח מצטבר — לחץ כבד סביב הרף שמקשה על ביצועים שקטים`);
    } else if (p.daysSinceLastGame >= 20 && p.daysSinceLastGame < 900 && canUse('comeback')) {
      assign('comeback', isPositive
        ? `קאמבק לשולחן אחרי ${p.daysSinceLastGame} ימים — רעב מחודש ורעננות מנטלית מול חברים ותיקים`
        : `חזרה לשולחן אחרי ${p.daysSinceLastGame} ימים — חלודת שולחן מול יריבים שנמצאים בכושר משחק שבועי רציף`);
    } else if (currentHalfGames.length >= 3 && Math.abs(periodAvg - allTimeAvg) > 20 && canUse('form')) {
      assign('form', isPositive
        ? `כושר שיא ב${currentPeriodLabel} עם ממוצע של ${periodAvg >= 0 ? '+' : ''}${periodAvg} שקלים — יציבות מרשימה שמציבה אותו בעמדת יתרון מובהקת`
        : `קשיי יציבות ב${currentPeriodLabel} עם ממוצע של ${periodAvg >= 0 ? '+' : ''}${periodAvg} שקלים — ירידה בחדות שמאלצת אותו לשחק באופן שקול ומבוקר כדי לא להידרדר`);
    } else if (Math.abs(lastGameProfit) > 80 && canUse('big_last_game')) {
      assign('big_last_game', isPositive
        ? `רוח גבית חזקה מניצחון של \u200E+${Math.round(lastGameProfit)} שקלים במשחק הקודם — תנופה מורלית שמאפשרת לו להכתיב את הקצב`
        : `משקעים מהפסד של ${Math.abs(Math.round(lastGameProfit))} שקלים במשחק הקודם — צורך בזהירות מוגברת כדי להימנע מנפילה חוזרת`);
    } else if (p.avgProfit < -5 && periodAvg > 10 && canUse('dark_horse')) {
      assign('dark_horse', isPositive
        ? `שיפור ניכר ב${currentPeriodLabel} (ממוצע ${periodAvg >= 0 ? '+' : ''}${periodAvg}) לעומת העבר — מגמת עלייה מעודדת שמייצרת הזדמנות`
        : `היסטוריה שלילית וקשיים בעבר מול השולחן — מבחן מורכב להתמודדות עם לחצי המשחק`);
    } else {
      if (lastGameProfit !== 0) {
        assign('default', isPositive
          ? `משחק קודם מוצלח (${lastGameProfit > 0 ? '+' : ''}${Math.round(lastGameProfit)} שקלים) — תנופה טובה לפתיחה`
          : `משחק קודם קשה (${lastGameProfit > 0 ? '+' : ''}${Math.round(lastGameProfit)} שקלים) — צורך במשחק מבוקר וזהיר`);
      } else if (currentHalfGames.length >= 2) {
        assign('default', isPositive
          ? `ממוצע ${periodAvg >= 0 ? '+' : ''}${periodAvg} שקלים ב${currentPeriodLabel} — בסיס יציב למשחק מבוקר והתקפי`
          : `ממוצע ${periodAvg >= 0 ? '+' : ''}${periodAvg} שקלים ב${currentPeriodLabel} — אתגר לייצב את הקצב מול השולחן`);
      } else {
        assign('default', isPositive
          ? `${p.gamesPlayed} משחקי קריירה ו-${winRate}% נצחונות — ניסיון מוכח ויציבות בשולחן`
          : `${p.gamesPlayed} משחקי קריירה ו-${winRate}% נצחונות — שולחן תחרותי שמציב רף גבוה`);
      }
    }
  });

  console.log('🎭 Assigned angles:', playerAngles.map(a => `${a.name}: ${a.angle}/${a.tone}`).join(', '));

  // ========== BUILD STAT CARDS ==========
  // Club-wide cumulative half-year & annual profit baselines (for record detection on player cards)
  const clubBestHalfMap = new Map<string, { profit: number; games: number; name: string }>();
  const clubBestYearMap = new Map<string, { profit: number; games: number; name: string }>();
  for (const pl of players) {
    for (const g of pl.gameHistory) {
      const d = parseGameDate(g.date);
      const y = d.getFullYear();
      const h = d.getMonth() < 6 ? 1 : 2;
      const hk = `${pl.name}|${y}-H${h}`;
      const curH = clubBestHalfMap.get(hk) || { profit: 0, games: 0, name: pl.name };
      curH.profit += g.profit;
      curH.games += 1;
      clubBestHalfMap.set(hk, curH);

      const yk = `${pl.name}|${y}`;
      const curY = clubBestYearMap.get(yk) || { profit: 0, games: 0, name: pl.name };
      curY.profit += g.profit;
      curY.games += 1;
      clubBestYearMap.set(yk, curY);
    }
  }
  const activeHalfKey = `${currentYear}-H${currentHalf}`;
  const activeYearKey = `${currentYear}`;
  let priorClubBestHalf = 0;
  let priorClubBestHalfHolder = '';
  for (const [k, v] of clubBestHalfMap) {
    if (!k.endsWith(`|${activeHalfKey}`) && v.games >= 4 && v.profit > priorClubBestHalf) {
      priorClubBestHalf = v.profit;
      priorClubBestHalfHolder = v.name;
    }
  }
  let priorClubBestYear = 0;
  let priorClubBestYearHolder = '';
  for (const [k, v] of clubBestYearMap) {
    if (!k.endsWith(`|${activeYearKey}`) && v.games >= 6 && v.profit > priorClubBestYear) {
      priorClubBestYear = v.profit;
      priorClubBestYearHolder = v.name;
    }
  }

  // Shuffle player order in the prompt to avoid AI bias toward first-listed players
  const shuffledPlayers = [...playersWithYearStats].sort(() => Math.random() - 0.5);
  // Per-player data card, also stashed by name so a targeted retry can
  // rebuild a focused prompt for just the players the AI skipped.
  const playerCardByName = new Map<string, string>();
  const playerDataText = shuffledPlayers.map(p => {
    const lastGame = p.gameHistory[0];
    const isNewPlayer = p.gamesPlayed === 0 || p.gameHistory.length === 0;
    const lastGameResult = lastGame
      ? (lastGame.profit > 0 ? `ניצח \u200E+${Math.round(lastGame.profit)}` :
        lastGame.profit < 0 ? `הפסיד ${Math.round(lastGame.profit)}` : 'יצא באפס')
      : 'שחקן חדש - אין היסטוריה';

    const actualStreak = p.currentStreak;
    let streakLine = '';
    if (actualStreak >= 3) streakLine = `רצף פעיל: 🔥 ${actualStreak} נצחונות ברצף!`;
    else if (actualStreak <= -3) streakLine = `רצף פעיל: ${Math.abs(actualStreak)} הפסדים ברצף`;
    else if (actualStreak === 2) streakLine = `רצף פעיל: 2 נצחונות ברצף`;
    else if (actualStreak === -2) streakLine = `רצף פעיל: 2 הפסדים ברצף`;
    else streakLine = `רצף פעיל: אין רצף (משחק יחיד אינו רצף! אסור לכתוב "רצף של ניצחון/הפסד אחד")`;

    const currentHalfGames = getHalfGames(p, currentYear, currentHalf);
    const prevHalfGames = getHalfGames(p, prevPeriod.year, prevPeriod.half);
    let periodGames = currentHalfGames;
    let periodLabel = currentPeriodLabel;
    if (currentHalfGames.length === 0 && prevHalfGames.length > 0) {
      periodGames = prevHalfGames;
      periodLabel = prevPeriod.label;
    }
    const periodAvg = periodGames.length > 0
      ? Math.round(periodGames.reduce((sum, g) => sum + g.profit, 0) / periodGames.length) : 0;

    // Only claim a standing when the card's period label IS the current half
    // and the player actually appears in that table. Players below the
    // activity threshold, or ones falling back to the previous half, used to
    // be handed a rank borrowed from a different table entirely.
    const nb = periodLabel === currentPeriodLabel ? halfNeighbourhood(p.name) : null;
    const halfTotalActive = globalRankings?.currentHalf.totalActivePlayers || players.length;

    const allTimeRankData = globalRankings?.allTime.rankings.find(r => r.name === p.name);
    const allTimeRank = allTimeRankData?.rank || 0;
    const allTimeTotalActive = globalRankings?.allTime.totalActivePlayers || players.length;

    const winRate = p.gamesPlayed > 0 ? Math.round((p.winCount / p.gamesPlayed) * 100) : 0;
    const allTimeAvg = Math.round(p.avgProfit);
    const suggestion = playerSuggestions.find(s => s.name === p.name)?.suggested || 0;
    const angle = playerAngles.find(a => a.name === p.name);

    const lines: string[] = [];
    lines.push(`══ ${p.name} ${p.isFemale ? '(נקבה)' : '(זכר)'} ══`);
    if (isNewPlayer) {
      lines.push(`🆕 שחקן חדש! אין היסטוריית משחקים. אין נתונים סטטיסטיים.`);
    } else {
      lines.push(`משחק אחרון: ${lastGameResult} (${lastGame?.date || 'N/A'})`);
      lines.push(streakLine);
      // Both "best win" figures are carried, each stapled to the period it
      // belongs to, because they routinely disagree and the model can't tell
      // them apart on its own: it once billed a +379 last game as a plain
      // שיא. That was the half-year best but only the fifth best result of
      // that player's career (+703, the previous half) — true of one period,
      // false of the other, and the text named neither.
      if (periodGames.length > 0) {
        // A "biggest win" needs at least two wins to be biggest of, or the
        // line just re-labels a lone result as a superlative — one player's
        // single +7 across four games was being offered up as his period high.
        const periodWins = periodGames.filter(g => g.profit > 0);
        const periodBest = periodWins.length >= 2 ? Math.max(...periodWins.map(g => g.profit)) : 0;
        const lastIsPeriodBest = !!lastGame
          && periodGames.some(g => g.gameId === lastGame.gameId)
          && Math.round(lastGame.profit) === Math.round(periodBest);
        const periodBestText = periodBest > 0
          ? `, הניצחון הגדול ביותר ב${periodLabel}: \u200E+${Math.round(periodBest)}${lastIsPeriodBest ? ' ← נקבע במשחק האחרון!' : ''}`
          : '';
        const rankText = nb ? `מקום #${nb.rank} מתוך ${halfTotalActive}, ` : '';
        lines.push(`⭐ טבלת ${periodLabel}: ${rankText}${periodGames.length} משחקים, ממוצע ${periodAvg >= 0 ? '+' : ''}${periodAvg}${periodBestText}`);
      }
      lines.push(`היסטוריה כוללת: ${p.gamesPlayed} משחקים, ממוצע ${allTimeAvg >= 0 ? '+' : ''}${allTimeAvg}, ${winRate}% נצחונות, סה"כ ${p.totalProfit >= 0 ? '+' : ''}${Math.round(p.totalProfit)}`);
      const careerGameTarget = nextCareerGameMilestone(p.gamesPlayed);
      if (careerGameTarget - p.gamesPlayed === 1) {
        lines.push(`🎮 אבן דרך חגיגית הערב: המשחק ה-${careerGameTarget} בקריירה ${p.isFemale ? 'שלה' : 'שלו'}! (מעמד מיוחד וציון דרך היסטורי)`);
      } else if (careerGameTarget - p.gamesPlayed <= 3 && careerGameTarget - p.gamesPlayed > 1) {
        lines.push(`🎮 קרוב לאבן דרך: עוד ${careerGameTarget - p.gamesPlayed} משחקים למשחק ה-${careerGameTarget} בקריירה`);
      }
      if (p.bestWin > 0 && p.gamesPlayed >= 10) {
        const lastIsAllTimeBest = !!lastGame
          && Math.round(lastGame.profit) === Math.round(p.bestWin);
        lines.push(`שיא אישי כל הזמנים (הניצחון הגדול ביותר שלו אי־פעם): \u200E+${Math.round(p.bestWin)}${lastIsAllTimeBest ? ' ← נקבע במשחק האחרון!' : ''}`);
      }
      if (allTimeRank > 0 && allTimeRank <= 3) {
        lines.push(`דירוג כללי (כל הזמנים): #${allTimeRank} מתוך ${allTimeTotalActive}`);
      }
      // Streak and record calculations across scopes (career all-time, annual 2026, half-year)
      const computeMaxStreak = (games: typeof p.gameHistory) => {
        const chrono = [...games].reverse();
        let maxWin = 0;
        let maxLoss = 0;
        let curW = 0;
        let curL = 0;
        for (const g of chrono) {
          if (g.profit > 0) {
            curW++; curL = 0;
            if (curW > maxWin) maxWin = curW;
          } else if (g.profit < 0) {
            curL++; curW = 0;
            if (curL > maxLoss) maxLoss = curL;
          } else {
            curW = 0; curL = 0;
          }
        }
        return { maxWin, maxLoss };
      };

      const careerStreaks = computeMaxStreak(p.gameHistory);
      const thisYearGamesList = p.gameHistory.filter(g => parseGameDate(g.date).getFullYear() === currentYear);
      const yearStreaks = computeMaxStreak(thisYearGamesList);
      const periodStreaks = computeMaxStreak(periodGames);

      if (actualStreak >= 2) {
        if (actualStreak >= careerStreaks.maxWin && careerStreaks.maxWin >= 2) {
          lines.push(`🏆 שיא קריירה אישי בכל הזמנים! רצף של ${actualStreak} נצחונות — הרצף הטוב ביותר בכל הקריירה שלו אי פעם!`);
        } else if (actualStreak === careerStreaks.maxWin - 1 && careerStreaks.maxWin >= 3) {
          lines.push(`🎯 קרוב לשיא כל הזמנים: רצף של ${actualStreak} נצחונות — מרחק ניצחון אחד בלבד מהשוואת שיא הקריירה בכל הזמנים (${careerStreaks.maxWin} נצחונות רצופים)!`);
        } else if (actualStreak >= yearStreaks.maxWin && yearStreaks.maxWin >= 2 && thisYearGamesList.length >= 4 && careerStreaks.maxWin > yearStreaks.maxWin) {
          lines.push(`🔥 שיא שנתי ב-${currentYear}: רצף של ${actualStreak} נצחונות — הרצף הטוב ביותר שלו ב-${currentYear}!`);
        } else if (actualStreak === yearStreaks.maxWin - 1 && yearStreaks.maxWin >= 3 && thisYearGamesList.length >= 4 && careerStreaks.maxWin > yearStreaks.maxWin) {
          lines.push(`🎯 קרוב לשיא שנתי ב-${currentYear}: רצף של ${actualStreak} נצחונות — מרחק ניצחון אחד מהשוואת השיא שלו ב-${currentYear} (${yearStreaks.maxWin} נצחונות)!`);
        } else if (actualStreak >= periodStreaks.maxWin && periodStreaks.maxWin >= 2 && periodGames.length >= 4 && yearStreaks.maxWin > periodStreaks.maxWin) {
          lines.push(`⭐ שיא חציוני ב${periodLabel}: רצף של ${actualStreak} נצחונות — הרצף הטוב ביותר שלו ב${periodLabel}!`);
        }
      } else if (actualStreak <= -2) {
        const absStreak = Math.abs(actualStreak);
        if (absStreak >= careerStreaks.maxLoss && careerStreaks.maxLoss >= 2) {
          lines.push(`⚠️ שיא שפל אישי בכל הזמנים: רצף של ${absStreak} הפסדים — בצורת ההפסדים הארוכה ביותר בקריירה שלו אי פעם!`);
        } else if (absStreak === careerStreaks.maxLoss - 1 && careerStreaks.maxLoss >= 3) {
          lines.push(`⚠️ קרוב לשפל כל הזמנים: רצף של ${absStreak} הפסדים — מרחק הפסד אחד בלבד מהשוואת שיא השפל בכל הזמנים (${careerStreaks.maxLoss} הפסדים)!`);
        } else if (absStreak >= yearStreaks.maxLoss && yearStreaks.maxLoss >= 2 && thisYearGamesList.length >= 4 && careerStreaks.maxLoss > yearStreaks.maxLoss) {
          lines.push(`⚠️ שיא שלילי שנתי ב-${currentYear}: רצף של ${absStreak} הפסדים — הרצף השלילי הארוך ביותר שלו ב-${currentYear}!`);
        }
      }

      // Cumulative half-year & annual profit record checks (personal and club)
      const pHalfProfits = new Map<string, { profit: number; games: number }>();
      const pYearProfits = new Map<string, { profit: number; games: number }>();
      for (const g of p.gameHistory) {
        const d = parseGameDate(g.date);
        const y = d.getFullYear();
        const h = d.getMonth() < 6 ? 1 : 2;
        const hk = `${y}-H${h}`;
        const curH = pHalfProfits.get(hk) || { profit: 0, games: 0 };
        curH.profit += g.profit;
        curH.games += 1;
        pHalfProfits.set(hk, curH);

        const yk = `${y}`;
        const curY = pYearProfits.get(yk) || { profit: 0, games: 0 };
        curY.profit += g.profit;
        curY.games += 1;
        pYearProfits.set(yk, curY);
      }
      const curHalfEntry = pHalfProfits.get(activeHalfKey);
      const curHalfTot = Math.round(curHalfEntry?.profit || 0);
      let prevPersonalBestHalf = 0;
      for (const [k, v] of pHalfProfits) {
        if (k !== activeHalfKey && v.games >= 3 && v.profit > prevPersonalBestHalf) prevPersonalBestHalf = v.profit;
      }
      if ((curHalfEntry?.games || 0) >= 3 && curHalfTot > 0) {
        if (priorClubBestHalf > 0 && curHalfTot > priorClubBestHalf) {
          lines.push(`👑 שיא מועדון היסטורי ברווח מצטבר לחציון (${currentPeriodLabel}): \u200E+${curHalfTot} שקלים — שבר את שיא הקבוצה הקודם (${Math.round(priorClubBestHalf)} של ${priorClubBestHalfHolder})!`);
        } else if (prevPersonalBestHalf > 0 && curHalfTot > prevPersonalBestHalf) {
          lines.push(`🏆 שיא אישי ברווח מצטבר לחציון (${currentPeriodLabel}): \u200E+${curHalfTot} שקלים (עבר את שיאו הקודם: ${Math.round(prevPersonalBestHalf)})!`);
        } else if (prevPersonalBestHalf > 0 && prevPersonalBestHalf - curHalfTot > 0 && prevPersonalBestHalf - curHalfTot <= 150) {
          lines.push(`🎯 קרוב לשיא רווח אישי בחציון (${currentPeriodLabel}): מרחק ${Math.round(prevPersonalBestHalf - curHalfTot)} שקלים משבירת שיאו (${Math.round(prevPersonalBestHalf)})`);
        }
      }

      const curYearEntry = pYearProfits.get(activeYearKey);
      const curYearTot = Math.round(curYearEntry?.profit || 0);
      let prevPersonalBestYear = 0;
      for (const [k, v] of pYearProfits) {
        if (k !== activeYearKey && v.games >= 4 && v.profit > prevPersonalBestYear) prevPersonalBestYear = v.profit;
      }
      if ((curYearEntry?.games || 0) >= 4 && curYearTot > 0) {
        if (priorClubBestYear > 0 && curYearTot > priorClubBestYear) {
          lines.push(`👑 שיא מועדון היסטורי ברווח שנתי (${currentYear}): \u200E+${curYearTot} שקלים — שבר את שיא השנה של הקבוצה (${Math.round(priorClubBestYear)} של ${priorClubBestYearHolder})!`);
        } else if (prevPersonalBestYear > 0 && curYearTot > prevPersonalBestYear) {
          lines.push(`🏆 שיא אישי ברווח שנתי (${currentYear}): \u200E+${curYearTot} שקלים (עבר את שיאו הקודם: ${Math.round(prevPersonalBestYear)})!`);
        } else if (prevPersonalBestYear > 0 && prevPersonalBestYear - curYearTot > 0 && prevPersonalBestYear - curYearTot <= 150) {
          lines.push(`🎯 קרוב לשיא רווח שנתי (${currentYear}): מרחק ${Math.round(prevPersonalBestYear - curYearTot)} שקלים משבירת שיאו (${Math.round(prevPersonalBestYear)})`);
        }
      }

      if (thisYearGamesList.length >= 4) {
        const thisYearWins = thisYearGamesList.filter(g => g.profit > 0);
        const yearBest = thisYearWins.length >= 2 ? Math.max(...thisYearWins.map(g => g.profit)) : 0;
        const lastIsYearBest = !!lastGame
          && thisYearGamesList.some(g => g.gameId === lastGame.gameId)
          && Math.round(lastGame.profit) === Math.round(yearBest);
        if (yearBest > 0 && p.bestWin > 0 && Math.round(yearBest) < Math.round(p.bestWin)) {
          lines.push(`הניצחון הגדול ביותר ב-${currentYear}: \u200E+${Math.round(yearBest)}${lastIsYearBest ? ' ← נקבע במשחק האחרון!' : ''}`);
        }
      }

      if (nb?.above && nb.above.gap > 0 && nb.above.gap <= 80 && tonightNamesSet.has(nb.above.name)) {
        lines.push(`פער בטבלת ${periodLabel}: ${nb.above.gap} מאחורי מקום ${nb.rank - 1} (${nb.above.name}) (⚔️ קרב עקיפה ריאלי: פיגור קטן של ${nb.above.gap} שקלים בלבד — ניצחון במשחק הקרוב עשוי לחולל עקיפה מיידית וטיפוס בדירוג!)`);
      }
      if (nb?.below && nb.below.gap > 0 && nb.below.gap <= 80 && tonightNamesSet.has(nb.below.name)) {
        lines.push(`יתרון בטבלת ${periodLabel}: ${nb.below.gap} על מקום ${nb.rank + 1} (${nb.below.name}) (🛡️ הגנה שברירית על מקום ${nb.rank}: יתרון של ${nb.below.gap} שקלים בלבד — סכנת עקיפה מיידית!)`);
      }
      if (p.daysSinceLastGame >= 20 && p.daysSinceLastGame < 900) {
        lines.push(`חזרה: אחרי ${p.daysSinceLastGame} ימים`);
      }
    }

    // Dramatic head-to-head matchup facts only (4+ consecutive wins or 72%+ over 6+ games),
    // and only surfaced on the card when the player's angle is 'rivalry' or it's an extreme streak.
    // This prevents flooding every player card with routine 5:4 / 2-win H2H notes.
    const playerH2H = h2hResults
      .filter(h => (h.a === p.name || h.b === p.name) && h.sharedGames >= 4)
      .map(h => {
        const isA = h.a === p.name;
        const oppName = isA ? h.b : h.a;
        const myWins = isA ? h.aWins : h.bWins;
        const oppWins = isA ? h.bWins : h.aWins;
        const myConsec = isA ? h.aConsecutiveWins : h.bConsecutiveWins;
        const oppConsec = isA ? h.bConsecutiveWins : h.aConsecutiveWins;
        return {
          oppName,
          sharedGames: h.sharedGames,
          myWins,
          oppWins,
          myConsec,
          oppConsec,
        };
      });

    if (suggestion < 0) {
      const toughMatchups = playerH2H.filter(m =>
        m.oppConsec >= 4 || (m.sharedGames >= 6 && m.oppWins - m.myWins >= 4)
      ).sort((a, b) => (b.oppConsec - a.oppConsec) || ((b.oppWins - b.myWins) - (a.oppWins - a.myWins)));

      if (toughMatchups.length > 0 && angle?.angle === 'rivalry') {
        const m = toughMatchups[0];
        const topTough = m.oppConsec >= 4
          ? `ספג ${m.oppConsec} הפסדים רצופים מול ${m.oppName}`
          : `מאזן שלילי של ${m.oppWins}:${m.myWins} לרעתו מול ${m.oppName} (${m.sharedGames} משחקים ביניהם)`;
        lines.push(`⚠️ מצ'אפ קשה חריג הערב (ספורטיבי): ${topTough}`);
      }

      if (actualStreak >= 2) {
        lines.push(`⚠️ רצף של ${actualStreak} נצחונות ניצב בסכנת שבירה ממשית הערב מול שולחן קשוח — חובה להדגיש את סכנת קטיעת הרצף והלחץ ההגנתי, ואסור בשום אופן לחגוג ניצחון או לתאר כמי שבדרך לניצחון!`);
      } else if (actualStreak <= -2) {
        lines.push(`⚠️ רצף שלילי של ${Math.abs(actualStreak)} הפסדים — המומנטום השלילי והמצ'אפים צפויים להמשיך להכביד עליו ולגבות מחיר כספי; הטקסט חייב לשקף המשך שחיקה והגנה, ואסור בשום אופן להבטיח מהפך, שינוי כיוון או "שבירת בצורת"!`);
      }
    } else if (suggestion > 0) {
      const favorableMatchups = playerH2H.filter(m =>
        m.myConsec >= 4 || (m.sharedGames >= 6 && m.myWins - m.oppWins >= 4)
      ).sort((a, b) => (b.myConsec - a.myConsec) || ((b.myWins - b.oppWins) - (a.myWins - a.oppWins)));

      if (favorableMatchups.length > 0 && angle?.angle === 'rivalry') {
        const m = favorableMatchups[0];
        const topFav = m.myConsec >= 4
          ? `מחזיק ברצף של ${m.myConsec} נצחונות ישירים על ${m.oppName}`
          : `מאזן עדיף של ${m.myWins}:${m.oppWins} לטובתו מול ${m.oppName} (${m.sharedGames} משחקים ביניהם)`;
        lines.push(`🔥 מצ'אפ חיובי חריג הערב (ספורטיבי): ${topFav}`);
      }
    }

    const isHost = isHostPlayer(p.name, location);
    if (isHost) {
      lines.push(`🏠 שחקן מארח: שים לב! חובה מוחלטת לנתח אותו כשחקן פוקר מלא על פי כל נתוניו (דירוג, רצף, יריבויות, כושר)! עובדת האירוח היא לכל היותר תבלין קל ברקע (כמו "במגרש הביתי"), ואסור בשום אופן שתחליף ניתוח פוקר מקצועי ועמוק.`);
    }
    lines.push(`🔒 כיוון החיזוי הנעול: ${suggestion >= 0 ? '\u200E+' : ''}${suggestion} (${suggestion > 0 ? 'מגמת רווח / עמדת כוח' : suggestion < 0 ? 'מגמת הפסד / מבחן קושי והגנה' : 'מאוזן'}) — אסור לנקוב במספר עצמו בטקסט!`);
    lines.push(`🎯 זווית עלילתית לפסקה: ${angle?.angleHint || ''}`);
    lines.push(`🎭 טון ומסגור: ${angle?.toneHint || ''}`);

    console.log(`🔍 ${p.name}: angle=${angle?.angle}, tone=${angle?.tone}, suggestion=${suggestion >= 0 ? '+' : ''}${suggestion}`);

    const card = lines.join('\n');
    playerCardByName.set(p.name, card);
    return card;
  }).join('\n\n');

  // Build period context for the prompt (including previous year/month recap on opening nights)
  const periodContextLines: string[] = [];
  if (periodMarkers) {
    if (periodMarkers.isFirstGameOfYear) {
      periodContextLines.push(`🗓️ משחק ראשון של שנת ${periodMarkers.year} — שנה חדשה!`);
      const prevYear = periodMarkers.year - 1;
      const prevYearStandings = players
        .map(pl => {
          const yg = pl.gameHistory.filter(g => parseGameDate(g.date).getFullYear() === prevYear);
          return { name: pl.name, games: yg.length, profit: Math.round(yg.reduce((s, g) => s + g.profit, 0)) };
        })
        .filter(x => x.games >= 3)
        .sort((a, b) => b.profit - a.profit);
      if (prevYearStandings.length > 0) {
        const podium = prevYearStandings.slice(0, 3).map((x, i) => `${i + 1}. ${x.name} (${x.profit >= 0 ? '+' : ''}${x.profit})`).join(', ');
        periodContextLines.push(`🏆 סיכום שנת ${prevYear} שנסגרה — אלוף השנה ופודיום: ${podium}`);
      }
    } else if (periodMarkers.isFirstGameOfHalf) {
      periodContextLines.push(`🗓️ משחק ראשון של ${periodMarkers.halfLabel} — מחצית חדשה מתחילה!`);
      const prevH = currentHalf === 1 ? { year: currentYear - 1, half: 2 as const } : { year: currentYear, half: 1 as const };
      const prevHStandings = players
        .map(pl => {
          const hg = getHalfGames(pl, prevH.year, prevH.half);
          return { name: pl.name, games: hg.length, profit: Math.round(hg.reduce((s, g) => s + g.profit, 0)) };
        })
        .filter(x => x.games >= 2)
        .sort((a, b) => b.profit - a.profit);
      if (prevHStandings.length > 0) {
        const top2 = prevHStandings.slice(0, 2).map(x => `${x.name} (${x.profit >= 0 ? '+' : ''}${x.profit})`).join(', ');
        periodContextLines.push(`🏅 מובילי ${formatHebrewHalf(prevH.half, prevH.year)} שנסגרה: ${top2}`);
      }
    }

    if (periodMarkers.isFirstGameOfMonth) {
      periodContextLines.push(`🗓️ משחק ראשון של חודש ${periodMarkers.monthName}`);
      if (!periodMarkers.isFirstGameOfYear) {
        const curMonthIdx = HEBREW_MONTHS.indexOf(periodMarkers.monthName);
        if (curMonthIdx >= 0) {
          const prevMonthIdx = curMonthIdx === 0 ? 11 : curMonthIdx - 1;
          const prevMonthYear = curMonthIdx === 0 ? periodMarkers.year - 1 : periodMarkers.year;
          const prevMonthName = HEBREW_MONTHS[prevMonthIdx];
          const prevMonthStandings = players
            .map(pl => {
              const mg = pl.gameHistory.filter(g => {
                const d = parseGameDate(g.date);
                return d.getFullYear() === prevMonthYear && d.getMonth() === prevMonthIdx;
              });
              return { name: pl.name, games: mg.length, profit: Math.round(mg.reduce((s, g) => s + g.profit, 0)) };
            })
            .filter(x => x.games >= 1)
            .sort((a, b) => b.profit - a.profit);
          if (prevMonthStandings.length > 0) {
            const top2 = prevMonthStandings.slice(0, 2).map(x => `${x.name} (${x.profit >= 0 ? '+' : ''}${x.profit})`).join(', ');
            periodContextLines.push(`📆 סיכום חודש ${prevMonthName} שהסתיים — המובילים: ${top2}`);
          }
        }
      }
    }
    if (periodMarkers.isLastGameOfMonth) periodContextLines.push(`🗓️ משחק אחרון של חודש ${periodMarkers.monthName}`);
    if (periodMarkers.isLastGameOfHalf) periodContextLines.push(`🗓️ משחק אחרון של ${periodMarkers.halfLabel} — סיום מחצית!`);
    if (periodMarkers.isLastGameOfYear) periodContextLines.push(`🗓️ משחק אחרון של ${periodMarkers.year} — סיום שנה!`);
  }
  const periodContextText = periodContextLines.length > 0 ? periodContextLines.join('\n') : '';
  const hasMajorPeriod = periodMarkers && (periodMarkers.isFirstGameOfHalf || periodMarkers.isLastGameOfHalf || periodMarkers.isFirstGameOfYear || periodMarkers.isLastGameOfYear);

  // Randomly pick a style for the teaser
  const teaserStyles = [
    'פרשן ספורט מלהיב שבונה את ההייפ לפני המשחק הגדול',
    'כתב עיתון ספורט שכותב פרומו מרתק למדור הפוקר',
    'מספר סיפורים שנון שמושך את הקורא עם סיפורי מתח וריגוש',
    'הודעת ווטסאפ מהסוג שכולם ממהרים לקרוא, קצרה ולעניין עם הומור',
    'פרשן פוליטי שמנתח את מאזן הכוחות בשולחן כאילו זה ערב בחירות',
    'מגיש טלוויזיה דרמטי שמציג את הדמויות כמו בתוכנית ריאליטי',
  ];
  const chosenStyle = teaserStyles[Math.floor(Math.random() * teaserStyles.length)];

  const rosterImpactText = buildTonightRosterImpactLines(players.map(p => p.name));
  const traitBlock = buildTraitBlock(players.map(p => p.name));

  const prompt = `אתה ${chosenStyle}, שכותב את הפתיחה הרשמית למפגש פוקר בין חברים ותיקים.
המטרה: ליצור טקסט חי, חד ומפתיע — שכל אחד מ-${players.length} השחקנים יקרא על עצמו נתון מעניין שלא שם לב אליו, ויבין מה מונח על הכף הפעם.
כל הסכומים בשקלים (כסף אמיתי).
${periodContextText ? `\n🎯 הקשר תקופתי:\n${periodContextText}\n` : ''}
📊 כרטיסי שחקנים (${players.length} שחקנים):
${playerDataText}
${participantHighlightsText ? `\n🏅 מצטייני השולחן (בין משתתפי המשחק בלבד):\n${participantHighlightsText}` : ''}${scaleText}
${storylinesText ? `\n📖 סיפורי השולחן:\n${storylinesText}` : ''}
${milestonesText ? `\n🎯 אבני דרך ועובדות:\n${milestonesText}` : ''}
${locationInsightsText ? `\n${locationInsightsText}` : ''}
${comboHistoryText ? `\n${comboHistoryText}` : ''}
${rosterImpactText}
${traitBlock}${surpriseText}

📤 פלט JSON בלבד:
{"preGameTeaser":"טיזר טרום-משחק","players":[{"name":"שם","highlight":"כותרת","sentence":"משפט"}]}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📣 preGameTeaser — טיזר טרום-משחק (70–120 מילים):
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
פסקה אחת קולחת ומסקרנת שפותחת את סיפור המפגש:
• שלב באופן טבעי את כל ${players.length} השחקנים (${players.map(p => p.name).join(', ')}) דרך מוקדי העניין שלהם בשולחן, בלי רשימות שמות יבשות.
• התמקד במה שבאמת מרתק את הקוראים: רצפים חריגים, שינויי כושר, שיאים שבפתח, קאמבקים, דינמיקה קבוצתית וסגנונות משחק. השתמש בהשוואות ראש-בראש או פערי טבלה רק אם יש סיפור חריג ומסעיר במיוחד.
• מארח${location ? ` (${location})` : ''} ותכונות שחקנים מהכרטיס משתלבים כתבלין טבעי לצד הניתוח המקצועי; תובנות מיקום (🏠) והיסטוריית הרכב נכנסות רק כשהן מוסיפות ערך אמיתי (הטיזר מופיע לצד כרטיס ההרכב בממשק, ואם מזכירים "גרעין ותיק" — הנתון שייך לגרעין בלבד ולא למצטרפים).
${hasMajorPeriod ? `• 📅 אירוע תקופתי (פסקה קצרה נוספת): ${periodMarkers?.isLastGameOfYear || periodMarkers?.isLastGameOfHalf ? 'סיום מחצית/שנה — מי הוביל, רגעי השיא ומה עוד פתוח.' : periodMarkers?.isFirstGameOfYear ? `משחק ראשון של ${periodMarkers.year}! פתח בהתייחסות קצרה לסיכום שנת ${periodMarkers.year - 1} (האלוף/הפודיום שנסגרו) כנקודת זינוק לעונה החדשה.` : 'פתיחת מחצית חדשה — מי מועמד להוביל ומה מונח על הכף.'}\n` : ''}${!hasMajorPeriod && periodMarkers?.isFirstGameOfMonth ? '• 📆 משחק ראשון בחודש: אפשר לפתוח בקריצה קצרה לחודש שהסתיים ומוביליו (מההקשר התקופתי למעלה).\n' : ''}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📝 לכל שחקן: highlight (3–5 מילים) + sentence (35–55 מילים, 2–3 משפטים):
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
כתוב כפרשן ספורט פנימי — חד, מגוון ונטול מטא-טקסט (בלי "וזה מסביר את התחזית" או "לפי המודל").
הישען על הזווית הייחודית שבכרטיס (🎯) ושלב 2–3 נתונים בולטים:
1. מומנטום, שיאים וכושר: רצף פעיל, שיא אישי/תקופתי או קרבה אליו, שינוי חד בממוצע ב${currentPeriodLabel}, קאמבק או אבן דרך (50/100 משחקים). הצג קרב טבלה או מצ'אפ ראש-בראש רק כשהוא מסומן בכרטיס כסיפור המרכזי של השחקן.
2. התאמה מלאה לכיוון החיזוי הנעול (🔒) גם בכותרת וגם בפסקה:
   • צפי חיובי (רווח): עמדת כוח, תנופה, שליטה בקצב וביטחון.
     דוגמה: "אחרי שקבע שיא חציוני חדש של 290 שקלים במשחק הקודם והעלה את ממוצע התקופה שלו ל-65 שקלים למשחק, גיא מגיע במומנטום מצוין לשולחן. השליטה שלו בקצב והיציבות מול יריבי הערב מעניקות לו יתרון פסיכולוגי ברור בדרך לפריצה נוספת."
   • צפי שלילי (הפסד): אתגר מול שולחן קשוח, זהירות טקטית ובלימת שחיקה — ללא הבטחת מהפך או "שבירת בצורת".
     דוגמה: "אחרי שלושה הפסדים רצופים וירידה בממוצע ב${currentPeriodLabel}, אבירם ניצב בעמדת מגננה שמחייבת זהירות טקטית מרבית. שולחן אגרסיבי הופך כל טעות לקריטית, והוא יצטרך להימנע מהרפתקאות כדי לבלום הידרדרות נוספת."
3. גיוון מלא: פתח כל שחקן מזווית, מבנה משפט ואוצר מילים שונים, בלי לחזור על אותם ביטויים בין שחקנים.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
⚖️ דיוק ועברית:
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
• עובדות מהכרטיס בלבד: שחקן חדש מוגדר כחדש; "מצטייני הערב" (🏅) הם מבין המשתתפים בלבד; כל "שיא" או ממוצע מציין במפורש את התקופה שלו (כל הזמנים / שנת ${currentYear} / ${currentPeriodLabel}). השמט את מספר החיזוי הנעול, הפסד מצטבר כל-זמני או פער כספי כל-זמני מול יריב.
• ניטרליות זמן: השתמש ב"הפעם" / "במשחק הקרוב" (התחזית נקראת ימים מראש — בלי "הלילה", "הערב", "היום" או תאריך).
• עברית תקנית: רצף נספר מ-2 משחקים ומעלה; התאמת מין מדויקת לפי הכרטיס, שמות מדויקים, מספרים בספרות (או במילים עד עשר בהתאמת מין), ו"שקל/שקלים" רק ליד סכום כסף.`;

  console.log('🤖 AI Forecast Request for:', players.map(p => p.name).join(', '));

  // Try each model until one works
  let forecastFallbackFrom: string | undefined;
  // Track the most informative failure so the "all models failed" throw
  // can tell a real key/auth problem (400/401/403 — every model hits it,
  // retrying won't help) apart from a transient rate limit (429 — a 60s
  // countdown retry is the right UX). Without this split a bad/restricted
  // key surfaces as a misleading "rate limit, try again later" countdown.
  let lastForecastError = '';
  let lastForecastStatus = 0;
  for (const config of getOrderedApiConfigs()) {
    console.log(`   Trying: ${config.version}/${config.model}...`);

    try {
      const response = await proxyGeminiGenerate(config.version, config.model, apiKey, {
        contents: [{
          parts: [{ text: prompt }]
        }],
        generationConfig: {
          maxOutputTokens: 16384,
          responseMimeType: 'application/json',
          // Gemini 4 uses thinkingLevel ('low' keeps 8-player forecast fast ~8-15s);
          // 3.x / 2.5 models use thinkingBudget.
          thinkingConfig: config.model.startsWith('gemini-4-')
            ? { thinkingLevel: 'low' }
            : { thinkingBudget: 512 },
        }
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const errorMsg = errorData?.error?.message || `Status ${response.status}`;
        const errorCode = errorData?.error?.code;
        console.log(`   ❌ ${config.model}: ${errorMsg}`);

        // 403 aiKeyRequired = server-side enforcement: this group has
        // no Gemini key + isn't the platform-owner group. Every fallback
        // model would hit the same gate, AND the existing "all models
        // failed" fallthrow at the bottom of this loop says "rate
        // limited or unavailable" — which the NewGameScreen catch
        // matches against `.includes('rate limit')` and then triggers
        // a 60s retry countdown. That's badly wrong for a no-key
        // group: there's nothing to retry. Fail fast with the
        // canonical NO_API_KEY sentinel so the catch hits the silent
        // fallback path and the user sees the friendly notice instead.
        if (response.status === 403 && (errorCode === 'aiKeyRequired' || errorMsg.includes('Gemini API key'))) {
          throw new Error('NO_API_KEY');
        }
        // Synthesized 503 from `apiProxy.ts` when /api/* isn't served
        // (typically: localhost dev). Fail fast so NewGameScreen's catch
        // routes to the silent local-forecast fallback + shows the
        // friendly "AI proxy unavailable" notice in the modal — instead
        // of cycling through models and triggering the 60s rate-limit
        // countdown via the `ALL_MODELS_FAILED` fallthrow at the bottom.
        if (response.status === 503 && errorCode === 'aiProxyUnavailable') {
          throw new Error('AI_PROXY_UNAVAILABLE');
        }
        if (response.status === 429) {
          const rlHeaders = readRateLimitHeaders(response);
          recordRateLimit(config.model, rlHeaders, errorMsg);
          if (!forecastFallbackFrom) forecastFallbackFrom = config.model;
          lastForecastError = errorMsg;
          lastForecastStatus = 429;
          continue;
        }
        if (response.status === 404 || response.status === 503 || response.status === 504) {
          if (response.status === 503 || response.status === 504) {
            modelCooldownUntil.set(config.model, Date.now() + 3 * 60_000);
          }
          if (!forecastFallbackFrom) forecastFallbackFrom = config.model;
          if (!lastForecastError || response.status !== 404) {
            lastForecastError = errorMsg;
            lastForecastStatus = response.status;
          }
          continue;
        }
        lastForecastError = errorMsg;
        lastForecastStatus = response.status;
        throw new Error(`API_ERROR: ${response.status} - ${errorMsg}`);
      }

      console.log(`   ✅ ${config.model} responded!`);
      lastUsedModel = config.model;
      const forecastRlHeaders = readRateLimitHeaders(response);

      const data = await response.json();
      const forecastTokens = data?.usageMetadata?.totalTokenCount || 0;
      const finishReason = data.candidates?.[0]?.finishReason;

      // Join every part. A thinking model can split its answer across parts,
      // and reading only the first silently drops the rest.
      const parts = data.candidates?.[0]?.content?.parts;
      const text = Array.isArray(parts)
        ? parts.map((p: { text?: string }) => (typeof p?.text === 'string' ? p.text : '')).join('')
        : undefined;

      if (!text) {
        console.error('❌ Empty response from', config.model);
        if (finishReason === 'SAFETY') {
          continue; // Try next model
        }
        continue; // Try next model
      }

      console.log('📝 AI response received, parsing...');

      // Parse JSON from response (handle markdown code blocks)
      let jsonText = text;
      if (text.includes('```json')) {
        jsonText = text.split('```json')[1].split('```')[0];
      } else if (text.includes('```')) {
        jsonText = text.split('```')[1].split('```')[0];
      }

      let aiOutput: { name: string; highlight: string; sentence: string }[];
      let preGameTeaser = '';
      try {
        const parsed = JSON.parse(jsonText.trim());
        if (Array.isArray(parsed)) {
          aiOutput = parsed;
        } else if (parsed.players && Array.isArray(parsed.players)) {
          aiOutput = parsed.players;
          preGameTeaser = parsed.preGameTeaser || parsed.groupIntro || '';
        } else {
          throw new Error('Unexpected JSON format');
        }
        console.log('✅ Parsed', aiOutput.length, 'forecasts from AI');
        if (preGameTeaser) console.log('🌟 Pre-game teaser:', preGameTeaser.substring(0, 80) + '...');

        const isReturningCombo = !!(comboHistoryText && comboHistoryText.includes('הרכב חוזר!'));
        // Ensure preGameTeaser exists and mentions 100% of the participants
        if (!preGameTeaser && players.length > 0) {
          console.log('⚠️ preGameTeaser missing from AI response, generating teaser...');
          preGameTeaser = await generateMissingTeaser(players, chosenStyle, periodContextText, apiKey, comboHistoryText, isReturningCombo);
        } else if (preGameTeaser) {
          preGameTeaser = await ensureTeaserMentionsAllPlayers(preGameTeaser, players, apiKey, isReturningCombo);
        }
        if (preGameTeaser) {
          preGameTeaser = sanitizeHebrewGrammar(preGameTeaser, isReturningCombo);
        }
      } catch (parseError) {
        // Truncated JSON and malformed JSON both land here, but they need
        // different responses from a human reading the console: one means the
        // budget was too small, the other means the model ignored the schema.
        if (finishReason === 'MAX_TOKENS') {
          console.error(`❌ ${config.model} ran out of output budget before closing the JSON (${data?.usageMetadata?.thoughtsTokenCount ?? '?'} tokens spent thinking) — trying next model`);
        } else {
          console.error('❌ JSON parse error, trying next model');
        }
        continue; // Try next model
      }

      // ===== AUTO-RETRY FOR SKIPPED PLAYERS =====
      // If the model omitted players or gave them an empty/too-short sentence,
      // those players would fall back to a canned template line (reads as the
      // "old static forecast" next to everyone else's AI text). Fetch fresh
      // text for just those players before the merge/fact-check runs. Numbers
      // are locked separately, so this never affects predictions or zero-sum.
      const needsText = (e?: { sentence?: string }) =>
        !e || !e.sentence || e.sentence.trim().length < 12;
      const missingNames = players
        .filter(p => needsText(aiOutput.find(a => a.name === p.name)))
        .map(p => p.name);
      if (missingNames.length > 0) {
        console.log(`🔁 ${missingNames.length} player(s) missing AI text, retrying:`, missingNames.join(', '));
        const supplements = await retryMissingForecastText(missingNames, playerCardByName, apiKey);
        for (const s of supplements) {
          if (needsText(s)) continue;
          const idx = aiOutput.findIndex(a => a.name === s.name);
          if (idx >= 0) aiOutput[idx] = s;
          else aiOutput.push(s);
        }
        if (supplements.length > 0) console.log(`✅ Retry filled ${supplements.filter(s => !needsText(s)).length} player(s)`);
      }

      const sanitizeTimeNeutral = (str: string): string =>
        str
          .replace(/\s*ב-?\d{1,2}\s+ב(?:ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)(?:\s+\d{4})?/g, '')
          .replace(/כבר\s+הערב/g, 'כבר במשחק הקרוב')
          .replace(/יריבי\s+הערב/g, 'יריבי השולחן')
          .replace(/שחקני\s+הערב/g, 'שחקני השולחן')
          .replace(/מצטייני\s+הערב/g, 'מצטייני השולחן')
          .replace(/(^|[\s,.;:!?()"'־-])הערב(?=$|[\s,.;:!?()"'־-])/g, '$1הפעם')
          .replace(/(^|[\s,.;:!?()"'־-])הלילה(?=$|[\s,.;:!?()"'־-])/g, '$1במשחק הקרוב')
          .replace(/\s+/g, ' ')
          .trim();

      if (preGameTeaser) {
        preGameTeaser = sanitizeTimeNeutral(preGameTeaser);
      }

      let forecasts: ForecastResult[] = players.map(p => {
        const aiEntry = aiOutput.find(a => a.name === p.name);
        const suggestion = playerSuggestions.find(s => s.name === p.name);
        return {
          name: p.name,
          expectedProfit: suggestion?.suggested || 0,
          highlight: aiEntry?.highlight || '',
          sentence: aiEntry?.sentence ? sanitizeTimeNeutral(aiEntry.sentence) : '',
          isSurprise: surpriseNames.has(p.name),
          preGameTeaser: '',
        };
      });
      if (preGameTeaser && forecasts.length > 0) {
        forecasts[0].preGameTeaser = preGameTeaser;
      }

      console.log('🔗 Merged AI text with locked predictions:', forecasts.map(f => `${f.name}: ${f.expectedProfit >= 0 ? '+' : ''}${f.expectedProfit}`).join(', '));

      // ========== FACT-CHECK AND CORRECT AI OUTPUT ==========
      console.log('🔍 Fact-checking AI output...');

      // Why each sentence was thrown away, so the retry below can tell the
      // model what to avoid instead of re-rolling the same dice.
      let discarded: { name: string; reasons: string[] }[] = [];

      const factCheckPass = (list: ForecastResult[]): ForecastResult[] => {
        let blimaSentenceCount = 0;
        let blimaHighlightCount = 0;
        return list.map(forecast => {
          const player = players.find(p => p.name === forecast.name);
          if (!player) return forecast;

          // Get actual year data
          const thisYearGames = player.gameHistory.filter(g => parseGameDate(g.date).getFullYear() === currentYear);
          const yearGames = thisYearGames.length;
          const yearProfit = thisYearGames.reduce((sum, g) => sum + g.profit, 0);

          // Calculate period ranking (must match what we tell the AI in the stat card!)
          const halfRankData = globalRankings?.currentHalf.rankings.find(r => r.name === player.name);
          const rankTonight = halfRankData?.rank || (
            [...players].sort((a, b) => {
              const aProfit = getHalfGames(a, currentYear, currentHalf).reduce((s, g) => s + g.profit, 0);
              const bProfit = getHalfGames(b, currentYear, currentHalf).reduce((s, g) => s + g.profit, 0);
              return bProfit - aProfit;
            }).findIndex(p => p.name === player.name) + 1
          );

          // USE THE ACTUAL CURRENT STREAK (spans across years!)
          const actualStreak = player.currentStreak;

          // Last game result
          const lastGame = player.gameHistory[0];
          const lastGameProfit = lastGame?.profit || 0;
          const wonLastGame = lastGameProfit > 0;
          const lostLastGame = lastGameProfit < 0;

          let correctedSentence = forecast.sentence || '';
          let correctedHighlight = forecast.highlight || '';
          let errorDetails: string[] = [];

          // ========== 1. FIX STREAK ERRORS ==========
          const streakPatterns = [
            /רצף\s*(?:של\s*)?(\d+)\s*נצחונות/g,
            /(\d+)\s*נצחונות\s*רצופים/g,
            /(\d+)\s*consecutive\s*wins/gi,
            /רצף\s*(?:של\s*)?(\d+)\s*הפסדים/g,
            /(\d+)\s*הפסדים\s*רצופים/g,
            /(\d+)\s*wins?\s*in\s*a\s*row/gi,
            /(\d+)\s*losses?\s*in\s*a\s*row/gi,
          ];

          for (const pattern of streakPatterns) {
            const matches = [...correctedSentence.matchAll(pattern)];
            for (const match of matches) {
              const claimedStreak = parseInt(match[1]);
              const isWinPattern = match[0].includes('נצחונות') || match[0].toLowerCase().includes('wins');
              const expectedStreak = isWinPattern ? Math.max(0, actualStreak) : Math.abs(Math.min(0, actualStreak));

              if (claimedStreak !== expectedStreak) {
                errorDetails.push(`streak: claimed ${claimedStreak}, actual ${expectedStreak}`);
                if (expectedStreak === 0) {
                  correctedSentence = correctedSentence.replace(match[0], '');
                } else {
                  correctedSentence = correctedSentence.replace(match[0], match[0].replace(match[1], String(expectedStreak)));
                }
              }
            }
          }

          // ========== 2. FIX RANKING ERRORS ==========
          // Check if sentence claims #1 table leader but player isn't #1 tonight.
          // Avoid matching "מקום 13" (via (?![0-9])) or "מוביל ב-34 שקלים על יריבו".
          const claimsTableFirst = /(?:מוביל|בראש)\s+את\s+ה?(?:טבלה|דירוג)|בראש\s+ה?(?:טבלה|דירוג)|מקום\s+ראשון|מקום\s+1(?![0-9])|#1(?![0-9])/.test(correctedSentence);
          if (claimsTableFirst && rankTonight !== 1) {
            errorDetails.push(`rank: claimed #1 but actually #${rankTonight}`);

            correctedSentence = correctedSentence
              .replace(/מוביל את הטבלה/g, `נמצא במקום ${rankTonight}`)
              .replace(/בראש הטבלה/g, `במקום ${rankTonight}`)
              .replace(/מקום ראשון/g, `מקום ${rankTonight}`)
              .replace(/מקום 1(?![0-9])/g, `מקום ${rankTonight}`)
              .replace(/#1(?![0-9])/g, `#${rankTonight}`);
          }

          // Fix "king/ruler of rankings" for non-#1 players
          if (rankTonight !== 1) {
            if (/מלך\s*ה(דירוג|טבלה)/.test(correctedSentence) || /שולט\s*ב(דירוג|טבלה)/.test(correctedSentence)) {
              errorDetails.push(`rank_title: "מלך/שולט" used for #${rankTonight}`);
              correctedSentence = correctedSentence
                .replace(/מלך\s*ה(דירוג|טבלה)/g, `מקום ${rankTonight} ב$1`)
                .replace(/שולט\s*ב(דירוג|טבלה)/g, `במקום ${rankTonight} ב$1`);
            }
          }

          // ========== 2b. FIX RANKING ERRORS IN HIGHLIGHT ==========
          const claimsHighlightFirst = /(?:מוביל|בראש)\s+את\s+ה?(?:טבלה|דירוג)|בראש\s+ה?(?:טבלה|דירוג)|מקום\s+ראשון|מקום\s+1(?![0-9])|#1(?![0-9])/.test(correctedHighlight);
          if (claimsHighlightFirst && rankTonight !== 1) {
            errorDetails.push(`highlight rank: claimed #1 but actually #${rankTonight}`);

            correctedHighlight = correctedHighlight
              .replace(/מוביל את הטבלה/g, `מקום ${rankTonight} בטבלה`)
              .replace(/בראש הטבלה/g, `במקום ${rankTonight}`)
              .replace(/מקום ראשון/g, `מקום ${rankTonight}`)
              .replace(/מקום 1(?![0-9])/g, `מקום ${rankTonight}`)
              .replace(/#1(?![0-9])/g, `#${rankTonight}`);
          }

          // Fix "king/ruler" in highlight for non-#1
          if (rankTonight !== 1) {
            if (/מלך\s*ה(דירוג|טבלה)/.test(correctedHighlight) || /שולט\s*ב(דירוג|טבלה)/.test(correctedHighlight)) {
              errorDetails.push(`highlight rank_title: "מלך/שולט" used for #${rankTonight}`);
              correctedHighlight = correctedHighlight
                .replace(/מלך\s*ה(דירוג|טבלה)/g, `מקום ${rankTonight} ב$1`)
                .replace(/שולט\s*ב(דירוג|טבלה)/g, `במקום ${rankTonight} ב$1`);
            }
          }

          // ========== 3. FIX LAST GAME ERRORS ==========
          // Contradictions about last game (scoped to the same clause as "במשחק האחרון/הקודם",
          // not anywhere in the 55-word paragraph) → drop AI sentence.
          const claimedLastGameLoss = /(?:הפסיד|הפסד(?:ו)?)\s+(?:קשה\s+|כואב\s+|צורב\s+)?במשחק(?:ו)?\s+ה?(?:אחרון|קודם|שעבר)|במשחק(?:ו)?\s+ה?(?:אחרון|קודם|שעבר)\s+[^.,;]{0,25}(?:הפסיד|ספג\s+הפסד)|לאחר\s+הפסד\s+(?:קשה\s+|כואב\s+)?במשחק(?:ו)?\s+ה?(?:אחרון|קודם|שעבר)/.test(correctedSentence);
          const claimedLastGameWin = /(?:ניצח|נצח|ניצחון|נצחון)\s+(?:מרשים\s+|גדול\s+)?במשחק(?:ו)?\s+ה?(?:אחרון|קודם|שעבר)|במשחק(?:ו)?\s+ה?(?:אחרון|קודם|שעבר)\s+[^.,;]{0,25}(?:ניצח|נצח|רשם\s+ניצחון)|לאחר\s+(?:ניצחון|נצחון)\s+במשחק(?:ו)?\s+ה?(?:אחרון|קודם|שעבר)/.test(correctedSentence);
          if (wonLastGame && claimedLastGameLoss) {
            errorDetails.push('last_game: claimed loss but actually won');
            correctedSentence = '';
          }
          if (lostLastGame && claimedLastGameWin) {
            errorDetails.push('last_game: claimed win but actually lost');
            correctedSentence = '';
          }

          // ========== 4. FIX GAME COUNT ERRORS ==========
          const gameCountPatterns = [
            /(\d+)\s*משחקים?\s*(?:ב)?(?:ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)/g,
            /(\d+)\s*משחקים?\s*(?:ב)?-?(?:2026|2025|השנה)/g,
            /(\d+)\s*games?\s*(?:in\s*)?(?:January|February|this year|2026)/gi,
          ];

          for (const pattern of gameCountPatterns) {
            const matches = [...correctedSentence.matchAll(pattern)];
            for (const match of matches) {
              const claimedGames = parseInt(match[1]);
              const isYearMention = match[0].includes('2026') || match[0].includes('2025') || match[0].includes('השנה');

              let actualGames = yearGames;
              if (!isYearMention) {
                const thisMonthGames = player.gameHistory.filter(g => {
                  const d = parseGameDate(g.date);
                  return d.getFullYear() === currentYear && d.getMonth() === currentMonth;
                });
                actualGames = thisMonthGames.length;
              }

              if (claimedGames !== actualGames) {
                errorDetails.push(`games: claimed ${claimedGames}, actual ${actualGames}`);

                correctedSentence = correctedSentence.replace(match[0], match[0].replace(match[1], String(actualGames)));
              }
            }
          }

          // ========== 5. FIX PROFIT DIRECTION ERRORS ==========
          // If year profit is negative but sentence claims positive year
          if (yearProfit < 0 && yearGames > 0) {
            const positiveYearClaims = [
              /שנה\s*(?:מצוינת|טובה|חיובית)/g,
              /רווח\s*(?:השנה|ב-?2026)/g,
              /\+.*₪\s*(?:השנה|ב-?2026)/g,
            ];
            for (const pattern of positiveYearClaims) {
              if (pattern.test(correctedSentence)) {
                errorDetails.push(`profit_direction: claimed positive year but year profit is ${yearProfit}`);

              }
            }
          }

          // ========== 6. CLEAN UP BROKEN TEXT + STRIP NEGATIVES ==========
          correctedSentence = correctedSentence.replace(/\s+/g, ' ').trim();
          correctedSentence = correctedSentence.replace(/,\s*,/g, ',');
          correctedSentence = correctedSentence.replace(/\.\s*\./g, '.');
          correctedSentence = correctedSentence.replace(/\s+([.,])/g, '$1');

          // Strip cumulative/total losses from sentence (game-last losses are OK)
          correctedSentence = correctedSentence
            .replace(/(?:כדי\s*)?(?:לא\s*לרדת|להימנע\s*מ[-−]?ירידה)\s*(?:מתחת\s*)?(?:[למב][-−]?\s*)?(?:(?:הפסד|מינוס)\s*(?:כולל|מצטבר|היסטורי)?\s*(?:של\s*)?)?[-−]?\s*\d+₪\s*(?:הפסד\s*)?(?:כולל|מצטבר)?/g, '')
            .replace(/סה"כ\s*(הפסד\s*(של\s*)?)?[-−]?\s*\d+₪/g, '')
            .replace(/(?:[למב][-−]?\s*)?(הפסד|מינוס)\s*(כולל|היסטורי|מצטבר)\s*(של\s*)?[-−]?\s*\d+₪/g, '')
            .replace(/מ[-−]\s*\d+₪\s*הפסד\s*(כולל|היסטורי)/g, '')
            .replace(/(?:[למב][-−]?\s*)?[-−]?\d{3,}₪\s*(הפסד\s*)?(כולל|מצטבר|היסטורי)/g, '');

          // Clean up orphaned fragments left by stripping:
          // Single-letter prepositions (ל/מ/ב/ה/ו/כ/ש), connective words (של/את/על/עם/כי/אם/או/כש)
          // and trailing conjunctions/incomplete phrases before sentence end
          correctedSentence = correctedSentence
            .replace(/\s+[למבהוכש][-−]?\s*\./g, '.')
            .replace(/\s+[למבהוכש][-−]?\s*$/g, '')
            .replace(/\s+(?:של|את|על|עם|כי|גם|אם|או|כש|אחרי|לפני|בשביל|כדי(?:\s*לא)?(?:\s*לרדת)?)\s*\./g, '.')
            .replace(/\s+(?:של|את|על|עם|כי|גם|אם|או|כש|אחרי|לפני|בשביל|כדי(?:\s*לא)?(?:\s*לרדת)?)\s*$/g, '')
            .replace(/,\s*\./g, '.').replace(/,\s*,/g, ',').replace(/\s+/g, ' ').replace(/\.\s*\./g, '.').trim();

          // ========== 6b. STRIP FORECAST NUMBER FROM SENTENCE ==========
          // The AI often leaks the prediction number into the text despite instructions
          const predictedProfit = forecast.expectedProfit;
          const absProfit = Math.abs(predictedProfit);
          if (absProfit > 0) {
            const profitStr = String(absProfit);
            const leakPatterns = [
              new RegExp(`(רווח|הפסד|יעד|מכוון)\\s*(של|ל|ל-)?\\s*[-+]?${profitStr}`, 'g'),
              new RegExp(`[-+]?₪?${profitStr}₪?\\s*(רווח|הפסד)`, 'g'),
              new RegExp(`(לרווח|להפסד|מכוון ל|שואף ל)[-+\\s]*${profitStr}`, 'g'),
              new RegExp(`עם\\s*[-+]?${profitStr}`, 'g'),
            ];
            for (const pattern of leakPatterns) {
              if (pattern.test(correctedSentence)) {
                errorDetails.push(`number_leak: prediction ${predictedProfit} found in sentence`);
                correctedSentence = correctedSentence.replace(pattern, '').trim();
              }
            }
            correctedSentence = correctedSentence.replace(/\s+/g, ' ').replace(/,\s*,/g, ',').replace(/,\s*\./g, '.').replace(/\.\s*\./g, '.').trim();
          }

          // ========== 6c. REMOVE DUPLICATE PHRASES ==========
          {
            const sentenceWords = correctedSentence.split(/\s+/);
            if (sentenceWords.length >= 8) {
              for (let phraseLen = Math.min(8, Math.floor(sentenceWords.length / 2)); phraseLen >= 4; phraseLen--) {
                let found = false;
                for (let i = 0; i <= sentenceWords.length - phraseLen * 2; i++) {
                  const phrase = sentenceWords.slice(i, i + phraseLen).join(' ');
                  for (let j = i + phraseLen; j <= sentenceWords.length - phraseLen; j++) {
                    const candidate = sentenceWords.slice(j, j + phraseLen).join(' ');
                    if (phrase === candidate) {
                      sentenceWords.splice(j, phraseLen);
                      errorDetails.push(`duplicate_phrase: removed repeated "${phrase}"`);
                      found = true;
                      break;
                    }
                  }
                  if (found) break;
                }
                if (found) {
                  correctedSentence = sentenceWords.join(' ');
                  correctedSentence = correctedSentence.replace(/\s+/g, ' ').replace(/,\s*,/g, ',').replace(/,\s*\./g, '.').trim();
                  break;
                }
              }
            }
          }

          // ========== 6d. STRIP META-COMMENTARY ABOUT PREDICTION ==========
          const metaCommentaryPatterns = [
            /(?:,\s*)?(?:ו?זה|ו?זאת|דבר ש|מה ש)?\s*(?:מסביר|מחזק|מנמק|מצדיק)\s*את\s*(?:התחזית|החיזוי|המספר|הצפי)[^.,!?]*/g,
            /(?:,\s*)?(?:ומסביר|ומחזק|ומנמק|ומצדיק)\s*(?:מדוע|למה)\s*(?:התחזית|החיזוי|המודל)[^.,!?]*/g,
            /(?:,\s*)?(?:ו?זה|ו?זאת)\s*(?:ההסבר|הנימוק|הסיבה)\s*ל(?:תחזית|חיזוי)[^.,!?]*/g,
          ];
          for (const pattern of metaCommentaryPatterns) {
            if (pattern.test(correctedSentence)) {
              errorDetails.push('meta_text: stripped meta-commentary about prediction');
              correctedSentence = correctedSentence.replace(pattern, '').trim();
            }
          }
          correctedSentence = correctedSentence
            .replace(/,\s*\./g, '.')
            .replace(/,\s*,/g, ',')
            .replace(/\s+/g, ' ')
            .replace(/\.\s*\./g, '.')
            .replace(/\s+[למבהוכש][-−]?\s*\./g, '.')
            .replace(/\s+[למבהוכש][-−]?\s*$/g, '')
            .replace(/\s+(?:של|את|על|עם|כי|גם|אם|או|כש|אחרי|לפני|בשביל|כדי)\s*\./g, '.')
            .replace(/\s+(?:של|את|על|עם|כי|גם|אם|או|כש|אחרי|לפני|בשביל|כדי)\s*$/g, '')
            .trim();

          // ========== 7. TEXT-NUMBER CONSISTENCY CHECK ==========
          // Detect optimistic / pessimistic tone vs locked prediction (Hebrew — expand beyond verbs)
          const optimisticWords = [
            'ינצח', 'יצליח', 'מסוכן', 'רכבת', 'מוביל', 'פורמה מטורפת', 'הולך לנצח', 'בדרך לפסגה', 'שולט', 'דומיננטי',
            'הצלחה', 'גלים', 'רוכב', 'בפסגה', 'שורף', 'בוער', 'כובש', 'דומיננט', 'מלכות', 'מבריק', 'זינוק', 'עלייה חדה',
            'יתרון', 'עליונות', 'הזדמנות', 'פריצה', 'לפרוץ', 'חיובי', 'ביטחון', 'ניצחון', 'מומנטום',
          ];
          const pessimisticWords = ['ספונסר', 'תורם', 'קשה', 'מאתגר', 'חלודה', 'נופל', 'סובל', 'בעיה', 'ייאוש', 'טובע'];
          // One map, rather than a word list plus a parallel replace chain that
          // could drift apart — a word could be detected and then left in the
          // text, or softened without ever being flagged. Each entry is the
          // wording to use when the locked prediction is positive vs negative.
          const superlativeSofteners: Record<string, [string, string]> = {
            'מטורף': ['ברור', 'לא פשוט'],
            'מדהים': ['סביר', 'בולט'],
            'אדיר': ['ניכר', 'בולט'],
            'דמיוני': ['גבוה', 'חריג'],
            'פנומנלי': ['סביר', 'בולט'],
            // "היסטורי" deliberately absent: in this app it means "all-time"
            // ("הממוצע ההיסטורי שלו"), not "historic". Softening it rewrote a
            // correct period label into "הממוצע הברור".
            'חסר תקדים': ['יוצא דופן', 'יוצא דופן'],
            'מושלם': ['טוב', 'טוב'],
            'אגדי': ['מעניין', 'מעניין'],
          };
          const hedgeWords = /אבל|עדיין|החיזוי|הערב|זהיר|לא פשוט|מאתגר|צריך|חייב להוכיח|אתגר/;

          // Only flag superlatives for truly tiny predictions (±20 or less)
          if (Math.abs(predictedProfit) <= 20) {
            for (const [word, [whenPositive, whenNegative]] of Object.entries(superlativeSofteners)) {
              if (!correctedSentence.includes(word)) continue;
              errorDetails.push(`intensity_mismatch: "${word}" used for tiny prediction ${predictedProfit}`);
              // split/join rather than replaceAll — lib is ES2020.
              correctedSentence = correctedSentence.split(word).join(predictedProfit > 0 ? whenPositive : whenNegative);
            }
          }

          const hasOptimistic = optimisticWords.some(w => correctedSentence.includes(w));
          const hasPessimistic = pessimisticWords.some(w => correctedSentence.includes(w));
          const hasHedge = hedgeWords.test(correctedSentence);

          // Negative prediction: block celebratory tone or claims of victory.
          const claimsVictory = /(?:הולך לנצח|ינצח|בדרך לניצחון|ניצחון נוסף|עוד ניצחון|ערב ירוק|יעקוף את|ירוויח הערב|יחגוג הערב|ימשיך לנצח|ימשיך את הרצף|להשלים ניצחון|להבטיח ניצחון|בדרך לרצף|לשמור על המומנטום|בדרך לפסגה|בדרך לעוד ניצחון|ישלים ניצחון|יבטיח ניצחון|מומנטום אדיר|רצף היסטורי)/.test(correctedSentence);
          if (predictedProfit < 0 && claimsVictory) {
            errorDetails.push(`tone_mismatch: optimistic text (claims victory) but predicted ${predictedProfit} — replacing`);
            correctedSentence = '';
          } else if (predictedProfit < 0 && (hasOptimistic && !hasPessimistic) && !hasHedge) {
            errorDetails.push(`tone_mismatch: optimistic text but predicted ${predictedProfit} — replacing`);
            correctedSentence = '';
          }

          // Negative prediction: block turnaround / drought-breaking / comeback promises
          if (predictedProfit < 0 && correctedSentence) {
            const turnaroundMatches = /(?:ולנסות\s*)?(?:לנצל\s*הזדמנויות\s*(?:ל|של\s*)?)?(?:שבירת|לשבור)\s*את?\s*ה?בצורת|בנקודת\s*קצה\s*הדורשת\s*שינוי\s*כיוון\s*מיידי|נקודת\s*מפנה|הזדמנות\s*לקאמבק|שינוי\s*כיוון\s*מיידי|יציאה\s*לדרך\s*חדשה/.test(correctedSentence);
            if (turnaroundMatches) {
              errorDetails.push(`turnaround_on_negative: turnaround phrasing with negative prediction (${predictedProfit}) — repairing`);
              correctedSentence = correctedSentence
                .replace(/(?:ולנסות\s*)?לנצל\s*הזדמנויות\s*(?:ל|של\s*)?שבירת\s*ה?בצורת/g, 'ולנסות למזער נזקים כספיים נוספים')
                .replace(/(?:לשבור|שבירת|לשבירת)\s*את?\s*ה?בצורת/g, 'למזער נזקים')
                .replace(/בנקודת\s*קצה\s*הדורשת\s*שינוי\s*כיוון\s*מיידי/g, 'תחת לחץ שחיקה מתמשך')
                .replace(/(?:שינוי|לשנות)\s*כיוון\s*מיידי/g, 'זהירות טקטית מרבית')
                .replace(/נקודת\s*מפנה/g, 'מבחן הגנתי')
                .replace(/הזדמנות\s*לקאמבק/g, 'מאבק שחיקה')
                .replace(/יציאה\s*לדרך\s*חדשה/g, 'משמעת הגנתית')
                .replace(/\s+/g, ' ').trim();
            }
          }

          // Positive prediction: block defeatist tone or claims of loss.
          const claimsDefeat = /(?:הולך להפסיד|יפסיד|עוד הפסד|ערב שחור|יקרוס|יתרסק|ספונסר הערב|יספוג הפסד|ימשיך להפסיד|בדרך להפסד|ימשיך את רצף ההפסדים)/.test(correctedSentence);
          if (predictedProfit > 0 && claimsDefeat) {
            errorDetails.push(`tone_mismatch: pessimistic text (claims defeat) but predicted \u200E+${predictedProfit} — replacing`);
            correctedSentence = '';
          } else if (predictedProfit > 0 && (hasPessimistic && !hasOptimistic) && !hasHedge) {
            errorDetails.push(`tone_mismatch: pessimistic text but predicted \u200E+${predictedProfit} — replacing`);
            correctedSentence = '';
          }

          // ========== 7b. HIGHLIGHT VS LOCKED PREDICTION ==========
          const hl = correctedHighlight;
          const successImageryInHighlight = [
            'גלים', 'הצלחה', 'רוכב', 'בפסגה', 'לפסגה', 'שורף', 'בוער', 'דומיננט', 'מלכות', 'כובש', 'מוביל',
            'מלך הערב', 'שולט', 'נושא גביע', 'בשיא הכושר', 'מומנטום', 'רוח גבית', 'לוהט', 'רצף היסטורי',
            'בדרך לרצף', 'בדרך לניצחון', 'להשלים ניצחון', 'רצף נצחונות', 'מומנטום לוהט',
            'נצחון', 'ניצחון', 'מנצח', 'מנצחת', 'לנצח', 'ערב ירוק', 'עקיפה', 'זינוק', 'חוגג', 'עלייה',
            'ממשיך לנצח', 'רצף מנצח', 'דריסה', 'דורס'
          ];
          const doomImageryInHighlight = [
            'ייאוש', 'אסון', 'טובע', 'טביעה', 'נכשל', 'כישלון', 'קריסה', 'חור שחור',
            'הפסד', 'מפסיד', 'להפסיד', 'ספונסר', 'נפילה', 'נופל', 'שחור', 'התרסקות', 'מתרסק', 'בור',
            'סכנת התדרדרות', 'ערב שחור'
          ];

          const stakeHighlight = (): string => {
            const nbH = halfNeighbourhood(player.name);
            if (predictedProfit < 0) {
              if (actualStreak >= 2) return `רצף ${actualStreak} בסכנה`;
              if (actualStreak <= -3) return `מאבק שחיקה ובלימה`;
              if (nbH?.below && nbH.below.gap > 0 && nbH.below.gap <= 150) return `מגן על מקום ${rankTonight}`;
              return `מבחן הגנתי בשולחן`;
            } else {
              if (actualStreak >= 2) return `רצף ${actualStreak} נמשך`;
              if (nbH?.above && nbH.above.gap > 0 && nbH.above.gap <= 150 && tonightNamesSet.has(nbH.above.name)) {
                return `במרחק ${nbH.above.gap} מ${nbH.above.name}`;
              }
              if (actualStreak <= -2) return `הזדמנות לשינוי מגמה`;
              return `עמדת תקיפה בשולחן`;
            }
          };

          const isBreakingLossesHighlight = /(?:שבירת|לשבור|עצירת|לעצור|סיום|קטיעת)\s+(?:רצף\s+)?ה?(?:הפסדים|בצורת|מגמה)/.test(hl);
          if (predictedProfit < 0 && (successImageryInHighlight.some(m => hl.includes(m)) || /(?:בצורת|שבירת|קאמבק|מהפך|שינוי\s*כיוון)/.test(hl))) {
            errorDetails.push(`highlight_sign: success or turnaround imagery with negative prediction (${predictedProfit})`);
            correctedHighlight = stakeHighlight();
          } else if (predictedProfit > 0 && !isBreakingLossesHighlight && doomImageryInHighlight.some(m => hl.includes(m))) {
            errorDetails.push(`highlight_sign: doom imagery with positive prediction (+${predictedProfit})`);
            correctedHighlight = stakeHighlight();
          }

          // ========== 7c. SCOPE AND INTENSITY REPAIRS ==========
          // The prompt asks for both of these and mostly gets them, but "mostly"
          // is not good enough for the two claims players actually challenge. Fix
          // them in place rather than discarding the sentence — the earlier
          // blank-and-fall-back approach cost far more than it saved.
          const allTimeBest = Math.round(player.bestWin);
          const halfGamesForScope = getHalfGames(player, currentYear, currentHalf);
          const periodBest = halfGamesForScope.length
            ? Math.round(Math.max(...halfGamesForScope.map(g => g.profit)))
            : null;

          // A bare "שיא" reads as an all-time record. Only the half-year best is
          // rewritten, and only when it differs from the all-time figure, so a
          // genuine career record and unrelated numbers (rebuy counts) are left
          // alone. This is the claim that misled a player into thinking a
          // half-season best was his career high.
          if (periodBest !== null && periodBest !== allTimeBest && periodBest > 0) {
            // The number does not have to sit directly after the word. This only
            // matched "שיא של 379" and sailed past "שיא אחרי ניצחון של 379",
            // which is the same false claim with two words wedged in. Allow any
            // short run that stays inside the sentence, matching how check.mjs
            // defines the defect.
            correctedSentence = correctedSentence.replace(
              /שיא(?!\s*(?:חציוני|חצי))([^.!?]{0,40}?)(\d[\d,]*)/g,
              (full: string, mid: string, num: string, offset: number) => {
                if (Number(num.replace(/,/g, '')) !== periodBest) return full;
                const around = correctedSentence.slice(Math.max(0, offset - 30), offset + full.length + 30);
                if (/חציון|מחצית|חציוני|חצי.?שנת/.test(around)) return full;
                errorDetails.push(`record_scope: bare "שיא…${num}" is the half-year best, not the all-time ${allTimeBest}`);
                return `שיא חציוני${mid}${num}`;
              }
            );
          }

          // A run of three is ordinary here; calling it מרשים/מדהים inflates it.
          // Drop the adjective and keep the fact.
          if (Math.abs(actualStreak) <= 3) {
            const before = correctedSentence;
            correctedSentence = correctedSentence
              .replace(/(רצף)\s+(?:מרשים|מדהים|אדיר|מטורף|פנומנלי)/g, '$1')
              .replace(/((?:נצחונות|ניצחונות|הפסדים)\s*)(?:מרשימים|מדהימים|אדירים|מטורפים|פנומנליים)/g, '$1');
            if (correctedSentence !== before) {
              errorDetails.push(`intensity: superlative on a streak of ${Math.abs(actualStreak)}`);
            }
          }

          // "השחקן היציב/התנודתי ביותר בשולחן" — a ranking of players by a trait
          // we never compute or send, so it is always a guess, and it came out
          // backwards (the player called most volatile was the second steadiest).
          // Swap the invented title for the name; superlatives about a NUMBER on
          // the card ("הרווח הגדול ביותר שלו") are untouched.
          const detitled = correctedSentence.replace(
            /ה?שחקן\s+ה[\u0590-\u05FF]+\s+ביותר(\s+ב[\u0590-\u05FF]+)?/g,
            player.name
          );
          if (detitled !== correctedSentence) {
            errorDetails.push('invented_superlative: ranked the player by a trait we never supply');
            correctedSentence = detitled;
          }

          // ========== FINAL CLEANUP ==========
          correctedSentence = sanitizeHebrewGrammar(correctedSentence);
          correctedHighlight = sanitizeHebrewGrammar(correctedHighlight);

          // Deduplicate repetitive negative buzzwords ("מבחן בלימה", "עמדת מגננה") across players
          if (/מבחן בלימה/.test(correctedSentence)) {
            if (blimaSentenceCount >= 1) {
              const blimaAlts = ['מאבק שחיקה', 'קרב הגנתי', 'משמעת טקטית', 'אתגר התאוששות', 'צורך בייצוב השורות'];
              const alt = blimaAlts[(blimaSentenceCount - 1) % blimaAlts.length];
              correctedSentence = correctedSentence
                .replace(/במבחן בלימה(?:\s+(?:קשוח|מאתגר))?/g, `ב${alt}`)
                .replace(/מבחן בלימה(?:\s+(?:קשוח|מאתגר))?/g, alt);
              errorDetails.push(`dedup: replaced duplicate "מבחן בלימה" with "${alt}"`);
            }
            blimaSentenceCount++;
          }
          if (/מבחן בלימה/.test(correctedHighlight)) {
            if (blimaHighlightCount >= 1) {
              const hAlts = ['מאבק שחיקה', 'קרב הגנתי', 'ייצוב השורות', 'משמעת הגנתית'];
              const alt = hAlts[(blimaHighlightCount - 1) % hAlts.length];
              correctedHighlight = correctedHighlight
                .replace(/במבחן בלימה/g, `ב${alt}`)
                .replace(/מבחן בלימה/g, alt);
            }
            blimaHighlightCount++;
          }

          // Remove any orphaned fragments at sentence end (prepositions, connectives)
          correctedSentence = correctedSentence
            .replace(/\s+[למבהוכש][-−]?\s*\./g, '.')
            .replace(/\s+[למבהוכש][-−]?\s*$/g, '')
            .replace(/\s+(?:של|את|על|עם|כי|גם|אם|או|כש|אחרי|לפני|בשביל|כדי)\s*\./g, '.')
            .replace(/\s+(?:של|את|על|עם|כי|גם|אם|או|כש|אחרי|לפני|בשביל|כדי)\s*$/g, '')
            .replace(/,\s*\./g, '.').replace(/,\s*,/g, ',').replace(/\s+/g, ' ').replace(/\.\s*\./g, '.')
            // Dropping a word mid-sentence (a superlative, an orphan) strands the
            // space that preceded it against the punctuation.
            .replace(/\s+([.,])/g, '$1').trim();

          // ========== 8. VALIDATE AI SENTENCE (fallback if empty/short) ==========
          if (!correctedSentence || correctedSentence.length < 10 || correctedSentence === 'X') {
            // Generate direction-appropriate fallback
            // allTimeAvg goes negative, and a hard-coded "+" in front of it shipped
            // "ממוצע ‎+-4" to players. It is an all-time figure, so it also has to
            // say so under the period rule.
            // This path ships to a real player sitting next to eight rich AI
            // sentences, so it has to carry a fact that matters tonight rather
            // than a career total. It used to open with games-played and win%,
            // which is exactly the filler the prompt now works to avoid — and it
            // landed on the group leader on 10/09.
            const nbFallback = halfNeighbourhood(player.name);
            if (predictedProfit > 0) {
              if (actualStreak >= 2) {
                correctedSentence = `מומנטום חזק של ${actualStreak} נצחונות ברצף מספק לו רוח גבית ועליונות פסיכולוגית מול השולחן. הכושר החיובי מאפשר לו להכתיב את מהלכי המשחק ולהמשיך בקו הדומיננטי.`;
              } else if (lastGameProfit > 0) {
                correctedSentence = `ניצחון של \u200E+${Math.round(lastGameProfit)} שקלים במשחק הקודם מייצר תנופה חיובית ומציב אותו בעמדת זינוק מעולה. הנתונים מראים יציבות וחדות שיכולות להכריע קופות משמעותיות הפעם.`;
              } else if (nbFallback?.above && nbFallback.above.gap > 0 && nbFallback.above.gap <= 80) {
                correctedSentence = `הפער של ${nbFallback.above.gap} שקלים מ${nbFallback.above.name} בטבלת ${currentPeriodLabel} מעניק לו מטרה ברורה ודחיפה חזקה לעקיפה בצמרת. עם נתוני פתיחה יציבים ומשמעת בשולחן, הוא מגיע בעמדת זינוק מעולה לבסס עליונות.`;
              } else {
                correctedSentence = `יציבות מתמשכת ונתוני פתיחה טובים מעניקים לו יתרון טקטי בעל פוטנציאל להכריע קופות חשובות. מדובר בהזדמנות טובה לתרגם את הניסיון לעמדת כוח בשולחן.`;
              }
            } else {
              if (actualStreak >= 2) {
                correctedSentence = `רצף של ${actualStreak} נצחונות ניצב בסכנה חמורה מול הרכב לוחמני שמחפש לעצור את המומנטום שלו. השולחן ידרוש ממנו זהירות מרבית וקריאת מצבים מדויקת כדי לשרוד את הלחץ.`;
              } else if (actualStreak <= -2) {
                correctedSentence = `רצף של ${Math.abs(actualStreak)} הפסדים מכביד על מעמדו וצפוי להמשיך להכביד עליו גם הפעם. מול שולחן קשוח, עיקר המאבק שלו יהיה בלימת הידרדרות נוספת ומזעור נזקים.`;
              } else if (lastGameProfit < 0) {
                correctedSentence = `הפסד של ${Math.abs(Math.round(lastGameProfit))} שקלים במשחק הקודם יחייב אותו למשחק זהיר במיוחד כדי למנוע הידרדרות נוספת. תנאי השולחן התחרותיים מעמידים בפניו אתגר הגנתי לא פשוט.`;
              } else if (nbFallback?.below && nbFallback.below.gap > 0 && nbFallback.below.gap <= 80) {
                correctedSentence = `יתרון שביר של ${nbFallback.below.gap} שקלים בלבד מעל ${nbFallback.below.name} בטבלת ${currentPeriodLabel} מציב אותו תחת לחץ הגנתי מול שולחן רודף. שורת מצ'אפים קשוחים תחייב אותו למשמעת טקטית גבוהה כדי למנוע הידרדרות.`;
              } else {
                correctedSentence = `תנאי שולחן תחרותיים ומאבק צמוד מול יריבים אגרסיביים דורשים ממנו ריכוז שיא וערנות מוגברת. מול לחץ מתמיד בשולחן, עליו לפעול בזהירות כדי לעבור את המפגש בשלום.`;
              }
            }
            // errorDetails was collected at a dozen sites and never read, so a
            // discarded sentence looked identical to one the model never sent.
            discarded.push({ name: player.name, reasons: errorDetails.slice() });
            console.log(`⚠️ ${player.name}: Used direction-appropriate fallback sentence — ${errorDetails.length ? errorDetails.join('; ') : 'model returned nothing usable'}`);
          } else {
            console.log(`✅ ${player.name}: AI sentence: "${correctedSentence}"${errorDetails.length ? `  [repaired: ${errorDetails.join('; ')}]` : ''}`);
          }

          return {
            ...forecast,
            sentence: correctedSentence,
            highlight: correctedHighlight
          };
        });
      };

      forecasts = factCheckPass(forecasts);

      // The existing retry above only covers players the MODEL skipped, and it
      // runs before this point. A sentence the model DID write but the
      // fact-check rejected therefore never got a second attempt — it went
      // straight to the canned template, which is how the same players kept
      // receiving template text week after week. Give those a real retry,
      // telling the model exactly why the previous attempt was rejected.
      if (discarded.length > 0) {
        const names = discarded.map(d => d.name);
        console.log(`🔁 ${names.length} sentence(s) rejected by fact-check, retrying:`, names.join(', '));
        const reasonByName = new Map(discarded.map(d => [d.name, d.reasons]));
        const supplements = await retryMissingForecastText(names, playerCardByName, apiKey, reasonByName);

        // Only the players we asked about: a model that answers with the whole
        // table must not overwrite sentences that already passed the check.
        const reattempt = supplements
          .filter(s => names.includes(s.name) && s.sentence && s.sentence.trim().length >= 12)
          .map(s => {
            const current = forecasts.find(f => f.name === s.name);
            return current ? { ...current, sentence: s.sentence, highlight: s.highlight || current.highlight } : null;
          })
          .filter((f): f is ForecastResult => f !== null);

        if (reattempt.length > 0) {
          discarded = [];
          let rescued = 0;
          for (const checked of factCheckPass(reattempt)) {
            // Rejected a second time — keep the fallback already in place.
            if (discarded.some(d => d.name === checked.name)) continue;
            const i = forecasts.findIndex(f => f.name === checked.name);
            if (i >= 0) { forecasts[i] = checked; rescued++; }
          }
          console.log(`✅ Fact-check retry rescued ${rescued}/${names.length}`);
        }
      }

      console.log('✅ Fact-checking complete');
      // ========== END FACT-CHECKING ==========

      // Validate and ensure zero-sum
      let total = forecasts.reduce((sum, f) => sum + f.expectedProfit, 0);
      if (total !== 0 && forecasts.length > 0) {
        const adjustment = Math.round(total / forecasts.length);
        forecasts.forEach((f, i) => {
          if (i === 0) {
            f.expectedProfit -= (total - adjustment * (forecasts.length - 1));
          } else {
            f.expectedProfit -= adjustment;
          }
        });
      }

      recordSuccess(config.model, 'Forecast', forecastTokens, forecastFallbackFrom, forecastRlHeaders);
      return forecasts;

    } catch (fetchError) {
      // NO_API_KEY / AI_PROXY_UNAVAILABLE are infrastructure sentinels —
      // re-throw so the caller's catch can route to the friendly notice
      // instead of getting swallowed and turned into the misleading
      // "rate limited" final throw below.
      if (fetchError instanceof Error && (
        fetchError.message === 'NO_API_KEY' ||
        fetchError.message === 'AI_PROXY_UNAVAILABLE'
      )) throw fetchError;
      console.log(`   ❌ ${config.model} fetch error:`, fetchError);
      continue; // Try next model
    }
  }

  // All models failed
  console.error('❌ All AI models failed', { lastForecastStatus, lastForecastError });
  // A clear key/auth error hits every model identically — surface the real
  // Google reason (invalid key, API disabled, referrer/IP restriction) so
  // the caller shows it instead of a pointless rate-limit countdown.
  if (lastForecastError && (lastForecastStatus === 400 || lastForecastStatus === 401 || lastForecastStatus === 403)) {
    throw new Error(`FORECAST_FAILED: ${lastForecastError}`);
  }
  if (lastForecastStatus === 429) {
    throw new Error('All AI models are rate limited. Try again in a few minutes.');
  }
  if (lastForecastStatus === 504) {
    throw new Error('AI request timed out (HTTP 504). Please try again.');
  }
  if (lastForecastError) {
    throw new Error(`AI failed (HTTP ${lastForecastStatus || '?'}): ${lastForecastError}`);
  }
  throw new Error('All AI models are unavailable. Try again in a few minutes.');
};


/**
 * First, try to list available models to diagnose the issue
 */
const listAvailableModels = async (apiKey: string): Promise<string[]> => {
  const models: string[] = [];

  for (const version of ['v1beta', 'v1']) {
    try {
      console.log(`📋 Listing models with ${version}...`);

      const response = await proxyGeminiModels(apiKey, version);
      if (response.ok) {
        const data = await response.json();
        const foundModels = data.models?.map((m: { name: string }) => `${version}: ${m.name}`) || [];
        console.log(`Found ${foundModels.length} models with ${version}:`, foundModels);
        models.push(...foundModels);
      } else {
        const err = await response.json().catch(() => ({}));
        console.log(`${version} list failed:`, err?.error?.message || response.status);
      }
    } catch (e) {
      console.log(`${version} list error:`, e);
    }
  }

  return models;
};

/**
 * Test if the API key is valid - tries multiple configs
 */
export const testGeminiApiKey = async (apiKey: string): Promise<boolean> => {
  console.log('═══════════════════════════════════════');
  console.log('🔑 GEMINI API KEY TEST');
  console.log('═══════════════════════════════════════');
  console.log('Key length:', apiKey.length);
  console.log('Key prefix:', apiKey.substring(0, 10) + '...');
  console.log('Format check:', apiKey.startsWith('AIza') ? '✅ Correct (AIza...)' : '⚠️ Unusual format!');
  console.log('');

  // First, list available models
  console.log('📋 STEP 1: Listing available models...');
  const availableModels = await listAvailableModels(apiKey);

  if (availableModels.length > 0) {
    console.log(`✅ Found ${availableModels.length} models! Key is valid.`);
    console.log('');
  } else {
    console.log('');
    console.log('❌ CANNOT LIST MODELS - Key may be invalid or restricted');
    console.log('');
    console.log('🔧 POSSIBLE CAUSES:');
    console.log('   1. API key is invalid or expired');
    console.log('   2. Key was created in Google Cloud Console (need AI Studio key)');
    console.log('   3. Generative Language API not enabled');
    console.log('   4. API key has IP/referrer restrictions');
    console.log('');
    console.log('💡 SOLUTION: Create a NEW key at Google AI Studio:');
    console.log('   https://aistudio.google.com/app/apikey');
    console.log('   → Click "Create API key"');
    console.log('   → Select "Create API key in new project"');
    console.log('');
  }

  console.log('🧪 STEP 2: Testing generateContent with each model...');

  // Try all configs
  for (const config of API_CONFIGS) {
    console.log(`\n🧪 Trying ${config.version} / ${config.model}...`);

    try {
      const response = await proxyGeminiGenerate(config.version, config.model, apiKey, {
        contents: [{ parts: [{ text: 'Say: OK' }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 5 }
      });

      if (response.ok) {
        console.log(`✅ SUCCESS! ${config.version}/${config.model} works!`);
        return true;
      }

      const errorData = await response.json().catch(() => ({}));
      const errorMsg = errorData?.error?.message || `Status ${response.status}`;

      if (response.status === 429) {
        console.log(`⚠️ ${config.version}/${config.model}: Rate limited but KEY IS VALID!`);
        return true;
      }

      console.log(`❌ ${config.version}/${config.model}: ${errorMsg}`);

    } catch (error) {
      console.log(`❌ ${config.version}/${config.model} error:`, error);
    }
  }

  console.error('\n❌ All configurations failed.');
  console.log('\n💡 TROUBLESHOOTING:');
  console.log('1. Go to: https://aistudio.google.com/app/apikey');
  console.log('2. Delete existing API key');
  console.log('3. Click "Create API key" → "Create API key in new project"');
  console.log('4. Copy the new key and try again');

  return false;
};

// ─── Live Model Availability Test ────────────────────────────────────────────

export interface ModelTestResult {
  model: string;
  displayName: string;
  status: 'available' | 'rate_limited' | 'error';
  rateLimitResetsAt?: string;
  responseTimeMs?: number;
  remaining?: number;
  limit?: number;
}

export const testModelAvailability = async (): Promise<ModelTestResult[]> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return API_CONFIGS.map(c => ({ model: c.model, displayName: getModelDisplayName(c.model), status: 'error' as const }));

  const results: ModelTestResult[] = [];

  for (const config of API_CONFIGS) {
    const start = Date.now();

    try {
      const response = await proxyGeminiGenerate(config.version, config.model, apiKey, {
        contents: [{ parts: [{ text: 'Say: OK' }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 5 },
      });

      const elapsed = Date.now() - start;
      const rlHeaders = readRateLimitHeaders(response);

      const remaining = rlHeaders?.remaining;
      const limit = rlHeaders?.limit;

      if (response.ok) {
        recordSuccess(config.model, 'test', 0, undefined, rlHeaders);
        results.push({ model: config.model, displayName: getModelDisplayName(config.model), status: 'available', responseTimeMs: elapsed, remaining, limit });
      } else if (response.status === 429) {
        const errData = await response.json().catch(() => ({}));
        const errMsg = errData?.error?.message || '';
        recordRateLimit(config.model, rlHeaders, errMsg);
        results.push({ model: config.model, displayName: getModelDisplayName(config.model), status: 'rate_limited', responseTimeMs: elapsed, remaining, limit });
      } else {
        const errBody = await response.text().catch(() => '');
        console.warn(`AI test ${config.model}: HTTP ${response.status}`, errBody.substring(0, 300));
        results.push({ model: config.model, displayName: getModelDisplayName(config.model), status: 'error', responseTimeMs: elapsed });
      }
    } catch (err) {
      console.warn(`AI test ${config.model}: exception`, err);
      results.push({ model: config.model, displayName: getModelDisplayName(config.model), status: 'error' });
    }
  }

  return results;
};

/**
 * Generate a short comment comparing forecast to actual results
 */
export const generateForecastComparison = async (
  forecasts: { playerName: string; expectedProfit: number }[],
  actualResults: { playerName: string; profit: number }[]
): Promise<string> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_API_KEY');

  const comparisons = forecasts.map(f => {
    const actual = actualResults.find(a => a.playerName === f.playerName);
    const actualProfit = actual?.profit || 0;
    const gap = Math.abs(actualProfit - f.expectedProfit);
    const directionCorrect = (f.expectedProfit >= 0 && actualProfit >= 0) || (f.expectedProfit < 0 && actualProfit < 0);

    let accuracyLevel: 'accurate' | 'close' | 'missed';
    if (gap <= 30) accuracyLevel = 'accurate';
    else if (gap <= 60) accuracyLevel = 'close';
    else accuracyLevel = 'missed';

    return { name: f.playerName, forecast: f.expectedProfit, actual: actualProfit, gap, accuracyLevel, directionCorrect };
  });

  const accurate = comparisons.filter(c => c.accuracyLevel === 'accurate').length;
  const close = comparisons.filter(c => c.accuracyLevel === 'close').length;
  const missed = comparisons.filter(c => c.accuracyLevel === 'missed').length;
  const total = comparisons.length;
  const directionHits = comparisons.filter(c => c.directionCorrect).length;

  const score = (accurate * 2 + close * 1);
  const maxScore = total * 2;
  const scorePercent = Math.round((score / maxScore) * 100);

  let rating: string;
  if (scorePercent >= 80) rating = 'מעולה';
  else if (scorePercent >= 60) rating = 'טוב';
  else if (scorePercent >= 40) rating = 'סביר';
  else rating = 'חלש';

  const sortedByGap = [...comparisons].sort((a, b) => a.gap - b.gap);
  const bestPrediction = sortedByGap[0];
  const worstPrediction = sortedByGap[sortedByGap.length - 1];

  const prompt = `אתה מסכם תחזית פוקר בעברית. כל הסכומים בשקלים (₪). כתוב משפט סיכום קצר ורלוונטי (עד 25 מילים) על הצלחת התחזית.

נתונים:
- ציון כולל: ${score}/${maxScore} (${scorePercent}%) - ${rating}
- כיוון נכון (רווח/הפסד): ${directionHits}/${total}
- מדויק (פער ≤30): ${accurate}/${total}
- קרוב (פער 31-60): ${close}/${total}  
- החטאה (פער >60): ${missed}/${total}
- תחזית מדויקת ביותר: ${bestPrediction.name} (פער ${bestPrediction.gap})
- תחזית רחוקה ביותר: ${worstPrediction.name} (פער ${worstPrediction.gap})
${buildTraitBlock(comparisons.map(c => c.name))}
כתוב משפט סיכום שכולל את אחוז הכיוון (${directionHits}/${total}) ותובנה על התחזית. לא להיות מצחיק. כתוב רק את המשפט.`;

  try {
    const result = await callWithFallback({
      prompt,
      apiKey,
      // 1024 was set before the chain moved to thinking models. Reasoning
      // alone can exceed that, leaving the one-sentence verdict cut in half.
      maxOutputTokens: 4096,
      label: 'Forecast comparison',
    });
    return result.text;
  } catch {
    return `${accurate} מדויקים, ${close} קרובים, ${missed} החטאות מתוך ${total} תחזיות`;
  }
};

// ─── AI Game Night Summary ──────────────────────────────────────────────────

export interface GameNightPlayerResult {
  name: string;
  profit: number;
  rebuys: number;
  rank: number; // 1 = biggest winner
}

export interface GameNightPeriodStanding {
  name: string;
  periodRank: number;
  totalProfit: number;
  gamesPlayed: number;
  winPct: number;
  currentStreak: number; // positive = wins, negative = losses
}

export interface GameNightSummaryPayload {
  tonight: GameNightPlayerResult[];
  totalRebuys: number;
  totalPot: number;
  periodLabel: string;
  periodStandings: GameNightPeriodStanding[];
  recordsBroken: string[];
  notableStreaks: string[];
  upsets: string[];
  milestones: string[];
  welcomeBacks: string[];
  rankingShifts: string[];
  gameNumberInPeriod: number;
  location?: string;
  locationInsights?: string;
  periodMarkers?: PeriodMarkers;
  comboHistoryText?: string;
  forecastInsightText?: string;
}

export interface AiGenerationMeta {
  model: string;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
}

export interface AiSummaryResult {
  text: string;
  meta: AiGenerationMeta;
}

/**
 * Programmatic check to ensure the game summary mentions 100% of tonight's participants.
 * If any player was omitted, repairs the summary via AI or appends their results cleanly.
 */
const ensureSummaryMentionsAllPlayers = async (
  summary: string,
  tonight: { name: string; profit: number; rebuys: number; rank: number }[],
  apiKey: string,
): Promise<string> => {
  const missing = tonight.filter(p => !isPlayerMentioned(summary, p.name));
  if (missing.length === 0) return summary;

  console.log(`⚠️ Game summary missed ${missing.length} player(s):`, missing.map(p => p.name).join(', '));

  const buyinText = (n: number) => (n === 1 ? 'קנייה אחת' : `${n} קניות`);
  const missingDetails = missing.map(p =>
    `${p.name} (מקום ${p.rank}, ${p.profit >= 0 ? '+' : ''}${p.profit} ש״ח, ${buyinText(p.rebuys)})`
  ).join(', ');

  const prompt = `סיכום ערב הפוקר הבא השמיט בטעות ${missing.length} שחקנים ששיחקו הערב: ${missingDetails}.
הרשימה המלאה של כל שחקני הערב: ${tonight.map(p => p.name).join(', ')}.

הסיכום הנוכחי:
"${summary}"

ערוך או הרחב את הסיכום כך שישלב בצורה חלקה, עובדתית וטבעית את כל השחקנים שהושמטו (${missing.map(p => p.name).join(', ')}) ואת התוצאות שלהם.
דרישות ברזל:
1. חובה מוחלטת שכל ${tonight.length} השחקנים ברשימה יופיעו בשמם המלא בטקסט הסיכום הסופי!
2. שמור על סגנון הכתיבה ועל מבנה הפסקאות של הסיכום המקורי.
3. החזר אך ורק את טקסט הסיכום המעודכן והמלא (ללא שום הקדמות, מרכאות או תגיות).`;

  try {
    const { text } = await callWithFallback({
      prompt,
      apiKey,
      maxOutputTokens: 8192,
      label: 'Summary-player-repair',
    });
    const repaired = text
      .replace(/\*\*/g, '')
      .replace(/\*/g, '')
      .replace(/^#{1,3}\s+/gm, '')
      .replace(/^["']|["']$/g, '')
      .trim();
    const stillMissing = tonight.filter(p => !isPlayerMentioned(repaired, p.name));
    if (stillMissing.length === 0) {
      console.log('✅ Game summary repaired: all players now included');
      return repaired;
    }
    console.warn(`⚠️ Game summary AI repair still missed: ${stillMissing.map(p => p.name).join(', ')}`);
    const appendLines = stillMissing.map(p =>
      `${p.name} סיים במקום ה-${p.rank} עם ${p.profit >= 0 ? '+' : ''}${p.profit} שקלים (${buyinText(p.rebuys)}).`
    ).join(' ');
    return repaired + '\n\n' + appendLines;
  } catch (err) {
    console.warn('⚠️ Summary repair call failed, appending missing players manually:', err);
    const appendLines = missing.map(p =>
      `${p.name} סיים במקום ה-${p.rank} עם ${p.profit >= 0 ? '+' : ''}${p.profit} שקלים (${buyinText(p.rebuys)}).`
    ).join(' ');
    return summary + '\n\n' + appendLines;
  }
};

/**
 * Distills pre-game forecast accuracy and highlights into a punchy context
 * for the AI game night summary chronicle.
 */
export const buildForecastSummaryInsight = (
  forecasts: { playerName: string; expectedProfit: number; isSurprise?: boolean }[] | undefined,
  tonight: { name: string; profit: number; rank: number }[]
): string | undefined => {
  if (!forecasts || forecasts.length < 4) return undefined;
  type ForecastComp = { name: string; exp: number; act: number; gap: number; dirMatch: boolean; isSurprise?: boolean };
  const comps: ForecastComp[] = [];
  for (const f of forecasts) {
    const act = tonight.find(t => t.name === f.playerName);
    if (!act) continue;
    const gap = Math.abs(act.profit - f.expectedProfit);
    const dirMatch = (f.expectedProfit >= 0 && act.profit >= 0) || (f.expectedProfit < 0 && act.profit < 0);
    comps.push({ name: f.playerName, exp: f.expectedProfit, act: act.profit, gap, dirMatch, isSurprise: f.isSurprise });
  }

  if (comps.length < 4) return undefined;

  const dirHits = comps.filter(c => c.dirMatch).length;
  const total = comps.length;
  comps.sort((a, b) => a.gap - b.gap);
  const bullseye = comps[0].gap <= 30 ? comps[0] : null;
  const biggestBust = [...comps].sort((a, b) => b.gap - a.gap)[0];

  const lines = [`דיוק כיוון כללי: ${dirHits}/${total} שחקנים.`];
  if (bullseye) {
    lines.push(`פגיעה מדויקת: ${bullseye.name} (נחזה ${bullseye.exp >= 0 ? '+' : ''}${bullseye.exp}, בפועל ${bullseye.act >= 0 ? '+' : ''}${bullseye.act}, פער ${bullseye.gap} ₪).`);
  }
  if (biggestBust && biggestBust.gap >= 120) {
    lines.push(`הפספוס הגדול של הבינה: ${biggestBust.name} (נחזה ${biggestBust.exp >= 0 ? '+' : ''}${biggestBust.exp}, בפועל ${biggestBust.act >= 0 ? '+' : ''}${biggestBust.act}, פער ${biggestBust.gap} ₪).`);
  }
  return lines.join('\n');
};

export const generateGameNightSummary = async (
  payload: GameNightSummaryPayload
): Promise<AiSummaryResult> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_API_KEY');

  const { tonight, totalRebuys, totalPot, periodLabel, periodStandings, recordsBroken, notableStreaks, upsets, milestones, welcomeBacks, rankingShifts, gameNumberInPeriod, locationInsights: summaryLocationInsights, periodMarkers: summaryPeriodMarkers, comboHistoryText, forecastInsightText } = payload;

  if (tonight.length === 0) throw new Error('No players in tonight results');

  // "1 קניות" is broken Hebrew and the model copies the data lines verbatim,
  // so the count has to arrive already agreeing with its noun.
  const buyinText = (n: number) => (n === 1 ? 'קנייה אחת' : `${n} קניות`);
  const tonightLines = tonight.map(p =>
    `${p.rank}. ${p.name}: ${p.profit >= 0 ? '+' : ''}${p.profit} (${buyinText(p.rebuys)})`
  ).join('\n');

  // A run of one is a result, not a streak, and "רצף 1 נצחונות" is broken
  // Hebrew on top of that — the model was being handed both and weaving them
  // into the summary as though someone were on a run.
  const streakText = (n: number) => {
    if (n >= 2) return `, רצף ${n} נצחונות`;
    if (n <= -2) return `, רצף ${Math.abs(n)} הפסדים`;
    if (n === 1) return ', ניצח אחרון';
    if (n === -1) return ', הפסיד אחרון';
    return '';
  };
  const standingsLines = periodStandings.map(s =>
    `מקום ${s.periodRank}: ${s.name} — ${s.totalProfit >= 0 ? '+' : ''}${s.totalProfit}, ${s.gamesPlayed} משחקים, ${Math.round(s.winPct)}% נצחונות${streakText(s.currentStreak)}`
  ).join('\n');

  const contextSections: string[] = [];

  if (recordsBroken.length > 0) {
    contextSections.push(`🏆 שיאים שנשברו הערב:\n${recordsBroken.join('\n')}`);
  }
  if (notableStreaks.length > 0) {
    contextSections.push(`רצפים בולטים:\n${notableStreaks.join('\n')}`);
  }
  if (upsets.length > 0) {
    contextSections.push(`הפתעות:\n${upsets.join('\n')}`);
  }
  if (milestones.length > 0) {
    contextSections.push(`אבני דרך:\n${milestones.join('\n')}`);
  }
  if (welcomeBacks.length > 0) {
    contextSections.push(`חזרו לשולחן:\n${welcomeBacks.join('\n')}`);
  }
  if (rankingShifts.length > 0) {
    contextSections.push(`שינויים בטבלה:\n${rankingShifts.join('\n')}`);
  } else {
    // Omitting the section entirely reads as a gap, and the model fills gaps:
    // with no shift data it still wrote "ועלה למקום ה-6" and "המשיך לטפס
    // למקום 4". Stating the absence turns silence into a fact it can use.
    contextSections.push('שינויים בטבלה:\nאף שחקן לא שינה מקום בטבלה הערב — אל תכתוב על עליות, ירידות או עקיפות.');
  }
  if (comboHistoryText) {
    contextSections.push(comboHistoryText);
  }
  if (summaryLocationInsights) {
    contextSections.push(summaryLocationInsights);
  }
  if (forecastInsightText) {
    contextSections.push(`🎯 מבחן התחזית מול המציאות:\n${forecastInsightText}`);
  }

  const contextBlock = contextSections.length > 0
    ? `\n\nאירועים מיוחדים הערב:\n${contextSections.join('\n\n')}`
    : '';

  // Pick a random writing style so consecutive summaries feel fresh
  const styles = [
    { name: 'פרשן ספורט', desc: 'כתוב כמו פרשן ספורט ישראלי — דרמטי, עם שידור חי, ומתח. "הכדור ברשת!"' },
    { name: 'כתב עיתון', desc: 'כתוב כמו כתבה בעיתון הבוקר — עובדתי אבל עם עקיצות בין השורות. בלי כותרת נפרדת, זו הודעה בוואטסאפ.' },
    { name: 'מספר סיפורים', desc: 'כתוב כמו סיפור קצר — מתח, עלילה, דמויות. כל שחקן הוא דמות בסיפור הערב.' },
    { name: 'סטנדאפיסט', desc: 'כתוב כמו מונולוג סטנדאפ — ביטים, עקיצות, תצפיות מצחיקות על מה שקרה. הומור קודם.' },
    { name: 'מכתב לחבר', desc: 'כתוב כמו הודעת וואטסאפ מחבר שהיה שם — אישי, ישיר, עם "אחי לא תאמין מה קרה".' },
    { name: 'פרשן פוליטי', desc: 'כתוב כמו פרשנות פוליטית — "קואליציות", "הפיכות", "צעד אסטרטגי", "מהפך" — אבל על פוקר.' },
  ];
  const style = styles[Math.floor(Math.random() * styles.length)];

  // Build period-ending summary section if applicable
  const periodEndingLines: string[] = [];
  if (summaryPeriodMarkers) {
    if (summaryPeriodMarkers.isLastGameOfMonth) {
      periodEndingLines.push(`📅 זהו המשחק האחרון של חודש ${summaryPeriodMarkers.monthName}. הוסף פסקה קצרה שמסכמת את החודש — מי הוביל, תוצאות בולטות, מגמות.`);
    }
    if (summaryPeriodMarkers.isLastGameOfHalf) {
      periodEndingLines.push(`📅 זהו המשחק האחרון של ${summaryPeriodMarkers.halfLabel}! הוסף פסקה ייעודית שמסכמת את המחצית — מי שלט, אילו קרבות היו, מה השתנה, ותחזית למחצית הבאה.`);
    }
    if (summaryPeriodMarkers.isLastGameOfYear) {
      periodEndingLines.push(`📅 זהו המשחק האחרון של שנת ${summaryPeriodMarkers.year}! הוסף פסקה ייעודית שמסכמת את השנה כולה — אלוף השנה, רגעים היסטוריים, שיאים, ותחזית לשנה הבאה.`);
    }
  }
  const periodEndingBlock = periodEndingLines.length > 0
    ? `\n\n🗓️ אירוע תקופתי (חובה — הוסף פסקאות ייעודיות!):\n${periodEndingLines.join('\n')}`
    : '';

  const wordTarget = tonight.length >= 7 ? '170–220' : '140–190';
  const prompt = `כתוב סיכום ערב פוקר שבועי בין חברים לשיתוף בקבוצת הוואטסאפ.
כל הסכומים בשקלים — כסף אמיתי (ציין "שקל/שקלים" ליד סכומים).

🎨 סגנון הערב: ${style.name}
${style.desc}

📊 נתוני הערב (משחק #${gameNumberInPeriod} ב${periodLabel}):
קופה: ${totalPot} (${totalRebuys} קניות סה״כ)

תוצאות:
${tonightLines}

טבלת ${periodLabel} (מעודכנת כולל הערב):
${standingsLines}${contextBlock}${periodEndingBlock}${buildTraitBlock(tonight.map(p => p.name))}

✍️ מבנה, זרימה ותוכן:
• פתיחה חדה: התחל מתצפית ספציפית על מה שקרה הערב (דפוס מפתיע, תוצאה שהפכה צפי, שינוי בטבלה) — לא בהכרזה כללית.
• תעדוף עלילתי: (1) שינויים בטבלה, שיאים שנשברו והושוו (אך ורק מה שמופיע תחת "🏆 שיאים שנשברו הערב"), (2) אבני דרך עגולות בקריירה (100/150/200...), (3) רצפים בולטים, קאמבקים והפתעות, (4) תוצאות הערב.
• נוכחות מלאה: שלב את כל ${tonight.length} השחקנים בשמם המלא (${tonight.map(p => p.name).join(', ')}) בצורה טבעית וזורמת בתוך הסיפור (לא כרשימת מכולת יבשה). שחקן מארח${payload.location ? ` (אצל ${payload.location})` : ''} מנותח כשחקן פוקר מלא לפי תוצאתו.
• אם מופיע "🎯 מבחן התחזית מול המציאות" — שלב משפט שנון אחד על פגיעה או פספוס של התחזית.
• אורך ומבנה: 3 פסקאות (שורה ריקה ביניהן), ${wordTarget} מילים סה״כ${periodEndingLines.length > 0 ? ' (בנוסף לפסקאות התקופתיות)' : ''}, עם משפט סיום חד שנשען על אירוע מהערב.

⚖️ דיוק ועברית:
• עובדות מהנתונים למעלה בלבד: עקיפות נטענות רק לפי "שינויים בטבלה"; פריטים תחת "רצפים בולטים" הם רצפים פעילים (לא שיאים, אלא אם צוין אחרת); לכל שיא ציין היקף ותקופה מדויקים (אישי מול קבוצתי; חציוני / עונתי / כל הזמנים).
• תכונות שחקנים (אם סופקו): לכל היותר אזכור קצר אחד שבאמת מוסיף; שמור סופרלטיבים לנתונים חריגים באמת.
• מספרים בספרות ("180 שקלים", "78%", "מקום 7"), בלי לחזור על אותו כינוי פעמיים.`;

  const result = await callWithFallback({
    prompt,
    apiKey,
    // The summary runs 60-120 words plus optional period paragraphs (~1k
    // tokens), but thinking is charged to the same budget and can eat several
    // thousand on its own — which is what cut summaries off mid-sentence.
    maxOutputTokens: 8192,
    label: 'AI summary',
  });

  const cleaned = result.text
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/^#{1,3}\s+/gm, '')
    .trim();

  const finalSummaryText = await ensureSummaryMentionsAllPlayers(cleaned, tonight, apiKey);

  if (finalSummaryText.length > 50) {
    return {
      text: finalSummaryText,
      meta: {
        model: result.model,
        promptTokens: result.usage?.promptTokens || 0,
        outputTokens: result.usage?.outputTokens || 0,
        thinkingTokens: result.usage?.thinkingTokens || 0,
        totalTokens: result.usage?.totalTokens || 0,
      },
    };
  }

  throw new Error('All AI models failed to generate game summary');
};

// ─── AI Game-Night Comic ──────────────────────────────────────────────────
// Three-stage pipeline:
//   Stage 1 (text):   generateComicScript()        — JSON script
//   Stage 2 (image):  generateComicArt()           — PNG, art only
//   Stage 3 (text):   detectComicBoundingBoxes()   — face bboxes per panel
//
// Hebrew dialogue is rendered as DOM text on top of the art client-side.
// The model never draws letters, which guarantees crisp Hebrew typography.

// Image generation provider. Google's Gemini image models (Nano Banana
// family) are paid-tier only — the free API tier returns `limit: 0` for
// every image-generation request. We fall back to Pollinations.ai which
// offers anonymous access to FLUX (Black Forest Labs, 12B params) for
// free, with no API key. Trade-off: 60-90s latency vs Nano Banana's
// 5-15s, and slightly less character consistency. Quality is good
// enough for our manually-triggered comic feature.
//
// Kept as a constant so we have a single place to swap providers if
// Pollinations ever becomes unreliable (e.g. switch to Cloudflare
// Workers AI Flux with a user-supplied token).
const IMAGE_PROVIDER = 'pollinations' as const;
const IMAGE_MODEL = 'flux' as const;

// Structured logger for the comic pipeline — every line is prefixed [comic]
// so you can grep the browser console / Vercel logs for exactly the comic
// generation timeline. Includes elapsed-ms since stage start.
const comicLog = (event: string, fields?: Record<string, unknown>) => {
  const payload = fields ? { event, ...fields } : { event };
  // eslint-disable-next-line no-console
  console.log(`[comic] ${event}`, payload);
};
const comicWarn = (event: string, fields?: Record<string, unknown>) => {
  const payload = fields ? { event, ...fields } : { event };
  // eslint-disable-next-line no-console
  console.warn(`[comic] ${event}`, payload);
};
const comicError = (event: string, fields?: Record<string, unknown>) => {
  const payload = fields ? { event, ...fields } : { event };
  // eslint-disable-next-line no-console
  console.error(`[comic] ${event}`, payload);
};

interface ComicScriptInputPayload {
  date: string;
  weekday: string;
  tonight: { name: string; profit: number; rebuys: number; rank: number }[];
  totalPot: number;
  totalRebuys: number;
  recordsBroken: string[];
  notableStreaks: string[];
  upsets: string[];
  rankingShifts: string[];
  comboHistoryText?: string;
  styleVibe: string; // from ComicStyle.scriptVibe
}

/**
 * Stage 1 — generate a JSON script for a 4-panel comic.
 * Reuses the same factual data as generateGameNightSummary but distills
 * it into a 4-beat narrative with Hebrew dialogue.
 */
export const generateComicScript = async (
  payload: ComicScriptInputPayload,
  styleKey: ComicStyleKey,
): Promise<{ script: ComicScript; model: string }> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_API_KEY');
  if (payload.tonight.length === 0) throw new Error('No players for comic script');

  const tonightLines = payload.tonight.map(p =>
    `${p.rank}. ${p.name}: ${p.profit >= 0 ? '+' : ''}${p.profit} שקלים, ${p.rebuys} קניות`,
  ).join('\n');

  const dramaSections: string[] = [];
  if (payload.recordsBroken.length) dramaSections.push(`שיאים: ${payload.recordsBroken.join(' | ')}`);
  if (payload.notableStreaks.length) dramaSections.push(`רצפים: ${payload.notableStreaks.join(' | ')}`);
  if (payload.upsets.length) dramaSections.push(`הפתעות: ${payload.upsets.join(' | ')}`);
  if (payload.rankingShifts.length) dramaSections.push(`שינויי דירוג: ${payload.rankingShifts.join(' | ')}`);
  if (payload.comboHistoryText) dramaSections.push(payload.comboHistoryText);

  const drama = dramaSections.length ? `\n\nאירועים מיוחדים:\n${dramaSections.join('\n')}` : '';

  const winner = payload.tonight[0];
  const loser = payload.tonight[payload.tonight.length - 1];

  const prompt = `אתה תסריטאי קומיקס. צור תסריט לעמוד קומיקס בן 4 פאנלים על ערב פוקר אמיתי בין חברים.

🎭 רוח הסיפור (חובה לתפוס את המצב הזה): ${payload.styleVibe}

📊 נתונים אמיתיים מהערב:
תאריך: ${payload.weekday} ${payload.date}
קופה: ${payload.totalPot} שקלים (${payload.totalRebuys} קניות סה״כ)
תוצאות:
${tonightLines}${drama}

הפאנלים מספרים את הקשת הדרמטית של הערב:
פאנל 1 — פתיחה / מתח: בית, שולחן, הסטים, הצגת הדמויות הבולטות
פאנל 2 — הקרב המרכזי / רגע מפנה
פאנל 3 — שיא דרמטי (ניצחון, קאמבק, הפסד גדול, הפתעה)
פאנל 4 — סגירה / פאנץ׳ עם ${winner.name} כמנצח (+${winner.profit}) ו-${loser.name} כמפסיד הגדול (${loser.profit})

📐 פלט JSON תקני בלבד (ללא markdown, ללא הסברים), במבנה הזה בדיוק:

{
  "title": "כותרת קצרה בעברית, עד 5 מילים",
  "panels": [
    {
      "id": 1,
      "scene": "ENGLISH, ONE sentence, CHARACTER-FIRST. Start with the character name and a vivid ACTION (e.g. 'Yossi slams his cards down with a triumphant grin' or 'Dani clutches his head as his last chip slides across the table'). Describe pose, facial expression, and ONE prop or gesture. Do NOT describe lighting, atmosphere, depth of field, camera angle, or cinematic mood. Do NOT describe wide rooms or establishing shots — characters fill the frame.",
      "characters": ["name:expression", "name:expression"],
      "bubbles": [
        { "speaker": "exact player name OR 'narrator'", "text": "דיאלוג קצר בעברית — מקסימום 5 מילים", "type": "speech | thought | shout | caption" }
      ]
    }
  ]
}

⚠️ חובה:
- כל פאנל: 1-2 בועות בלבד (לא 3, לא 4). דיאלוג קצר וקולע — מקסימום 5 מילים, רצוי 3-4
- כל ${payload.tonight.length} השחקנים חייבים להופיע באחד הפאנלים לפחות
- "speaker" חייב להיות בדיוק אחד מהשמות: ${payload.tonight.map(p => `"${p.name}"`).join(', ')} או "narrator"
- "type": "caption" רק כש-speaker = "narrator"
- "scene" באנגלית, משפט אחד בלבד, מתחיל בשם דמות ופועל פעולה (לא בתיאור חדר)
- אסור להזכיר ב-scene מילים כמו: lighting, atmosphere, mood, cinematic, depth of field, ambient, soft focus, camera angle, wide shot, establishing
- דיאלוג בעברית טבעית, לא תרגומית. עברית של שולחן פוקר בין חברים. מותר סלנג קל
- אל תמציא סכומים, שיאים או דירוגים שלא מופיעים למעלה. שיא מותר להזכיר רק אם מופיע במפורש בשיאים; רצף פעיל אינו שיא אלא אם נכתב במפורש כשיא
- characters: רשימה של "name:expression" בלבד (למשל "yossi:focused", "dani:sweating") — ייעזר באמני הציור לעקביות בין פאנלים

החזר JSON תקני בלבד, בלי טקסט נוסף.`;

  const stageStart = Date.now();
  comicLog('script:start', { style: styleKey, players: payload.tonight.length, promptChars: prompt.length });

  const result = await callWithFallback({
    prompt,
    apiKey,
    maxOutputTokens: 4096,
    responseMimeType: 'application/json',
    label: 'Comic script',
  });

  let parsed: { title: string; panels: ComicPanel[] };
  try {
    parsed = JSON.parse(result.text);
  } catch (err) {
    comicError('script:parse_failed', { model: result.model, error: (err as Error).message, sample: result.text.slice(0, 200) });
    throw new Error(`Comic script JSON parse failed: ${(err as Error).message}`);
  }

  if (!Array.isArray(parsed.panels) || parsed.panels.length !== 4) {
    comicError('script:invalid_shape', { model: result.model, panelCount: parsed.panels?.length });
    throw new Error(`Comic script must have exactly 4 panels (got ${parsed.panels?.length})`);
  }

  // Light sanity-pass: enforce id 1-4, drop empty bubbles, clamp dialogue length.
  const panels: ComicPanel[] = parsed.panels.map((p, i) => ({
    id: ((p.id || i + 1) as 1 | 2 | 3 | 4),
    scene: String(p.scene || '').slice(0, 600),
    characters: Array.isArray(p.characters) ? p.characters.map(String).slice(0, 6) : [],
    bubbles: Array.isArray(p.bubbles)
      ? p.bubbles
        .filter(b => b && typeof b.text === 'string' && b.text.trim().length > 0)
        .slice(0, 2)
        .map(b => ({
          speaker: String(b.speaker || 'narrator').trim(),
          text: String(b.text).trim().slice(0, 60),
          type: (['speech', 'thought', 'shout', 'caption'].includes(b.type as string)
            ? b.type
            : 'speech') as ComicPanel['bubbles'][number]['type'],
        }))
      : [],
  }));

  const script: ComicScript = {
    style: styleKey,
    title: String(parsed.title || '').slice(0, 60),
    panels,
    layout: '2x2',
    modelText: getModelDisplayName(result.model),
  };

  comicLog('script:success', {
    model: result.model,
    title: script.title,
    panelCount: panels.length,
    bubbleCount: panels.reduce((acc, p) => acc + p.bubbles.length, 0),
    totalStageMs: Date.now() - stageStart,
  });

  return { script, model: result.model };
};

/**
 * Stage 2 — generate the comic art image at maximum quality.
 *
 * Strategy: hybrid parallel-then-sequential.
 *   Phase 1 (optimistic): fire all 4 panels in parallel with small
 *     250ms staggers. If Pollinations' anonymous tier happens to allow
 *     concurrent requests at this moment, all 4 succeed in ~90s and
 *     we're done.
 *   Phase 2 (fallback): for any panel that returned 429 (Pollinations'
 *     anonymous tier currently caps at 1 concurrent generation), retry
 *     each one SEQUENTIALLY with exponential backoff (3s, 6s, 12s).
 *
 * Worst case is 4 sequential ~90s generations = ~5-6 minutes. Best case
 * is ~90s. Real-world average sits in between depending on Pollinations'
 * server load. Each panel is 1024x1024 — FLUX's native training
 * resolution where it produces its best work — composited into a
 * 2068x2068 final 2x2 grid via canvas with thin dark gutters.
 *
 * Why this beats the previous single-shot 4-in-1 approach:
 *   - Each panel gets FLUX's full attention (no quadrant-splitting)
 *   - "No text" instruction reinforced 4 separate times → near-zero
 *     letter leakage instead of frequent
 *   - Layout/borders are drawn by canvas, not begged from the model
 *   - Final resolution is 2x sharper (2068 vs 1024)
 *
 * Trade-off: character consistency is best-effort. Same character
 * roster fed to each panel prompt, same base seed, but FLUX without
 * reference images can't perfectly preserve faces. Acceptable for our
 * manually-triggered stylistic feature.
 *
 * Per-panel progress: optional callback invoked each time a panel
 * completes so the UI can show "panel 3 of 4" instead of a stuck
 * spinner during long sequential retries.
 */
export const generateComicArt = async (
  script: ComicScript,
  onPanelProgress?: (completed: number, total: number) => void,
): Promise<{ base64: string; mimeType: string; width: number; height: number; model: string }> => {
  if (!navigator.onLine) {
    throw new Error('אין חיבור לאינטרנט — לא ניתן להפעיל AI');
  }

  const style = getComicStyle(script.style);
  const cleanedStyleFragment = stripComicLayoutKeywords(style.promptFragment);
  const cleanedNegative = stripComicLayoutKeywords(style.negativePrompt);
  const characterRoster = collectCharacterRoster(script);

  const buildPanelPrompt = (panel: ComicPanel): string => {
    const charLine = panel.characters.length > 0
      ? ` Characters in this panel: ${panel.characters.join(', ')}.`
      : '';
    // Order matters: diffusion models give later tokens slightly more
    // weight, so we end with the strongest constraints (style + no-text).
    // We LEAD with the "illustration not photo" directive because Sana/
    // FLUX default to photorealistic output unless told otherwise; we
    // also center the prompt on the CHARACTERS doing an ACTION (not on
    // the environment) so the model fills the frame with people instead
    // of empty rooms.
    return [
      `A single hand-drawn cartoon comic-book illustration panel — NOT a photograph, NOT photorealistic, NOT cinematic photography.`,
      `${cleanedStyleFragment}.`,
      `Subject (fills the frame): ${panel.scene}${charLine}`,
      characterRoster,
      `Composition: characters drawn LARGE and CENTERED in the panel, expressive faces clearly visible, full bodies or torso-up framing. The panel is FULL of character action — no empty rooms, no wide establishing shots.`,
      // Hammer the no-text constraint — without it both Sana and FLUX
      // freely render gibberish letters that become real text leakage.
      `Absolutely NO text anywhere in the image: no letters, no words, no numbers, no Hebrew, no English, no signs, no captions, no speech bubbles, no panel numbers, no watermarks, no logos, no writing of any kind. Pure illustration only — speech bubbles are added separately as an overlay.`,
      `Negative: ${cleanedNegative}, photograph, photo, photorealistic, realistic, cinematic, depth of field, bokeh, ambient occlusion, empty room, wide establishing shot.`,
    ].filter(Boolean).join(' ');
  };

  // Same base seed for all 4 panels, plus per-panel offset. Same base helps
  // FLUX produce visually similar character designs across panels (loose
  // continuity); per-panel offset ensures each panel is a distinct image
  // rather than 4 copies. Random component keeps every regeneration fresh.
  const baseSeed = (Date.now() % 1_000_000) + Math.floor(Math.random() * 1000);
  const TOTAL = script.panels.length;

  const stageStart = Date.now();
  comicLog('art:start', {
    provider: IMAGE_PROVIDER,
    model: IMAGE_MODEL,
    style: script.style,
    strategy: 'hybrid-parallel-then-sequential',
    panelCount: TOTAL,
    panelPx: PANEL_PX,
    baseSeed,
  });

  type PanelResult = { panelId: 1 | 2 | 3 | 4; blob: Blob; mimeType: string; model: string };

  // Generate one panel once. Throws on any error (the caller decides what
  // to do with rate-limit vs hard errors).
  const generatePanelOnce = async (panel: ComicPanel, seedOffset: number): Promise<PanelResult> => {
    const prompt = buildPanelPrompt(panel);
    const seed = baseSeed + panel.id * 7919 + seedOffset; // 7919 = prime
    const taskStart = Date.now();
    comicLog('art:panel_attempt', { panelId: panel.id, seed, promptChars: prompt.length });
    const { blob, mimeType, model } = await pollinationsImage(prompt, {
      width: PANEL_PX,
      height: PANEL_PX,
      seed,
      model: IMAGE_MODEL,
      nologo: true,
    });
    comicLog('art:panel_success', {
      panelId: panel.id,
      seed,
      sizeKB: Math.round(blob.size / 1024),
      ms: Date.now() - taskStart,
    });
    return { panelId: panel.id as 1 | 2 | 3 | 4, blob, mimeType, model };
  };

  const results: Array<PanelResult | null> = new Array(TOTAL).fill(null);
  let completed = 0;
  const reportProgress = () => {
    onPanelProgress?.(completed, TOTAL);
    comicLog('art:progress', { completed, total: TOTAL, elapsedMs: Date.now() - stageStart });
  };

  // ── Phase 1: optimistic parallel ──
  const STAGGER_MS = 250;
  const phase1 = await Promise.allSettled(
    script.panels.map(async (panel, idx) => {
      if (idx > 0) await sleep(idx * STAGGER_MS);
      try {
        const r = await generatePanelOnce(panel, 0);
        results[idx] = r;
        completed += 1;
        reportProgress();
        return r;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        comicWarn('art:panel_phase1_failed', { panelId: panel.id, message: errMsg });
        throw err;
      }
    }),
  );

  const failedIndices = phase1
    .map((r, i) => (r.status === 'rejected' ? i : -1))
    .filter(i => i >= 0);

  comicLog('art:phase1_complete', {
    succeeded: TOTAL - failedIndices.length,
    failed: failedIndices.length,
    elapsedMs: Date.now() - stageStart,
  });

  // ── Phase 2: sequential retry for any failures ──
  // Pollinations anonymous tier rate-limits to ~1 concurrent generation,
  // so concurrent calls beyond the first commonly return 429 instantly.
  // We retry those one at a time with exponential backoff. Non-rate-limit
  // errors (network, 5xx, etc.) are treated as final immediately.
  const RETRY_DELAYS_MS = [3000, 6000, 12000];
  const isRateLimitError = (err: unknown): boolean => {
    const msg = err instanceof Error ? err.message : String(err);
    return /\b429\b|too many requests|rate limit/i.test(msg);
  };

  for (const idx of failedIndices) {
    const panel = script.panels[idx];
    let lastErr: unknown;
    let succeeded = false;

    for (let attempt = 0; attempt < RETRY_DELAYS_MS.length + 1; attempt++) {
      if (attempt > 0) {
        const delay = RETRY_DELAYS_MS[attempt - 1] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
        comicLog('art:panel_retry_wait', { panelId: panel.id, attempt, delayMs: delay });
        await sleep(delay);
      }
      try {
        // Use a different seed offset on retry so we don't hit any
        // accidental cache collision with a previous failed attempt.
        const r = await generatePanelOnce(panel, attempt * 1000);
        results[idx] = r;
        completed += 1;
        reportProgress();
        succeeded = true;
        break;
      } catch (err) {
        lastErr = err;
        const rateLimited = isRateLimitError(err);
        comicWarn('art:panel_retry_failed', {
          panelId: panel.id,
          attempt: attempt + 1,
          rateLimited,
          message: err instanceof Error ? err.message : String(err),
        });
        // Hard errors (not 429) — don't waste retries.
        if (!rateLimited) break;
      }
    }

    if (!succeeded) {
      comicError('art:panel_exhausted', {
        panelId: panel.id,
        message: lastErr instanceof Error ? lastErr.message : String(lastErr),
        totalStageMs: Date.now() - stageStart,
      });
      throw new Error(`Panel ${panel.id} failed after retries: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
    }
  }

  const finalResults = results as PanelResult[];
  if (finalResults.some(r => !r)) {
    throw new Error('Comic image generation: missing panel(s) after retry phase');
  }

  // ── Composite via canvas ──
  let composite: { blob: Blob; mimeType: string; width: number; height: number };
  try {
    composite = await composePanelsToGrid(finalResults);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    comicError('art:compose_failed', {
      message: errMsg,
      totalStageMs: Date.now() - stageStart,
    });
    throw new Error(`Comic compositing failed: ${errMsg}`);
  }

  const base64 = await blobToBase64(composite.blob);

  const totalMs = Date.now() - stageStart;
  comicLog('art:success', {
    provider: IMAGE_PROVIDER,
    model: IMAGE_MODEL,
    strategy: 'hybrid-parallel-then-sequential',
    panelCount: finalResults.length,
    parallelSucceededCount: TOTAL - failedIndices.length,
    sequentialRetryCount: failedIndices.length,
    finalSizeKB: Math.round(composite.blob.size / 1024),
    width: composite.width,
    height: composite.height,
    totalStageMs: totalMs,
  });

  return {
    base64,
    mimeType: composite.mimeType,
    width: composite.width,
    height: composite.height,
    model: finalResults[0]?.model || `pollinations/${IMAGE_MODEL}`,
  };
};

// ─── Per-panel constants and helpers ──────────────────────────────────────

/** Edge length of each individual panel image in pixels. 1024 is FLUX's
 * native training resolution — going higher often degrades quality,
 * going lower throws away detail the model already produces. */
const PANEL_PX = 1024;
/** Thin gutter between panels in the composite. */
const GUTTER_PX = 10;
/** Outer border thickness around the whole composite. */
const BORDER_PX = 8;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Strip layout/grid keywords from a style prompt. The original style
 * fragments were written for the single-shot 4-in-1 approach and contain
 * phrases like "thick black panel borders 2x2 grid layout with 12px
 * gutter". When we generate one panel at a time, those phrases confuse
 * FLUX into drawing nested grids inside each panel. Removing the
 * comma-separated descriptors that mention panel/grid/gutter cleans this
 * up without rewriting the style definitions.
 */
const stripComicLayoutKeywords = (prompt: string): string => {
  return prompt
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length > 0)
    .filter(s => !/(\b|^)(panel|grid|gutter|layout|2x2)(\b|s\b)/i.test(s))
    .join(', ');
};

/**
 * Composite 4 individual panel images into a single 2x2 grid on a canvas
 * with thin dark gutters and an outer border. Returns a JPEG blob and the
 * final pixel dimensions.
 *
 * Panel positions are deterministic by panelId:
 *   1 → top-left, 2 → top-right, 3 → bottom-left, 4 → bottom-right
 *
 * If a panel is missing (shouldn't happen since Promise.all throws on
 * failure, but defensive), that quadrant is filled with the gutter color
 * so the layout still reads as a 2x2 grid.
 */
const composePanelsToGrid = async (
  panels: Array<{ panelId: 1 | 2 | 3 | 4; blob: Blob }>,
): Promise<{ blob: Blob; mimeType: string; width: number; height: number }> => {
  const dim = 2 * PANEL_PX + GUTTER_PX + 2 * BORDER_PX;
  const canvas = document.createElement('canvas');
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // Fill background (acts as the gutter + outer-border color).
  ctx.fillStyle = '#0e0e0e';
  ctx.fillRect(0, 0, dim, dim);

  const positions: Record<1 | 2 | 3 | 4, { x: number; y: number }> = {
    1: { x: BORDER_PX, y: BORDER_PX },
    2: { x: BORDER_PX + PANEL_PX + GUTTER_PX, y: BORDER_PX },
    3: { x: BORDER_PX, y: BORDER_PX + PANEL_PX + GUTTER_PX },
    4: { x: BORDER_PX + PANEL_PX + GUTTER_PX, y: BORDER_PX + PANEL_PX + GUTTER_PX },
  };

  const loadBlobImage = (blob: Blob): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
      const img = new Image();
      const objectUrl = URL.createObjectURL(blob);
      img.onload = () => { URL.revokeObjectURL(objectUrl); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('panel image load failed')); };
      img.src = objectUrl;
    });

  // Draw panels in their 2x2 positions, scaling each to PANEL_PX x PANEL_PX
  // so even slightly off-size returns from Pollinations land in the grid.
  for (const panel of panels) {
    const pos = positions[panel.panelId];
    if (!pos) continue;
    const img = await loadBlobImage(panel.blob);
    ctx.drawImage(img, pos.x, pos.y, PANEL_PX, PANEL_PX);
  }

  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob(b => {
      if (b) resolve(b);
      else reject(new Error('canvas.toBlob returned null'));
    }, 'image/jpeg', 0.92);
  });

  return { blob, mimeType: 'image/jpeg', width: dim, height: dim };
};

/**
 * Stage 3 — ask Gemini to locate each speaker's face/anchor point in
 * the rendered image, returned as normalized [yMin, xMin, yMax, xMax]
 * (Gemini's native 0-1000 bbox format, which we re-normalize to 0..1).
 *
 * Per-bubble, this lets the client overlay the speech bubble pointing
 * to the correct character with a tail anchored to their face.
 */
export const detectComicBoundingBoxes = async (
  imageBase64: string,
  mimeType: string,
  script: ComicScript,
): Promise<ComicScript> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_API_KEY');

  // Build per-panel speaker request. We only ask for speakers that aren't
  // narrator (captions float free at the panel corner).
  const requests = script.panels.map(p => {
    const speakers = p.bubbles
      .filter(b => b.type !== 'caption' && b.speaker !== 'narrator')
      .map(b => b.speaker);
    return {
      panel: p.id,
      panelPosition: panelPosition(p.id),
      speakers: Array.from(new Set(speakers)),
    };
  }).filter(r => r.speakers.length > 0);

  if (requests.length === 0) {
    comicLog('bbox:skipped', { reason: 'no_speakers' });
    return { ...script, panels: script.panels };
  }

  const stageStart = Date.now();
  comicLog('bbox:start', {
    requestPanels: requests.length,
    totalSpeakers: requests.reduce((acc, r) => acc + r.speakers.length, 0),
  });

  const prompt = `You are looking at a 4-panel poker comic image (2x2 grid: panel 1 top-left, panel 2 top-right, panel 3 bottom-left, panel 4 bottom-right).

For each panel and each requested character, return the bounding box of that character's FACE (or upper torso if face is obscured) in the FULL image. Use Gemini's standard normalized format: [ymin, xmin, ymax, xmax] with values 0-1000 relative to the full image dimensions (NOT to the panel).

Characters are described informally — match by visual prominence within the requested panel quadrant.

Requested panels and characters:
${requests.map(r => `Panel ${r.panel} (${r.panelPosition}): ${r.speakers.join(', ')}`).join('\n')}

Return ONLY valid JSON in this exact shape, no markdown, no commentary:
{
  "panels": [
    { "panel": 1, "boxes": [ { "name": "<requested name>", "box": [ymin, xmin, ymax, xmax] } ] }
  ]
}

If you cannot confidently locate a character, omit them from the output.`;

  // Bbox detection is deterministic structured extraction, not creative
  // writing, so it wants the fast/cheap model rather than the clever one.
  const response = await proxyGeminiGenerate('v1beta', STRUCTURED_FAST, apiKey, {
    contents: [{
      parts: [
        { text: prompt },
        { inline_data: { mime_type: mimeType, data: imageBase64 } },
      ],
    }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 1024,
      responseMimeType: 'application/json',
    },
  });

  if (!response.ok) {
    // Bbox detection is best-effort — fall back to no bboxes; client will
    // place bubbles in default panel-corner positions.
    const errData = await response.json().catch(() => ({}));
    comicWarn('bbox:http_error_nonfatal', {
      status: response.status,
      message: (errData as { error?: { message?: string } })?.error?.message || 'unknown',
      ms: Date.now() - stageStart,
    });
    return script;
  }

  let parsed: { panels?: { panel: number; boxes?: { name: string; box: number[] }[] }[] };
  try {
    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    parsed = JSON.parse(text);
  } catch (err) {
    comicWarn('bbox:parse_failed_nonfatal', {
      message: err instanceof Error ? err.message : String(err),
      ms: Date.now() - stageStart,
    });
    return script;
  }

  if (!Array.isArray(parsed.panels)) {
    comicWarn('bbox:invalid_shape_nonfatal', { ms: Date.now() - stageStart });
    return script;
  }

  const updated: ComicPanel[] = script.panels.map(p => {
    const entry = parsed.panels!.find(e => e.panel === p.id);
    if (!entry || !Array.isArray(entry.boxes)) return p;
    const bboxes: NonNullable<ComicPanel['bboxes']> = {};
    for (const b of entry.boxes) {
      if (!b || typeof b.name !== 'string' || !Array.isArray(b.box) || b.box.length !== 4) continue;
      const [yMin, xMin, yMax, xMax] = b.box.map(Number);
      if ([yMin, xMin, yMax, xMax].some(v => !Number.isFinite(v))) continue;
      // Gemini returns 0..1000; normalize to 0..1.
      bboxes[b.name] = [yMin / 1000, xMin / 1000, yMax / 1000, xMax / 1000];
    }
    return Object.keys(bboxes).length > 0 ? { ...p, bboxes } : p;
  });

  const totalBoxes = updated.reduce((acc, p) => acc + Object.keys(p.bboxes || {}).length, 0);
  comicLog('bbox:success', {
    boxesFound: totalBoxes,
    panelsWithBoxes: updated.filter(p => p.bboxes && Object.keys(p.bboxes).length > 0).length,
    totalStageMs: Date.now() - stageStart,
  });

  return { ...script, panels: updated };
};

// ─── Comic helpers ────────────────────────────────────────────────────────

const panelPosition = (id: number): string => {
  switch (id) {
    case 1: return 'top-left';
    case 2: return 'top-right';
    case 3: return 'bottom-left';
    case 4: return 'bottom-right';
    default: return 'top-left';
  }
};

const collectCharacterRoster = (script: ComicScript): string => {
  const map = new Map<string, string>();
  for (const p of script.panels) {
    for (const c of p.characters) {
      const [name, expr] = c.split(':');
      if (!name) continue;
      if (!map.has(name)) map.set(name, expr || '');
    }
  }
  if (map.size === 0) return '';
  return 'Roster: ' + Array.from(map.entries())
    .map(([name, expr]) => expr ? `"${name}" (${expr.replace(/[",]/g, ' ')})` : `"${name}"`)
    .join(', ') + '.';
};

/**
 * Convert a Blob to its raw base64 payload (without the
 * "data:<mime>;base64," prefix). Used to feed the Pollinations JPEG into
 * the rest of the pipeline (bbox detection + Storage upload), which both
 * expect base64.
 */
const blobToBase64 = (blob: Blob): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('FileReader returned non-string result'));
        return;
      }
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
};

// ─── AI Player Chronicle ──────────────────────────────────────────────────

export interface ChroniclePlayerData {
  playerId: string;
  name: string;
  periodRank: number;
  totalProfit: number;
  gamesPlayed: number;
  winPercentage: number;
  avgProfit: number;
  currentStreak: number;
  biggestWin: number;
  biggestLoss: number;
  avgRebuysPerGame: number | null;
  lastGameDate: string | null;
  daysSinceLastGame: number;
  recentForm: string;
  archetype: string;
  allTimeRank: number | null;
  allTimeGames: number | null;
  allTimeProfit: number | null;
}

export interface ChroniclePayload {
  players: ChroniclePlayerData[];
  periodLabel: string;
  totalPeriodGames: number;
  isEarlyPeriod: boolean;
  milestones: string[];
}

export const generatePlayerChronicle = async (
  payload: ChroniclePayload
): Promise<{ profiles: Record<string, string>; model: string }> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_API_KEY');

  const { players, periodLabel, totalPeriodGames, isEarlyPeriod, milestones } = payload;
  if (players.length === 0) throw new Error('No players for chronicle');

  const playerLines = players.map(p => {
    const parts = [
      `[${p.playerId}] ${p.name}`,
      `מקום ${p.periodRank}, ${p.totalProfit >= 0 ? '+' : ''}${p.totalProfit}`,
      `${p.gamesPlayed} משחקים, ${Math.round(p.winPercentage)}% נצחונות`,
      `ממוצע ${p.avgProfit >= 0 ? '+' : ''}${Math.round(p.avgProfit)}`,
      `ארכיטיפ: ${p.archetype}`,
    ];
    if (p.currentStreak !== 0)
      parts.push(`רצף: ${p.currentStreak > 0 ? p.currentStreak + ' נצחונות' : Math.abs(p.currentStreak) + ' הפסדים'}`);
    const spread = Math.round(p.biggestWin - p.biggestLoss);
    const volatilityTag = p.gamesPlayed >= 6
      ? (spread >= 500 ? 'רכבת הרים (תנודתי מאוד)' : spread <= 220 ? 'סולידי ויציב' : '')
      : '';
    if (volatilityTag) parts.push(`סגנון תנודתיות: ${volatilityTag}`);
    parts.push(`תוצאה שיא ב-${periodLabel}: \u200E+${Math.round(p.biggestWin)}, שפל ב-${periodLabel}: ${Math.round(p.biggestLoss)}`);
    if (p.avgRebuysPerGame != null)
      parts.push(`קניות בממוצע: ${p.avgRebuysPerGame.toFixed(1)}`);
    if (p.daysSinceLastGame > 10)
      parts.push(`נעדר ${p.daysSinceLastGame} יום`);
    parts.push(`פורמה אחרונה: ${p.recentForm}`);
    if (p.allTimeRank != null && p.allTimeGames != null)
      parts.push(`כל הזמנים: מקום ${p.allTimeRank}, ${p.allTimeGames} משחקים, ${p.allTimeProfit! >= 0 ? '+' : ''}${p.allTimeProfit}`);
    return parts.join(' | ');
  }).join('\n');

  const styles = [
    { name: 'פרשן ספורט', desc: 'כתוב כמו פרשן ספורט ישראלי — דרמטי, ציורי, עם "ניצחון מוחץ", "מנצח נגד הסיכויים".' },
    { name: 'כתב עיתון', desc: 'כתוב כמו כתבה בעיתון — עובדתי, חד, עם כותרת משנה לכל שחקן.' },
    { name: 'מספר סיפורים', desc: 'כתוב כמו סיפור קצר — כל שחקן הוא דמות. בונה עלילה ומתח.' },
    { name: 'מכתב לחבר', desc: 'כתוב כמו הודעת וואטסאפ — "אחי, מה שקורה לX זה לא נורמלי". אישי וקולע.' },
    { name: 'פרשן פוליטי', desc: 'כתוב כמו פרשנות פוליטית — "קואליציות", "הפיכות", "צעד טקטי" — אבל על פוקר.' },
    { name: 'כרוניקה היסטורית', desc: 'כתוב כמו כרוניקה של ימי הביניים — "בני האצולה", "הפרשים", "המלך ירד מכסאו".' },
  ];
  const style = styles[Math.floor(Math.random() * styles.length)];

  const prompt = `אתה כותב פרופיל אישי קצר לכל שחקן בליגת פוקר בין חברים (מוצג בדף הסטטיסטיקה).
💰 כל הסכומים בשקלים (₪) — כתוב "שקל/שקלים" ליד סכומים.

🎨 סגנון: ${style.name}
${style.desc}

📋 תקופה: "${periodLabel}" (${totalPeriodGames} משחקים)${isEarlyPeriod ? ' — התקופה רק התחילה, היזהר ממסקנות גורפות' : ''}

📊 נתוני השחקנים (מדורגים לפי רווח):
${playerLines}${milestones.length > 0 ? `

🏆 אבני דרך בתקופה:
${milestones.join('\n')}` : ''}${buildTraitBlock(players.map(p => p.name))}

✍️ כללי כתיבה ודיוק:
• כתוב פסקה אחת (2–4 משפטים) לכל שחקן בעברית טבעית, חיה וייחודית — גוון בפתיחות ובמבנה המשפטים בין שחקן לשחקן.
• התמקד בסיפור האישי של כל שחקן: מומנטום ופורמה אחרונה, קצב קניות/סגנון, היעדרות, אבני דרך, או הפער המעניין בין דירוג התקופה לדירוג כל הזמנים. הימנע מהשוואות חוזרות של "X מוביל על Y".
• דיוק עובדתי: כל מספר, דירוג ורצף מהנתונים למעלה בלבד (תוצאת שיא/שפל שייכת לתקופה "${periodLabel}"); שחקן עם משחק בודד מקבל התייחסות קצרה ופרופורציונלית; תכונות שחקנים נכנסות לכל היותר כתבלין קצר כשבאמת תורמות.

📤 פורמט הפלט (שורה נפרדת לכל שחקן):
PLAYER_ID:::הטקסט של הפרופיל`;

  const result = await callWithFallback({
    prompt,
    apiKey,
    maxOutputTokens: 8192,
    label: 'Chronicle',
  });

  const cleaned = result.text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`/g, '')
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/^#{1,3}\s+/gm, '')
    .trim();

  const profiles: Record<string, string> = {};
  const lines = cleaned.split('\n').filter((l: string) => l.includes(':::'));
  for (const line of lines) {
    const sepIdx = line.indexOf(':::');
    if (sepIdx === -1) continue;
    const rawId = line.substring(0, sepIdx).trim();
    const id = rawId.replace(/^[-–—•\s]+/, '').trim();
    const story = line.substring(sepIdx + 3).trim();
    if (id && story) profiles[id] = story;
  }

  if (Object.keys(profiles).length === 0) {
    console.warn('Chronicle raw response (no parseable profiles):', result.text.substring(0, 500));
    const playerIds = players.map(p => p.playerId);
    const allLines = cleaned.split('\n').filter(l => l.trim().length > 20);
    for (const line of allLines) {
      for (const pid of playerIds) {
        if (line.includes(pid) && !profiles[pid]) {
          const afterId = line.substring(line.indexOf(pid) + pid.length).replace(/^[\s:—\-|]+/, '').trim();
          if (afterId.length > 20) profiles[pid] = afterId;
          break;
        }
      }
    }
  }

  if (Object.keys(profiles).length === 0) {
    throw new Error('Chronicle returned text but no parseable profiles');
  }

  console.log(`Chronicle generated via ${result.model}: ${Object.keys(profiles).length} profiles`);
  return { profiles, model: result.model };
};

// ─── AI Graph Insights (group-level narrative for Graphs page) ──────────────

export const generateGraphInsights = async (
  playerStats: PlayerStats[],
  periodLabel: string,
  totalGames: number,
  isEarlyPeriod: boolean,
  trendContext?: string
): Promise<string> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_API_KEY');

  if (playerStats.length === 0) throw new Error('No player stats for graph insights');

  const sorted = [...playerStats].sort((a, b) => b.totalProfit - a.totalProfit);

  const playerLines = sorted.map((p, i) => {
    const parts = [
      `${i + 1}. ${p.playerName}`,
      `רווח כולל: ${p.totalProfit >= 0 ? '+' : ''}${Math.round(p.totalProfit)}`,
      `${p.gamesPlayed} משחקים`,
      `${Math.round(p.winPercentage)}% נצחונות`,
      `ממוצע ${p.avgProfit >= 0 ? '+' : ''}${Math.round(p.avgProfit)}`,
    ];
    if (i < sorted.length - 1) {
      const gap = Math.round(p.totalProfit - sorted[i + 1].totalProfit);
      if (gap <= 100) parts.push(`צמוד לבא: ${gap}`);
    }
    if (p.currentStreak !== 0) {
      parts.push(`רצף: ${p.currentStreak > 0 ? p.currentStreak + ' נצחונות' : Math.abs(p.currentStreak) + ' הפסדים'}`);
    }
    const gSpread = Math.round(p.biggestWin - p.biggestLoss);
    if (p.gamesPlayed >= 6) {
      if (gSpread >= 500) parts.push('תנודתי מאוד');
      else if (gSpread <= 220) parts.push('סולידי');
    }
    parts.push(`תוצאה שיא: \u200E+${Math.round(p.biggestWin)}, שפל: ${Math.round(p.biggestLoss)}`);
    if (p.longestWinStreak >= 3) parts.push(`שיא רצף נצחונות: ${p.longestWinStreak}`);
    if (p.longestLossStreak >= 3) parts.push(`שיא רצף הפסדים: ${p.longestLossStreak}`);
    return parts.join(' | ');
  }).join('\n');

  const styles = [
    'פרשן ספורט ישראלי שמנתח את הליגה ברגע הכי חם של העונה',
    'כתב עיתון שכותב טור שבועי על מאזן הכוחות בשולחן',
    'מספר סיפורים שנון שמציג את הדרמות והקשרים בקבוצה',
    'פרשן פוליטי שמנתח את הקואליציות וההפיכות בטבלת הפוקר',
    'כרוניקאי היסטורי שמתעד את עליות ומפלות הגיבורים',
  ];
  const style = styles[Math.floor(Math.random() * styles.length)];

  const prompt = `אתה ${style}. כתוב פסקה אחת קולחת בעברית (90–140 מילים) שמספרת את סיפור הקבוצה בתקופת "${periodLabel}".
💰 כל הסכומים בשקלים (₪) — כתוב "שקל/שקלים" ליד סכומים.

📊 טבלת השחקנים (${totalGames} משחקים${isEarlyPeriod ? ', התקופה רק התחילה' : ''}):
${playerLines}${trendContext ? `\n\n📈 מגמות וקשרים שנמצאו בגרף:\n${trendContext}` : ''}
${buildTraitBlock(sorted.map(p => p.playerName))}
✍️ מה לכלול:
• התמקד בסיפור הגרף: מגמות, נקודות מפנה, הצלבות ומומנטום — מי עולה, מי מתאושש, ומי ברצף חם או קר.
• שלב את השחקנים הפעילים הקבועים בצורה טבעית, והזכר מאבק צמוד רק כשיש באמת קרב הדוק (פער קטן) או מהפך בגרף.
• סיים במבט חד קדימה: מה צפוי בהמשך התקופה.

⚖️ כללים:
• פסקה אחת זורמת (ללא רשימות או כוכביות), דיוק מוחלט מהנתונים למעלה.
• אל תזכיר שחקן עם משחק בודד בלבד (אלא אם קבע שיא מועדון היסטורי); הבחן בין "רווח כולל" ל"פער" צמוד.
• תכונות שחקנים (אם סופקו): לכל היותר אזכור קצר אחד שבאמת תורם.${isEarlyPeriod ? '\n• התקופה רק התחילה, היזהר ממסקנות גורפות.' : ''}`;

  const result = await callWithFallback({
    prompt,
    apiKey,
    maxOutputTokens: 4096,
    label: 'Graph insights',
  });

  return result.text
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/^#{1,3}\s+/gm, '')
    .trim();
};

// --- Live Game TTS Pool Generator ---

interface TTSPlayerTraining {
  sessions: number;
  totalQuestions: number;
  accuracy: number;
}

interface TTSPlayerInput {
  id: string;
  name: string;
  stats: PlayerStats | null;
  traits: PlayerTraits | undefined;
  training: TTSPlayerTraining | null;
}

export const generateLiveGameTTSPool = async (
  gameId: string,
  playerIds: string[],
  playerNames: string[],
  allStats: PlayerStats[],
  location?: string,
): Promise<LiveGameTTSPool | null> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;

  const rebuyRecords = getRebuyRecords();
  const comboHistory = getComboHistory(playerIds, gameId);

  let trainingByName: Record<string, TTSPlayerTraining> = {};
  try {
    const answersFile = await fetchTrainingAnswers();
    if (answersFile) {
      for (const pd of answersFile.players) {
        trainingByName[pd.playerName] = {
          sessions: pd.sessions.length,
          totalQuestions: pd.totalQuestions,
          accuracy: pd.accuracy,
        };
      }
    }
  } catch { /* training data is optional — don't block TTS generation */ }

  const players: TTSPlayerInput[] = playerIds.map((id, i) => ({
    id,
    name: playerNames[i],
    stats: allStats.find(s => s.playerId === id) || null,
    traits: getTraitsForPlayer(playerNames[i]),
    training: trainingByName[playerNames[i]] || null,
  }));

  // Subset of players whose traits are surfaced in the per-player rendering this run.
  // Cross-player rivalry detection (sameTeam/sameJob below) still uses the full traits
  // map — that's fun cross-player flavor, not the repetitive personality dumps.
  const surfacedTraitNames = new Set(selectTraitPlayers(playerNames) ?? []);

  const playerDataLines = players.map(p => {
    const gender = isPlayerFemale(p.name) ? 'נקבה' : 'זכר';
    const lines: string[] = [`═ ${p.name} (${gender}) ═`];

    if (p.traits && surfacedTraitNames.has(p.name)) {
      const traitParts: string[] = [];
      if (p.traits.job) traitParts.push(`עבודה: ${p.traits.job}`);
      if (p.traits.team) traitParts.push(`קבוצה: ${p.traits.team}`);
      if (p.traits.nickname) traitParts.push(`כינוי: ${p.traits.nickname}`);
      if (p.traits.style.length) traitParts.push(`סגנון: ${p.traits.style.join(', ')}`);
      if (p.traits.quirks.length) traitParts.push(`תכונות: ${p.traits.quirks.join(', ')}`);
      lines.push(traitParts.join(' | '));
    }

    if (p.stats && p.stats.gamesPlayed >= 2) {
      const s = p.stats;
      lines.push(`משחקים: ${s.gamesPlayed}, נצחונות: ${s.winCount} (${Math.round(s.winPercentage)}%), רווח כולל: ${Math.round(s.totalProfit)}`);
      lines.push(`ממוצע: ${Math.round(s.avgProfit)}, ממוצע קניות: ${s.avgRebuysPerGame.toFixed(1)}, סה"כ קניות: ${s.totalRebuys}`);
      lines.push(`שיא נצחון: \u200E+${Math.round(s.biggestWin)}, שיא הפסד: ${Math.round(s.biggestLoss)}`);
      const streak = s.currentStreak;
      if (streak >= 2) lines.push(`רצף: ${streak} נצחונות ברצף`);
      else if (streak <= -2) lines.push(`רצף: ${Math.abs(streak)} הפסדים ברצף`);
      const maxRebuys = rebuyRecords.playerMax.get(p.id) || 0;
      if (maxRebuys > 0) lines.push(`שיא קניות אישי: ${maxRebuys}`);
    } else {
      lines.push(`שחקן חדש / מעט היסטוריה`);
    }

    if (p.training) {
      lines.push(`אימון פוקר: ${p.training.sessions} סשנים, ${p.training.totalQuestions} שאלות, דיוק ${Math.round(p.training.accuracy)}%`);
    } else {
      lines.push(`אימון פוקר: לא התאמן כלל`);
    }

    return lines.join('\n');
  }).join('\n\n');

  const groupMaxRebuys = rebuyRecords.groupMax;
  const groupRecordHolder = rebuyRecords.groupMaxHolder;

  let comboText = '';
  if (!comboHistory.isFirstTime && comboHistory.totalGamesWithCombo >= 2) {
    const topWinners = comboHistory.repeatWinners.slice(0, 3).map(w => `${w.name} (${w.count} נצחונות)`).join(', ');
    const topLosers = comboHistory.repeatLosers.slice(0, 3).map(l => `${l.name} (${l.count} הפסדים)`).join(', ');
    comboText = `הרכב חוזר: ${comboHistory.totalGamesWithCombo} משחקים קודמים עם אותו הרכב.`;
    if (topWinners) comboText += ` מנצחים חוזרים: ${topWinners}.`;
    if (topLosers) comboText += ` מפסידים חוזרים: ${topLosers}.`;
  }

  const rivalryPairs: { p1: string; p2: string; desc: string }[] = [];
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i], b = players[j];
      if (!a.stats || !b.stats || a.stats.gamesPlayed < 3 || b.stats.gamesPlayed < 3) continue;
      const sameTeam = a.traits?.team && b.traits?.team && a.traits.team === b.traits.team;
      const sameJob = a.traits?.job && b.traits?.job && (a.traits.job === b.traits.job || (a.traits.job.includes('הייטק') && b.traits.job.includes('הייטק')));
      if (sameTeam) {
        rivalryPairs.push({ p1: a.name, p2: b.name, desc: `אוהדי ${a.traits!.team!} ביחד` });
      }
      if (sameJob) {
        rivalryPairs.push({ p1: a.name, p2: b.name, desc: `שניהם עובדים ב${a.traits!.job!}` });
      }
    }
  }

  const playerNamesList = players.map(p => p.name).join(', ');
  const numPlayers = players.length;

  const prompt = `אתה כותב יצירתי לאפליקציית פוקר. המשימה: ליצור בנק משפטים קצרים בעברית מושלמת להקראה קולית (TTS) בערב פוקר חי.
💰 כל הסכומים בשקלים. כשאתה מזכיר סכומים, כתוב "שקל/שקלים" — זה כסף אמיתי, לא נקודות.

הדרישה המרכזית: כל משפט חייב להיות ספציפי לשחקן ולמצב (ללא משפטים גנריים). בסס כ-90% מהמשפטים על נתוני משחקים דינמיים (רצף נוכחי, תוצאה אחרונה, דירוג, ממוצע קניות, שיאים, אימון), ושמור תכונות אישיות שהוצגו למעלה כתבלין נדיר (עד ~10% — ולשחקן בלי תכונות אל תמציא עובדות אישיות).

═══ נתוני השחקנים ═══
${playerDataLines}

${comboText ? `═══ היסטוריית הרכב ═══\n${comboText}\n` : ''}${location ? `═══ מיקום ═══\n${location}\n` : ''}שיא קניות קבוצתי: ${groupMaxRebuys}${groupRecordHolder ? ` (שייך ל${groupRecordHolder})` : ''}
${rivalryPairs.length > 0 ? `\n═══ קשרים ═══\n${rivalryPairs.map(r => `${r.p1} ↔ ${r.p2}: ${r.desc}`).join('\n')}\n` : ''}
═══ הנחיות ═══

‼️ קריטי — מספר הקניות הנוכחי ב-{COUNT} בלבד:
כשהמשפט מתייחס למספר הקניות של השחקן בערב הזה — חובה מוחלטת להשתמש ב-{COUNT}. אסור לכתוב ספרה או מילה בעברית במקום ה-{COUNT}. זה הכי חשוב — משפטים שיכתבו ספרה/מילה כמספר קניות נוכחי, יידחו אוטומטית מהמערכת ולא יישמעו.
דוגמאות אסורות (יידחו): "כבר חמש קניות", "עוד שלוש קניות", "עם ארבע קניות", "קונה שש קניות הערב", "ארבע קניות וזה לא נגמר".
דוגמאות נכונות: "כבר {COUNT} קניות", "עוד {COUNT} קניות", "עם {COUNT} קניות הערב".
היחיד שמותר לכתוב מספר בעברית ליד "קניות" הוא כשמתייחסים לעבר/ממוצע/שיא: "ממוצע של שלוש קניות למשחק", "השיא שלו חמש קניות", "פעם קנה שמונה קניות", "במשחק הקודם ארבע קניות". זה מותר רק כשהמשפט כולל אחת מהמילים: ממוצע, שיא, בעבר, פעם, היסטור, בדרך כלל, תמיד, למשחק, הקודם, אף פעם.

כל "text" הוא 5-20 מילים, עברית דיבורית טבעית, מצחיק, חד וקולע.
המשפטים מיועדים להקראה ב-TTS (טקסט לדיבור) ולכן חשוב:
- משפטים קצרים ופשוטים — לא משפטים מורכבים עם פסוקיות מרובות
- נקודות (.) בין חלקי משפט ליצירת הפסקות טבעיות בהגייה
- כתיבה דיבורית — ככה שמישהו באמת מדבר, לא שפה גבוהה/ספרותית
- אל תכתוב ראשי תיבות, קיצורים, או סימנים מיוחדים (%, emoji)

דקדוק עברי חשוב — חובה:
- "שתי קניות" ולא "שתיים קניות" (צורת סמיכות לפני שם עצם נקבה)
- "שני משחקים" ולא "שניים משחקים" (צורת סמיכות לפני שם עצם זכר)
- "שתי" ו"שני" משמשים רק לפני שם עצם. בסוף משפט בלי שם עצם → "שתיים" / "שניים"
- קניות = נקבה (שלוש קניות, ארבע קניות)
- משחקים = זכר (שלושה משחקים, ארבעה משחקים)
- מין השחקן מצוין ליד שמו (זכר/נקבה) — חובה להתאים פעלים ותארים למין: "הוא קנה" / "היא קנתה", "מנצח" / "מנצחת", "שלו" / "שלה"

פלייסהולדרים (יוחלפו בזמן אמת):
- {PLAYER} = שם השחקן
- {COUNT} = מספר קניות (יומר לצורת סמיכות נקבה: "שתי", "שלוש" וכו')
- {RECORD} = שיא הקניות (יומר לעברית זכר: "שבעה")
- {RIVAL} = שם היריב
- {RANK} = מקום בטבלת הקניות (יומר למספר סודר: "ראשון", "שני", "שלישי")

חוקים:
1. כל משפט ייחודי לחלוטין — גם בין שחקנים שונים! אסור ששני שחקנים יקבלו משפט דומה או עם אותה תבנית. כל משפט חייב להשתמש בנתון ספציפי ששייך רק לאותו שחקן (מספר המשחקים שלו, אחוז הנצחונות שלו, הממוצע שלו). אם כתבת "מנצח ב-X אחוז" לשחקן אחד, אל תכתוב "מנצח ב-Y אחוז" לשחקן אחר — תמצא זווית אחרת (רצף, רווח, הפסד, ממוצע קניות).
2. עדיפות מוחלטת לנתוני משחקים: כמעט כל משפטי generic חייבים להתבסס על נתונים מהמשחקים — רצף נוכחי, תוצאת משחק אחרון, דירוג בטבלה, פער מהשחקן שמעל, ממוצע קניות, שיא רווח/הפסד. העדף נתונים דינמיים שמשתנים (רצף, תוצאה אחרונה, דירוג) על פני נתונים יציבים (סה"כ משחקים, אחוז כללי). שילוב עובדה אישית מותר לכל היותר במשפט אחד מתוך 6, ורק לשחקן שהוצגה עבורו תכונה למעלה. אם לשחקן לא הוצגה תכונה — אל תכניס לו עובדה אישית בכלל, גם אם נראה לך שאתה זוכר משהו.
3. הומור חברי — ציני אבל חם, בלי לפגוע
4. שחקן ללא היסטוריה → משפטי "ברוך הבא" ללא המצאת נתונים
5. בלי פתיחות חוזרות, בלי "נו" חוזר, בלי "עוד קנייה" חוזר
6. כשיש {COUNT} לפני "קניות" → לכתוב "{COUNT} קניות" (המערכת תתקן לצורת סמיכות אוטומטית)
7. נתוני אימון פוקר — לכל שחקן מצוין אם התאמן באפליקציה ומה רמת הדיוק שלו. זה מקור מצוין להערות ציניות וחבריות, במיוחד כשמישהו קונה הרבה: שחקן שלא התאמן כלל ועושה קניות → "אולי כדאי להתאמן קצת?". שחקן שהתאמן הרבה עם דיוק נמוך ועדיין קונה → "תאוריה בלי פרקטיקה". שחקן שהתאמן עם דיוק גבוה ועדיין קונה → "הידע לא עוזר הערב". שחקן שהתאמן עם דיוק גבוה ומנצח → "האימונים משתלמים". אל תשתמש בנתוני אימון בכל משפט — זה תבלין, לא מרכיב עיקרי. מקסימום 1-2 משפטים לשחקן שמשלבים אימון.

═══ קטגוריות ═══

"players" — לכל שחקן (${playerNamesList}):
  "generic": 6 משפטים — כל אחד חייב להיות ספציפי לשחקן הזה ורק לו. לפחות 4 מתוכם עם {COUNT}. חובה: לפחות 5 מתוך 6 מבוססים על נתוני משחקים דינמיים (רצף נוכחי, תוצאה אחרונה, דירוג בטבלה, ממוצע קניות, שיא רווח/הפסד, פער מהשחקן שמעל). מקסימום 1 על עובדה אישית (ורק עובדה אחת בודדת).
    דוגמאות טובות (כל אחד מתאים רק לשחקן אחד):
    - "מנצח בשישים אחוז מהמשחקים אבל הערב כנראה לא. כבר {COUNT} קניות" ← סטטיסטיקה ספציפית
    - "שיא רווח של שלוש מאות שקל, הערב בכיוון ההפוך. {COUNT} קניות" ← נתון היסטורי
    - "ממוצע של שלוש קניות למשחק, הערב שובר שיאים" ← ממוצע קניות ספציפי
    - "באיירן מנצחים, פיליפ מפסיד. {COUNT} קניות" ← עובדה אישית אחת בודדת
    - "עשרים שאלות אימון ואפס אחוז דיוק, ו{COUNT} קניות. תורת הפוקר בוכה" ← נתון אימון ספציפי
    - "לא התאמן פעם אחת אבל קונה כמו מקצוען. {COUNT} קניות" ← חוסר אימון
    דוגמאות רעות (גנריים, אסורים):
    - "עוד קנייה, הערב ארוך" ← אפשר להגיד על כל אחד
    - "{PLAYER} ממשיך להאמין, כבר {COUNT}" ← אפשר להגיד על כל אחד
    - "הקלפים לא מרחמים, {COUNT} קניות" ← אין שום עובדה אישית
  "anticipated":
    "above_avg": 2 משפטים — מספר קניות עלה על הממוצע האישי. חובה {COUNT}. לציין את הממוצע האמיתי מהנתונים.
    "record_tied": 2 משפטים — השווה לשיא האישי. חובה {COUNT} ו{RECORD}. אם השיא האישי רחוק מהקבוצתי — לציין את המרחק.
    "record_broken": 2 משפטים — שבר שיא אישי. חובה {COUNT}. לציין שזה שיא חדש. לציין את המרחק לשיא הקבוצתי אם רלוונטי.
    "is_leader": 2 משפטים — מוביל בקניות הערב. חובה {RANK} או {COUNT}.
    "rival_matched": 2 משפטים — השווה ליריב. חובה {RIVAL}. רק אם יש יריבות מוגדרת.
    "tied_for_lead": 2 משפטים — שניים/יותר שווים בראש טבלת הקניות. חובה {COUNT}.

"shared":
  "first_blood": לכל שחקן 2 משפטים — קנייה ראשונה של הערב. חובה {PLAYER}. לפחות אחד מבוסס על נתון סטטיסטי (אחוז נצחונות, רצף, רווח), השני יכול להיות עובדה אישית אחת בודדת.
  "bad_beat": לכל שחקן 3 משפטים — נאמרים כשקורה רגע כואב. חובה {PLAYER}. כל משפט חייב להתבסס על נתון סטטיסטי אמיתי (אחוז נצחונות, רצף, רווח/הפסד כולל, ממוצע קניות, שיא הפסד) ולתת תובנה מעניינת. למשל: "{PLAYER} עם 40 אחוז נצחונות, הידיים האלה לא אמורות לקרות", "כבר 3 הפסדים ברצף, הערב לא משתפר ל{PLAYER}". לא חייב להתחיל עם "יד כואבת" — המשפט צריך להיות טבעי. אסור מילים באנגלית.
  "bad_beat_generic": 5 משפטים ללא שם שחקן — תובנה קצרה שמתאימה לרגע כואב בפוקר. אסור מילים באנגלית.
  "big_hand": לכל שחקן 3 משפטים — נאמרים כשקורה רגע גדול. חובה {PLAYER}. כל משפט חייב להתבסס על נתון סטטיסטי אמיתי (אחוז נצחונות, רצף, רווח כולל, שיא רווח, ממוצע קניות) ולתת תובנה מעניינת. למשל: "{PLAYER} עם שיא רווח של 300, הערב בדרך לשיא חדש", "רצף רביעי, {PLAYER} בטופ פורם". לא חייב להתחיל עם "יד ענקית" — המשפט צריך להיות טבעי. אסור מילים באנגלית.
  "big_hand_generic": 5 משפטים ללא שם שחקן — תובנה קצרה שמתאימה לרגע גדול בפוקר. אסור מילים באנגלית.
  "break_time": 6 משפטים — נאמרים בהפסקה, אחרי סיכום מצב שנבנה אוטומטית. ללא פלייסהולדרים. כל משפט חייב לתת תובנה מעניינת מבוססת נתונים: מי מנצח הכי הרבה היסטורית, מי על רצף, השוואה מעניינת בין שחקנים, תחזית מי יסיים ברווח. לשלב שמות שחקנים ספציפיים מהערב הנוכחי. אסור משפטים גנריים כמו "הפסקה" או "נחים" — המערכת כבר אומרת את זה.
  "auto_announce": 10 משפטים — שקט ארוך. ללא פלייסהולדרים. חובה לשלב שמות ועובדות סטטיסטיות ספציפיות מהנתונים (מי מנצח הכי הרבה, מי מפסיד, רצפים, אחוזי נצחון). מקסימום 2 עם עובדה אישית.
  "awards_generosity": לכל שחקן 2 משפטים — מי שקנה הכי הרבה. חובה {PLAYER} ו{COUNT}. לפחות אחד מבוסס על נתון סטטיסטי.
  "awards_survival": לכל שחקן 2 משפטים — מי שקנה הכי פחות. חובה {PLAYER}. לפחות אחד מבוסס על נתון סטטיסטי.

"rivalries": מערך יריבויות. לכל אחת: player1, player2, description.

═══ פורמט JSON ═══
{
  "players": {
    "שם": {
      "generic": [{"text": "...", "placeholders": ["{COUNT}"]}, {"text": "משפט בלי COUNT, רק עובדה"}],
      "anticipated": {
        "above_avg": [{"text": "...", "placeholders": ["{COUNT}"]}],
        "tied_for_lead": [{"text": "...", "placeholders": ["{COUNT}"]}]
      }
    }
  },
  "shared": {
    "first_blood": {"שם": [{"text": "...", "placeholders": ["{PLAYER}"]}]},
    "bad_beat": {"שם": [{"text": "...", "placeholders": ["{PLAYER}"]}]},
    "bad_beat_generic": [{"text": "..."}],
    "big_hand": {"שם": [{"text": "...", "placeholders": ["{PLAYER}"]}]},
    "big_hand_generic": [{"text": "..."}],
    "break_time": [{"text": "..."}],
    "auto_announce": [{"text": "..."}],
    "awards_generosity": {"שם": [{"text": "...", "placeholders": ["{PLAYER}", "{COUNT}"]}]},
    "awards_survival": {"שם": [{"text": "...", "placeholders": ["{PLAYER}"]}]}
  },
  "rivalries": [{"player1": "...", "player2": "...", "description": "..."}]
}`;

  console.log(`🎙️ TTS Pool: generating for ${numPlayers} players (${playerNamesList})...`);

  try {
    const result = await callWithFallback({
      prompt,
      apiKey,
      maxOutputTokens: 16384,
      responseMimeType: 'application/json',
      label: 'TTS Pool',
    });

    let jsonText = result.text;
    if (jsonText.includes('```json')) {
      jsonText = jsonText.split('```json')[1].split('```')[0];
    } else if (jsonText.includes('```')) {
      jsonText = jsonText.split('```')[1].split('```')[0];
    }

    const parsed = JSON.parse(jsonText.trim());
    const pool = buildPoolFromParsed(parsed, gameId, players, rivalryPairs);
    const totalMessages = countPoolMessages(pool);
    console.log(`   ✅ TTS Pool generated via ${result.model}: ${totalMessages} messages`);
    return pool;
  } catch (err) {
    console.error('❌ TTS Pool: all models failed', err);
    return null;
  }
};

// Hebrew number words 1..10, both feminine and masculine forms.
// Used to detect literal counts written next to "קני..." (קניות / קנייה).
const HEBREW_LIVE_COUNT_WORDS = [
  '\u05D0\u05D7\u05EA',                     // אחת
  '\u05E9\u05EA\u05D9',                     // שתי
  '\u05E9\u05EA\u05D9\u05D9\u05DD',         // שתיים
  '\u05E9\u05DC\u05D5\u05E9',               // שלוש
  '\u05E9\u05DC\u05D5\u05E9\u05D4',         // שלושה
  '\u05D0\u05E8\u05D1\u05E2',               // ארבע
  '\u05D0\u05E8\u05D1\u05E2\u05D4',         // ארבעה
  '\u05D7\u05DE\u05E9',                     // חמש
  '\u05D7\u05DE\u05D9\u05E9\u05D4',         // חמישה
  '\u05E9\u05E9',                           // שש
  '\u05E9\u05D9\u05E9\u05D4',               // שישה
  '\u05E9\u05D1\u05E2',                     // שבע
  '\u05E9\u05D1\u05E2\u05D4',               // שבעה
  '\u05E9\u05DE\u05D5\u05E0\u05D4',         // שמונה
  '\u05EA\u05E9\u05E2',                     // תשע
  '\u05EA\u05E9\u05E2\u05D4',               // תשעה
  '\u05E2\u05E9\u05E8',                     // עשר
  '\u05E2\u05E9\u05E8\u05D4',               // עשרה
];

// Matches "<hebrew number> קני..." anywhere in the text.
// The leading boundary is start-of-string OR a non-Hebrew char (whitespace, comma, period, etc.)
// to avoid partial-word matches like "מאוחר" matching "אחת".
const NUMBER_NEAR_KNI_RE = new RegExp(
  `(?:^|[^\\u0590-\\u05FF])(?:${HEBREW_LIVE_COUNT_WORDS.join('|')})\\s+\\u05E7\\u05E0\\u05D9`,
  'u',
);

// If any of these qualifiers appear in the text, the number near "קני..." is
// understood as a historical/average/record reference rather than the live count
// (e.g. "ממוצע של שלוש קניות למשחק", "השיא שלו חמש קניות"). These sentences are valid
// and must NOT be rejected.
const HEBREW_HISTORY_QUALIFIERS = [
  '\u05DE\u05DE\u05D5\u05E6\u05E2',                                 // ממוצע
  '\u05E9\u05D9\u05D0',                                             // שיא
  '\u05D1\u05E2\u05D1\u05E8',                                       // בעבר
  '\u05E4\u05E2\u05DD',                                             // פעם
  '\u05D4\u05D9\u05E1\u05D8\u05D5\u05E8',                           // היסטור (prefix)
  '\u05D1\u05D3\u05E8\u05DA \u05DB\u05DC\u05DC',                     // בדרך כלל
  '\u05EA\u05DE\u05D9\u05D3',                                       // תמיד
  '\u05DC\u05DE\u05E9\u05D7\u05E7',                                 // למשחק (avg-per-game)
  '\u05D4\u05E7\u05D5\u05D3\u05DD',                                 // הקודם (last game)
  '\u05D0\u05E3 \u05E4\u05E2\u05DD',                                // אף פעם
];

// True if the sentence has a hardcoded live count: a Hebrew number word
// adjacent to "קני..." with NO {COUNT} placeholder and NO history qualifier
// to justify the literal number.
function hasLiteralLiveCount(text: string): boolean {
  if (text.includes('{COUNT}')) return false;
  if (!NUMBER_NEAR_KNI_RE.test(text)) return false;
  if (HEBREW_HISTORY_QUALIFIERS.some(q => text.includes(q))) return false;
  return true;
}

function detectPlaceholdersFromText(text: string): TTSPlaceholder[] {
  const out: TTSPlaceholder[] = [];
  if (text.includes('{PLAYER}')) out.push('{PLAYER}');
  if (text.includes('{COUNT}')) out.push('{COUNT}');
  if (text.includes('{POT}')) out.push('{POT}');
  if (text.includes('{RECORD}')) out.push('{RECORD}');
  if (text.includes('{RIVAL}')) out.push('{RIVAL}');
  if (text.includes('{RANK}')) out.push('{RANK}');
  return out;
}

interface TtsValidateOpts {
  requireCount?: boolean;
  categoryLabel?: string;
}

function ensureMessageArray(raw: unknown, opts: TtsValidateOpts = {}): TTSMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: TTSMessage[] = [];
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue;
    const text = (m as TTSMessage).text;
    if (typeof text !== 'string' || text.length === 0) continue;
    if (hasLiteralLiveCount(text)) {
      console.warn(`TTS reject [${opts.categoryLabel || 'msg'}] hardcoded live count, missing {COUNT}: "${text}"`);
      continue;
    }
    if (opts.requireCount && !text.includes('{COUNT}')) {
      console.warn(`TTS reject [${opts.categoryLabel || 'msg'}] missing required {COUNT}: "${text}"`);
      continue;
    }
    out.push({ text, placeholders: detectPlaceholdersFromText(text) });
  }
  return out;
}

function ensureMessageRecord(raw: unknown, opts: TtsValidateOpts = {}): Record<string, TTSMessage[]> {
  if (!raw || typeof raw !== 'object') return {};
  const result: Record<string, TTSMessage[]> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const childLabel = opts.categoryLabel ? `${opts.categoryLabel}.${key}` : key;
    const msgs = ensureMessageArray(val, { ...opts, categoryLabel: childLabel });
    if (msgs.length > 0) result[key] = msgs;
  }
  return result;
}

function buildPoolFromParsed(
  parsed: Record<string, unknown>,
  gameId: string,
  players: TTSPlayerInput[],
  rivalryPairs: { p1: string; p2: string; desc: string }[],
): LiveGameTTSPool {
  const rawPlayers = (parsed.players || {}) as Record<string, Record<string, unknown>>;
  const rawShared = (parsed.shared || {}) as Record<string, unknown>;

  const COUNT_REQUIRED_ANTICIPATED = new Set<TTSAnticipatedCategory>([
    'above_avg',
    'record_tied',
    'record_broken',
    'tied_for_lead',
  ]);

  const poolPlayers: Record<string, TTSPlayerMessages> = {};
  for (const p of players) {
    const raw = rawPlayers[p.name] || {};
    const generic = ensureMessageArray(raw.generic, { categoryLabel: `players.${p.name}.generic` });
    const anticipated = raw.anticipated as Record<string, unknown> | undefined;

    const playerEntry: TTSPlayerMessages = {
      generic: generic.length > 0 ? generic : [{ text: `${p.name} קנה עוד אחד, הערב ממשיך`, placeholders: [] }],
    };

    if (anticipated && typeof anticipated === 'object') {
      const antMap: TTSPlayerMessages['anticipated'] = {};
      const categories: TTSAnticipatedCategory[] = ['above_avg', 'record_tied', 'record_broken', 'is_leader', 'rival_matched', 'tied_for_lead'];
      for (const cat of categories) {
        const msgs = ensureMessageArray(anticipated[cat], {
          requireCount: COUNT_REQUIRED_ANTICIPATED.has(cat),
          categoryLabel: `players.${p.name}.anticipated.${cat}`,
        });
        if (msgs.length > 0) antMap[cat] = msgs;
      }
      if (Object.keys(antMap).length > 0) playerEntry.anticipated = antMap;
    }

    poolPlayers[p.name] = playerEntry;
  }

  const rivalries: TTSRivalry[] = [];
  const rawRivalries = parsed.rivalries;
  if (Array.isArray(rawRivalries)) {
    for (const r of rawRivalries) {
      if (r && typeof r === 'object' && typeof r.player1 === 'string' && typeof r.player2 === 'string') {
        rivalries.push({ player1: r.player1, player2: r.player2, description: r.description || '' });
      }
    }
  }
  for (const rp of rivalryPairs) {
    if (!rivalries.some(r => (r.player1 === rp.p1 && r.player2 === rp.p2) || (r.player1 === rp.p2 && r.player2 === rp.p1))) {
      rivalries.push({ player1: rp.p1, player2: rp.p2, description: rp.desc });
    }
  }

  return {
    gameId,
    generatedAt: new Date().toISOString(),
    players: poolPlayers,
    shared: {
      first_blood: ensureMessageRecord(rawShared.first_blood, { categoryLabel: 'shared.first_blood' }),
      bad_beat: ensureMessageRecord(rawShared.bad_beat, { categoryLabel: 'shared.bad_beat' }),
      bad_beat_generic: ensureMessageArray(rawShared.bad_beat_generic, { categoryLabel: 'shared.bad_beat_generic' }),
      big_hand: ensureMessageRecord(rawShared.big_hand, { categoryLabel: 'shared.big_hand' }),
      big_hand_generic: ensureMessageArray(rawShared.big_hand_generic, { categoryLabel: 'shared.big_hand_generic' }),
      break_time: ensureMessageArray(rawShared.break_time, { categoryLabel: 'shared.break_time' }),
      auto_announce: ensureMessageArray(rawShared.auto_announce, { categoryLabel: 'shared.auto_announce' }),
      awards_generosity: ensureMessageRecord(rawShared.awards_generosity, { requireCount: true, categoryLabel: 'shared.awards_generosity' }),
      awards_survival: ensureMessageRecord(rawShared.awards_survival, { categoryLabel: 'shared.awards_survival' }),
    },
    rivalries,
    usedIndices: {},
    spokenTexts: [],
  };
}

function countPoolMessages(pool: LiveGameTTSPool): number {
  let count = 0;
  for (const pm of Object.values(pool.players)) {
    count += pm.generic.length;
    if (pm.anticipated) {
      for (const msgs of Object.values(pm.anticipated)) {
        if (msgs) count += msgs.length;
      }
    }
  }
  const s = pool.shared;
  count += s.bad_beat_generic.length + s.big_hand_generic.length;
  count += s.break_time.length + s.auto_announce.length;
  for (const msgs of Object.values(s.first_blood)) count += msgs.length;
  for (const msgs of Object.values(s.bad_beat)) count += msgs.length;
  for (const msgs of Object.values(s.big_hand)) count += msgs.length;
  for (const msgs of Object.values(s.awards_generosity)) count += msgs.length;
  for (const msgs of Object.values(s.awards_survival)) count += msgs.length;
  return count;
}

// ─── Photo chip counting ──────────────────────────────────────────────
//
// Multimodal Gemini Vision call that takes a photo of a player's
// color-sorted chip stacks and returns a per-color count + per-stack
// confidence score. The caller (PhotoCaptureModal) populates the
// existing chip-count inputs in ChipEntryScreen with these numbers,
// surfaces the confidence as colored borders, and ALWAYS lets the user
// override manually — the AI never finalizes anything on its own.
//
// Why a holistic prompt (no patches): per the project rule, every
// constraint lives in ONE prompt block. If accuracy needs tuning we
// rewrite the entire prompt, never tack on "and also do X" clauses.
//
// Why fixed color order: the user's poker group always lays stacks
// out in the same left-to-right order. We tell the AI that order up
// front, so it doesn't need to identify colors at all — only count
// edge rings at known positions. This eliminates color-confusion
// (yellow vs white in dim light is the classic failure) as an error
// class entirely.
//
// Failure mode: the function NEVER throws; it always returns a
// PhotoChipCountResult, with `error` populated when something went
// wrong. The caller surfaces a toast and leaves the manual flow
// untouched. This matches the "manual flow MUST keep working" hard
// guarantee in the plan.

export interface CountChipsFromPhotoInput {
  imageBase64: string;       // raw base64, no data: prefix (from imageUtils.downscaleImage)
  mimeType: string;          // 'image/jpeg' typically
  chipValues: ChipValue[];   // the group's chip set
  /** Optional: total chip-VALUE the player is expected to hold (e.g.
   *  (1+rebuys)*rebuyValue). When provided, the post-LLM total-value
   *  sanity check kicks in — if the AI total is off by exactly one
   *  chip denomination, the lowest-confidence stack gets a ±1 nudge. */
  expectedTotalValue?: number;
  /** Telemetry hint (`chip_count_debug.context`) so we can later filter
   *  rows by whether they came from the live-game flow (no
   *  expectedTotalValue but inside ChipEntryScreen) versus the
   *  settings test card (no game context). Defaults to 'unknown' if
   *  the caller omits it. */
  debugContext?: ChipCountDebugContext;
  abortSignal?: AbortSignal;
  /** Optional progress callback. The rebuilt per-stack pipeline
   *  (v5.59+) fires the new pipeline phases — `detecting-stacks` →
   *  `calibrating` → `counting-stacks` (one per detected stack) →
   *  `reconciling-totals` (only when expectedTotalValue is set) — so
   *  the modal can show meaningful progress instead of a generic
   *  spinner. The legacy `attempting` / `success` / `failed` phases
   *  are kept so the existing PhotoCaptureModal handler still works
   *  during the transition; new code should prefer the new phases. */
  onProgress?: (info: {
    phase:
    | 'detecting-stacks'
    | 'calibrating'
    | 'counting-stacks'
    | 'reconciling-totals'
    | 'attempting'
    | 'success'
    | 'failed';
    model: string;
    modelDisplay: string;
    attempt: number;
    totalModels: number;
    /** When phase = 'counting-stacks', 1-indexed position of the
     *  stack being counted ("counting stack 3 of 5"). */
    stackIndex?: number;
    /** When phase = 'counting-stacks', total number of stacks the
     *  pipeline will count. */
    stackTotal?: number;
  }) => void;
}

// Cascading fallback for the photo chip-counting flow. All entries
// must (a) be on the FREE Gemini tier (per project policy) and (b)
// support multimodal input + responseSchema-constrained JSON output.
//
// REWRITTEN v5.59 — Pro removed entirely after empirical failure.
//
// History:
//   v5.48 added gemini-2.5-pro as the leader on the theory that "Pro is
//   much better at counting visible objects than Flash" and that the
//   advertised free-tier limits (5 RPM / 25 RPD) would suffice for the
//   typical ≤5 photos per game night. That theory did not survive
//   contact with reality: across 100% of `chip_count_feedback` rows
//   (every group, every photo, every group's API key), gemini-2.5-pro
//   has NEVER once been the winning model — every successful count came
//   from the gemini-3-flash-preview fallback. The likely cause is that
//   Google has progressively restricted free-tier access to the Pro
//   models over the past months, so a free-tier API key now mostly gets
//   429/INVALID errors on Pro. Net effect of keeping Pro in the chain:
//   ~3 wasted API calls per photo (3 shots × Pro = always all-fail),
//   plus the burned quota cascades into the lighter models below it
//   and can push them into rate-limit / parseFailed territory. So Pro
//   is now removed entirely.
//
// Order rationale (post-v6.4.1):
//   1. gemini-3-flash-preview    — empirically the ONLY model the
//      cascade has ever succeeded on for this app. Multimodal-capable,
//      respects responseSchema, low free-tier friction, gives honest
//      per-stack counts. We hit it TWICE before failing — 503/504
//      from this model are transient (Google-side overload), not
//      permanent, and the second attempt typically succeeds in 3-5s
//      (see CHIP_COUNT_PRIMARY_RETRY logic below).
//
// What got REMOVED in v6.4.1: `gemini-2.5-flash` as a fallback.
// Telemetry from `chip_count_corrections` showed that when 2.5-flash
// took over (because 3-preview 504'd), it returned `10` for every
// non-zero color — every single time, regardless of the actual photo.
// It wasn't counting; it was pattern-matching the canonical "stack
// of 10" we mention in the prompt. 4 of Lior's 6 test photos on
// 2026-05-16 fell back to 2.5-flash and got fake "10-everywhere"
// answers. Better to show a clean "model busy, try again" error than
// to lie with garbage. If the primary is genuinely down for an
// extended period, the user can retake; if it's a momentary spike,
// the in-function retry handles it transparently.
const CHIP_COUNT_MODELS: ReadonlyArray<{ version: string; model: string }> = [
  { version: 'v1beta', model: CHIP_COUNT_MODEL },
];

// v6.4.1 — retry the primary once on transient failures (503 high
// demand / 504 timeout / network / parseFailed). These all indicate
// the request didn't actually get answered cleanly by Gemini, not
// that the model "decided" something wrong about the photo. A second
// shot after a brief backoff is dramatically cheaper than asking the
// user to retake. Cap at 1 retry so worst-case latency is bounded at
// ~50s (two 25s timeouts) rather than 75s+.
const CHIP_COUNT_PRIMARY_RETRY = 1;
const CHIP_COUNT_PRIMARY_RETRY_DELAY_MS = 800;

// v5.62 — `DEFAULT_CHIP_COUNT_STRATEGY` removed alongside the per-stack
// pipeline it served. The whole-photo prompt is hand-crafted inline in
// `runWholePhotoShot` and doesn't use a swappable strategy block. If
// future feedback shows a systematic bias we can re-introduce a tuning
// surface for the new prompt structure.

function applyTotalValueSanityCheck(
  stacks: PhotoChipCountStack[],
  chipById: Map<string, ChipValue>,
  expectedTotalValue: number,
): {
  expected: number;
  computed: number;
  adjustedStackId: string | null;
  adjustmentChips: number;
} {
  const computed = stacks.reduce((sum, s) => {
    const chip = chipById.get(s.chipId);
    return sum + (chip ? s.count * chip.value : 0);
  }, 0);
  const diff = expectedTotalValue - computed; // positive = AI undercounted

  // Allow exactly one chip denomination mismatch in either direction.
  if (diff === 0) {
    return { expected: expectedTotalValue, computed, adjustedStackId: null, adjustmentChips: 0 };
  }

  // Find a chip whose denomination matches |diff| (handles the case
  // where the AI missed/hallucinated a single chip). If multiple chip
  // denominations equal |diff| (rare), prefer the one whose stack is
  // the lowest-confidence — easiest to justify nudging.
  const adjChips = diff > 0 ? 1 : -1;
  const targetDenom = Math.abs(diff);

  // Candidate stacks: those whose chip denomination == targetDenom.
  // If adjChips == -1 we need a stack with count >= 1 to decrement.
  const candidates = stacks
    .map(s => ({ stack: s, chip: chipById.get(s.chipId) }))
    .filter(({ stack, chip }) => {
      if (!chip || chip.value !== targetDenom) return false;
      if (adjChips === -1 && stack.count < 1) return false;
      return true;
    })
    .sort((a, b) => a.stack.confidence - b.stack.confidence); // lowest confidence first

  if (candidates.length === 0) {
    return { expected: expectedTotalValue, computed, adjustedStackId: null, adjustmentChips: 0 };
  }

  const target = candidates[0].stack;
  const oldCount = target.count;
  target.count = Math.max(0, oldCount + adjChips);
  if (target.provenance) {
    target.provenance.totalValueAdjustedFrom = oldCount;
    target.provenance.finalCount = target.count;
    target.provenance.reasoning =
      (target.provenance.reasoning ? `${target.provenance.reasoning}; ` : '') +
      `total-value sanity check: adjusted ${oldCount} → ${target.count} to satisfy expected total ${expectedTotalValue}`;
  }
  return {
    expected: expectedTotalValue,
    computed,
    adjustedStackId: target.chipId,
    adjustmentChips: adjChips,
  };
}

// v5.62 — `loadActiveChipCountStrategy` removed alongside the per-stack
// pipeline it served. The whole-photo prompt is a single inline template
// in `runWholePhotoShot`. If we re-introduce a tuner for the new prompt
// later, we'll fetch the override here. Tuner table and feedback schema
// stay in place (still useful for accuracy tracking even without runtime
// override).

/** Run ONE whole-photo LLM call. Sends every chip selfie as a few-shot
 *  reference image alongside the target photo, asks Gemini to count
 *  chips per color in the target photo, parses a structured per-color
 *  response.
 *
 *  v5.62 — replaces the v5.59 per-stack pipeline (client-side stack
 *  detection + cropping + N per-stack LLM calls + 3 geometric methods
 *  + voting). That pipeline had a fatal failure mode in real-world
 *  photos: when the client-side white-stripe stack detector missed
 *  stacks, the downstream LLM was never called for them, so entire
 *  colors silently returned "0 chips" with no warning to the user.
 *  Lior caught this on May 15 ("after all your checks and improvements
 *  the results are ridiculous") — the test card found 1 of 6 stacks,
 *  the real-game flow found 0 of 5.
 *
 *  Whole-photo is structurally robust to "missed stack": the LLM SEES
 *  every stack in the photo at once, can't miss them via heuristic
 *  failure. Trade-off: slightly higher per-stack count variance
 *  (±1-2 chips on a 10-chip stack) versus the much worse "missing
 *  entire stacks" failure mode of the per-stack pipeline. Per Lior:
 *  "before there was some count error per stack, now its meaningless
 *  it doesn't find anything" — off-by-1 is acceptable, missing stacks
 *  is not.
 *
 *  Key improvement over v5.41's whole-photo predecessor: the user's
 *  chip selfies (added in v5.59) are sent as labelled few-shot reference
 *  images. The LLM sees "this is what the user calls a Red chip" right
 *  before being asked to count, which empirically gives 10-25pp accuracy
 *  on counting tasks per published research. */
async function runWholePhotoShot(args: {
  version: string;
  model: string;
  apiKey: string;
  imageBase64: string;
  imageMimeType: string;
  chips: ChipValue[];
  abortSignal?: AbortSignal;
  /** Telemetry context — passed straight to `chip_count_debug.context`. */
  debugContext: ChipCountDebugContext;
  /** Which attempt this is in the fallback chain (1-based). */
  attemptIndex: number;
  /** Total models in the chain — needed for the telemetry row. */
  totalModels: number;
}): Promise<{
  countsByColor: Map<string, SalvageEntry> | null;
  errorMsg: string;
  errorCode: PhotoChipCountErrorCode;
}> {
  const {
    version,
    model,
    apiKey,
    imageBase64,
    imageMimeType,
    chips,
    abortSignal,
    debugContext,
    attemptIndex,
    totalModels,
  } = args;

  const shotStart = Date.now();
  const chipColorsConfigured = chips.map(c => c.color);
  const chipsWithSelfiesCount = chips.filter(c => c.selfieBase64).length;
  const imageByteCount = imageBase64.length;

  const parts: Array<Record<string, unknown>> = [];

  const chipsWithSelfies = chips.filter(c => c.selfieBase64);
  const colorsList = chips.map(c => `"${c.color}"`).join(', ');

  if (chipsWithSelfies.length > 0) {
    parts.push({
      text: `You will see ${chipsWithSelfies.length} REFERENCE images (one per chip color the user has) followed by ONE TARGET photo. The reference images show what each chip color looks like for this user.\n\nReference images:`,
    });
    for (const chip of chipsWithSelfies) {
      parts.push({ text: `\n${chip.color} chip:` });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: chip.selfieBase64! } });
    }
    parts.push({ text: `\n\nTARGET photo (count chips of each color in this image):` });
  } else {
    parts.push({
      text: `You will see ONE photo of poker chips arranged in stacks by color. The user has these chip colors: ${colorsList}.`,
    });
  }

  parts.push({ inline_data: { mime_type: imageMimeType, data: imageBase64 } });

  // v5.62.3 — prompt simplified. The prior version used `<integer>` as a
  // literal placeholder inside the schema example, which some free-tier
  // Gemini variants treated as a string and echoed back unchanged. The
  // new version describes the schema with a worked example (real digits),
  // matches the responseSchema field types, and leaves no syntactic
  // ambiguity.
  // v6.4.1 — schema example uses VARIED counts (incl. a tall stack
  // and a missing color) instead of the prior 5/3/0/0/0/0 sequence.
  // The old example implicitly biased the model toward small numbers
  // by showing only small-or-zero values; tall stacks (15+) routinely
  // got capped at 10 in the wild. Now the example explicitly carries
  // a 14 and a 17 so the model sees "this schema CAN hold large
  // counts" before producing its own answer.
  const samplePattern: Array<{ n: number; conf: number }> = [
    { n: 7, conf: 92 },
    { n: 14, conf: 75 },
    { n: 0, conf: 100 },
    { n: 17, conf: 65 },
    { n: 3, conf: 95 },
    { n: 0, conf: 100 },
  ];
  const exampleCounts = chips.map((c, i) => {
    const { n, conf } = samplePattern[i % samplePattern.length];
    return `    { "color": ${JSON.stringify(c.color)}, "count": ${n}, "confidence": ${conf} }`;
  }).join(',\n');

  parts.push({
    text: `

Count how many chips of EACH color appear in the TARGET photo.

Counting strategy:
- The photo shows chips arranged in stacks, typically one stack per color, taken at an angled side view.
- For each color the user has (${colorsList}), find the stack of that color and count the chips in it.
- Count from BOTTOM to TOP, one chip at a time. Each visible edge ring = one chip.
- The TOPMOST chip's edge ring is partially hidden by its own top face — its face IS a chip, COUNT IT.
- The BOTTOMMOST chip's ring may merge into the surface shadow — if you can see its top rim, COUNT IT.
- When between two possible counts ("9 or 10 rings"), prefer the HIGHER count. Vision models systematically undercount; erring high cancels the bias.
- If a color does not appear in the target photo, return 0 for that color — DO NOT omit it from the output.
- Do NOT invent chips that aren't there.
- You MUST include an entry for EVERY color listed above, even if the count is 0.

Hard rules to prevent common failure modes:
- Stacks are NOT always 5 or 10 high. Real-world counts range from 1 to 25+. A stack visibly taller than your hand-width worth of chips is probably 12, 15, 17, or more — count the edges, don't round to 10.
- Do NOT use 10 as a "safe default" when you are unsure. If you cannot count a stack precisely, give your best honest estimate of the actual count (which might be 6, or 14, or 22). Returning 10 for a stack you didn't really count is treated as a hallucination and is worse than a slightly-off real count.
- Each stack must be counted INDEPENDENTLY. Do not let one stack's count influence another's. Two stacks that visibly differ in height MUST get different counts.
- Tall stacks (visibly 12+ chips) are the most common source of undercount errors. When you see one, slow down and count edges in groups of 5 from the bottom — do not cap your answer at 10.

Confidence per color (integer 0–100, REQUIRED for every entry):
- This is YOUR self-assessed certainty for THAT specific count. Be honest — do NOT default everything to 80.
- Use HIGH confidence (90–100) when you can see every chip edge cleanly AND you are sure of the count. Also use HIGH (95–100) when a color is clearly ABSENT from the photo (a verified zero).
- Use MEDIUM (60–80) when the count is plausible but you had to estimate one or two edges (occlusion, glare, motion blur).
- Use LOW (20–55) when the stack is partially hidden, very blurry, or you guessed because you could not count individual edges.
- Different colors MUST get different confidences in the same photo unless every stack is genuinely equally clear — a constant value across all colors is treated as a hallucination signal.

Output format — return ONLY a raw JSON object, no markdown fences, no prose before or after:
{
  "counts": [
${exampleCounts}
  ]
}

Replace the example numbers above with your real counts AND your real confidences. The "color" values MUST match the user's exact color names: ${colorsList}. Case differences are tolerated. Output ONLY the JSON object — nothing else.`,
  });

  const payload = {
    contents: [{ parts }],
    generationConfig: {
      temperature: 0.0,
      // v5.62.5 — bumped from 512 to 2048. Two reasons:
      //   1. Defense in depth: even if thinking somehow stays partially
      //      enabled (different model, future regression, schema
      //      mismatch), the actual JSON output still has room.
      //   2. With selfies + 6 colors the JSON body is ~250 chars
      //      (~80 tokens). 2048 is overkill for output but cheap.
      maxOutputTokens: 2048,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          counts: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                color: { type: 'STRING' },
                count: { type: 'INTEGER' },
                // v6.3.1 — per-color self-assessed confidence 0–100.
                // Optional in the schema (only "color" + "count" are
                // required) so a model that ignores it still parses,
                // but the prompt strongly encourages providing it
                // and we fall back to a neutral default if missing.
                confidence: { type: 'INTEGER' },
              },
              required: ['color', 'count'],
            },
          },
        },
        required: ['counts'],
      },
      // v5.62.5 — disable thinking. Without this, Gemini 2.5 Flash
      // consumes hundreds of tokens on internal reasoning BEFORE
      // emitting JSON; those tokens count against `maxOutputTokens`,
      // so the JSON gets cut off mid-string. Lior's v5.62.3 raw
      // response was literally `{"counts": [{"color": "White", "` —
      // a textbook truncation. Per Google's docs (Firebase AI Logic
      // > Thinking), `thinkingBudget: 0` disables thinking on both
      // Gemini 2.5 and Gemini 3 (the latter prefers `thinkingLevel`
      // but supports `thinkingBudget` for backwards-compat — the
      // important bit is "do not set BOTH or the request errors").
      // Counting chips in a single photo doesn't benefit from chain-
      // of-thought; the model needs to look + answer, not deliberate.
      thinkingConfig: {
        thinkingBudget: 0,
      },
    },
  };

  // Shared telemetry shim — every return path through this function
  // calls this exactly once. Fire-and-forget; never blocks.
  const logAttempt = (
    outcome: ChipCountDebugOutcome,
    fields: {
      errorMessage?: string;
      rawResponse?: string;
      finalCounts?: Record<string, number>;
      salvageStrategy?: number;
      httpStatus?: number;
    } = {},
  ): void => {
    void logChipCountAttempt({
      model,
      attemptIndex,
      totalModels,
      context: debugContext,
      outcome,
      errorMessage: fields.errorMessage,
      rawResponse: fields.rawResponse,
      finalCounts: fields.finalCounts,
      salvageStrategy: fields.salvageStrategy,
      httpStatus: fields.httpStatus,
      imageByteCount,
      chipColorsConfigured,
      selfiesAttached: chipsWithSelfiesCount,
      durationMs: Date.now() - shotStart,
    });
  };

  let response: Response;
  try {
    response = await proxyGeminiGenerateWithSignal(version, model, apiKey, payload, abortSignal);
  } catch (err) {
    if (abortSignal?.aborted) {
      logAttempt('cancelled');
      return { countsByColor: null, errorMsg: 'Cancelled', errorCode: 'cancelled' };
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[runWholePhotoShot] ${model} network error:`, msg);
    logAttempt('network', { errorMessage: msg });
    return { countsByColor: null, errorMsg: msg, errorCode: 'network' };
  }

  if (abortSignal?.aborted) {
    logAttempt('cancelled', { httpStatus: response.status });
    return { countsByColor: null, errorMsg: 'Cancelled', errorCode: 'cancelled' };
  }

  if (!response.ok) {
    let errorMsg = `HTTP ${response.status}`;
    let bodyText = '';
    try {
      bodyText = await response.text();
      const body = JSON.parse(bodyText) as { error?: { message?: string } };
      if (body?.error?.message) errorMsg = body.error.message;
    } catch { /* keep status; bodyText may still be populated */ }
    console.warn(`[runWholePhotoShot] ${model} HTTP error:`, errorMsg);
    // v6.4.1 — flag 429s specifically so the retry loop doesn't burn
    // a second attempt against a quota wall it can't move. 429 from
    // Gemini = `RESOURCE_EXHAUSTED` / "exceeded your current quota"
    // — the second attempt will fail identically. Save the user
    // ~1.5s of pointless wait and surface the quota message instead
    // of a generic "model busy".
    const isQuota = response.status === 429
      || /quota|RESOURCE_EXHAUSTED|rate.?limit/i.test(errorMsg);
    const errorCode: PhotoChipCountErrorCode = isQuota ? 'quotaExceeded' : 'httpError';
    logAttempt(isQuota ? 'quotaExceeded' : 'httpError', {
      errorMessage: errorMsg,
      rawResponse: bodyText,
      httpStatus: response.status,
    });
    return { countsByColor: null, errorMsg, errorCode };
  }

  let raw = '';
  try {
    const data = await response.json();
    raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[runWholePhotoShot] ${model} response.json() failed:`, msg);
    logAttempt('parseFailed', {
      errorMessage: `response.json() failed: ${msg}`,
      httpStatus: response.status,
    });
    return {
      countsByColor: null,
      errorMsg: `Bad response from AI proxy: ${msg}`,
      errorCode: 'parseFailed',
    };
  }

  // Expose raw response for live debugging — `window.__lastChipRaw` is
  // readable from any DevTools console / mobile remote inspector. Cheap
  // and removes the "what did the AI actually return?" question when
  // diagnosing parse failures in production.
  try {
    (window as unknown as { __lastChipRaw?: { model: string; raw: string; at: string } }).__lastChipRaw = {
      model, raw, at: new Date().toISOString(),
    };
  } catch { /* SSR / restricted contexts */ }

  const validColors = chips.map(c => c.color.trim().toLowerCase());
  const salvage = extractChipCounts(raw, validColors);

  if (salvage && salvage.counts.size > 0) {
    // Telemetry `final_counts` stays `Record<string, number>` (the
    // existing chip_count_debug schema). Flatten SalvageEntry → count
    // for that log row; full confidence info stays in-memory for the
    // result builder downstream.
    const finalCountsFlat: Record<string, number> = {};
    for (const [color, entry] of salvage.counts) {
      finalCountsFlat[color] = entry.count;
    }
    logAttempt('success', {
      rawResponse: raw,
      finalCounts: finalCountsFlat,
      salvageStrategy: salvage.strategy,
      httpStatus: response.status,
    });
    return { countsByColor: salvage.counts, errorMsg: '', errorCode: 'httpError' };
  }

  // All recovery strategies failed. Surface the first 250 chars of the
  // raw response in the error message so the user can screenshot and
  // share what Gemini actually returned. This is the single most
  // important piece of debugging info we can hand them — without it
  // every "parse failed" is unactionable.
  const excerpt = raw.length === 0
    ? '(empty response)'
    : raw.length > 250
      ? raw.slice(0, 250) + '…'
      : raw;
  console.warn(`[runWholePhotoShot] ${model} no salvageable counts. raw:`, raw.slice(0, 1000));
  logAttempt('parseFailed', {
    errorMessage: 'No salvageable counts in response',
    rawResponse: raw,
    httpStatus: response.status,
  });
  return {
    countsByColor: null,
    errorMsg: `[${model}] ${excerpt}`,
    errorCode: 'parseFailed',
  };
}

/** Multi-strategy salvager for Gemini's chip-count response.
 *
 *  Returns the largest map of color→count we can recover plus the index
 *  of the strategy that won (1..5), or null if literally nothing usable
 *  is in the text. Designed so the photo flow succeeds even when Gemini
 *  ignores `responseSchema` and emits prose, markdown-fenced JSON,
 *  broken JSON, or plain-text lists.
 *
 *  Strategies run in order of strictness:
 *    1. JSON.parse on the raw text
 *    2. JSON.parse on text stripped of ```...``` fences
 *    3. JSON.parse on the first balanced {...} block
 *    4. Regex scan for `"color": "X", "count": N` pairs (handles
 *       truncated/malformed JSON where step 1-3 throw)
 *    5. Plain-text scan for `colorName: N` / `colorName = N` /
 *       `colorName - N` / `- colorName N` lines, restricted to the
 *       valid color list (so we don't pick up unrelated digits).
 *
 *  The first strategy that yields at least ONE recognized color wins.
 *  The strategy index is returned so we can log it to the telemetry
 *  table — across hundreds of attempts we'll see which strategies are
 *  actually doing the work and trim/tighten the rest. */
/** One per-color entry from the salvager. `confidence` is the model's
 *  self-assessed 0–100 certainty for THIS count (v6.3.1+). `null` when
 *  the salvager can't recover it (e.g. plain-text strategy 5, or models
 *  that ignored the field). Consumers must fall back to a neutral
 *  default rather than treating null as 0. */
export interface SalvageEntry {
  count: number;
  confidence: number | null;
}

export interface SalvageResult {
  counts: Map<string, SalvageEntry>;
  strategy: number;
}

/** Clamp + round + sanity-check a candidate confidence value. Returns
 *  `null` for anything non-numeric or out of range so callers know to
 *  fall back. */
function normalizeConfidence(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 0 || rounded > 100) return null;
  return rounded;
}

export function extractChipCounts(raw: string, validColors: string[]): SalvageResult | null {
  if (!raw || raw.trim().length === 0) return null;

  const validSet = new Set(validColors);

  const tryParseObject = (text: string): Map<string, SalvageEntry> | null => {
    let obj: unknown;
    try {
      obj = JSON.parse(text);
    } catch {
      return null;
    }
    if (!obj || typeof obj !== 'object') return null;
    const counts = (obj as { counts?: unknown }).counts;
    if (!Array.isArray(counts)) return null;
    const m = new Map<string, SalvageEntry>();
    for (const item of counts) {
      if (!item || typeof item !== 'object') continue;
      const colorRaw = (item as { color?: unknown }).color;
      const countRaw = (item as { count?: unknown }).count;
      const confRaw = (item as { confidence?: unknown }).confidence;
      if (typeof colorRaw !== 'string') continue;
      const color = colorRaw.trim().toLowerCase();
      const n = Number(countRaw);
      if (!Number.isFinite(n) || n < 0) continue;
      m.set(color, {
        count: Math.floor(n),
        confidence: normalizeConfidence(confRaw),
      });
    }
    return m.size > 0 ? m : null;
  };

  // Strategy 1: raw
  let result = tryParseObject(raw);
  if (result) return { counts: result, strategy: 1 };

  // Strategy 2: strip markdown fences (```json … ``` or ``` … ```)
  if (raw.includes('```')) {
    const fenceMatch = raw.match(/```(?:json|JSON)?\s*([\s\S]*?)\s*```/);
    if (fenceMatch && fenceMatch[1]) {
      result = tryParseObject(fenceMatch[1].trim());
      if (result) return { counts: result, strategy: 2 };
    }
  }

  // Strategy 3: first balanced {...} block
  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    result = tryParseObject(raw.slice(firstBrace, lastBrace + 1));
    if (result) return { counts: result, strategy: 3 };
  }

  // Strategy 4: regex-extract "color": "X", "count": N pairs even from
  // broken/truncated JSON. Order of color/count keys doesn't matter —
  // we run a single forward sweep so each pair is matched once. We
  // intentionally do NOT try to also salvage `confidence` here: the
  // truncated/garbled responses this strategy targets are exactly the
  // ones where a confidence value would be meaningless. Entries from
  // this path get `confidence: null` and fall back to the consumer's
  // default.
  const pairRe = /"color"\s*:\s*"([^"]+)"\s*,?\s*"count"\s*:\s*(-?\d+)/gi;
  const salvaged = new Map<string, SalvageEntry>();
  let pm: RegExpExecArray | null;
  while ((pm = pairRe.exec(raw)) !== null) {
    const color = pm[1].trim().toLowerCase();
    const n = parseInt(pm[2], 10);
    if (color && Number.isFinite(n) && n >= 0) {
      salvaged.set(color, { count: n, confidence: null });
    }
  }
  // Also handle the reverse key order (count before color)
  const pairReReverse = /"count"\s*:\s*(-?\d+)\s*,?\s*"color"\s*:\s*"([^"]+)"/gi;
  while ((pm = pairReReverse.exec(raw)) !== null) {
    const color = pm[2].trim().toLowerCase();
    const n = parseInt(pm[1], 10);
    if (color && Number.isFinite(n) && n >= 0 && !salvaged.has(color)) {
      salvaged.set(color, { count: n, confidence: null });
    }
  }
  if (salvaged.size > 0) return { counts: salvaged, strategy: 4 };

  // Strategy 5: plain-text scan. Lines like "white: 5", "red = 3",
  // "* black - 0", "Blue 7 chips". We only accept matches where the
  // color is in `validColors` so unrelated digits in prose don't
  // pollute the result. Number must immediately follow the color
  // separator (skipping at most a colon/equals/dash and whitespace).
  // No confidence available from this format — consumer defaults.
  const textPairs = new Map<string, SalvageEntry>();
  // First normalize: split on lines, also on commas/semicolons so
  // single-line lists still hit.
  const tokens = raw.split(/[\n,;]+/);
  for (const token of tokens) {
    // Try patterns: "color: N", "color = N", "color - N", "color is N",
    // "color N" (last is greedy — only accept if exactly one number)
    const m = token.match(/(?:^|[^a-zA-Z])([a-zA-Z]+(?:[\s-][a-zA-Z]+)?)\s*(?::|=|-|is|equals)?\s*(\d+)/i);
    if (!m) continue;
    const color = m[1].trim().toLowerCase();
    if (!validSet.has(color)) continue;
    const n = parseInt(m[2], 10);
    if (!Number.isFinite(n) || n < 0) continue;
    if (!textPairs.has(color)) {
      textPairs.set(color, { count: n, confidence: null });
    }
  }
  if (textPairs.size > 0) return { counts: textPairs, strategy: 5 };

  return null;
}

/** Whole-photo call with the chip-count model chain. v6.4.1: chain
 *  is now a single model (gemini-3-flash-preview) tried up to
 *  1+CHIP_COUNT_PRIMARY_RETRY times. Per-model retry is gated on
 *  TRANSIENT failure codes (503/504/network/parseFailed) — we don't
 *  burn quota retrying a permanent 401/403 or a successful response
 *  with bad data. Returns the first attempt that produced a valid
 *  counts map. */
async function runWholePhotoWithFallback(args: {
  imageBase64: string;
  imageMimeType: string;
  chips: ChipValue[];
  apiKey: string;
  abortSignal?: AbortSignal;
  onProgress?: (model: string, attempt: number) => void;
  debugContext: ChipCountDebugContext;
}): Promise<{
  countsByColor: Map<string, SalvageEntry> | null;
  modelUsed: string | null;
  attempts: number;
  errorMsg: string;
  errorCode: PhotoChipCountErrorCode;
}> {
  let lastMsg = '';
  let lastCode: PhotoChipCountErrorCode = 'httpError';
  let attempt = 0;

  // Build the actual attempt sequence: each entry in CHIP_COUNT_MODELS
  // expanded by its retry budget. With the v6.4.1 single-model chain
  // and retry=1 this is [primary, primary-retry] — total 2 attempts.
  const attemptPlan: Array<{ version: string; model: string; isRetry: boolean }> = [];
  for (const m of CHIP_COUNT_MODELS) {
    attemptPlan.push({ ...m, isRetry: false });
    for (let r = 0; r < CHIP_COUNT_PRIMARY_RETRY; r++) {
      attemptPlan.push({ ...m, isRetry: true });
    }
  }
  const totalAttempts = attemptPlan.length;

  for (const { version, model, isRetry } of attemptPlan) {
    attempt++;
    if (args.abortSignal?.aborted) {
      return { countsByColor: null, modelUsed: null, attempts: attempt, errorMsg: 'Cancelled', errorCode: 'cancelled' };
    }

    // Backoff between retries of the same model so we don't pound a
    // momentarily-overloaded endpoint.
    if (isRetry && CHIP_COUNT_PRIMARY_RETRY_DELAY_MS > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, CHIP_COUNT_PRIMARY_RETRY_DELAY_MS);
        args.abortSignal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      if (args.abortSignal?.aborted) {
        return { countsByColor: null, modelUsed: null, attempts: attempt, errorMsg: 'Cancelled', errorCode: 'cancelled' };
      }
    }

    args.onProgress?.(model, attempt);
    const out = await runWholePhotoShot({
      version,
      model,
      apiKey: args.apiKey,
      imageBase64: args.imageBase64,
      imageMimeType: args.imageMimeType,
      chips: args.chips,
      abortSignal: args.abortSignal,
      debugContext: args.debugContext,
      attemptIndex: attempt,
      totalModels: totalAttempts,
    });
    if (out.countsByColor) {
      return { countsByColor: out.countsByColor, modelUsed: model, attempts: attempt, errorMsg: '', errorCode: 'httpError' };
    }
    lastMsg = out.errorMsg;
    lastCode = out.errorCode;

    // Stop retrying on cancellation or quota — neither is fixable
    // by a second attempt. (missingImage / noChipsConfig are caught
    // before this loop runs, so they can't appear here.)
    if (out.errorCode === 'cancelled' || out.errorCode === 'quotaExceeded') {
      break;
    }
  }
  return { countsByColor: null, modelUsed: null, attempts: attempt, errorMsg: lastMsg, errorCode: lastCode };
}

export async function countChipsFromPhoto(
  input: CountChipsFromPhotoInput,
): Promise<PhotoChipCountResult> {
  const { imageBase64, mimeType, chipValues, expectedTotalValue, abortSignal, onProgress } = input;
  // Context auto-detection so we don't need every call site to thread
  // the tag explicitly: the live-game flow (ChipEntryScreen) always
  // passes `expectedTotalValue` (rebuys × chipsPerRebuy); the Settings
  // test card never does. If the caller passes `debugContext`
  // explicitly, respect that — but the default is auto-derived.
  const debugContext: ChipCountDebugContext =
    input.debugContext
    ?? (typeof expectedTotalValue === 'number' && expectedTotalValue > 0 ? 'live-game' : 'settings-test');

  if (!imageBase64) {
    return emptyChipCountResult('Missing image data', 'missingImage');
  }
  if (chipValues.length === 0) {
    return emptyChipCountResult('No chip values configured for this group', 'noChipsConfig');
  }

  const orderedChips: ChipValue[] = [...chipValues].sort((a, b) => a.value - b.value);
  const chipById = new Map(orderedChips.map(c => [c.id, c]));
  const apiKey = getSettings()?.geminiApiKey || '';

  // v5.62 — whole-photo single LLM call. Previously this function dispatched
  // through a per-stack pipeline (detectStackRegions → cropToRegion ×N →
  // runSingleStackShot ×N + geometricChipCount ×N + combineLLMAndGeometry).
  // The stack-detection step was too fragile in real-world photos: when it
  // missed stacks (which it did often — kitchen counters, varied lighting,
  // short stacks), entire chip colors silently returned 0 with no warning.
  // Whole-photo trades "off-by-1 per stack" for "never miss a stack" —
  // empirically the right trade.
  //
  // Progress reporting uses the legacy `attempting` phase (which the modal
  // already handles cleanly as "asking model X…"). The per-stack `counting-
  // stacks` phase with stackIndex/stackTotal is no longer used since there
  // are no per-stack subcalls.
  onProgress?.({
    phase: 'attempting',
    model: CHIP_COUNT_MODELS[0].model,
    modelDisplay: MODEL_DISPLAY_NAMES[CHIP_COUNT_MODELS[0].model] || CHIP_COUNT_MODELS[0].model,
    attempt: 0,
    totalModels: CHIP_COUNT_MODELS.length,
  });
  if (abortSignal?.aborted) return emptyChipCountResult('Cancelled', 'cancelled');

  const result = await runWholePhotoWithFallback({
    imageBase64,
    imageMimeType: mimeType,
    chips: orderedChips,
    apiKey,
    abortSignal,
    debugContext,
    onProgress: (model, attempt) => onProgress?.({
      phase: 'attempting',
      model,
      modelDisplay: MODEL_DISPLAY_NAMES[model] || model,
      attempt: attempt - 1,
      totalModels: CHIP_COUNT_MODELS.length,
    }),
  });

  if (abortSignal?.aborted) return emptyChipCountResult('Cancelled', 'cancelled');
  if (!result.countsByColor) {
    return emptyChipCountResult(result.errorMsg || 'AI count failed', result.errorCode);
  }

  // Build PhotoChipCountStack[] from the per-color count map, preserving
  // the canonical small→high chip order so the UI rows line up.
  //
  // v6.3.1 — per-color confidence comes from the AI itself (new
  // `confidence` field in the response schema). If the model omitted
  // the field (older models, plain-text salvage, regex salvage on
  // truncated JSON) we fall back to 60% — a neutral "we don't know"
  // value that's high enough not to gate the auto-apply flow but low
  // enough to signal uncertainty to the user. The old fixed 80/45
  // heuristic was a placeholder pretending to be a signal; this
  // replaces it with actual model self-assessment when available.
  const FALLBACK_CONFIDENCE = 60;
  const stacks: PhotoChipCountStack[] = orderedChips.map((chip, idx) => {
    const entry = result.countsByColor!.get(chip.color.trim().toLowerCase());
    const count = entry?.count ?? 0;
    const confidence = entry?.confidence ?? FALLBACK_CONFIDENCE;
    return {
      position: idx + 1,
      chipId: chip.id,
      color: chip.color,
      count,
      confidence,
      provenance: {
        llmCount: count,
        geometryBottomChip: null,
        geometryGradientCount: null,
        geometrySharedCal: null,
        finalCount: count,
        finalConfidence: confidence,
        reasoning: entry?.confidence !== null && entry?.confidence !== undefined
          ? `whole-photo LLM count + self-assessed confidence via ${result.modelUsed}`
          : `whole-photo LLM count via ${result.modelUsed} (no AI confidence, fallback ${FALLBACK_CONFIDENCE})`,
      },
    };
  });

  // Total-value sanity check: when expected total is provided (live game
  // flow), adjust the lowest-confidence stack by ±1 chip if the sum is
  // off by exactly one chip denomination.
  let totalValueCheckResult: PhotoChipCountResult['totalValueCheckResult'] = null;
  if (typeof expectedTotalValue === 'number' && expectedTotalValue > 0) {
    onProgress?.({
      phase: 'reconciling-totals',
      model: result.modelUsed || '',
      modelDisplay: result.modelUsed ? (MODEL_DISPLAY_NAMES[result.modelUsed] || result.modelUsed) : '',
      attempt: result.attempts,
      totalModels: CHIP_COUNT_MODELS.length,
    });
    totalValueCheckResult = applyTotalValueSanityCheck(stacks, chipById, expectedTotalValue);
  }

  const totalValue = stacks.reduce((sum, s) => {
    const chip = chipById.get(s.chipId);
    return sum + (chip ? s.count * chip.value : 0);
  }, 0);

  // Overall confidence (v6.3.1): plain unweighted average across all
  // colors. Each color is one independent assessment by the AI, so
  // count-weighting (the old policy) blends two concerns and ends up
  // hiding low-confidence rare colors behind high-confidence common
  // ones. Floor 0 / cap 95 — never silently claim 100% even if the
  // AI does, but allow honest high confidence to shine through (the
  // old 85 cap was a placeholder that suppressed real signal).
  let overallConfidence: number;
  if (stacks.length === 0) {
    overallConfidence = 0;
  } else {
    const sum = stacks.reduce((acc, s) => acc + s.confidence, 0);
    overallConfidence = clamp(Math.round(sum / stacks.length), 0, 95);
  }

  return {
    stacks,
    overallConfidence,
    totalValue,
    modelUsed: result.modelUsed || CHIP_COUNT_MODELS[0].model,
    shotsUsed: 1,
    recountStackIds: stacks.filter(s => s.confidence < 70).map(s => s.chipId),
    totalValueCheckResult,
  };
}

function emptyChipCountResult(
  error: string,
  errorCode: PhotoChipCountErrorCode,
): PhotoChipCountResult {
  return {
    stacks: [],
    overallConfidence: 0,
    totalValue: 0,
    modelUsed: CHIP_COUNT_MODELS[0].model,
    error,
    errorCode,
  };
}

// ─── Period Recap (Wrapped) AI Narrative ─────────────────────────────────────

export const generatePeriodRecapAI = async (recap: {
  title: string;
  shortLabel: string;
  gamesCount: number;
  totalPot?: number;
  avgPotPerGame?: number;
  avgPlayersPerGame?: number;
  podium: Array<{ playerName: string; profit: number; gamesPlayed: number; winRate: number }>;
  allRanked: Array<{ playerName: string; profit: number; gamesPlayed: number; winRate: number; totalRebuys: number }>;
  records?: Array<{ icon: string; title: string; badge?: string; description: string }>;
  stories?: Array<{ icon: string; title: string; badge?: string; description: string }>;
  regularPlayersSummary?: Array<{ playerName: string; gamesPlayed: number; profit: number; winRate: number; totalRebuys: number; status: string }>;
  awards: {
    sniper?: { playerName: string; winRate: number; wins: number; games: number };
    bigHit?: { playerName: string; profit: number; date: string };
    hotStreak?: { playerName: string; streak: number };
    fourthAward?: { title: string; playerName: string; subtitle: string };
    atm?: { playerName: string; totalRebuys: number; avgRebuys?: number; totalInvested: number; profit?: number };
  };
}): Promise<{ text: string; model: string }> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_API_KEY');

  const standingsLines = recap.allRanked
    .map((p, idx) => `${idx + 1}. ${p.playerName}: ${p.profit >= 0 ? '+' : ''}₪${p.profit} (${p.gamesPlayed} מש׳, ${p.winRate}% ניצחון, ${p.totalRebuys} כניסות)`)
    .join('\n');

  const regularSummaryLines = (recap.regularPlayersSummary || [])
    .map(p => `- ${p.playerName}: ${p.status}`)
    .join('\n');

  const awardsLines: string[] = [];
  if (recap.awards.sniper) {
    awardsLines.push(`- צלף התקופה: ${recap.awards.sniper.playerName} (${recap.awards.sniper.winRate}% ניצחון — ${recap.awards.sniper.wins}/${recap.awards.sniper.games})`);
  }
  if (recap.awards.bigHit) {
    awardsLines.push(`- המכה הגדולה: ${recap.awards.bigHit.playerName} (+₪${recap.awards.bigHit.profit} בערב אחד, ${recap.awards.bigHit.date})`);
  }
  if (recap.awards.fourthAward) {
    awardsLines.push(`- ${recap.awards.fourthAward.title}: ${recap.awards.fourthAward.playerName} (${recap.awards.fourthAward.subtitle})`);
  } else if (recap.awards.hotStreak) {
    awardsLines.push(`- הרצף החם: ${recap.awards.hotStreak.playerName} (${recap.awards.hotStreak.streak} ניצחונות רצופים)`);
  }
  if (recap.awards.atm) {
    const atmProfit = (recap.awards.atm as { profit?: number }).profit;
    const profitStr = atmProfit !== undefined
      ? `, שורה תחתונה: ${atmProfit >= 0 ? '+' : ''}₪${atmProfit.toLocaleString('he-IL')}`
      : '';
    const avgRebuys = (recap.awards.atm as { avgRebuys?: number }).avgRebuys;
    const avgStr = avgRebuys !== undefined
      ? `ממוצע ${avgRebuys} קניות למשחק (סה״כ ${recap.awards.atm.totalRebuys} כניסות)`
      : `${recap.awards.atm.totalRebuys} קניות`;
    awardsLines.push(`- מלך הריבאי והאקשן: ${recap.awards.atm.playerName} (${avgStr}, ₪${recap.awards.atm.totalInvested.toLocaleString('he-IL')} הושקעו${profitStr})`);
  }

  const recordsLines: string[] = (recap.records || []).map(
    r => `- ${r.icon} ${r.title}${r.badge ? ` [${r.badge}]` : ''}: ${r.description}`
  );

  const storiesLines: string[] = (recap.stories || []).map(
    s => `- ${s.icon} ${s.title}${s.badge ? ` [${s.badge}]` : ''}: ${s.description}`
  );

  const prompt = `אתה פרשן הפוקר הבכיר של מועדון חברים ישראלי. כתוב טור פרשנות עומק אישי, שנון וטקטי עבור "${recap.title}" (${recap.shortLabel}).

דגש קריטי: הקוראים כבר רואים לנגד עיניהם את כרטיסי הפודיום, שיאי התקופה וסיפורי התנודות!
אל תחזור על אותם נתונים, רשימת זכיות או מספרים יבשים שכבר מופיעים בכרטיסים!
תפקידך להביא "מאחורי הקלעים" וערך מוסף אמיתי — ניתוח טקטי, פסיכולוגי ואנושי מעמיק שלא רואים בטבלה.

רשימת כל שחקני המועדון הקבועים בתקופה זו (חובה לשלב את כולם בטור!):
${regularSummaryLines || standingsLines}

${recordsLines.length > 0 ? `שיאים וציוני דרך שנרשמו:\n${recordsLines.join('\n')}\n` : ''}
${storiesLines.length > 0 ? `סיפורי מפתח ותנודות:\n${storiesLines.join('\n')}\n` : ''}
${awardsLines.length > 0 ? `תארים נוספים:\n${awardsLines.join('\n')}\n` : ''}
${buildTraitBlock(recap.allRanked.map(p => p.playerName))}

הנחיות:
• שלב בטבעיות את כל השחקנים הקבועים הפעילים ברשימה (הצלחות, משמעת, תנודתיות, קאמבקים, היעדרויות), ושלב אבחנה אישית מתוך תכונות השחקנים רק כשהיא באמת מוסיפה תבלין חד (בלי להשתלט על הטור).
• התעלם משחקן מזדמן ששיחק משחק בודד בכל השנה (אלא אם קבע שיא מועדון היסטורי בטופ 3 כל הזמנים).
• מבנה (3 פסקאות קולעות, 130–170 מילים סה״כ):
  1. דינמיקה וסגנונות משחק: התנגשות הסגנונות בשולחן (מי ייצר אקשן, מי שמר על סבלנות ברזל).
  2. פסיכולוגיה ואגו: הלחץ על המובילים, מאבקי יוקרה ומי שחרר רסן.
  3. מבט טקטי קדימה: טיפ חד או עקיצה חברית לשחקנים בתקופה קשה, אזהרה למובילים, והימור מפתיע להמשך.
• עברית חיה ושנונה, ללא כותרות, מספור, כוכביות או אזכור גודל קופות.`;

  const result = await callWithFallback({
    prompt,
    apiKey,
    maxOutputTokens: 8192,
    label: `Period Recap (${recap.shortLabel})`,
  });

  const cleaned = result.text
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/^#{1,3}\s+/gm, '')
    .trim();

  return { text: cleaned, model: result.model };
};

// ─── Period Outlook (Forward-Looking Preview) AI Narrative ───────────────────

export const generatePeriodOutlookAI = async (outlook: {
  title: string;
  shortLabel: string;
  monthName: string;
  year: number;
  isHalfFinale: boolean;
  isYearFinale: boolean;
  expectedGameNightsCount: number;
  halfLabel: string;
  yearLabel: string;
  aiContextSummary: {
    regularsLines: string[];
    battlesLines: string[];
    milestonesLines: string[];
    finaleLines: string[];
    monthSoFarLines?: string[];
  };
  allPlayerNames: string[];
}): Promise<{ text: string; model: string }> => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_API_KEY');

  const { regularsLines, battlesLines, milestonesLines, finaleLines, monthSoFarLines } = outlook.aiContextSummary;
  const isLive = Array.isArray(monthSoFarLines) && monthSoFarLines.length > 0;

  const finaleContext = outlook.isYearFinale
    ? `אירוע שיא: חודש ${outlook.monthName} הוא חודש נעילת עונת ${outlook.year} ונעילת ${outlook.halfLabel}! בסוף החודש יוכתרו רשמית אלוף העונה ואלוף החציון.`
    : outlook.isHalfFinale
      ? `אירוע שיא: חודש ${outlook.monthName} הוא חודש נעילת ${outlook.halfLabel}! בסוף החודש יוכתר רשמית אלוף החציון וייסגר הפודיום.`
      : `חודש ${outlook.monthName} יוצא לדרך עם כ-${outlook.expectedGameNightsCount} ערבי משחק צפויים ומאבקי מיקום פתוחים.`;

  // Inject previous year / previous half summary when opening January or July
  let openingPeriodRecap = '';
  const monthIdx = HEBREW_MONTHS.indexOf(outlook.monthName);
  if (monthIdx === 0 || monthIdx === 6) {
    try {
      const completedGames = getAllGames().filter(g => g.status === 'completed');
      const allGPs = getAllGamePlayers();
      const targetPrevYear = monthIdx === 0 ? outlook.year - 1 : outlook.year;
      const prevGames = completedGames.filter(g => {
        const d = new Date(g.date || g.createdAt);
        if (monthIdx === 0) return d.getFullYear() === targetPrevYear;
        return d.getFullYear() === targetPrevYear && d.getMonth() < 6;
      });
      if (prevGames.length >= 3) {
        const prevIds = new Set(prevGames.map(g => g.id));
        const byPlayer = new Map<string, { name: string; profit: number; games: number }>();
        for (const gp of allGPs) {
          if (!prevIds.has(gp.gameId)) continue;
          const cur = byPlayer.get(gp.playerId) || { name: gp.playerName, profit: 0, games: 0 };
          cur.profit += gp.profit;
          cur.games += 1;
          byPlayer.set(gp.playerId, cur);
        }
        const top3 = [...byPlayer.values()]
          .filter(x => x.games >= 3)
          .sort((a, b) => b.profit - a.profit)
          .slice(0, 3)
          .map((x, i) => `${i + 1}. ${x.name} (${x.profit >= 0 ? '+' : ''}₪${Math.round(x.profit)})`)
          .join(', ');
        if (top3) {
          const prevTitle = monthIdx === 0 ? `עונת ${targetPrevYear}` : formatHebrewHalf(1, targetPrevYear);
          openingPeriodRecap = `\n🏆 סיכום ${prevTitle} שנסגרה (${prevGames.length} משחקים) — אלוף ופודיום: ${top3}\n`;
        }
      }
    } catch { /* non-blocking */ }
  }

  const prompt = `אתה פרשן הפוקר הבכיר של מועדון חברים ישראלי. כתוב טור פתיחה ותחזית אסטרטגית, שנונה ודרמטית עבור "${outlook.title}" (${outlook.shortLabel}).

${finaleContext}${openingPeriodRecap}
${isLive ? `\n⏱️ החודש כבר בעיצומו! כתוב את הטור כפרשנות אמצע-חודש על מה שכבר קרה ועל מה שנשאר — לא כאילו החודש עוד לא התחיל. הטבלאות והפערים שלהלן כבר כוללים את המשחקים ששוחקו החודש. מה קרה החודש עד כה:\n${monthSoFarLines!.join('\n')}\n` : ''}

דגש קריטי: הקוראים כבר רואים מולם את כרטיסי המספרים, פערי העקיפות ורשימת היעדים.
אל תשחזר רשימת מספרים יבשה — תפקידך להכניס אווירה של מתח חיובי, לנתח את הדינמיקה הפסיכולוגית לקראת החודש הקרוב, מי תחת לחץ בפסגה, מי אורב בעמדת זינוק, ומי חייב קאמבק.

תמונת המצב של שחקני המועדון הקבועים בכניסה לחודש:
${regularsLines.join('\n')}

${finaleLines.length > 0 ? `מוקדי ההכרעה של נעילת התקופה:\n${finaleLines.join('\n')}\n` : ''}
${battlesLines.length > 0 ? `קרבות עקיפה ומהפכים על הכוונת:\n${battlesLines.join('\n')}\n` : ''}
${milestonesLines.length > 0 ? `שיאים ואבני דרך בהישג יד החודש:\n${milestonesLines.join('\n')}\n` : ''}
${buildTraitBlock(outlook.allPlayerNames)}

הנחיות כתיבה:
1. התייחסות רחבה ומאוזנת לשחקנים הקבועים — שלב בטבעיות את המובילים, הדולקים אחריהם, ושחקנים שמחפשים מהפך חיובי או שבירת שיא, והיעזר בתכונות השחקנים כתבלין טבעי כשזה מוסיף.
2. מבנה הטור (2–3 פסקאות קולעות, כ-120–155 מילים סה"כ):
   - פסקה 1: אווירת הכניסה לחודש ${outlook.monthName}${outlook.isHalfFinale ? ' והמתח של חודש ההכרעה' : ''}, המאבק על הפסגה והלחץ על המובילים.
   - פסקה 2: הקרבות הצמודים בשיפולי הפודיום, המרדפים בטבלת העונה/כל הזמנים ואבני הדרך האישיות שעל הפרק.
   - פסקה 3: הימור הפרשן — מי עשוי להפתיע ולגנוב את ההצגה החודש, וטיפ טקטי חד לחבר'ה לפני שהקלפים מחולקים.
3. סגנון: עברית חיה, קולחת, הומור פוקר חברי, ללא כותרות, מספור או כוכביות.`;

  const result = await callWithFallback({
    prompt,
    apiKey,
    maxOutputTokens: 8192,
    label: `Period Outlook (${outlook.shortLabel})`,
  });

  const cleaned = result.text
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/^#{1,3}\s+/gm, '')
    .trim();

  return { text: cleaned, model: result.model };
};


