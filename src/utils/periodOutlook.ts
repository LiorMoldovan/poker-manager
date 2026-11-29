import { Game, GamePlayer, Player } from '../types';
import { getAllGames, getAllGamePlayers, getAllPlayers, getSettings } from '../database/storage';
import { HEBREW_MONTHS, isMonthEffectivelyCompleted } from './periodRecap';
import { nextCareerGameMilestone } from './milestones';

export interface OutlookStandingEntry {
  playerId: string;
  playerName: string;
  profit: number;
  gamesPlayed: number;
  wins: number;
  winRate: number;
  avgProfit: number;
  rank: number;
  gapToAbove: number | null;
  gapToLeader: number;
}

export interface OutlookBattle {
  id: string;
  icon: string;
  tableScope: 'half' | 'year' | 'all_time';
  tableLabel: string;
  title: string;
  badge: string;
  badgeVariant: 'amber' | 'blue' | 'purple' | 'green' | 'red';
  chaserId: string;
  chaserName: string;
  targetId: string;
  targetName: string;
  gap: number;
  targetRank: number;
  description: string;
}

export interface OutlookMilestone {
  id: string;
  icon: string;
  type: 'monthly_record' | 'career_games' | 'career_profit' | 'streak' | 'win_milestone' | 'venue_edge';
  title: string;
  playerName?: string;
  playerId?: string;
  badge: string;
  badgeVariant: 'gold' | 'green' | 'blue' | 'purple' | 'amber';
  description: string;
  priority: number;
}

export interface PersonalOutlookMission {
  id: string;
  icon: string;
  title: string;
  badge: string;
  description: string;
}

export interface PersonalOutlookSummary {
  playerId: string;
  playerName: string;
  halfRank: number | null;
  halfProfit: number;
  yearRank: number | null;
  yearProfit: number;
  allTimeRank: number | null;
  allTimeProfit: number;
  bestHistoricalMonthProfit: number;
  targetMonthAvgProfit: number | null;
  targetMonthGamesCount: number;
  missions: PersonalOutlookMission[];
}

export interface HistoricalMonthBenchmark {
  rank: number;
  playerName: string;
  monthLabel: string;
  profit: number;
  games: number;
}

export interface FinaleSpotlightTable {
  scope: 'half' | 'year';
  title: string;
  subtitle: string;
  gamesCount: number;
  activeThreshold: number;
  leader: OutlookStandingEntry | null;
  contenders: OutlookStandingEntry[]; // top 6 active players
  headlineBattle: string;
}

export interface PeriodOutlookData {
  periodKey: string;              // e.g. 'outlook_2026-12'
  year: number;
  month: number;                  // 1..12
  monthName: string;              // e.g. 'דצמבר'
  title: string;                  // e.g. 'לקראת חודש דצמבר 2026'
  shortLabel: string;             // e.g. 'דצמבר 2026'
  isCurrentOrFuture: boolean;
  isHalfFinale: boolean;          // month === 6 || month === 12
  isYearFinale: boolean;          // month === 12
  finaleTitle?: string;           // e.g. 'ספיישל נעילת עונת 2026 וחציון ב׳'
  finaleSubtitle?: string;
  expectedGameNightsCount: number;
  expectedGameDates: string[];    // e.g. ['3/12', '10/12', ...]
  cutoffLabel: string;            // Explains what data baseline this outlook is computed from
  halfLabel: string;              // e.g. 'חציון ב׳ 2026'
  yearLabel: string;              // e.g. 'עונת 2026'
  halfStandings: OutlookStandingEntry[];
  yearStandings: OutlookStandingEntry[];
  allTimeStandings: OutlookStandingEntry[];
  finaleSpotlights: FinaleSpotlightTable[];
  battles: OutlookBattle[];
  milestones: OutlookMilestone[];
  topHistoricalMonths: HistoricalMonthBenchmark[];
  personal: PersonalOutlookSummary | null;
  aiContextSummary: {
    regularsLines: string[];
    battlesLines: string[];
    milestonesLines: string[];
    finaleLines: string[];
    /** Present only while the month is live — who did what in the games already played this month. */
    monthSoFarLines?: string[];
  };
  /** Completed games already played inside the target month (0 for a month that hasn't started). */
  monthGamesPlayed: number;
  /** True while the target month is current and at least one of its games is completed — data is LIVE. */
  isLiveMonth: boolean;
}

const LRI = '\u2066';
const PDI = '\u2069';

function fmtSignedShekel(n: number): string {
  const rounded = Math.round(n);
  const abs = Math.abs(rounded).toLocaleString('he-IL');
  return `${LRI}${rounded >= 0 ? '+' : '-'}₪${abs}${PDI}`;
}

function fmtShekel(n: number): string {
  const abs = Math.abs(Math.round(n)).toLocaleString('he-IL');
  return `${LRI}₪${abs}${PDI}`;
}

function getGameDate(g: Game): Date {
  return new Date(g.date || g.createdAt);
}

/**
 * Cache key of the AI commentary for a month's outlook.
 * Past months are frozen (no signature). A LIVE month (current / upcoming) carries a
 * data signature (completed-game count), so the moment a new game is completed the key
 * changes and the commentary is regenerated against the fresh standings.
 */
export function buildOutlookKey(year: number, month: number, signature?: string): string {
  return `outlook_${year}-${String(month).padStart(2, '0')}${signature ? `#${signature}` : ''}`;
}

/**
 * Picks the month the Home "outlook" button points at:
 * - While the current calendar month still has game nights ahead (per `gameNightDays`, or an open
 *   poll), the target IS the current month. Once games start being played in it the outlook turns
 *   LIVE (`inProgress`): standings, battles and milestones are recomputed from every game completed
 *   so far, so e.g. a player who was ₪40 from an overtake and overtook it tonight is reported
 *   with his new status.
 * - Once the current month is effectively over (e.g. Nov 29 → no more Thu/Fri/Sat), the target is the
 *   NEXT month, computed from everything completed so far.
 */
export function getTargetOutlookMonthPeriod(providedGames?: Game[]): {
  year: number;
  month: number;
  monthName: string;
  label: string;
  isFinale: boolean;
  isYearFinale: boolean;
  inProgress: boolean;
} {
  const now = new Date();
  const curY = now.getFullYear();
  const curM = now.getMonth() + 1;

  const rawGames = providedGames || getAllGames();
  const completedGames = Array.isArray(rawGames)
    ? rawGames.filter(g => g && g.status === 'completed')
    : [];

  const gamesInCurrentMonth = completedGames.filter(g => {
    const d = getGameDate(g);
    return d.getFullYear() === curY && (d.getMonth() + 1) === curM;
  }).length;

  const currentMonthDone = isMonthEffectivelyCompleted(curY, curM, now);

  let targetY = curY;
  let targetM = curM;

  if (currentMonthDone) {
    if (curM === 12) {
      targetY = curY + 1;
      targetM = 1;
    } else {
      targetY = curY;
      targetM = curM + 1;
    }
  }

  const monthName = HEBREW_MONTHS[targetM - 1] || '';
  return {
    year: targetY,
    month: targetM,
    monthName,
    label: `${monthName} ${targetY}`,
    isFinale: targetM === 6 || targetM === 12,
    isYearFinale: targetM === 12,
    inProgress: !currentMonthDone && gamesInCurrentMonth > 0,
  };
}

/**
 * Lists available months for the PeriodOutlookModal dropdown:
 * Includes the primary target month, the current month (if different), and recent months so the user can inspect/test.
 */
export function getAvailableOutlookPeriods(): Array<{
  key: string;
  year: number;
  month: number;
  label: string;
  badge?: string;
}> {
  const allGames = getAllGames().filter(g => g.status === 'completed');
  const target = getTargetOutlookMonthPeriod(allGames);
  const now = new Date();
  const curY = now.getFullYear();
  const curM = now.getMonth() + 1;

  const seen = new Set<string>();
  const list: Array<{ key: string; year: number; month: number; label: string; badge?: string }> = [];

  const addEntry = (y: number, m: number, suffix?: string) => {
    const k = buildOutlookKey(y, m);
    if (seen.has(k)) return;
    seen.add(k);
    const mName = HEBREW_MONTHS[m - 1] || '';
    const finaleTag = m === 12 ? ' · נעילת עונה 🏆' : m === 6 ? ' · נעילת חציון 🏆' : '';
    list.push({
      key: k,
      year: y,
      month: m,
      label: `לקראת ${mName} ${y}${finaleTag}${suffix ? ` (${suffix})` : ''}`,
    });
  };

  // 1. Primary upcoming target month
  addEntry(target.year, target.month, 'החודש הקרוב');

  // 2. Next month after target (e.g. if target is current month with 0 games, also allow peeking at next month)
  const nextAfterTargetY = target.month === 12 ? target.year + 1 : target.year;
  const nextAfterTargetM = target.month === 12 ? 1 : target.month + 1;
  if (nextAfterTargetY !== target.year || nextAfterTargetM !== target.month) {
    addEntry(nextAfterTargetY, nextAfterTargetM);
  }

  // 3. Current calendar month (if not already added)
  addEntry(curY, curM);

  // 4. Up to 5 recent months that had games (for historical "what was the outlook entering month X" view)
  const ymSet = new Set<string>();
  for (const g of allGames) {
    const d = getGameDate(g);
    ymSet.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  const sortedYMs = Array.from(ymSet).sort().reverse().slice(0, 6);
  for (const ym of sortedYMs) {
    const [yS, mS] = ym.split('-');
    addEntry(parseInt(yS, 10), parseInt(mS, 10));
  }

  return list;
}

function buildStandingsTable(
  games: Game[],
  allGP: GamePlayer[],
  playerMap: Map<string, Player>,
  activeRatio: number = 0.33,
  minActiveFloor: number = 1
): {
  ranked: OutlookStandingEntry[];
  allEntries: Map<string, OutlookStandingEntry>;
  gamesCount: number;
  activeThreshold: number;
} {
  const gamesCount = games.length;
  const activeThreshold = gamesCount > 0 ? Math.max(minActiveFloor, Math.ceil(gamesCount * activeRatio)) : 1;
  const gameIds = new Set(games.map(g => g.id));
  const filteredGP = allGP.filter(gp => gameIds.has(gp.gameId));

  const byPlayer = new Map<string, { profit: number; games: number; wins: number; name: string }>();
  for (const gp of filteredGP) {
    const pObj = playerMap.get(gp.playerId);
    const name = pObj?.name || gp.playerName || 'שחקן';
    const cur = byPlayer.get(gp.playerId) || { profit: 0, games: 0, wins: 0, name };
    cur.profit += Number(gp.profit || 0);
    cur.games += 1;
    if (Number(gp.profit || 0) > 0) cur.wins += 1;
    byPlayer.set(gp.playerId, cur);
  }

  const activeList: OutlookStandingEntry[] = [];
  const allEntries = new Map<string, OutlookStandingEntry>();

  for (const [playerId, data] of byPlayer.entries()) {
    const pObj = playerMap.get(playerId);
    // Exclude one-off guests from active standings unless they meet threshold and aren't a 1-game guest
    const isOneOffGuest = pObj?.type === 'guest' && data.games < Math.max(2, activeThreshold);
    const entry: OutlookStandingEntry = {
      playerId,
      playerName: data.name,
      profit: Math.round(data.profit),
      gamesPlayed: data.games,
      wins: data.wins,
      winRate: data.games > 0 ? Math.round((data.wins / data.games) * 100) : 0,
      avgProfit: data.games > 0 ? Math.round(data.profit / data.games) : 0,
      rank: 0,
      gapToAbove: null,
      gapToLeader: 0,
    };
    allEntries.set(playerId, entry);
    if (data.games >= activeThreshold && !isOneOffGuest) {
      activeList.push(entry);
    }
  }

  activeList.sort((a, b) => b.profit - a.profit || b.winRate - a.winRate);
  const leaderProfit = activeList[0]?.profit ?? 0;

  activeList.forEach((entry, idx) => {
    entry.rank = idx + 1;
    entry.gapToAbove = idx > 0 ? Math.max(1, activeList[idx - 1].profit - entry.profit) : null;
    entry.gapToLeader = idx > 0 ? Math.max(1, leaderProfit - entry.profit) : 0;
  });

  return {
    ranked: activeList,
    allEntries,
    gamesCount,
    activeThreshold,
  };
}

/**
 * Computes the complete forward-looking outlook entering `(year, month)`.
 * Uses all games strictly prior to `(year, month, 1)` so that:
 * - For the upcoming month, it uses 100% of completed games up to right now.
 * - If a user selects an earlier month from the dropdown, it accurately shows the state entering that month.
 */
export function computePeriodOutlook(
  year: number,
  month: number,
  viewerPlayerName?: string | null
): PeriodOutlookData | null {
  try {
    const allGames = getAllGames().filter(g => g && g.status === 'completed');
    const allGP = getAllGamePlayers() || [];
    const allPlayers = getAllPlayers() || [];
    const settings = getSettings();

    if (allGames.length === 0) return null;

    const playerMap = new Map<string, Player>();
    allPlayers.forEach(p => playerMap.set(p.id, p));

    // Baseline of the outlook:
    //  • PAST month  → frozen: only games strictly before the month started ("the outlook entering month X").
    //  • CURRENT / FUTURE month → LIVE: every completed game up to the end of that month, i.e. games
    //    already played this month are included, so standings, gaps, overtakes and milestones always
    //    reflect reality as of the latest completed game.
    const cutoffNow = new Date();
    const isPastMonth =
      year < cutoffNow.getFullYear() ||
      (year === cutoffNow.getFullYear() && month < cutoffNow.getMonth() + 1);
    const monthStart = new Date(year, month - 1, 1, 0, 0, 0);
    const monthEndExclusive = new Date(year, month, 1, 0, 0, 0);
    const cutoffTs = isPastMonth ? monthStart.getTime() : monthEndExclusive.getTime();
    const priorGames = allGames
      .filter(g => getGameDate(g).getTime() < cutoffTs)
      .sort((a, b) => getGameDate(a).getTime() - getGameDate(b).getTime());

    // Fallback: if someone picks the very first month of the group with 0 prior games, use allGames
    const baselineGames = priorGames.length > 0 ? priorGames : allGames;
    const baselineGameIds = new Set(baselineGames.map(g => g.id));
    const baselineGP = allGP.filter(gp => baselineGameIds.has(gp.gameId));

    const monthName = HEBREW_MONTHS[month - 1] || '';
    const isHalfFinale = month === 6 || month === 12;
    const isYearFinale = month === 12;
    const halfNum: 1 | 2 = month <= 6 ? 1 : 2;
    const halfLabel = halfNum === 1 ? `חציון א׳ ${year}` : `חציון ב׳ ${year}`;
    const yearLabel = `עונת ${year}`;

    // Calculate remaining/expected game nights in target month based on group's gameNightDays
    const gameNightDays: number[] = Array.isArray(settings.gameNightDays) && settings.gameNightDays.length > 0
      ? settings.gameNightDays
      : [4, 5, 6];
    const now = new Date();
    const isCurrentMonth = year === now.getFullYear() && month === (now.getMonth() + 1);
    const completedToday = isCurrentMonth && allGames.some(g => {
      const d = getGameDate(g);
      return d.getFullYear() === year && (d.getMonth() + 1) === month && d.getDate() === now.getDate();
    });
    const startDay = isCurrentMonth ? now.getDate() + (completedToday ? 1 : 0) : 1;
    const daysInTargetMonth = new Date(year, month, 0).getDate();

    // Count distinct weeks / weekends or game nights in the target month
    // Note: if gameNightDays has [4, 5, 6] (Thu/Fri/Sat), the group typically plays once per weekend (approx 4-5 sessions a month),
    // whereas if we count every single matching weekday it could be 12. Let's group contiguous weekend days (Thu/Fri/Sat) as 1 game window!
    const expectedWindows: string[] = [];
    let dayCursor = startDay;
    while (dayCursor <= daysInTargetMonth) {
      const dt = new Date(year, month - 1, dayCursor);
      const dow = dt.getDay();
      if (gameNightDays.includes(dow)) {
        // Find the primary/first matching day in this weekend cluster (e.g. Thu-Sat)
        expectedWindows.push(`${dayCursor}/${month}`);
        // Skip adjacent matching days in the same Thu-Sat weekend cluster so we count weekly sessions realistically
        while (
          dayCursor + 1 <= daysInTargetMonth &&
          gameNightDays.includes(new Date(year, month - 1, dayCursor + 1).getDay()) &&
          new Date(year, month - 1, dayCursor + 1).getDay() > dow
        ) {
          dayCursor++;
        }
      }
      dayCursor++;
    }

    // Build period-specific game lists up to monthStart
    //Note: If month === 1 (January), the new year/H1 has 0 prior games in `year`, so we also look at All-Time and previous year context,
    // while for months 2..12 we have active Year-to-date games, and for months 2..6 / 8..12 we have active Half-to-date games.
    const halfStartMonth = halfNum === 1 ? 1 : 7;
    const halfGames = baselineGames.filter(g => {
      const d = getGameDate(g);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      return y === year && m >= halfStartMonth && m <= month;
    });

    const yearGames = baselineGames.filter(g => {
      const d = getGameDate(g);
      return d.getFullYear() === year && (d.getMonth() + 1) <= month;
    });

    const halfTable = buildStandingsTable(halfGames, baselineGP, playerMap, 0.33, 2);
    const yearTable = buildStandingsTable(yearGames, baselineGP, playerMap, 0.33, 3);
    const allTimeTable = buildStandingsTable(baselineGames, baselineGP, playerMap, 0.33, 5);

    // Games of the target month itself (only non-empty while the month is live)
    const monthGames = baselineGames.filter(g => {
      const d = getGameDate(g);
      return d.getFullYear() === year && (d.getMonth() + 1) === month;
    });
    const monthGamesPlayed = monthGames.length;
    const monthTable = buildStandingsTable(monthGames, baselineGP, playerMap, 0, 1);
    const isLiveMonth = !isPastMonth && monthGamesPlayed > 0;

    // ─── 1. Finale Spotlights (when entering June or December) ───
    const finaleSpotlights: FinaleSpotlightTable[] = [];
    if (isYearFinale && yearTable.ranked.length >= 2) {
      const l = yearTable.ranked[0];
      const r2 = yearTable.ranked[1];
      const r3 = yearTable.ranked[2];
      const gap12 = l.profit - r2.profit;
      const headlineBattle = gap12 <= 250
        ? `קרב רותח על אליפות ${year}: רק ${fmtShekel(gap12)} מפרידים בין ${l.playerName} ל-${r2.playerName}!`
        : r3 && (r2.profit - r3.profit <= 200)
          ? `${l.playerName} מוביל בפסגה (${fmtSignedShekel(l.profit)}), קרב צמוד על הסגנות בין ${r2.playerName} ל-${r3.playerName} (פער ${fmtShekel(r2.profit - r3.profit)})!`
          : `${l.playerName} צועד בראש טבלת ${year} בפער של ${fmtShekel(gap12)} מ-${r2.playerName} לקראת חודש ההכרעה.`;

      finaleSpotlights.push({
        scope: 'year',
        title: `המרוץ לאליפות עונת ${year}`,
        subtitle: `${yearTable.gamesCount} משחקים שוחקו העונה · חודש אחרון להכרעה`,
        gamesCount: yearTable.gamesCount,
        activeThreshold: yearTable.activeThreshold,
        leader: l,
        contenders: yearTable.ranked.slice(0, 6),
        headlineBattle,
      });
    }

    if (isHalfFinale && halfTable.ranked.length >= 2) {
      const l = halfTable.ranked[0];
      const r2 = halfTable.ranked[1];
      const r3 = halfTable.ranked[2];
      const gap12 = l.profit - r2.profit;
      const headlineBattle = gap12 <= 250
        ? `דרמה ב${halfLabel}: פער של ${fmtShekel(gap12)} בלבד בין ${l.playerName} ל-${r2.playerName} בקרב על התואר!`
        : r3 && (r2.profit - r3.profit <= 200)
          ? `${l.playerName} מוביל את ${halfLabel}, מאבק צמוד על הפודיום בין ${r2.playerName} ל-${r3.playerName} (${fmtShekel(r2.profit - r3.profit)})!`
          : `${l.playerName} מוביל את ${halfLabel} ביתרון של ${fmtShekel(gap12)} על ${r2.playerName} בכניסה לחודש הנעילה.`;

      finaleSpotlights.push({
        scope: 'half',
        title: `המרוץ לתואר אלוף ${halfLabel}`,
        subtitle: `${halfTable.gamesCount} משחקים שוחקו בחציון · הישורת האחרונה`,
        gamesCount: halfTable.gamesCount,
        activeThreshold: halfTable.activeThreshold,
        leader: l,
        contenders: halfTable.ranked.slice(0, 6),
        headlineBattle,
      });
    }

    // ─── 2. Overtake Battles (Half, Year, All-Time) ───
    const battles: OutlookBattle[] = [];
    const addBattlesFromTable = (
      ranked: OutlookStandingEntry[],
      scope: 'half' | 'year' | 'all_time',
      tableLabel: string,
      maxGapForTop: number,
      maxGapForPodium: number,
      maxRankToScan: number
    ) => {
      for (let i = 1; i < ranked.length && i < maxRankToScan; i++) {
        const target = ranked[i - 1];
        const chaser = ranked[i];
        const gap = target.profit - chaser.profit;
        const targetRank = target.rank;

        const maxAllowedGap = targetRank === 1 ? maxGapForTop : targetRank <= 3 ? maxGapForPodium : 180;
        if (gap <= 0 || gap > maxAllowedGap) continue;

        let icon = '⚔️';
        let title = `קרב על מקום #${targetRank} ב${tableLabel}`;
        let badge = `פער ${fmtShekel(gap)}`;
        let badgeVariant: OutlookBattle['badgeVariant'] = 'blue';

        if (targetRank === 1) {
          icon = '👑';
          title = `המרוץ לפסגת ${tableLabel}`;
          badge = `${fmtShekel(gap)} למהפך בפסגה`;
          badgeVariant = 'amber';
        } else if (targetRank === 2) {
          icon = '🥈';
          title = `מאבק על הסגנות ב${tableLabel}`;
          badge = `פער ${fmtShekel(gap)}`;
          badgeVariant = 'purple';
        } else if (targetRank === 3) {
          icon = '🥉';
          title = `הקרב על הכניסה לפודיום (${tableLabel})`;
          badge = `${fmtShekel(gap)} לפודיום`;
          badgeVariant = 'green';
        }

        battles.push({
          id: `battle_${scope}_${target.playerId}_${chaser.playerId}`,
          icon,
          tableScope: scope,
          tableLabel,
          title,
          badge,
          badgeVariant,
          chaserId: chaser.playerId,
          chaserName: chaser.playerName,
          targetId: target.playerId,
          targetName: target.playerName,
          gap,
          targetRank,
          description: `${chaser.playerName} (#${chaser.rank}, ${fmtSignedShekel(chaser.profit)}) רחוק רק ${fmtShekel(gap)} מעקיפה של ${target.playerName} (#${target.rank}, ${fmtSignedShekel(target.profit)}) בטבלת ${tableLabel}.`,
        });
      }
    };

    // Prioritize Half and Year battles if games exist in them, plus All-Time battles
    if (yearTable.gamesCount >= 3) {
      addBattlesFromTable(yearTable.ranked, 'year', yearLabel, isYearFinale ? 550 : 350, isYearFinale ? 450 : 280, isYearFinale ? 10 : 7);
    }
    if (halfTable.gamesCount >= 2 && halfStartMonth !== 1) {
      addBattlesFromTable(halfTable.ranked, 'half', halfLabel, isHalfFinale ? 500 : 320, isHalfFinale ? 400 : 260, isHalfFinale ? 10 : 7);
    } else if (halfTable.gamesCount >= 2 && halfStartMonth === 1 && yearTable.gamesCount < 3) {
      addBattlesFromTable(halfTable.ranked, 'half', halfLabel, 350, 260, 7);
    }
    if (allTimeTable.gamesCount >= 5) {
      addBattlesFromTable(allTimeTable.ranked, 'all_time', 'כל הזמנים', 500, 420, 12);
    }

    // Also detect "Break Even / Return to Green" battle for notable active players in BOTH Half and Year tables
    const checkGreenTurnaround = (tbl: typeof halfTable, tblScope: 'half' | 'year', tblLabel: string) => {
      if (tbl.gamesCount < 3) return;
      for (const entry of tbl.ranked) {
        if (entry.profit < 0 && entry.profit >= -320) {
          const needed = Math.abs(entry.profit) + 1;
          battles.push({
            id: `green_${tblScope}_${entry.playerId}`,
            icon: '📈',
            tableScope: tblScope,
            tableLabel: tblLabel,
            title: `חזרה למאזן ירוק ב${tblLabel}: ${entry.playerName}`,
            badge: `מרחק ${fmtShekel(needed)} מרווח`,
            badgeVariant: 'green',
            chaserId: entry.playerId,
            chaserName: entry.playerName,
            targetId: entry.playerId,
            targetName: 'מאזן חיובי',
            gap: needed,
            targetRank: entry.rank,
            description: `${entry.playerName} עומד על ${fmtSignedShekel(entry.profit)} ב${tblLabel} — רווח של ${fmtSignedShekel(needed)} ב${monthName} מעביר אותו למאזן מצטבר ירוק!`,
          });
        }
      }
    };
    checkGreenTurnaround(halfTable, 'half', halfLabel);
    checkGreenTurnaround(yearTable, 'year', yearLabel);

    // Also detect players who are 1-2 games away from qualifying for the official Half or Year active table!
    const checkQualification = (tbl: typeof halfTable, tblScope: 'half' | 'year', tblLabel: string) => {
      if (tbl.gamesCount < 4) return;
      for (const [pid, entry] of tbl.allEntries.entries()) {
        const pObj = playerMap.get(pid);
        if (!pObj || pObj.type === 'guest') continue;
        const missing = tbl.activeThreshold - entry.gamesPlayed;
        if (missing >= 1 && missing <= 2 && entry.gamesPlayed >= 2) {
          // Compute where they would rank if qualified right now
          const projectedRank = tbl.ranked.filter(r => r.profit > entry.profit).length + 1;
          if (projectedRank <= 6 || entry.profit > 0) {
            battles.push({
              id: `qualify_${tblScope}_${pid}`,
              icon: '🎟️',
              tableScope: tblScope,
              tableLabel: tblLabel,
              title: `כניסה לטבלת הדירוג של ${tblLabel}: ${entry.playerName}`,
              badge: missing === 1 ? 'חסר משחק אחד!' : `חסרים ${missing} משחקים`,
              badgeVariant: 'purple',
              chaserId: pid,
              chaserName: entry.playerName,
              targetId: pid,
              targetName: tblLabel,
              gap: missing,
              targetRank: projectedRank,
              description: `${entry.playerName} (${fmtSignedShekel(entry.profit)} ב-${entry.gamesPlayed} מש׳) רחוק רק ${missing === 1 ? 'משחק אחד' : `${missing} משחקים`} מסף הפעילות (${tbl.activeThreshold} מש׳) וכניסה ישירה למקום ה-#${projectedRank} ב${tblLabel}!`,
            });
          }
        }
      }
    };
    checkQualification(halfTable, 'half', halfLabel);
    checkQualification(yearTable, 'year', yearLabel);

    // Sort & deduplicate battles so we show a rich, non-repetitive top list (max 8)
    // Order priority:
    // 1. Podium / Top 3 battles (targetRank <= 3)
    // 2. Active qualification into Top 5 of Half/Year (`qualify_`)
    // 3. Return to green (`green_`)
    // 4. Other rank battles sorted by smallest gap
    const getBattleScore = (b: OutlookBattle): number => {
      if (b.id.startsWith('qualify_')) return 920 - b.targetRank * 10;
      if (b.id.startsWith('green_')) return 880 - Math.min(250, b.gap);
      if (b.targetRank === 1) return 1000 - Math.min(400, b.gap);
      if (b.targetRank === 2) return 960 - Math.min(400, b.gap);
      if (b.targetRank === 3) return 930 - Math.min(400, b.gap);
      const scopeBonus = b.tableScope === 'all_time' ? 40 : b.tableScope === 'year' ? 25 : 10;
      return 700 + scopeBonus - Math.min(300, b.gap);
    };
    battles.sort((a, b) => getBattleScore(b) - getBattleScore(a));

    const rawBattles: OutlookBattle[] = [];
    const pairSeen = new Set<string>();
    for (const b of battles) {
      const pairKey = `${b.chaserId}_${b.targetId}`;
      if (pairSeen.has(pairKey) && b.chaserId !== b.targetId) continue;
      pairSeen.add(pairKey);
      rawBattles.push(b);
      if (rawBattles.length >= 8) break;
    }

    // Consolidate UI battle cards into concise grouped paragraphs (Podium/Top-3, Other rank battles, Qualification)
    const finalBattles: OutlookBattle[] = [];
    const podiumGroup = rawBattles.filter(
      b => !b.id.startsWith('qualify_') && !b.id.startsWith('green_') && b.targetRank <= 3
    );
    if (podiumGroup.length > 0) {
      const lines = podiumGroup.slice(0, 4).map(b =>
        `${b.chaserName} מול ${b.targetName} (פער ${fmtShekel(b.gap)} על #${b.targetRank} ב${b.tableLabel})`
      );
      finalBattles.push({
        id: 'podium_battles_group',
        icon: '🏆',
        tableScope: podiumGroup[0].tableScope,
        tableLabel: 'צמרת ופודיום',
        title: 'מאבקי הפודיום והצמרת',
        badge: `${podiumGroup.length} קרבות צמרת`,
        badgeVariant: 'amber',
        chaserId: podiumGroup[0].chaserId,
        chaserName: podiumGroup[0].chaserName,
        targetId: podiumGroup[0].targetId,
        targetName: podiumGroup[0].targetName,
        gap: podiumGroup[0].gap,
        targetRank: podiumGroup[0].targetRank,
        description: lines.join(' • '),
      });
    }

    const otherGroup = rawBattles.filter(
      b => !b.id.startsWith('qualify_') && (b.id.startsWith('green_') || b.targetRank >= 4)
    );
    if (otherGroup.length > 0) {
      const lines = otherGroup.slice(0, 4).map(b =>
        b.id.startsWith('green_')
          ? `${b.chaserName} רחוק ${fmtShekel(b.gap)} ממאזן ירוק (${b.tableLabel})`
          : `${b.chaserName} מול ${b.targetName} (פער ${fmtShekel(b.gap)} על #${b.targetRank} ב${b.tableLabel})`
      );
      finalBattles.push({
        id: 'other_battles_group',
        icon: '⚔️',
        tableScope: otherGroup[0].tableScope,
        tableLabel: 'דירוג',
        title: 'שאר מאבקי המיקום',
        badge: `${otherGroup.length} מאבקים`,
        badgeVariant: 'blue',
        chaserId: otherGroup[0].chaserId,
        chaserName: otherGroup[0].chaserName,
        targetId: otherGroup[0].targetId,
        targetName: otherGroup[0].targetName,
        gap: otherGroup[0].gap,
        targetRank: otherGroup[0].targetRank,
        description: lines.join(' • '),
      });
    }

    const qualifyGroup = rawBattles.filter(b => b.id.startsWith('qualify_'));
    if (qualifyGroup.length > 0) {
      const lines = qualifyGroup.slice(0, 3).map(b =>
        `${b.chaserName} (${b.badge} לכניסה ל-#${b.targetRank} ב${b.tableLabel})`
      );
      finalBattles.push({
        id: 'qualify_battles_group',
        icon: '🎟️',
        tableScope: qualifyGroup[0].tableScope,
        tableLabel: 'סף פעילות',
        title: 'על סף כניסה לטבלאות',
        badge: `${qualifyGroup.length} מועמדים`,
        badgeVariant: 'purple',
        chaserId: qualifyGroup[0].chaserId,
        chaserName: qualifyGroup[0].chaserName,
        targetId: qualifyGroup[0].targetId,
        targetName: qualifyGroup[0].targetName,
        gap: qualifyGroup[0].gap,
        targetRank: qualifyGroup[0].targetRank,
        description: lines.join(' • '),
      });
    }

    // ─── 3. Historical Monthly Records & Benchmarks ───
    const monthlyRecordsList: Array<{ playerId: string; playerName: string; ym: string; monthLabel: string; profit: number; games: number }> = [];
    const gameYMMap = new Map<string, { year: number; month: number; ym: string }>();
    for (const g of baselineGames) {
      const d = getGameDate(g);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      gameYMMap.set(g.id, { year: y, month: m, ym: `${y}-${String(m).padStart(2, '0')}` });
    }

    const playerMonthAgg = new Map<string, { playerId: string; playerName: string; year: number; month: number; profit: number; games: number }>();
    for (const gp of baselineGP) {
      const info = gameYMMap.get(gp.gameId);
      if (!info) continue;
      const pObj = playerMap.get(gp.playerId);
      if (pObj?.type === 'guest') continue; // Focus club benchmarks on permanent / permanent_guest members
      if (info.year === year && info.month === month) continue; // the live month is a contender, not a benchmark
      const key = `${gp.playerId}|${info.ym}`;
      const cur = playerMonthAgg.get(key) || {
        playerId: gp.playerId,
        playerName: pObj?.name || gp.playerName || 'שחקן',
        year: info.year,
        month: info.month,
        profit: 0,
        games: 0,
      };
      cur.profit += Number(gp.profit || 0);
      cur.games += 1;
      playerMonthAgg.set(key, cur);
    }

    for (const val of playerMonthAgg.values()) {
      if (val.profit > 0 && val.games >= 2) {
        monthlyRecordsList.push({
          playerId: val.playerId,
          playerName: val.playerName,
          ym: `${val.year}-${String(val.month).padStart(2, '0')}`,
          monthLabel: `${HEBREW_MONTHS[val.month - 1]} ${val.year}`,
          profit: Math.round(val.profit),
          games: val.games,
        });
      }
    }
    monthlyRecordsList.sort((a, b) => b.profit - a.profit);

    const topHistoricalMonths: HistoricalMonthBenchmark[] = monthlyRecordsList.slice(0, 5).map((m, idx) => ({
      rank: idx + 1,
      playerName: m.playerName,
      monthLabel: m.monthLabel,
      profit: m.profit,
      games: m.games,
    }));

    // ─── 4. Milestones, Streaks & Targets on the Radar ───
    const milestones: OutlookMilestone[] = [];

    // 4a. Monthly Club Record Benchmark card
    if (monthlyRecordsList.length > 0) {
      const top1 = monthlyRecordsList[0];
      const top5 = monthlyRecordsList[Math.min(4, monthlyRecordsList.length - 1)];
      milestones.push({
        id: 'club_month_benchmark',
        icon: '🏔️',
        type: 'monthly_record',
        title: `הרף להיכל התהילה החודשי ב${monthName}`,
        badge: `שיא מועדון: ${fmtSignedShekel(top1.profit)}`,
        badgeVariant: 'gold',
        description: `שיא הרווח החודשי בכל הזמנים שייך ל-${top1.playerName} (${fmtSignedShekel(top1.profit)} ב${top1.monthLabel}). כדי להיכנס לטופ 5 החודשים הגדולים בהיסטוריה של הקבוצה דרוש חודש של ${fmtSignedShekel(top5.profit)} ומעלה!`,
        priority: 100,
      });
    }

    // 4a-1. LIVE month race — only while the month is in progress. Always recomputed from the games
    // played so far, so the text changes the moment a game ends (new leader, new gap, record in reach).
    if (isLiveMonth && monthTable.ranked.length > 0 && monthTable.ranked[0].profit > 0) {
      const leader = monthTable.ranked[0];
      const runnerUp = monthTable.ranked[1];
      const top5Bench = monthlyRecordsList.length > 0
        ? monthlyRecordsList[Math.min(4, monthlyRecordsList.length - 1)]
        : null;
      const leadTxt = runnerUp
        ? `, ${fmtShekel(Math.max(0, leader.profit - runnerUp.profit))} לפני ${runnerUp.playerName}`
        : '';
      const benchTxt = top5Bench && leader.profit < top5Bench.profit
        ? ` — עוד ${fmtShekel(top5Bench.profit - leader.profit)} לטופ 5 החודשים בכל הזמנים`
        : top5Bench
          ? ' — כבר בתוך טופ 5 החודשים הגדולים בכל הזמנים!'
          : '';
      milestones.push({
        id: `live_month_race_${year}_${month}`,
        icon: '🏁',
        type: 'monthly_record',
        title: `מרוץ ${monthName} בעיצומו: ${leader.playerName} מוביל`,
        playerName: leader.playerName,
        playerId: leader.playerId,
        badge: `${fmtSignedShekel(leader.profit)} אחרי ${monthGamesPlayed} משחקים`,
        badgeVariant: 'gold',
        description: `${leader.playerName} מוביל את ${monthName} עד כה עם ${fmtSignedShekel(leader.profit)} ב-${leader.gamesPlayed} מש׳${leadTxt}${benchTxt}.`,
        priority: 99,
      });
    }

    // Compute per-player career stats up to monthStart
    const gameDateMs = new Map<string, number>();
    baselineGames.forEach(g => gameDateMs.set(g.id, getGameDate(g).getTime()));

    // Compute per-game 1st-place and podium (top 3) winners across all baseline games
    const gpsByGame = new Map<string, GamePlayer[]>();
    for (const gp of baselineGP) {
      const arr = gpsByGame.get(gp.gameId) || [];
      arr.push(gp);
      gpsByGame.set(gp.gameId, arr);
    }
    const careerFirstsByPlayer = new Map<string, number>();
    const careerPodiumsByPlayer = new Map<string, number>();
    const yearFirstsByPlayer = new Map<string, number>();
    const yearPodiumsByPlayer = new Map<string, number>();
    const currentYearGamesIds = new Set(
      baselineGames.filter(g => getGameDate(g).getFullYear() === (month === 1 ? year - 1 : year)).map(g => g.id)
    );

    for (const [gid, gps] of gpsByGame.entries()) {
      const sorted = [...gps].sort((a, b) => Number(b.profit || 0) - Number(a.profit || 0));
      const isCurYr = currentYearGamesIds.has(gid);
      sorted.forEach((gp, idx) => {
        if (Number(gp.profit || 0) <= 0) return;
        if (idx === 0) {
          careerFirstsByPlayer.set(gp.playerId, (careerFirstsByPlayer.get(gp.playerId) || 0) + 1);
          if (isCurYr) yearFirstsByPlayer.set(gp.playerId, (yearFirstsByPlayer.get(gp.playerId) || 0) + 1);
        }
        if (idx < 3) {
          careerPodiumsByPlayer.set(gp.playerId, (careerPodiumsByPlayer.get(gp.playerId) || 0) + 1);
          if (isCurYr) yearPodiumsByPlayer.set(gp.playerId, (yearPodiumsByPlayer.get(gp.playerId) || 0) + 1);
        }
      });
    }

    // 4a-2. All-Time 1st-Place Crown Race & Season 1st-Place Tiebreaker
    const sortedCareerFirsts = [...careerFirstsByPlayer.entries()]
      .filter(([pid]) => playerMap.get(pid)?.type !== 'guest')
      .sort((a, b) => b[1] - a[1]);
    if (sortedCareerFirsts.length >= 2) {
      const [top1Id, top1Cnt] = sortedCareerFirsts[0];
      const [top2Id, top2Cnt] = sortedCareerFirsts[1];
      const diff = top1Cnt - top2Cnt;
      if (diff <= 2 && top1Cnt >= 10) {
        const p1Name = playerMap.get(top1Id)?.name || '';
        const p2Name = playerMap.get(top2Id)?.name || '';
        milestones.push({
          id: `crown_race_alltime_${top1Id}_${top2Id}`,
          icon: '👑',
          type: 'win_milestone',
          title: `המרוץ לכתר המקום ה-1 בכל הזמנים: ${p1Name} מול ${p2Name}`,
          playerName: `${p1Name}, ${p2Name}`,
          badge: diff === 0 ? `שוויון ${top1Cnt}:${top2Cnt}!` : `פער ${diff} (${top1Cnt}:${top2Cnt})`,
          badgeVariant: 'gold',
          description: diff === 0
            ? `שוויון היסטורי בפסגת המועדון: ${p1Name} ו-${p2Name} מחזיקים ב-${top1Cnt} ניצחונות מקום 1 כל אחד בכל הזמנים — כל ערב ב${monthName} יכריע מי ילבש את הכתר!`
            : `${p1Name} מוביל את טבלת כל הזמנים עם ${top1Cnt} סיומות במקום ה-1, ו-${p2Name} צמוד אליו עם ${top2Cnt} (מרחק ניצחון בודד משוויון בפסגה)!`,
          priority: 97,
        });
      }
    }

    const sortedYearFirsts = [...yearFirstsByPlayer.entries()]
      .filter(([pid]) => playerMap.get(pid)?.type !== 'guest')
      .sort((a, b) => b[1] - a[1]);
    if (sortedYearFirsts.length >= 2 && yearTable.gamesCount >= 10) {
      const topCnt = sortedYearFirsts[0][1];
      const tiedTop = sortedYearFirsts.filter(([, cnt]) => cnt === topCnt);
      if (tiedTop.length >= 2 && topCnt >= 5) {
        const names = tiedTop.map(([pid]) => playerMap.get(pid)?.name || '').filter(Boolean);
        milestones.push({
          id: `season_firsts_tie_${year}`,
          icon: '🥇',
          type: 'win_milestone',
          title: `שובר שוויון במלכות המקום ה-1 של ${yearLabel}: ${names.join(' ו-')}`,
          playerName: names.join(', '),
          badge: `שוויון ${topCnt} ניצחונות וכתרים`,
          badgeVariant: 'amber',
          description: `${names.join(' ו-')} מדורגים בשוויון בפסגת עונת ${year} עם ${topCnt} ערבים שבהם סיימו במקום ה-1 בשולחן — חודש ${monthName} יכריע מי יסיים כמלך הניצחונות של העונה!`,
          priority: 96,
        });
      }
    }

    const playerHistoryMap = new Map<string, Array<{ gameId: string; profit: number; dateMs: number }>>();
    for (const gp of baselineGP) {
      const list = playerHistoryMap.get(gp.playerId) || [];
      list.push({
        gameId: gp.gameId,
        profit: Number(gp.profit || 0),
        dateMs: gameDateMs.get(gp.gameId) || 0,
      });
      playerHistoryMap.set(gp.playerId, list);
    }

    const coldStreakPlayers: Array<{ name: string; streak: number; games: number }> = [];

    for (const p of allPlayers) {
      if (p.type === 'guest') continue;
      const history = (playerHistoryMap.get(p.id) || []).sort((a, b) => b.dateMs - a.dateMs);
      if (history.length < 3) continue;

      const recentYearGames = history.filter(h => currentYearGamesIds.has(h.gameId)).length;
      if (recentYearGames === 0 && baselineGames.length > 10) continue; // skip dormant players

      const totalGames = history.length;
      const totalProfit = Math.round(history.reduce((s, h) => s + h.profit, 0));
      const totalWins = history.filter(h => h.profit > 0).length;

      // Current active streak (most recent games first)
      let currentStreak = 0;
      for (const h of history) {
        if (h.profit > 0) {
          if (currentStreak >= 0) currentStreak++;
          else break;
        } else if (h.profit < 0) {
          if (currentStreak <= 0) currentStreak--;
          else break;
        } else {
          break;
        }
      }

      // Longest career win streak
      let maxWinStreak = 0;
      let runningW = 0;
      for (const h of [...history].reverse()) {
        if (h.profit > 0) {
          runningW++;
          if (runningW > maxWinStreak) maxWinStreak = runningW;
        } else {
          runningW = 0;
        }
      }

      // 4b. Career Games Milestone (within 1 to 5 games of 25, 50, 75, 100, 150, 200, 250...)
      const nextGameTarget = nextCareerGameMilestone(totalGames);
      const gamesRemaining = nextGameTarget - totalGames;
      const maxReachableInMonth = Math.max(4, (expectedWindows.length || 4) + 1);
      if (gamesRemaining >= 1 && gamesRemaining <= Math.min(5, maxReachableInMonth)) {
        milestones.push({
          id: `games_ms_${p.id}`,
          icon: '🎖️',
          type: 'career_games',
          title: `מועדון ה-${nextGameTarget} משחקים: ${p.name}`,
          playerName: p.name,
          playerId: p.id,
          badge: gamesRemaining === 1 ? 'במשחק הקרוב!' : `עוד ${gamesRemaining} משחקים`,
          badgeVariant: 'purple',
          description: `${p.name} עומד על ${totalGames} משחקים בקריירה — עוד ${gamesRemaining === 1 ? 'משחק אחד בלבד' : `${gamesRemaining} הופעות`} ב${monthName} והוא חוגג את משחק ה-${nextGameTarget} במועדון!`,
          priority: gamesRemaining === 1 ? 95 : 85,
        });
      }

      // 4c. Career Wins Milestone (25, 50, 75, 100, 125, 150, 175, 200...)
      const winTargets = [25, 50, 75, 100, 125, 150, 175, 200];
      const nextWinTarget = winTargets.find(t => t > totalWins);
      if (nextWinTarget && (nextWinTarget - totalWins) <= 2) {
        const winsNeeded = nextWinTarget - totalWins;
        milestones.push({
          id: `wins_ms_${p.id}`,
          icon: '🎯',
          type: 'win_milestone',
          title: `ציון דרך של ${nextWinTarget} ניצחונות: ${p.name}`,
          playerName: p.name,
          playerId: p.id,
          badge: winsNeeded === 1 ? 'מרחק ניצחון אחד!' : 'עוד 2 ניצחונות',
          badgeVariant: 'green',
          description: `${p.name} צבר כבר ${totalWins} ערבים ירוקים בקריירה — עוד ${winsNeeded === 1 ? 'ניצחון בודד' : 'שני ניצחונות'} ב${monthName} והוא חוצה את רף ה-${nextWinTarget} ניצחונות!`,
          priority: winsNeeded === 1 ? 90 : 80,
        });
      }

      // 4c-2. Career Podiums Milestone (25, 50, 75, 100, 150...)
      const totalPodiums = careerPodiumsByPlayer.get(p.id) || 0;
      const podiumTargets = [25, 50, 75, 100, 125, 150, 175, 200];
      const nextPodiumTarget = podiumTargets.find(t => t > totalPodiums);
      if (nextPodiumTarget && (nextPodiumTarget - totalPodiums) <= 3 && totalPodiums >= 22) {
        const podNeeded = nextPodiumTarget - totalPodiums;
        milestones.push({
          id: `podiums_ms_${p.id}`,
          icon: '🏅',
          type: 'win_milestone',
          title: `מועדון ה-${nextPodiumTarget} פודיומים בקריירה: ${p.name}`,
          playerName: p.name,
          playerId: p.id,
          badge: podNeeded === 1 ? 'חסר פודיום אחד!' : `עוד ${podNeeded} פודיומים`,
          badgeVariant: 'blue',
          description: `${p.name} סיים בטופ 3 כבר ${totalPodiums} פעמים בתולדות המועדון — עוד ${podNeeded === 1 ? 'פודיום אחד בלבד' : `${podNeeded} סיומות בטופ 3`} ב${monthName} והוא חוצה את רף ה-${nextPodiumTarget} פודיומים!`,
          priority: podNeeded === 1 ? 89 : 81,
        });
      }

      // 4d. Career Profit Round Benchmark (₪1,000 / ₪2,000 / ₪3,000 / ₪5,000 / ₪7,500 / ₪10,000 / ₪15,000 / ₪16,000)
      if (totalProfit > 0) {
        const profitTargets = [1000, 2000, 3000, 4000, 5000, 7500, 10000, 12500, 15000, 16000, 20000];
        const nextProfitTarget = profitTargets.find(t => t > totalProfit);
        if (nextProfitTarget && (nextProfitTarget - totalProfit) <= 380) {
          const diff = nextProfitTarget - totalProfit;
          milestones.push({
            id: `profit_ms_${p.id}`,
            icon: '💎',
            type: 'career_profit',
            title: `חציית רף ה-${fmtSignedShekel(nextProfitTarget)} בקריירה: ${p.name}`,
            playerName: p.name,
            playerId: p.id,
            badge: `חסרים ${fmtShekel(diff)}`,
            badgeVariant: 'gold',
            description: `${p.name} עומד על רווח מצטבר של ${fmtSignedShekel(totalProfit)} בכל הזמנים — מרחק של ${fmtShekel(diff)} בלבד מחציית רף ה-${fmtSignedShekel(nextProfitTarget)}!`,
            priority: 92 - Math.floor(diff / 40),
          });
        }
      }

      // 4e. Hot Active Win Streak OR Cold Streak Turnaround Opportunity Entering the Month
      if (currentStreak >= 3) {
        const isRecordTie = currentStreak >= maxWinStreak;
        milestones.push({
          id: `streak_ms_${p.id}`,
          icon: '🔥',
          type: 'streak',
          title: `רצף לוהט לתוך ${monthName}: ${p.name}`,
          playerName: p.name,
          playerId: p.id,
          badge: `${currentStreak} ניצחונות רצופים`,
          badgeVariant: 'amber',
          description: isRecordTie
            ? `${p.name} נכנס ל${monthName} על גל של ${currentStreak} ניצחונות רצופים (שווה לשיא הקריירה שלו!) — ניצחון במשחק הפתיחה של החודש יקבע שיא אישי חדש!`
            : `${p.name} מגיע ל${monthName} עם מומנטום של ${currentStreak} ניצחונות רצופים, כששיא הקריירה האישי שלו עומד על ${maxWinStreak}.`,
          priority: 88 + currentStreak,
        });
      } else if (currentStreak <= -3 && recentYearGames >= 5) {
        coldStreakPlayers.push({ name: p.name, streak: Math.abs(currentStreak), games: recentYearGames });
      }

      // 4f. Calendar-Month Historical Affinity ("מומחה חודש דצמבר")
      const sameCalendarMonthGPs = baselineGP.filter(gp => {
        if (gp.playerId !== p.id) return false;
        const info = gameYMMap.get(gp.gameId);
        return !!info && info.month === month && info.year !== year;
      });
      if (sameCalendarMonthGPs.length >= 4) {
        const mProf = Math.round(sameCalendarMonthGPs.reduce((s, gp) => s + Number(gp.profit || 0), 0));
        const mWins = sameCalendarMonthGPs.filter(gp => Number(gp.profit || 0) > 0).length;
        const mWinRate = Math.round((mWins / sameCalendarMonthGPs.length) * 100);
        if (mProf >= 500 && mWinRate >= 55) {
          milestones.push({
            id: `month_specialist_${p.id}`,
            icon: '🌟',
            type: 'monthly_record',
            title: `מומחה חודש ${monthName}: ${p.name}`,
            playerName: p.name,
            playerId: p.id,
            badge: `${fmtSignedShekel(mProf)} בעבר`,
            badgeVariant: 'blue',
            description: `היסטורית, חודשי ${monthName} מאירים פנים ל-${p.name}: רווח מצטבר של ${fmtSignedShekel(mProf)} ב-${sameCalendarMonthGPs.length} משחקי עבר (${mWinRate}% ערבים ירוקים)!`,
            priority: 77,
          });
        }
      }
    }

    // 4g. Combined Cold-Streak Turnaround Card (so active regulars looking to snap a losing streak get a positive, motivating spotlight)
    if (coldStreakPlayers.length > 0) {
      coldStreakPlayers.sort((a, b) => b.streak - a.streak || b.games - a.games);
      const topCold = coldStreakPlayers.slice(0, 3);
      const namesStr = topCold.map(c => `${c.name} (${c.streak} מש׳)`).join(', ');
      milestones.push({
        id: 'cold_streak_turnaround',
        icon: '⚡',
        type: 'streak',
        title: `על הכוונת ב${monthName}: שבירת בצורת ומהפך מומנטום`,
        playerName: topCold.map(c => c.name).join(', '),
        badge: 'הזדמנות לקאמבק',
        badgeVariant: 'amber',
        description: `${namesStr} מחפשים לקטוע רצף ערבים שליליים ולפתוח דף ירוק חדש ב${monthName} — ערב אחד חזק הופך את המומנטום!`,
        priority: 83,
      });
    }

    // Consolidate milestones if the same single player appears more than once, so we maximize distinct player representation
    const consolidatedMilestones: OutlookMilestone[] = [];
    const singlePlayerMilestoneMap = new Map<string, OutlookMilestone[]>();

    for (const ms of milestones) {
      if (ms.playerId && (!ms.playerName || !ms.playerName.includes(','))) {
        const list = singlePlayerMilestoneMap.get(ms.playerId) || [];
        list.push(ms);
        singlePlayerMilestoneMap.set(ms.playerId, list);
      } else {
        consolidatedMilestones.push(ms);
      }
    }

    for (const [, pList] of singlePlayerMilestoneMap.entries()) {
      pList.sort((a, b) => b.priority - a.priority);
      if (pList.length === 1) {
        consolidatedMilestones.push(pList[0]);
      } else {
        // Combine the top 2 personal targets of this player into one compound radar card
        const primary = pList[0];
        const secondary = pList[1];
        const pName = primary.playerName || 'שחקן';
        const d1 = primary.description.trim().replace(/[!.]+$/, '');
        let d2 = secondary.description.trim().replace(/[!.]+$/, '');
        if (d2.startsWith(pName)) {
          d2 = d2.slice(pName.length).trim();
        }
        consolidatedMilestones.push({
          ...primary,
          id: `combined_ms_${primary.playerId}`,
          title: pList.length >= 3
            ? `משולש יעדים היסטורי ב${monthName}: ${pName}`
            : `כפולת יעדים על הכוונת: ${pName}`,
          badge: `${primary.badge} · ${secondary.badge}`,
          description: `${d1}, ובמקביל ${d2}!`,
          priority: primary.priority + 3,
        });
      }
    }

    consolidatedMilestones.sort((a, b) => b.priority - a.priority);
    const topMilestones = consolidatedMilestones.slice(0, 4);

    // ─── 5. Personal Focus for Logged-In Viewer ───
    let personal: PersonalOutlookSummary | null = null;
    if (viewerPlayerName) {
      const viewerObj = allPlayers.find(p => p.name === viewerPlayerName);
      if (viewerObj) {
        const pid = viewerObj.id;
        const hEntry = halfTable.allEntries.get(pid);
        const yEntry = yearTable.allEntries.get(pid);
        const atEntry = allTimeTable.allEntries.get(pid);

        const hRanked = halfTable.ranked.find(e => e.playerId === pid);
        const yRanked = yearTable.ranked.find(e => e.playerId === pid);
        const atRanked = allTimeTable.ranked.find(e => e.playerId === pid);

        // Viewer's best historical month profit
        let bestHistMonth = 0;
        for (const [k, val] of playerMonthAgg.entries()) {
          if (k.startsWith(`${pid}|`) && val.profit > bestHistMonth) {
            bestHistMonth = Math.round(val.profit);
          }
        }

        // Viewer's historical performance in this specific calendar month
        const viewerSameMonthGPs = baselineGP.filter(gp => {
          if (gp.playerId !== pid) return false;
          const info = gameYMMap.get(gp.gameId);
          return !!info && info.month === month && info.year !== year;
        });
        const targetMonthGamesCount = viewerSameMonthGPs.length;
        const targetMonthAvgProfit = targetMonthGamesCount > 0
          ? Math.round(viewerSameMonthGPs.reduce((s, gp) => s + Number(gp.profit || 0), 0) / targetMonthGamesCount)
          : null;

        const missions: PersonalOutlookMission[] = [];

        // Mission 1: Closest overtake in Half or Year table
        const primaryTable = isHalfFinale && halfTable.gamesCount >= 2 ? halfTable : yearTable.gamesCount >= 2 ? yearTable : allTimeTable;
        const primaryLabel = primaryTable === halfTable ? halfLabel : primaryTable === yearTable ? yearLabel : 'כל הזמנים';
        const viewerIdx = primaryTable.ranked.findIndex(e => e.playerId === pid);

        if (viewerIdx === 0 && primaryTable.ranked.length >= 2) {
          const runnerUp = primaryTable.ranked[1];
          const lead = primaryTable.ranked[0].profit - runnerUp.profit;
          missions.push({
            id: 'defend_crown',
            icon: '👑',
            title: `שמירה על הפסגה ב${primaryLabel}`,
            badge: `יתרון ${fmtSignedShekel(lead)}`,
            description: `אתה מוביל את טבלת ${primaryLabel}! המשימה ב${monthName}: להגן על הפסגה מול ${runnerUp.playerName} שנושף בעורף בפער של ${fmtShekel(lead)}.`,
          });
        } else if (viewerIdx > 0) {
          const above = primaryTable.ranked[viewerIdx - 1];
          const gap = Math.max(1, above.profit - primaryTable.ranked[viewerIdx].profit);
          const podiumEntry = primaryTable.ranked[2];
          const gapToPodium = viewerIdx > 2 && podiumEntry ? Math.max(1, podiumEntry.profit - primaryTable.ranked[viewerIdx].profit) : null;

          missions.push({
            id: 'overtake_above',
            icon: above.rank === 1 ? '👑' : above.rank <= 3 ? '🏅' : '⚔️',
            title: above.rank === 1 ? `מהפך בפסגת ${primaryLabel}` : `עקיפת ${above.playerName} ב${primaryLabel}`,
            badge: `פער ${fmtShekel(gap)}`,
            description: gapToPodium && gapToPodium <= 500
              ? `סגירת פער של ${fmtShekel(gap)} תעלה אותך למקום ה-#${above.rank} על חשבון ${above.playerName} (ו-${fmtShekel(gapToPodium)} בלבד מפרידים בינך לבין הפודיום!).`
              : `אתה במקום ה-#${viewerIdx + 1} ב${primaryLabel} — רווח של ${fmtShekel(gap)} יותר מ-${above.playerName} ב${monthName} יקפיץ אותך למקום ה-#${above.rank}!`,
          });
        } else if (hEntry && hEntry.gamesPlayed < halfTable.activeThreshold) {
          const neededGames = halfTable.activeThreshold - hEntry.gamesPlayed;
          missions.push({
            id: 'enter_active_ranking',
            icon: '🎟️',
            title: `כניסה לדירוג הפעילים של ${halfLabel}`,
            badge: `עוד ${neededGames} מש׳`,
            description: `שיחקת ${hEntry.gamesPlayed} משחקים ב${halfLabel} — עוד ${neededGames} השתתפויות ב${monthName} יכניסו אותך רשמית לטבלת הדירוג!`,
          });
        }

        // Mission 2: All-time overtake if different from primary table target
        const atIdx = allTimeTable.ranked.findIndex(e => e.playerId === pid);
        if (atIdx > 0 && primaryTable !== allTimeTable) {
          const atAbove = allTimeTable.ranked[atIdx - 1];
          const atGap = Math.max(1, atAbove.profit - allTimeTable.ranked[atIdx].profit);
          if (atGap <= 600) {
            missions.push({
              id: 'all_time_chase',
              icon: '🏛️',
              title: `טיפוס בדירוג כל הזמנים (#${atAbove.rank})`,
              badge: `פער ${fmtShekel(atGap)}`,
              description: `בטבלת כל הזמנים של המועדון אתה רחוק רק ${fmtShekel(atGap)} מעקיפה היסטורית של ${atAbove.playerName} למקום ה-#${atAbove.rank}!`,
            });
          }
        }

        // Mission 3: Personal best month record challenge
        if (bestHistMonth > 0) {
          missions.push({
            id: 'personal_best_month',
            icon: '🚀',
            title: 'ניפוץ שיא הרווח החודשי האישי',
            badge: `השיא שלך: ${fmtSignedShekel(bestHistMonth)}`,
            description: `החודש הרווחי ביותר בקריירה שלך עד היום עומד על ${fmtSignedShekel(bestHistMonth)}. חודש חזק ב${monthName} יכול לקבוע שיא אישי חדש!`,
          });
        }

        personal = {
          playerId: pid,
          playerName: viewerObj.name,
          halfRank: hRanked?.rank ?? null,
          halfProfit: hEntry?.profit ?? 0,
          yearRank: yRanked?.rank ?? null,
          yearProfit: yEntry?.profit ?? 0,
          allTimeRank: atRanked?.rank ?? null,
          allTimeProfit: atEntry?.profit ?? 0,
          bestHistoricalMonthProfit: bestHistMonth,
          targetMonthAvgProfit,
          targetMonthGamesCount,
          missions: missions.slice(0, 2),
        };
      }
    }

    // ─── 6. Prepare AI Context Summary Lines ───
    const regularsLines: string[] = [];
    for (const p of allPlayers) {
      if (p.type === 'guest') continue;
      const yE = yearTable.allEntries.get(p.id);
      const hE = halfTable.allEntries.get(p.id);
      const atE = allTimeTable.allEntries.get(p.id);
      if (!atE || atE.gamesPlayed < 3) continue;
      const yRank = yearTable.ranked.find(x => x.playerId === p.id)?.rank;
      const hRank = halfTable.ranked.find(x => x.playerId === p.id)?.rank;
      const atRank = allTimeTable.ranked.find(x => x.playerId === p.id)?.rank;

      regularsLines.push(
        `- ${p.name}: עונת ${year}: ${yE ? `${yE.profit >= 0 ? '+' : ''}₪${yE.profit} (${yE.gamesPlayed} מש׳${yRank ? `, מקום #${yRank}` : ''})` : '0 מש׳'} | ` +
        `${halfLabel}: ${hE ? `${hE.profit >= 0 ? '+' : ''}₪${hE.profit} (${hE.gamesPlayed} מש׳${hRank ? `, מקום #${hRank}` : ''})` : '0 מש׳'} | ` +
        `כל הזמנים: ${atE.profit >= 0 ? '+' : ''}₪${atE.profit} (${atE.gamesPlayed} מש׳${atRank ? `, מקום #${atRank}` : ''})`
      );
    }

    const battlesLines = rawBattles.map(b => `- ${b.icon} ${b.title} [${b.badge}]: ${b.description}`);
    const milestonesLines = topMilestones.map(m => `- ${m.icon} ${m.title} [${m.badge}]: ${m.description}`);
    const finaleLines = finaleSpotlights.map(f => `- 🏆 ${f.title}: ${f.headlineBattle}`);
    const monthSoFarLines = isLiveMonth
      ? monthTable.ranked.slice(0, 8).map(e =>
          `- ${e.playerName}: ${e.profit >= 0 ? '+' : ''}₪${e.profit} ב-${e.gamesPlayed} מש׳ ב${monthName} עד כה (מקום #${e.rank} החודש)`)
      : undefined;

    const lastPriorGame = baselineGames[baselineGames.length - 1];
    const lastPriorDateStr = lastPriorGame
      ? `${getGameDate(lastPriorGame).getDate()}/${getGameDate(lastPriorGame).getMonth() + 1}/${getGameDate(lastPriorGame).getFullYear()}`
      : '';

    const liveSignature = isPastMonth ? undefined : `g${baselineGames.length}`;

    return {
      periodKey: buildOutlookKey(year, month, liveSignature),
      year,
      month,
      monthName,
      title: isLiveMonth
        ? `${monthName} ${year} — בעיצומו של החודש`
        : `לקראת חודש ${monthName} ${year}`,
      shortLabel: `${monthName} ${year}`,
      isCurrentOrFuture: year > now.getFullYear() || (year === now.getFullYear() && month >= (now.getMonth() + 1)),
      isHalfFinale,
      isYearFinale,
      finaleTitle: isYearFinale
        ? `🏆 נעילת עונת ${year} ו${halfLabel}`
        : isHalfFinale
          ? `🏆 נעילת ${halfLabel}`
          : undefined,
      finaleSubtitle: isYearFinale
        ? `חודש ההכרעה האחרון של השנה! כל הקופות של ${monthName} יקבעו מי יוכתר לאלוף עונת ${year}, מי יקטוף את תואר ${halfLabel} ומי ייכנס לפודיום.`
        : isHalfFinale
          ? `הישורת האחרונה של ${halfLabel}! המשחקים ב${monthName} יכריעו את תמונת האליפות והפודיום של החציון.`
          : undefined,
      expectedGameNightsCount: expectedWindows.length || 4,
      expectedGameDates: expectedWindows,
      cutoffLabel: lastPriorDateStr
        ? `מעודכן אחרי משחק ה-${lastPriorDateStr}${isLiveMonth ? ` · ${monthGamesPlayed} משחקים כבר שוחקו ב${monthName}` : ''}`
        : 'מעודכן לנתוני המועדון',
      halfLabel,
      yearLabel,
      halfStandings: halfTable.ranked,
      yearStandings: yearTable.ranked,
      allTimeStandings: allTimeTable.ranked,
      finaleSpotlights,
      battles: finalBattles,
      milestones: topMilestones,
      topHistoricalMonths,
      personal,
      aiContextSummary: {
        regularsLines,
        battlesLines,
        milestonesLines,
        finaleLines,
        monthSoFarLines,
      },
      monthGamesPlayed,
      isLiveMonth,
    };
  } catch (err) {
    console.warn('computePeriodOutlook failed:', err);
    return null;
  }
}
