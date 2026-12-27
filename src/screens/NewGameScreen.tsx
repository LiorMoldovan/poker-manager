import { useState, useEffect, useRef, useCallback, useLayoutEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation, type TranslationKey } from '../i18n';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';
import { useNavigate, useLocation } from 'react-router-dom';
import { hapticTap, hapticSuccess } from '../utils/haptics';
import { Player, PlayerType, PlayerStats, GameForecast, Game, PendingForecast } from '../types';
import { getAllPlayers, addPlayer, createGame, getPlayerByName, getPlayerStats, savePendingForecast, getPendingForecast, clearPendingForecast, checkForecastMatch, linkForecastToGame, publishPendingForecast, getActiveGame, getGamePlayers, deleteGame, getAllGames, getAllGamePlayers, getSettings, updateGame, saveTTSPool, flushGameCreation, linkPollToGame, getAllPolls, isPlayerFemale } from '../database/storage';
import { showToast } from '../components/Toast';
import { forceRefreshPlayersFromDb, forceRefreshPollsFromDb } from '../database/supabaseCache';
import { cleanNumber } from '../utils/calculations';
import { usePermissions } from '../App';
import { generateAIForecasts, getGeminiApiKey, getLastUsedModel, getModelDisplayName, PlayerForecastData, ForecastResult, GlobalRankingContext, detectPeriodMarkers, generateLiveGameTTSPool } from '../utils/geminiAI';
import { getComboHistory, buildComboHistoryText, ComboHistory, formatTimeAttribution, formatHebrewNames } from '../utils/comboHistory';
import AIProgressBar from '../components/AIProgressBar';
import AIKeyMissingNotice from '../components/AIKeyMissingNotice';
import { canUserGenerateAI } from '../utils/aiEligibility';
import { withAITiming } from '../utils/aiTiming';
import { PeriodMarkers } from '../types';
import { HomeDashboard } from '../components/HomeDashboard';

/** קצת מתחת ל-2 — פחות פיקסלים להעלאה לווטסאפ, עדיין חד מספיק לטלפון */
const FORECAST_SHARE_CAPTURE_SCALE = 1.7;

const FORECAST_SEQUENTIAL_SHARE_TIP_KEY = 'pm-forecast-sequential-share-tip';

function sleepForecastShare(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function canvasToForecastShareFile(canvas: HTMLCanvasElement, baseName: string): Promise<File> {
  const webpBlob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/webp', 0.88);
  });
  if (webpBlob && webpBlob.size > 0) {
    return new File([webpBlob], `${baseName}.webp`, { type: 'image/webp' });
  }
  const pngBlob = await new Promise<Blob>((resolve) => {
    canvas.toBlob((b) => resolve(b!), 'image/png', 1.0);
  });
  return new File([pngBlob], `${baseName}.png`, { type: 'image/png' });
}

/**
 * שיתוף מרובה קבצים לווטסאפ: ניסיון מרובד → אם לא נתמך/נכשל, תמונה אחר תמונה (יציב יותר במכשירים מסוימים) → הורדה.
 *
 * `options.showSequentialTip` is invoked once per session before the
 * first sequential share, and must return a Promise that resolves when
 * the user has acknowledged the tip. The caller wires this to a styled
 * in-app modal so we don't fall back to native window.alert().
 */
async function shareImageFilesForWhatsApp(
  files: File[],
  options?: { showSequentialTip?: (count: number) => Promise<void> },
): Promise<void> {
  const caption = '🔮 תחזית פוקר';

  const downloadAllAndOpenWa = () => {
    for (const file of files) {
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.click();
      URL.revokeObjectURL(url);
    }
    const todayShort = new Date().toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'short' });
    window.open(
      `https://wa.me/?text=${encodeURIComponent(`🔮 תחזית פוקר - ${todayShort}\n\n(${files.length} קבצים הורדו — צרף לפי הסדר 1→${files.length})`)}`,
      '_blank',
    );
  };

  const shareSequential = async () => {
    if (
      files.length > 1
      && typeof sessionStorage !== 'undefined'
      && !sessionStorage.getItem(FORECAST_SEQUENTIAL_SHARE_TIP_KEY)
      && options?.showSequentialTip
    ) {
      sessionStorage.setItem(FORECAST_SEQUENTIAL_SHARE_TIP_KEY, '1');
      await options.showSequentialTip(files.length);
    }
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [f] })) {
        downloadAllAndOpenWa();
        return;
      }
      const text = files.length > 1 ? `${caption} (${i + 1}/${files.length})` : caption;
      await navigator.share({ files: [f], title: 'תחזית פוקר', text });
      if (i < files.length - 1) await sleepForecastShare(520);
    }
  };

  if (!navigator.share) {
    downloadAllAndOpenWa();
    return;
  }

  const canMulti =
    files.length === 1 || (typeof navigator.canShare === 'function' && navigator.canShare({ files }));

  const tryMulti = async () => {
    await navigator.share({ files, title: 'תחזית פוקר', text: caption });
  };

  try {
    if (canMulti) {
      try {
        await tryMulti();
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') throw e;
        if (files.length <= 1) throw e;
      }
    }
    await shareSequential();
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return;
    downloadAllAndOpenWa();
  }
}

const DEFAULT_LOCATIONS: string[] = [];

const getNextGameNightDate = (gameNightDays: number[]): Date => {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const twoWeeksMs = 14 * 86400000;

  // Prefer an upcoming confirmed/open poll date over generic day-of-week heuristic
  // so period markers (e.g. first game of a new year when Dec 31 is skipped) match reality.
  try {
    const polls = getAllPolls().filter(
      p => !p.confirmedGameId && (p.status === 'confirmed' || p.status === 'open' || p.status === 'expanded')
    );
    for (const p of polls) {
      const confirmedDate = p.confirmedDateId
        ? p.dates.find(d => d.id === p.confirmedDateId && !d.disabledAt)
        : undefined;
      if (confirmedDate?.proposedDate) {
        const dt = new Date(`${confirmedDate.proposedDate}T${confirmedDate.proposedTime || '20:00'}`);
        if (!Number.isNaN(dt.getTime()) && dt.getTime() >= todayStart && dt.getTime() - todayStart <= twoWeeksMs) {
          return dt;
        }
      }
    }
  } catch { /* fallback to gameNightDays */ }

  const today = now.getDay();
  if (gameNightDays.includes(today)) return now;
  for (let offset = 1; offset <= 7; offset++) {
    const candidate = new Date(now);
    candidate.setDate(now.getDate() + offset);
    if (gameNightDays.includes(candidate.getDay())) return candidate;
  }
  return now;
};

const PERIOD_OPTIONS: { value: string; getMarkerOverrides: () => Partial<PeriodMarkers> }[] = [
  { value: 'regular', getMarkerOverrides: () => ({ isFirstGameOfMonth: false, isLastGameOfMonth: false, isFirstGameOfHalf: false, isLastGameOfHalf: false, isFirstGameOfYear: false, isLastGameOfYear: false }) },
  { value: 'firstMonth', getMarkerOverrides: () => ({ isFirstGameOfMonth: true, isLastGameOfMonth: false }) },
  { value: 'lastMonth', getMarkerOverrides: () => ({ isLastGameOfMonth: true, isFirstGameOfMonth: false }) },
  { value: 'firstHalf', getMarkerOverrides: () => ({ isFirstGameOfHalf: true, isFirstGameOfMonth: true, isLastGameOfHalf: false }) },
  { value: 'lastHalf', getMarkerOverrides: () => ({ isLastGameOfHalf: true, isLastGameOfMonth: true, isFirstGameOfHalf: false }) },
  { value: 'firstYear', getMarkerOverrides: () => ({ isFirstGameOfYear: true, isFirstGameOfHalf: true, isFirstGameOfMonth: true, isLastGameOfYear: false }) },
  { value: 'lastYear', getMarkerOverrides: () => ({ isLastGameOfYear: true, isLastGameOfHalf: true, isLastGameOfMonth: true, isFirstGameOfYear: false }) },
];

const getAutoDetectedPeriodValue = (markers: PeriodMarkers): string => {
  if (markers.isFirstGameOfYear) return 'firstYear';
  if (markers.isLastGameOfYear) return 'lastYear';
  if (markers.isFirstGameOfHalf) return 'firstHalf';
  if (markers.isLastGameOfHalf) return 'lastHalf';
  if (markers.isFirstGameOfMonth) return 'firstMonth';
  if (markers.isLastGameOfMonth) return 'lastMonth';
  return 'regular';
};

const applyPeriodOverride = (base: PeriodMarkers, override: string | null): PeriodMarkers => {
  if (!override) return base;
  const option = PERIOD_OPTIONS.find(o => o.value === override);
  if (!option) return base;
  return { ...base, ...option.getMarkerOverrides() };
};

// State payload passed via navigate('/new-game', { state: { fromPoll } })
// when the admin clicks "Start Scheduled Game" on a confirmed poll.
// Drives one-shot prefill of players + location, and is consumed
// (history-replaced) after the prefill effect runs.
type FromPollNavState = {
  fromPoll?: {
    pollId: string;
    playerIds: string[];
    location?: string;
  };
};

const NewGameScreen = () => {
  const navigate = useNavigate();
  const routerLocation = useLocation();
  const { t, isRTL } = useTranslation();
  const periodLabel = (value: string) => t(`period.${value}` as TranslationKey);
  const { role, playerName, trainingEnabled, isSuperAdmin, isOwner } = usePermissions();
  const isAdmin = role === 'admin' || isSuperAdmin || isOwner;
  // Owner, or a non-owner admin who set a personal device key, may trigger AI.
  const canUseAI = canUserGenerateAI(isOwner, isAdmin);
  const isMember = role === 'member' && !isSuperAdmin;
  // ── Screen mode ──
  // The same component powers two routes:
  //   '/'         → home dashboard (everyone): training widget +
  //                 HomeDashboard cards. No admin form.
  //   '/new-game' → admin-only "start a new game" action screen with
  //                 the player picker, forecast, period markers, and
  //                 start-game button. App.tsx redirects members away
  //                 from /new-game so we don't need a member fallback
  //                 here, but we still gate the form on `!isMember` as
  //                 a defensive belt-and-suspenders.
  // The active-game resume banner shows in both modes — admins need to
  // see "you have an unfinished game" no matter where they land.
  const mode: 'home' | 'new-game' = routerLocation.pathname === '/new-game' ? 'new-game' : 'home';
  const [players, setPlayers] = useState<Player[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showAddPlayer, setShowAddPlayer] = useState(false);
  const [newPlayerName, setNewPlayerName] = useState('');
  const [newPlayerType, setNewPlayerType] = useState<PlayerType>('guest');
  const [error, setError] = useState('');
  const [showPermanentGuests, setShowPermanentGuests] = useState(false);
  const [showGuests, setShowGuests] = useState(false);
  const [showForecast, setShowForecast] = useState(false);
  const [playerStats, setPlayerStats] = useState<PlayerStats[]>([]);
  const [gameLocation, setGameLocation] = useState<string>('');
  const [customLocation, setCustomLocation] = useState<string>('');
  const [isSharing, setIsSharing] = useState(false);
  // Sequential-share tip modal — replaces the old native window.alert()
  // so it matches the rest of the app's premium chrome. The ref keeps
  // the resolver across the render cycle so the share-loop can `await`
  // until the user dismisses the tip.
  const [sequentialTip, setSequentialTip] = useState<{ count: number } | null>(null);
  const sequentialTipResolverRef = useRef<(() => void) | null>(null);
  const [cachedForecasts, setCachedForecasts] = useState<ReturnType<typeof generateForecasts> | null>(null);
  const [aiForecasts, setAiForecasts] = useState<ForecastResult[] | null>(null);
  const [comboHistory, setComboHistory] = useState<ComboHistory | null>(null);
  const [isLoadingAI, setIsLoadingAI] = useState(false);
  const [aiModelName, setAiModelName] = useState<string>('');
  const [aiError, setAiError] = useState<string | null>(null);
  // Localhost-dev / undeployed environment marker — set when the
  // forecast call comes back with the AI_PROXY_UNAVAILABLE sentinel
  // (synthesized by `apiProxy.ts` for HTML-404 responses to /api/*).
  // Drives the in-modal "AI runs only on the deployed site" notice.
  const [aiProxyDown, setAiProxyDown] = useState(false);
  const [retryCountdown, setRetryCountdown] = useState<number | null>(null);
  const [showMismatchDialog, setShowMismatchDialog] = useState(false);
  const [mismatchInfo, setMismatchInfo] = useState<{
    addedPlayers: string[];
    removedPlayers: string[];
    pendingDate: string;
  } | null>(null);
  const [activeGame, setActiveGame] = useState<Game | null>(null);
  const [activeGamePlayers, setActiveGamePlayers] = useState<string[]>([]);
  const [showAbandonConfirm, setShowAbandonConfirm] = useState(false);
  const [periodMarkers, setPeriodMarkers] = useState<PeriodMarkers | null>(null);
  const [periodOverride, setPeriodOverride] = useState<string | null>(null); // null = auto-detect
  const [showPeriodDropdown, setShowPeriodDropdown] = useState(false);
  // Period-dropdown popover anchors to this button's viewport rect.
  // Stored in state so the portal'd popover re-renders to follow the
  // trigger when the page scrolls / window resizes. See the StyledSelect
  // component for the same pattern — both use portal + position:fixed
  // to escape ancestor stacking contexts (modals, fixed banners) that
  // would otherwise hide a position:absolute popover.
  const periodTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [periodTriggerRect, setPeriodTriggerRect] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    if (!showPeriodDropdown) {
      setPeriodTriggerRect(null);
      return;
    }
    const measure = () => {
      if (periodTriggerRef.current) {
        setPeriodTriggerRect(periodTriggerRef.current.getBoundingClientRect());
      }
    };
    measure();
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [showPeriodDropdown]);
  const [publishedForecast, setPublishedForecast] = useState<ReturnType<typeof getPendingForecast>>(null);
  const [publishedExpanded, setPublishedExpanded] = useState(false);
  const publishedComboHistory = useMemo(() => {
    if (!publishedForecast?.playerIds || publishedForecast.playerIds.length === 0) return null;
    return getComboHistory(publishedForecast.playerIds);
  }, [publishedForecast]);

  const forecastMismatch = useMemo(() => {
    if (!publishedForecast?.playerIds || publishedForecast.playerIds.length === 0) return null;
    const currentIds = Array.from(selectedIds);
    if (currentIds.length === 0) return null;
    const fSet = new Set(publishedForecast.playerIds);
    const cSet = new Set(currentIds);
    const missingFromForecast = currentIds.filter(id => !fSet.has(id));
    const missingFromCurrent = publishedForecast.playerIds.filter(id => !cSet.has(id));
    if (missingFromForecast.length === 0 && missingFromCurrent.length === 0) return null;
    return {
      added: missingFromForecast.map(id => players.find(p => p.id === id)?.name || id),
      removed: missingFromCurrent.map(id => players.find(p => p.id === id)?.name || id),
    };
  }, [publishedForecast, selectedIds, players]);
  const forecastRef = useRef<HTMLDivElement>(null);
  const retryTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Holds the source poll id (if user came here via "Start Scheduled Game")
  // so that on game creation we can link poll → game. Survives re-renders.
  const pollLinkIdRef = useRef<string | null>(null);
  // Holds player ids that arrived via fromPoll prefill, pending tier-section
  // auto-expansion. Consumed by an effect once `players` is loaded so that
  // any pre-selected non-permanent players are visible (not hidden inside
  // the collapsed permanent_guest / guest sections).
  const pendingExpandIdsRef = useRef<string[] | null>(null);

  // One-shot consumption of fromPoll navigation state. Fires once on mount
  // and replaces the history state so a refresh doesn't re-trigger prefill.
  useEffect(() => {
    const navState = routerLocation.state as FromPollNavState | null;
    const fromPoll = navState?.fromPoll;
    if (!fromPoll) return;
    pollLinkIdRef.current = fromPoll.pollId;
    if (fromPoll.playerIds && fromPoll.playerIds.length > 0) {
      setSelectedIds(new Set(fromPoll.playerIds));
      pendingExpandIdsRef.current = [...fromPoll.playerIds];
    }
    if (fromPoll.location && fromPoll.location.trim()) {
      const loc = fromPoll.location.trim();
      try {
        const known = (getSettings().locations || []) as string[];
        if (known.includes(loc)) {
          setGameLocation(loc);
          setCustomLocation('');
        } else {
          setGameLocation('other');
          setCustomLocation(loc);
        }
      } catch {
        setGameLocation('other');
        setCustomLocation(loc);
      }
    }
    // Clear the navigation state so revisits/refreshes don't re-prefill.
    navigate(routerLocation.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Once players are loaded, auto-expand any tier sections that contain
  // pre-selected players from the poll prefill. Clears the ref after
  // running once so it doesn't fight the user's manual collapse toggles.
  useEffect(() => {
    const ids = pendingExpandIdsRef.current;
    if (!ids || players.length === 0) return;
    const byId = new Map(players.map(p => [p.id, p]));
    let needPermanentGuests = false;
    let needGuests = false;
    for (const id of ids) {
      const p = byId.get(id);
      if (!p) continue;
      if (p.type === 'permanent_guest') needPermanentGuests = true;
      else if (p.type === 'guest') needGuests = true;
    }
    if (needPermanentGuests) setShowPermanentGuests(true);
    if (needGuests) setShowGuests(true);
    pendingExpandIdsRef.current = null;
  }, [players]);

  useEffect(() => {
    loadPlayers();
    checkForActiveGame();
    // Load forecast if exists (published for all, unpublished for admin)
    const pending = getPendingForecast();
    if (pending && !pending.linkedGameId && (pending.published || isAdmin)) {
      setPublishedForecast(pending);
    }
    // Auto-detect period markers
    try {
      const settings = getSettings();
      const allGames = getAllGames();
      const days = settings.gameNightDays || [4, 6];
      const markers = detectPeriodMarkers(getNextGameNightDate(days), allGames, days);
      setPeriodMarkers(markers);
    } catch (e) { console.warn('Period detection failed:', e); }
    return () => {
      if (retryTimerRef.current) clearInterval(retryTimerRef.current);
    };
  }, []);

  const checkForActiveGame = () => {
    const active = getActiveGame();
    if (active) {
      setActiveGame(active);
      const gamePlayers = getGamePlayers(active.id);
      setActiveGamePlayers(gamePlayers.map(gp => gp.playerName));
    } else {
      setActiveGame(null);
      setActiveGamePlayers([]);
    }
  };

  const handleResumeGame = () => {
    if (!activeGame) return;
    if (activeGame.status === 'live') {
      navigate(`/live-game/${activeGame.id}`);
    } else if (activeGame.status === 'chip_entry') {
      navigate(`/chip-entry/${activeGame.id}`);
    }
  };

  const handleAbandonGame = () => {
    if (!activeGame) return;
    deleteGame(activeGame.id);
    setActiveGame(null);
    setActiveGamePlayers([]);
    setShowAbandonConfirm(false);
  };

  const loadPlayers = () => {
    setPlayers(getAllPlayers());
    setPlayerStats(getPlayerStats());
  };

  // On tab focus / app return, force a DB refresh of the players AND polls
  // caches before re-rendering. The HomeDashboard rendered below reads
  // `getAllPolls()` for the schedule card's vote counts and `getAllPlayers()`
  // for leaderboard/teaser logic — both come straight from the in-memory
  // cache. If the Realtime WebSocket missed an event while the phone was
  // asleep (peer voted, admin added a player), a plain re-render would
  // paint stale data; the forced refresh closes that gap. The two helpers
  // share the same 500ms debounce in `scheduleRealtimeRefresh`, so calling
  // both coalesces into a single roundtrip per refresh group.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useRealtimeRefresh(
    useCallback(() => loadPlayers(), []),
    useCallback(() => {
      forceRefreshPlayersFromDb();
      forceRefreshPollsFromDb();
    }, []),
  );

  // Separate players by type
  const permanentPlayers = players.filter(p => p.type === 'permanent');
  const permanentGuestPlayers = players.filter(p => p.type === 'permanent_guest');
  const guestPlayers = players.filter(p => p.type === 'guest');

  const togglePlayer = (id: string) => {
    hapticTap();
    const newSelected = new Set(selectedIds);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedIds(newSelected);
  };

  // Select/Deselect only permanent players (dynamically based on player.type === 'permanent')
  const selectAll = () => {
    // Get IDs of players with type 'permanent' only
    const permanentIds = new Set(permanentPlayers.map(p => p.id));
    const allPermanentSelected = permanentPlayers.length > 0 &&
      permanentPlayers.every(p => selectedIds.has(p.id));

    if (allPermanentSelected) {
      // All permanent are selected - deselect ONLY permanent players
      setSelectedIds(prev => {
        const newSet = new Set<string>();
        // Keep only non-permanent selections
        prev.forEach(id => {
          if (!permanentIds.has(id)) {
            newSet.add(id);
          }
        });
        return newSet;
      });
    } else {
      // Select ONLY permanent players (replace current selection)
      setSelectedIds(new Set(permanentPlayers.map(p => p.id)));
    }
  };

  const handleAddPlayer = () => {
    const trimmedName = newPlayerName.trim();
    if (!trimmedName) {
      setError(t('newGame.emptyName'));
      return;
    }

    if (getPlayerByName(trimmedName)) {
      setError(t('newGame.duplicateName'));
      return;
    }

    const newPlayer = addPlayer(trimmedName, newPlayerType);
    setPlayers([...players, newPlayer]);
    setSelectedIds(new Set([...selectedIds, newPlayer.id]));
    setNewPlayerName('');
    setNewPlayerType('guest');
    setShowAddPlayer(false);
    setError('');
    // Expand the relevant section when adding
    if (newPlayerType === 'guest') {
      setShowGuests(true);
    } else if (newPlayerType === 'permanent_guest') {
      setShowPermanentGuests(true);
    }
  };

  const handleStartGame = () => {
    if (selectedIds.size < 2) {
      setError(t('newGame.minPlayers'));
      return;
    }

    if (getActiveGame()) {
      setError(t('newGame.activeGameExists'));
      return;
    }

    const location = gameLocation === 'other' ? customLocation.trim() : gameLocation;
    const hasLocations = (getSettings().locations ?? DEFAULT_LOCATIONS).length > 0;
    if (hasLocations && !location) {
      setError(t('newGame.selectLocation'));
      return;
    }

    // Check if there's a pending forecast
    const { matches, pending, addedPlayers, removedPlayers } = checkForecastMatch(Array.from(selectedIds));

    if (pending) {
      if (matches) {
        // 100% match - auto-link and proceed
        startGameWithForecast(pending.forecasts);
      } else {
        // Mismatch - show dialog
        const addedNames = addedPlayers.map(id => players.find(p => p.id === id)?.name || id);
        const removedNames = removedPlayers.map(id => {
          // Find name from pending forecast
          const forecast = pending.forecasts.find(f => {
            const player = players.find(p => p.name === f.playerName);
            return player?.id === id;
          });
          return forecast?.playerName || id;
        });

        setMismatchInfo({
          addedPlayers: addedNames,
          removedPlayers: removedNames,
          pendingDate: new Date(pending.createdAt).toLocaleDateString('he-IL', {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit'
          })
        });
        setShowMismatchDialog(true);
      }
    } else {
      // No pending forecast - just start game
      startGameWithForecast(undefined);
    }
  };

  const startGameWithForecast = async (forecasts?: GameForecast[]) => {
    hapticSuccess();
    const location = gameLocation === 'other' ? customLocation.trim() : gameLocation;
    const game = createGame(Array.from(selectedIds), location || undefined, forecasts);

    if (forecasts) {
      linkForecastToGame(game.id);
    }
    clearPendingForecast();
    setPublishedForecast(null);

    if (periodMarkers) {
      updateGame(game.id, { periodMarkers });
    }

    // Link the new game to its originating poll. Three paths:
    //   1. The admin clicked the poll's "Start Scheduled Game" button —
    //      `pollLinkIdRef` is set, use it directly. (Pre-existing flow.)
    //   2. The admin started the game from the regular New Game flow on
    //      a CONFIRMED poll — `pollLinkIdRef` is null. Match against the
    //      pinned date (confirmedDateId) within ±6h of `game.date`.
    //   3. The admin started the game from the regular New Game flow on
    //      an OPEN or EXPANDED poll — admin released the pin pre-game
    //      (or never pinned). Match against ANY proposed date of any
    //      active poll, picking the closest by absolute time delta.
    // Without paths 2 and 3, `confirmed_game_id` stays NULL → Home keeps
    // showing a stale "ערב פוקר נקבע" card forever AND ScheduleTab keeps
    // the poll in the active list with future-dated alternatives still
    // looking like options. HomeDashboard's auto-link effect would
    // eventually catch path 2, but path 3 needs the explicit broader
    // match. The RPC is idempotent (`WHERE confirmed_game_id IS NULL`)
    // so a double-link from path 2/3 + the dashboard heal is harmless.
    const linkPollId = pollLinkIdRef.current ?? (() => {
      const SIX_H_MS = 6 * 60 * 60 * 1000;
      const gameMs = new Date(game.date).getTime();
      let bestMatch: { pollId: string; deltaMs: number } | null = null;
      for (const p of getAllPolls()) {
        if (p.confirmedGameId) continue;
        if (p.status !== 'confirmed' && p.status !== 'open' && p.status !== 'expanded') continue;
        const candidateDates = p.confirmedDateId
          ? p.dates.filter(d => d.id === p.confirmedDateId)
          : p.dates;
        for (const d of candidateDates) {
          if (!d.proposedDate) continue;
          const ms = new Date(`${d.proposedDate}T${d.proposedTime || '20:00'}`).getTime();
          if (Number.isNaN(ms)) continue;
          const delta = Math.abs(ms - gameMs);
          if (delta > SIX_H_MS) continue;
          if (!bestMatch || delta < bestMatch.deltaMs) {
            bestMatch = { pollId: p.id, deltaMs: delta };
          }
        }
      }
      return bestMatch?.pollId ?? null;
    })();
    if (linkPollId) {
      pollLinkIdRef.current = null;
      linkPollToGame(linkPollId, game.id).catch(err => {
        console.warn('linkPollToGame failed (non-blocking):', err);
      });
    }

    // v6.8.9 — AWAIT the initial sync, don't fire-and-forget.
    //
    // History: this used to be fire-and-forget. createGame would push the
    // new games row + 7 game_players into the local cache, schedule the
    // Supabase sync, and immediately navigate to /live-game/:id. If the
    // GAME_PLAYERS upsert failed (network blip, RLS, 1,741-row batch
    // timeout — see supabaseCache GAME_PLAYERS case), the failure went
    // to console.warn and the user was already on LiveGameScreen with a
    // roster that only existed locally. They'd play the whole game,
    // complete it, hit ChipEntryScreen, finalize — and end up with a
    // games row in Supabase but ZERO game_players, because every
    // subsequent flush kept hitting the same silent failure. Two
    // confirmed incidents (May 20 + May 31 2026) destroyed real game
    // history this way. Restoration from the auto game-end backup was
    // the only recovery.
    //
    // The fix: await the flush BEFORE navigating. If it fails, rollback
    // the local createGame (deleteGame issues both the local removal
    // and an explicit supabase.from('games').delete() — the latter is a
    // no-op if the games row never reached the server, which is the
    // expected failure shape here) and tell the user. They re-try, the
    // sync succeeds (mobile network blip cleared), and the game is
    // committed atomically. No more silent partial state.
    try {
      await flushGameCreation();
    } catch (err) {
      console.warn('Game creation flush failed:', err);
      deleteGame(game.id);
      showToast('שמירת המשחק נכשלה — נא לבדוק את החיבור ולנסות שוב', 'error');
      return;
    }

    // TTS pool generation is now FIRE-AND-FORGET. Previously we awaited
    // it here (blocking the Start button with a "preparing the evening"
    // spinner for 20-30s). The pool is purely additive flavor — every
    // consumer in LiveGameScreen (`pickFromPool`, `pickFromPlayerAnticipated`
    // etc.) returns null when the pool isn't loaded and the hardcoded
    // Hebrew lines take over. So we can navigate instantly and let the
    // pool arrive in the background; LiveGameScreen listens for the
    // `tts-pool-ready` event below and swaps the spinner badge for the
    // model name once it lands. The promise survives this component's
    // unmount because it's plain async work — no setState, no React refs.
    const apiKey = getGeminiApiKey();
    const willGenerateTTS = !!apiKey && canUseAI;
    if (willGenerateTTS) {
      const gameId = game.id;
      const stats2026 = getPlayerStats({ start: new Date('2026-01-01') });
      const playerIdArr = Array.from(selectedIds);
      const playerNameArr = playerIdArr.map(id => players.find(p => p.id === id)?.name || '');
      const ttsLocation = location || undefined;
      void withAITiming('tts_pool', () => generateLiveGameTTSPool(gameId, playerIdArr, playerNameArr, stats2026, ttsLocation))
        .then((pool) => {
          if (pool) {
            const ttsModel = getModelDisplayName(getLastUsedModel());
            saveTTSPool(gameId, pool, ttsModel);
            console.log('🎙️ TTS pool saved for game', gameId, `(model: ${ttsModel})`);
          }
        })
        .catch((err) => {
          console.warn('TTS pool generation failed (non-blocking):', err);
        })
        .finally(() => {
          window.dispatchEvent(new CustomEvent('tts-pool-ready', { detail: { gameId } }));
        });
    }

    navigate(`/live-game/${game.id}`, { state: { ttsLoading: willGenerateTTS } });
  };

  // Handle mismatch: Generate new forecast
  const handleUpdateForecast = () => {
    setShowMismatchDialog(false);
    clearPendingForecast();
    setPublishedForecast(null);
    handleShowForecast(); // Generate new forecast for current players
  };

  // Handle mismatch: Keep old forecast (only compare matching players)
  const handleKeepOldForecast = () => {
    setShowMismatchDialog(false);
    const pending = getPendingForecast();
    if (pending) {
      startGameWithForecast(pending.forecasts);
    }
  };

  // Handle mismatch: Start without forecast
  const handleStartWithoutForecast = () => {
    setShowMismatchDialog(false);
    clearPendingForecast();
    setPublishedForecast(null);
    startGameWithForecast(undefined);
  };

  const handlePublishForecast = () => {
    publishPendingForecast(true);
    setPublishedForecast(getPendingForecast());
  };

  const handleUnpublishForecast = () => {
    publishPendingForecast(false);
    setPublishedForecast(getPendingForecast());
  };

  const handleDeleteForecast = () => {
    clearPendingForecast();
    setPublishedForecast(null);
  };

  const handleSharePublished = () => {
    if (!publishedForecast) return;
    const restored: ForecastResult[] = publishedForecast.forecasts.map((f, i) => ({
      name: f.playerName,
      expectedProfit: f.expectedProfit,
      highlight: f.highlight || '',
      sentence: f.sentence || '',
      isSurprise: f.isSurprise || false,
      preGameTeaser: i === 0 ? (publishedForecast.preGameTeaser || '') : '',
    }));
    setAiForecasts(restored);
    if (publishedForecast.aiModel) setAiModelName(publishedForecast.aiModel);
    if (publishedForecast.playerIds && publishedForecast.playerIds.length > 0) {
      setComboHistory(getComboHistory(publishedForecast.playerIds));
    }
    setShowForecast(true);
  };

  // Get stats for a player
  const getStatsForPlayer = (playerId: string): PlayerStats | undefined => {
    return playerStats.find(s => s.playerId === playerId);
  };

  // ============ SMART FORECAST SYSTEM WITH DYNAMIC HIGHLIGHTS ============

  const isFemale = (name: string): boolean => {
    const player = players.find(p => p.name === name);
    return player?.gender === 'female';
  };

  interface RecentAnalysis {
    recentWins: number;
    recentLosses: number;
    recentProfit: number;
    recentAvg: number;
    gamesCount: number;
    trend: 'hot' | 'cold' | 'improving' | 'declining' | 'stable';
    highlights: string;
    daysSinceLastGame: number;
    isActive: boolean; // played in last 2 months
  }

  // Calculate days since last game
  const getDaysSinceLastGame = (stats: PlayerStats): number => {
    const lastGames = stats.lastGameResults || [];
    if (lastGames.length === 0) return 999;

    const lastGameDate = lastGames[0]?.date;
    if (!lastGameDate) return 999;

    const lastDate = new Date(lastGameDate);
    const now = new Date();
    return Math.floor((now.getTime() - lastDate.getTime()) / (1000 * 60 * 60 * 24));
  };

  // Generate DYNAMIC personalized highlight based on ACTUAL recency
  const generateDynamicHighlight = (stats: PlayerStats, daysSince: number, playerName: string): string => {
    const lastGames = stats.lastGameResults || [];
    const gamesCount = lastGames.length;
    if (gamesCount === 0) return '';

    const fem = isFemale(playerName);
    const g = (m: string, f: string) => fem ? f : m;

    const recentWins = lastGames.filter(g2 => g2.profit > 0).length;
    const recentLosses = lastGames.filter(g2 => g2.profit < 0).length;
    const recentProfit = lastGames.reduce((sum, g2) => sum + g2.profit, 0);
    const recentAvg = Math.round(recentProfit / gamesCount);
    const overallAvg = Math.round(stats.avgProfit);
    const streak = stats.currentStreak;
    const winPct = Math.round(stats.winPercentage);
    const totalProfit = Math.round(stats.totalProfit);
    const totalGames = stats.gamesPlayed;

    // Find best and worst games
    const bestRecent = Math.max(...lastGames.map(g2 => g2.profit));
    const worstRecent = Math.min(...lastGames.map(g2 => g2.profit));

    // Determine time context
    const isActive = daysSince <= 60; // played in last 2 months
    const monthsAgo = Math.floor(daysSince / 30);

    // Collect all possible insights with CORRECT time context
    const insights: { priority: number; text: string }[] = [];

    // === ACTIVE PLAYERS (played recently) ===
    if (isActive) {
      // HOT STREAK
      if (streak >= 4) {
        insights.push({ priority: 100, text: `🔥 רצף מטורף של ${streak} נצחונות! ${g('השחקן הכי חם', 'השחקנית הכי חמה')} כרגע על השולחן` });
        insights.push({ priority: 98, text: `🔥 ${streak} נצחונות ברצף - מישהו צריך ${g('לעצור אותו לפני שהוא לוקח', 'לעצור אותה לפני שהיא לוקחת')} את כל הכסף` });
      } else if (streak >= 3) {
        insights.push({ priority: 95, text: `🔥 על גל חם עם ${streak} נצחונות רצופים - המומנטום ${g('לצידו', 'לצידה')}` });
        insights.push({ priority: 93, text: `🔥 ${streak} נצחונות ברצף, והביטחון ${g('שלו', 'שלה')} בשמיים` });
      } else if (streak === 2) {
        insights.push({ priority: 60, text: `שני נצחונות רצופים - אולי תחילת רצף חם?` });
      }

      // COLD STREAK  
      if (streak <= -4) {
        insights.push({ priority: 100, text: `❄️ ${Math.abs(streak)} הפסדים ברצף - תקופה קשה, אבל כל רצף נשבר מתישהו` });
        insights.push({ priority: 98, text: `❄️ רצף של ${Math.abs(streak)} הפסדים. המזל חייב להשתנות, לא?` });
      } else if (streak <= -3) {
        insights.push({ priority: 95, text: `❄️ ${Math.abs(streak)} הפסדים רצופים - ${g('צריך', 'צריכה')} שינוי מזל דחוף` });
      } else if (streak === -2) {
        insights.push({ priority: 60, text: `שני הפסדים אחרונים - הפעם ההזדמנות לשבור את הרצף` });
      }

      // IMPROVEMENT vs HISTORY (only if active)
      if (recentAvg > overallAvg + 30) {
        insights.push({ priority: 90, text: `📈 שיפור דרמטי! ממוצע של \u200E+${recentAvg} במשחקים האחרונים, הרבה מעל הממוצע ההיסטורי (\u200E${overallAvg})` });
      } else if (recentAvg > overallAvg + 15 && gamesCount >= 4) {
        insights.push({ priority: 75, text: `📈 בעלייה ברורה: ממוצע ${recentAvg > 0 ? '\u200E+' : '\u200E'}${recentAvg} במשחקים האחרונים לעומת \u200E${overallAvg} בסה"כ` });
      }

      // DECLINE vs HISTORY (only if active)
      if (recentAvg < overallAvg - 30) {
        insights.push({ priority: 90, text: `📉 ירידה חדה! ממוצע \u200E${recentAvg} במשחקים האחרונים - הרבה מתחת לממוצע ההיסטורי (${overallAvg > 0 ? '\u200E+' : '\u200E'}${overallAvg})` });
      } else if (recentAvg < overallAvg - 15 && gamesCount >= 4) {
        insights.push({ priority: 75, text: `📉 ירידה בביצועים: \u200E${recentAvg} ממוצע במשחקים האחרונים, לעומת ${overallAvg > 0 ? '\u200E+' : '\u200E'}${overallAvg} היסטורית` });
      }

      // DOMINANT PERFORMANCE
      if (recentWins >= gamesCount - 1 && gamesCount >= 4) {
        insights.push({ priority: 85, text: `שליטה מוחלטת: ${recentWins} מתוך ${gamesCount} משחקים אחרונים ${g('סיים', 'סיימה')} ברווח!` });
      } else if (recentLosses >= gamesCount - 1 && gamesCount >= 4) {
        insights.push({ priority: 85, text: `${g('מתקשה', 'מתקשה')} מאוד: רק ${recentWins} מתוך ${gamesCount} משחקים אחרונים ברווח` });
      }
    }

    // === INACTIVE PLAYERS (haven't played in a while) - SARCASTIC! ===
    else {
      // Time since last game - with cynicism!
      if (monthsAgo >= 12) {
        insights.push({ priority: 95, text: `👻 ${g('נעלם', 'נעלמה')} לשנה שלמה! ${g('חשבנו שעבר', 'חשבנו שעברה')} דירה או משהו. מתברר שסתם ${g('שכח', 'שכחה')} אותנו` });
        insights.push({ priority: 93, text: `⏰ שנה בלי משחק?! מה קרה, ${g('מצאת', 'מצאת')} קבוצה יותר טובה? (ספוילר: אין)` });
        insights.push({ priority: 91, text: `👻 ${monthsAgo} חודשים! כבר הספקנו ${g('למחוק אותו', 'למחוק אותה')} מהוואטסאפ ולהוסיף מחדש` });
      } else if (monthsAgo >= 6) {
        insights.push({ priority: 90, text: `👻 ${g('נעלם', 'נעלמה')} ל-${monthsAgo} חודשים - בטח ${g('היה עסוק', 'הייתה עסוקה')} בלהפסיד במקומות אחרים` });
        insights.push({ priority: 88, text: `⏰ ${monthsAgo} חודשים בלי ביקור! מה, הארנק היה צריך זמן להתאושש?` });
        insights.push({ priority: 86, text: `👻 חצי שנה מאז שראינו את הפנים - נקווה ${g('שלפחות הביא', 'שלפחות הביאה')} כסף` });
      } else if (monthsAgo >= 3) {
        insights.push({ priority: 85, text: `⏰ ${monthsAgo} חודשים בהיעדרות - בטח ${g('חיכה שנשכח כמה הוא מפסיד', 'חיכתה שנשכח כמה היא מפסידה')}` });
        insights.push({ priority: 83, text: `⏰ היעדרות של ${monthsAgo} חודשים. נקווה ${g('שהתאמן', 'שהתאמנה')} ולא רק בנטפליקס` });
        insights.push({ priority: 81, text: `👻 ${monthsAgo} חודשים! כבר התחלנו לחלק את הכיסא לאחרים` });
      } else {
        insights.push({ priority: 75, text: `⏰ חודשיים בלי משחק - מספיק זמן לשכוח הכל` });
        insights.push({ priority: 73, text: `⏰ לא ${g('היה', 'הייתה')} פה חודשיים. מה קרה, ${g('פחדת', 'פחדת')} מאיתנו?` });
      }
    }

    // === HISTORICAL PATTERNS (always relevant) ===

    // BIG WINS
    if (bestRecent >= 100) {
      insights.push({ priority: 70, text: `💰 הנצחון הגדול: \u200E+${bestRecent} - ${g('מוכיח שכשהוא בפורמה, הוא יכול', 'מוכיחה שכשהיא בפורמה, היא יכולה')} לקחת הרבה` });
    } else if (bestRecent >= 60 && recentAvg < 0) {
      insights.push({ priority: 65, text: `${g('יודע', 'יודעת')} לנצח גדול (\u200E+${bestRecent}) אבל לא ${g('עקבי', 'עקבית')}` });
    }

    // BIG LOSSES
    if (worstRecent <= -100) {
      insights.push({ priority: 70, text: `💸 הפסד כואב של ${worstRecent} - ${g('יודע', 'יודעת')} גם ליפול חזק` });
    } else if (worstRecent <= -60 && recentAvg > 0) {
      insights.push({ priority: 65, text: `${g('גם כשהוא מפסיד, הוא מפסיד', 'גם כשהיא מפסידה, היא מפסידה')} גדול (${worstRecent}) - אבל בסופו של דבר ברווח` });
    }

    // WIN RATE
    if (winPct >= 65) {
      insights.push({ priority: 70, text: `🎯 אחוז נצחון של ${winPct}% מתוך ${totalGames} משחקים - ${g('שחקן מנצח מובהק', 'שחקנית מנצחת מובהקת')}` });
    } else if (winPct <= 35 && totalGames >= 5) {
      insights.push({ priority: 70, text: `😅 רק ${winPct}% נצחונות מתוך ${totalGames} משחקים - אבל ${g('ממשיך', 'ממשיכה')} לנסות` });
    }

    // COMEBACK POTENTIAL
    if (totalProfit < -200 && recentAvg > 10 && isActive) {
      insights.push({ priority: 80, text: `🔄 בדרך לקאמבק? ${g('הפסיד', 'הפסידה')} ${Math.abs(totalProfit)} בסה"כ, אבל בביצועים האחרונים יש שיפור` });
    } else if (totalProfit < -200) {
      insights.push({ priority: 65, text: `📊 ${g('הפסיד', 'הפסידה')} ${Math.abs(totalProfit)} לאורך ההיסטוריה - השאלה אם ${g('הוא למד', 'היא למדה')} משהו` });
    }

    // LOSING THE EDGE
    if (totalProfit > 200 && recentAvg < -10 && isActive) {
      insights.push({ priority: 80, text: `⚠️ ${g('היה מרוויח', 'הייתה מרוויחה')} גדול (\u200E+${totalProfit} כולל) אבל הביצועים האחרונים מדאיגים` });
    }

    // VOLATILE
    if (bestRecent - worstRecent > 150) {
      insights.push({ priority: 55, text: `🎢 ${g('שחקן', 'שחקנית')} של קיצוניות: בין \u200E+${bestRecent} ל-\u200E${Math.abs(worstRecent)} - ${g('איתו', 'איתה')} אף פעם לא יודעים` });
    }

    // TOTAL PROFIT MILESTONES
    if (totalProfit > 500) {
      insights.push({ priority: 50, text: `💎 רווח כולל של \u200E+${totalProfit} מ-${totalGames} משחקים - ${g('אחד המנצחים הגדולים', 'אחת המנצחות הגדולות')}` });
      insights.push({ priority: 48, text: `💎 \u200E+${totalProfit} בקופה - ההיסטוריה מדברת בעד עצמה` });
    } else if (totalProfit < -500) {
      insights.push({ priority: 50, text: `📊 ${g('הפסיד', 'הפסידה')} ${Math.abs(totalProfit)} לאורך ${totalGames} משחקים - הספונסר שלנו` });
    }

    // BALANCED
    if (Math.abs(recentAvg) <= 5 && recentWins === recentLosses && gamesCount >= 4) {
      insights.push({ priority: 50, text: `⚖️ ${g('מאוזן', 'מאוזנת')} להפליא: ${recentWins} נצחונות ו-${recentLosses} הפסדים - לא נוטה לשום כיוון` });
    }

    // DEFAULT summaries based on data quality
    if (totalGames >= 10) {
      insights.push({ priority: 35, text: `${totalGames} משחקים בהיסטוריה, ${winPct}% נצחונות, ממוצע ${overallAvg >= 0 ? '\u200E+' : '\u200E'}${overallAvg} למשחק` });
      insights.push({ priority: 33, text: `${g('שחקן ותיק', 'שחקנית ותיקה')} עם ${totalGames} משחקים: סה"כ ${totalProfit >= 0 ? '\u200E+' : '\u200E'}${totalProfit}` });
    } else if (totalGames >= 5) {
      insights.push({ priority: 30, text: `${totalGames} משחקים עד היום: ${recentWins} נצחונות, ממוצע ${overallAvg >= 0 ? '\u200E+' : '\u200E'}${overallAvg}` });
    } else {
      insights.push({ priority: 25, text: `עדיין ${g('מתחיל', 'מתחילה')}: רק ${totalGames} משחקים בהיסטוריה` });
    }

    // RANDOM SELECTION from top candidates
    insights.sort((a, b) => b.priority - a.priority);

    if (insights.length === 0) return '';
    if (insights.length === 1) return insights[0].text;

    // Get top tier (within 15 points of highest priority)
    const topPriority = insights[0].priority;
    const topTier = insights.filter(i => i.priority >= topPriority - 15);

    // Weighted random selection
    const totalWeight = topTier.reduce((sum, i) => sum + i.priority, 0);
    let random = Math.random() * totalWeight;

    for (const insight of topTier) {
      random -= insight.priority;
      if (random <= 0) return insight.text;
    }

    return topTier[Math.floor(Math.random() * topTier.length)].text;
  };

  const analyzeRecent = (stats: PlayerStats): RecentAnalysis => {
    const lastGames = stats.lastGameResults || [];
    const gamesCount = lastGames.length;
    const daysSinceLastGame = getDaysSinceLastGame(stats);
    const isActive = daysSinceLastGame <= 60;

    if (gamesCount === 0) {
      return {
        recentWins: 0, recentLosses: 0, recentProfit: 0, recentAvg: 0,
        gamesCount: 0, trend: 'stable', highlights: 'שחקן חדש', daysSinceLastGame: 0, isActive: false
      };
    }

    const recentWins = lastGames.filter(g => g.profit > 0).length;
    const recentLosses = lastGames.filter(g => g.profit < 0).length;
    const recentProfit = lastGames.reduce((sum, g) => sum + g.profit, 0);
    const recentAvg = Math.round(recentProfit / gamesCount);
    const streak = stats.currentStreak;

    // Determine trend (only relevant for active players)
    let trend: RecentAnalysis['trend'] = 'stable';
    if (isActive) {
      if (streak >= 3) trend = 'hot';
      else if (streak <= -3) trend = 'cold';
      else if (recentAvg > stats.avgProfit + 15) trend = 'improving';
      else if (recentAvg < stats.avgProfit - 15) trend = 'declining';
    }

    // Generate dynamic personalized highlight with recency context
    const highlights = generateDynamicHighlight(stats, daysSinceLastGame, stats.playerName);

    return { recentWins, recentLosses, recentProfit, recentAvg, gamesCount, trend, highlights, daysSinceLastGame, isActive };
  };

  // Generate CREATIVE forecast sentence - LONGER and more engaging with GENDER SUPPORT
  const generateCreativeSentence = (
    name: string,
    _stats: PlayerStats,
    recent: RecentAnalysis,
    expectedOutcome: 'big_win' | 'win' | 'slight_win' | 'neutral' | 'slight_loss' | 'loss' | 'big_loss',
    isSurprise: boolean
  ): string => {
    const { trend, isActive, daysSinceLastGame } = recent;
    const monthsAway = Math.floor(daysSinceLastGame / 30);
    const female = isFemale(name);

    // Gender helper - returns [male, female] forms
    const g = (m: string, f: string) => female ? f : m;

    // INACTIVE PLAYERS - returning after long break (SARCASTIC!)
    if (!isActive && monthsAway >= 12) {
      // Year+ absence - maximum sarcasm
      const yearAbsenceSentences = [
        `${name} ${g('חוזר', 'חוזרת')} אחרי שנה שלמה?! ${g('חשבנו שהיגרת', 'חשבנו שהיגרת')} או משהו. איפה ${g('היית', 'היית')}, במחנה אימונים לפוקר? (ספוילר: זה לא עזר)`,
        `תראו מי ${g('מכבד', 'מכבדת')} אותנו! ${name} ${g('נעלם', 'נעלמה')} לשנה ${g('וחוזר', 'וחוזרת')} כאילו כלום לא קרה. נקווה ${g('שהבאת', 'שהבאת')} פיצויים`,
        `${name} ${g('בחזרה', 'בחזרה')} אחרי שנה! כבר הספקנו ${g('למחוק אותו', 'למחוק אותה')} מאנשי הקשר ולהוסיף מחדש. פעמיים`,
        `שנה שלמה בלי ${name}! מה קרה, ${g('הלכת', 'הלכת')} לחפש קבוצה ${g('שמפסידה יותר ממך', 'שמפסידה יותר ממך')}? לא ${g('מצאת', 'מצאת')}, נכון?`,
        `${name} ${g('נזכר', 'נזכרת')} שאנחנו קיימים אחרי שנה! הארנקים שלנו שמחים ${g('לראות אותך', 'לראות אותך')} ${g('חזרה', 'חזרה')} - הם התגעגעו לכסף ${g('שלך', 'שלך')}`,
      ];
      return yearAbsenceSentences[Math.floor(Math.random() * yearAbsenceSentences.length)];
    }

    if (!isActive && monthsAway >= 6) {
      // Very long absence - extra sarcastic
      const veryLongAbsenceSentences = [
        `אוי, ${name} ${g('נזכר', 'נזכרת')} שאנחנו קיימים! ${monthsAway} חודשים בלי ביקור, מה קרה - נגמר לך הכסף לבזבז במקומות אחרים?`,
        `${name} ${g('חוזר', 'חוזרת')} אחרי ${monthsAway} חודשים! חשבנו ${g('שעברת', 'שעברת')} לקזינו יותר יוקרתי. מתברר שלא`,
        `וואו, ${name} ${g('מכבד', 'מכבדת')} אותנו ${g('בנוכחותו', 'בנוכחותה')} אחרי ${monthsAway} חודשים! קיווינו ${g('שלמדת', 'שלמדת')} לשחק בינתיים, אבל כנראה שלא`,
        `${name} ${g('נעלם', 'נעלמה')} ל-${monthsAway} חודשים ${g('וחוזר', 'וחוזרת')} כאילו כלום לא קרה. נקווה שלפחות ${g('זכרת', 'זכרת')} איך מחזיקים קלפים`,
        `${g('אורח נדיר', 'אורחת נדירה')}: ${name} לא ראינו אותך ${monthsAway} חודשים! מה, ${g('היית עסוק', 'היית עסוקה')} בלהפסיד כסף במקומות אחרים?`,
        `${name} ${g('חוזר', 'חוזרת')} מההיעלמות הגדולה! ${monthsAway} חודשים בלי פוקר - בטח החלודה עבה כמו ספר טלפונים`,
        `תראו מי פה! ${name} ${g('נזכר', 'נזכרת')} אחרי ${monthsAway} חודשים ${g('שיש לו', 'שיש לה')} חברים. טוב ${g('שבאת', 'שבאת')}, הארנקים שלנו התגעגעו`,
      ];
      return veryLongAbsenceSentences[Math.floor(Math.random() * veryLongAbsenceSentences.length)];
    }

    if (!isActive && monthsAway >= 3) {
      // Medium absence - moderately sarcastic
      const returningSentences = [
        `${name} ${g('מתעורר', 'מתעוררת')} אחרי ${monthsAway} חודשים של שינה. נקווה ${g('שהחלומות שלו', 'שהחלומות שלה')} על נצחונות לא יישארו חלומות`,
        `${name} ${g('חוזר', 'חוזרת')} אחרי ${monthsAway} חודשים - מספיק זמן לשכוח איך משחקים, לא מספיק זמן ללמוד`,
        `${name} לא ${g('נגע', 'נגעה')} בקלפים ${monthsAway} חודשים. מה קרה, הבנק סגר לך את הקו?`,
        `${g('הנה', 'הנה')} ${name} ${g('חוזר', 'חוזרת')} אחרי היעדרות של ${monthsAway} חודשים! בטח התגעגענו לכסף ${g('שלו', 'שלה')}`,
        `${name} ${g('נעלם', 'נעלמה')} ל-${monthsAway} חודשים ${g('וחוזר', 'וחוזרת')}. יש כאלה ${g('שחוזרים חזקים', 'שחוזרות חזקות')}, ויש כאלה שפשוט ${g('חוזרים', 'חוזרות')}`,
        `אחרי ${monthsAway} חודשים, ${name} ${g('מחליט', 'מחליטה')} להראות פנים. נקווה ${g('שהוא מביא', 'שהיא מביאה')} ארנק מלא ולא רק תירוצים`,
        `${name} ${g('בחזרה', 'בחזרה')} אחרי ${monthsAway} חודשים! השאלה היחידה - האם ${g('הוא למד', 'היא למדה')} משהו או ${g('שהוא עדיין אותו שחקן', 'שהיא עדיין אותה שחקנית')}?`,
      ];
      return returningSentences[Math.floor(Math.random() * returningSentences.length)];
    }

    // Hot streak sentences - many options for variety
    if (trend === 'hot') {
      const sentences = [
        `${name} על רצף נצחונות מטורף - ${g('הוא', 'היא')} פשוט לא ${g('יכול', 'יכולה')} להפסיד עכשיו, ואף אחד לא יודע מתי זה ייגמר`,
        `${g('כשאתה חם, אתה חם', 'כשאת חמה, את חמה')}. ${name} עכשיו במצב שבו כל מה ${g('שהוא נוגע בו', 'שהיא נוגעת בו')} הופך לזהב`,
        `${name} ${g('שובר', 'שוברת')} את כל הסטטיסטיקות עם הרצף ${g('שלו', 'שלה')} - קשה מאוד להמר ${g('נגדו', 'נגדה')} במצב כזה`,
        `מי ${g('עוצר', 'עוצרת')} את ${name}? רצף הנצחונות ${g('שלו מרשים', 'שלה מרשים')}, והביטחון ${g('שלו', 'שלה')} בשמיים`,
        `${name} על גל חם רציני - כשהמומנטום לצידך, הכל נראה קל`,
        `הקלפים אוהבים את ${name} עכשיו. רצף כזה לא קורה במקרה`,
        `${name} במצב טירוף - אם הייתי צריך לבחור ${g('מנצח', 'מנצחת')}, הייתי ${g('בוחר בו', 'בוחרת בה')} בלי לחשוב פעמיים`,
      ];
      return sentences[Math.floor(Math.random() * sentences.length)];
    }

    // Cold streak sentences
    if (trend === 'cold') {
      const sentences = [
        `${name} ${g('עובר', 'עוברת')} תקופה קשה עם הרצף השלילי, אבל כל רצף נשבר מתישהו - השאלה אם הפעם`,
        `הקלפים לא מחייכים ל${name} לאחרונה, אבל כולם יודעים שהמזל מתהפך. אולי הפעם?`,
        `${name} בתקופת יובש - מספיק הפסדים כדי שכולם יתחילו לשאול מה ${g('קורה לו', 'קורה לה')}`,
        `כולם אוהבים סיפור קאמבק, ו${name} בדיוק במצב ${g('שבו הוא צריך', 'שבו היא צריכה')} אחד. הפעם ההזדמנות ${g('שלו', 'שלה')}`,
        `${name} ${g('יודע', 'יודעת')} שהרצף השלילי חייב להישבר - השאלה היא האם יש ${g('לו', 'לה')} את הכוח הנפשי לזה`,
        `תקופה קשה ל${name}, אבל ${g('שחקנים אמיתיים יודעים', 'שחקניות אמיתיות יודעות')} איך לצאת מבורות. נראה מה יקרה`,
        `${name} ${g('מחפש', 'מחפשת')} את הנצחון שישבור את הרצף - כשזה יקרה, זה יהיה מתוק במיוחד`,
      ];
      return sentences[Math.floor(Math.random() * sentences.length)];
    }

    // Improving trend
    if (trend === 'improving') {
      const sentences = [
        `משהו השתנה אצל ${name} לטובה - הביצועים האחרונים ${g('שלו', 'שלה')} הרבה יותר טובים מהממוצע ההיסטורי`,
        `${name} בעלייה ברורה - נראה ${g('שהוא פיצח', 'שהיא פיצחה')} משהו והמשחק ${g('שלו', 'שלה')} השתפר משמעותית`,
        `המומנטום לצד ${name} - מי שעוקב אחרי הנתונים רואה ${g('שהוא', 'שהיא')} בכיוון הנכון`,
        `${name} ${g('מראה', 'מראה')} סימני שיפור מרשימים - יכול להיות ${g('שהוא עומד', 'שהיא עומדת')} לפרוץ`,
        `הרוח משתנה לטובת ${name} - הביצועים האחרונים מבטיחים משהו טוב`,
        `${name} בתהליך של שיפור עקבי - השאלה היא האם הפעם ${g('הוא ימשיך', 'היא תמשיך')} את המגמה`,
      ];
      return sentences[Math.floor(Math.random() * sentences.length)];
    }

    // Declining trend
    if (trend === 'declining') {
      const sentences = [
        `${name} לא באותה פורמה של פעם - הביצועים האחרונים חלשים יותר מהממוצע ${g('שלו', 'שלה')}`,
        `משהו לא עובד ל${name} בתקופה האחרונה - הנתונים מראים ירידה ברורה`,
        `${name} ${g('מאבד', 'מאבדת')} קצת את הקצב - ימים יותר טובים ${g('היו לו', 'היו לה')} בעבר`,
        `${name} ${g('צריך', 'צריכה')} לעצור את מגמת הירידה - הביצועים האחרונים לא משקפים את הפוטנציאל ${g('שלו', 'שלה')}`,
        `${name} בירידה קלה אבל מורגשת - נראה אם ${g('הוא יצליח', 'היא תצליח')} להתאושש הפעם`,
        `לא הזמן הכי טוב של ${name} - הנתונים האחרונים מדאיגים קצת`,
      ];
      return sentences[Math.floor(Math.random() * sentences.length)];
    }

    // Surprise prediction
    if (isSurprise) {
      if (expectedOutcome.includes('win')) {
        const sentences = [
          `⚡ תחושת בטן חזקה: ${name} ${g('הולך', 'הולכת')} להפתיע הפעם. הנתונים אומרים דבר אחד, אבל משהו באוויר אומר אחרת`,
          `⚡ ${name} ${g('מגיע', 'מגיעה')} עם משהו להוכיח - לפעמים הדחף להוכיח שווה יותר מכל סטטיסטיקה`,
          `⚡ נגד כל הסיכויים: ${name} ${g('עשוי', 'עשויה')} לעשות קאמבק מפתיע. יש ${g('לו', 'לה')} את האנרגיה לזה`,
          `⚡ ${name} לא ${g('הולך', 'הולכת')} לפי התסריט הפעם - יש משהו ${g('שונה בו', 'שונה בה')}, תחושה של פריצה`,
          `⚡ הפתעה באוויר: ${name} ${g('יכול', 'יכולה')} לשנות את הכל הפעם ולהפוך את הקערה על פיה`,
        ];
        return sentences[Math.floor(Math.random() * sentences.length)];
      } else {
        const sentences = [
          `⚡ אזהרה: גם ${g('מלכים נופלים', 'מלכות נופלות')}. ${name} ${g('בא', 'באה')} עם ביטחון, אבל משהו יכול להשתבש`,
          `⚡ ${name} ${g('צריך', 'צריכה')} להיזהר הפעם - ביטחון יתר יכול להיות מסוכן, וההיסטוריה לא תמיד מגינה`,
          `⚡ משהו לא מרגיש נכון לגבי ${name} הערב - למרות הנתונים הטובים, יש תחושה של נפילה`,
          `⚡ ${name} ${g('עלול', 'עלולה')} להיתקל בהפתעה לא נעימה - לפעמים דברים לא הולכים לפי התוכנית`,
          `⚡ נבואה מפתיעה: ${name} ${g('יכול', 'יכולה')} לאכול אותה הפעם למרות ההיסטוריה ${g('המרשימה שלו', 'המרשימה שלה')}`,
        ];
        return sentences[Math.floor(Math.random() * sentences.length)];
      }
    }

    // Regular predictions - fun and dramatic with LONGER sentences
    switch (expectedOutcome) {
      case 'big_win':
        const bigWinSentences = [
          `${name} ${g('הוא המועמד המוביל', 'היא המועמדת המובילה')} לקחת הכי הרבה כסף הפעם - הנתונים והפורמה ${g('שלו', 'שלה')} פשוט מדברים בעד עצמם`,
          `כולם צריכים להיזהר מ${name} הערב - ${g('הוא בא', 'היא באה')} לגבות מיסים ולא נראה שמישהו ${g('יכול לעצור אותו', 'יכול לעצור אותה')}`,
          `${name} במצב שבו הכל עובד ${g('לטובתו', 'לטובתה')} - אם הייתי צריך להמר על ${g('מישהו, הוא היה', 'מישהי, היא הייתה')} הבחירה הראשונה שלי`,
          `${name} ${g('הוא', 'היא')} הסיבה שכמה אנשים סביב השולחן קצת מודאגים - וזה מוצדק לגמרי`,
          `מי ינסה להתמודד עם ${name}? עם הנתונים ${g('שלו', 'שלה')}, זה כמו להילחם נגד הסיכויים`,
          `${name} לא ${g('בא', 'באה')} לשחק - ${g('הוא בא', 'היא באה')} לשלוט. וזה בדיוק מה ${g('שהוא כנראה יעשה', 'שהיא כנראה תעשה')}`,
        ];
        return bigWinSentences[Math.floor(Math.random() * bigWinSentences.length)];

      case 'win':
        const winSentences = [
          `${name} בפורמה טובה ויש ${g('לו', 'לה')} סיכוי ממשי לצאת עם רווח יפה הפעם`,
          `הנתונים תומכים ב${name} - ${g('הוא יודע', 'היא יודעת')} לשחק והתוצאות מוכיחות את זה`,
          `${name} ${g('מגיע', 'מגיעה')} עם יתרון סטטיסטי ברור - לא ${g('מועמד', 'מועמדת')} לכתר, אבל בהחלט ${g('שחקן רציני', 'שחקנית רצינית')}`,
          `${name} לא ${g('בא', 'באה')} להשתתף, ${g('הוא בא', 'היא באה')} לנצח - והסיכויים בהחלט ${g('לצידו', 'לצידה')}`,
          `יש משהו ב${name} הערב שאומר ${g('שהוא ייקח', 'שהיא תיקח')} כסף הביתה - הנתונים מחזקים את התחושה`,
          `${name} ${g('בא מוכן ויודע', 'באה מוכנה ויודעת')} מה ${g('הוא עושה', 'היא עושה')} - צפו לערב טוב ${g('עבורו', 'עבורה')}`,
        ];
        return winSentences[Math.floor(Math.random() * winSentences.length)];

      case 'slight_win':
        const slightWinSentences = [
          `${name} עם יתרון קטן אבל משמעותי - לא ${g('יגרום', 'תגרום')} לאף אחד לפחד, אבל בהחלט ${g('יכול', 'יכולה')} להפתיע`,
          `הסיכויים קצת לטובת ${name} הערב - לא מרשים במיוחד, אבל מספיק כדי להיות ${g('אופטימי', 'אופטימית')}`,
          `${name} בכיוון הנכון - לא ${g('המועמד הראשי', 'המועמדת הראשית')}, אבל בהחלט ${g('יכול', 'יכולה')} לסיים ברווח`,
          `${name} ${g('מגיע', 'מגיעה')} עם אופטימיות זהירה - הנתונים לא מבטיחים הרבה, אבל גם לא מאיימים`,
          `צפו לערב סביר עבור ${name} - לא פסטיבל, אבל כנראה ${g('יצא', 'תצא')} עם משהו בכיס`,
          `${name} לא ${g('יגנוב', 'תגנוב')} את ההצגה, אבל בהחלט ${g('יכול', 'יכולה')} להפתיע ולסיים ברווח קטן`,
        ];
        return slightWinSentences[Math.floor(Math.random() * slightWinSentences.length)];

      case 'neutral':
        const neutralSentences = [
          `${name} ${g('הוא', 'היא')} חידה מוחלטת הערב - הנתונים לא נותנים שום רמז לאיזה כיוון ${g('הוא', 'היא')} ילך`,
          `50-50 עבור ${name} - יכול להיות ערב מדהים או ערב לשכוח. תלוי באיזה ${name} ${g('יגיע', 'תגיע')}`,
          `${name} על קו האפס - השאלה הגדולה היא לאיזה צד ${g('הוא ייפול', 'היא תיפול')}, ואף אחד לא יודע`,
          `${name} בלתי ${g('צפוי', 'צפויה')} לחלוטין - זה מה ${g('שמעניין בו', 'שמעניין בה')}, אף פעם לא יודעים מה יקרה`,
          `מי יודע מה ${g('יעשה', 'תעשה')} ${name} הפעם? הנתונים לא עוזרים, והכל תלוי במזל ובמצב רוח`,
          `${name} ${g('יכול', 'יכולה')} להפתיע לכל כיוון - גם ניצחון גדול וגם הפסד כואב אפשריים לגמרי`,
        ];
        return neutralSentences[Math.floor(Math.random() * neutralSentences.length)];

      case 'slight_loss':
        const slightLossSentences = [
          `${name} ${g('צריך', 'צריכה')} קצת מזל הפעם - הנתונים לא לגמרי ${g('לצידו', 'לצידה')}, אבל זה לא אומר ${g('שהוא', 'שהיא')} לא ${g('יכול', 'יכולה')} להפוך את הקערה`,
          `הרוח לא לגמרי לטובת ${name} הערב - ${g('הוא יצטרך', 'היא תצטרך')} להילחם על כל שקל אם ${g('הוא רוצה', 'היא רוצה')} לצאת ברווח`,
          `${name} ${g('מתחיל', 'מתחילה')} עם חיסרון קל - לא דרמטי, אבל מספיק כדי להקשות על הערב`,
          `הסיכויים קצת נגד ${name} - ${g('הוא יצטרך', 'היא תצטרך')} משחק טוב במיוחד כדי להפוך את המגמה`,
          `${name} ${g('בא', 'באה')} לערב מאתגר - הנתונים מציעים שזה לא יהיה קל, אבל הכל אפשרי`,
          `${name} ${g('יצטרך', 'תצטרך')} לעבוד קשה הפעם - היתרון לא ${g('לצידו', 'לצידה')}, אבל ${g('שחקנים טובים יודעים', 'שחקניות טובות יודעות')} איך להתגבר`,
        ];
        return slightLossSentences[Math.floor(Math.random() * slightLossSentences.length)];

      case 'loss':
        const lossSentences = [
          `${name} לא בעמדה הכי טובה הערב - הנתונים מראים ${g('שהוא יצטרך', 'שהיא תצטרך')} הרבה מזל כדי לשנות את המגמה`,
          `קשה להיות ${g('אופטימי', 'אופטימית')} לגבי ${name} הפעם - הסטטיסטיקות לא ${g('לצידו', 'לצידה')} ונראה ${g('שיהיה לו', 'שיהיה לה')} קשה`,
          `${name} ${g('בא', 'באה')} עם רוח נגדית חזקה - אולי ${g('כדאי לו', 'כדאי לה')} לשחק ${g('שמרני', 'שמרנית')} ולא לקחת סיכונים`,
          `הנתונים לא מבשרים טובות ל${name} - נראה שזה הולך להיות ערב מאתגר במיוחד`,
          `${name} ${g('יצטרך', 'תצטרך')} נס קטן כדי לסיים ברווח - הסיכויים ממש לא ${g('לצידו', 'לצידה')} הערב`,
          `${name} לא ${g('במיטבו', 'במיטבה')} על פי הנתונים - השאלה היא האם ${g('הוא יצליח', 'היא תצליח')} להפתיע למרות הכל`,
        ];
        return lossSentences[Math.floor(Math.random() * lossSentences.length)];

      case 'big_loss':
        const bigLossSentences = [
          `${name} ${g('הוא הספונסר הלא רשמי', 'היא הספונסרית הלא רשמית')} של הקבוצה - ${g('בזכותו', 'בזכותה')} כולנו מרוויחים יותר, ועל זה אנחנו מודים`,
          `תודה מראש ל${name} על התרומה - הנתונים מראים ${g('שהוא כנראה יחלק', 'שהיא כנראה תחלק')} כסף לכולם הפעם`,
          `${name} ${g('בא', 'באה')} לבלות עם חברים, לא לנצח - וזה בסדר גמור, כי מישהו צריך לממן את המשחק`,
          `${name} ${g('מוכיח', 'מוכיחה')} שפוקר זה לא רק על כסף - ${g('הוא בא', 'היא באה')} ליהנות, גם אם הארנק ${g('שלו', 'שלה')} סובל`,
          `כולם אוהבים כש${name} ${g('מגיע', 'מגיעה')} - בעיקר הארנקים שלהם. הנתונים מדברים בעד עצמם`,
          `${name} - הלב במקום הנכון, גם אם הקלפים לא. לפחות החברה טובה, נכון?`,
        ];
        return bigLossSentences[Math.floor(Math.random() * bigLossSentences.length)];
    }

    return `${name} - ערב מסקרן ${g('מחכה לו', 'מחכה לה')}, נראה מה יקרה`;
  };

  // NEW PLAYERS - No history - LONGER engaging sentences (with gender placeholders)
  const getNewPlayerSentence = (name: string): string => {
    const female = isFemale(name);
    const g = (m: string, f: string) => female ? f : m;

    const sentences = [
      `${name} ${g('נכנס', 'נכנסת')} למשחק בלי היסטוריה - דף חלק לגמרי. הפעם נתחיל לכתוב את הסיפור ${g('שלו', 'שלה')}`,
      `אין לנו שום מידע על ${name} - ${g('הוא יכול להיות גאון פוקר או הפסד מובטח', 'היא יכולה להיות גאונת פוקר או הפסד מובטח')}. הפעם נגלה`,
      `${name} ${g('הוא', 'היא')} סוס אפל מוחלט - בלי נתונים, בלי היסטוריה, בלי שום רמז למה שיקרה`,
      `מי ${g('זה', 'זאת')} בכלל ${name}? אין לנו מושג, ובדיוק זה מה שמעניין. הכל פתוח`,
      `${name} ${g('מתחיל', 'מתחילה')} מאפס - בלי יתרון ובלי חיסרון. הערב הזה יקבע את הרושם הראשוני`,
      `${g('שחקן חדש', 'שחקנית חדשה')} בשם ${name} ${g('מצטרף', 'מצטרפת')} למשחק - בואו נראה ${g('מה הוא עשוי ממנו', 'מה היא עשויה ממנה')}`,
      `${name} בלי תיק עבר - ${g('יכול', 'יכולה')} להפתיע את כולם לטובה או לרעה. מי יודע?`,
    ];
    return sentences[Math.floor(Math.random() * sentences.length)];
  };


  // Simple fallback forecast when AI is unavailable
  const generateForecasts = () => {
    const playerAnalysis = Array.from(selectedIds).map(playerId => {
      const player = players.find(p => p.id === playerId);
      if (!player) return null;
      const stats = getStatsForPlayer(playerId);
      const gamesPlayed = stats?.gamesPlayed || 0;
      const avgProfit = stats?.avgProfit || 0;
      const recent = stats ? analyzeRecent(stats) : {
        recentWins: 0, recentLosses: 0, recentProfit: 0, recentAvg: 0,
        gamesCount: 0, trend: 'stable' as const, highlights: ''
      };

      // Simple: direction from recent form blended with overall, magnitude from real swings
      const last3 = stats?.lastGameResults?.slice(0, 3) || [];
      const last3Avg = last3.length > 0 ? last3.reduce((s, r) => s + r.profit, 0) / last3.length : 0;

      const lastResults = stats?.lastGameResults || [];

      let expectedValue: number;
      if (gamesPlayed === 0) {
        expectedValue = Math.round((Math.random() - 0.5) * 120);
      } else {
        // Sample a real game result for realistic magnitude
        const recent10 = lastResults.slice(0, 10);
        const sample = recent10[Math.floor(Math.random() * recent10.length)];
        const sampleMag = Math.abs(sample?.profit || 50);

        const blended = last3Avg * 0.6 + avgProfit * 0.4;
        let direction = blended >= 0 ? 1 : -1;
        if (Math.random() < 0.20) direction *= -1;

        expectedValue = direction * sampleMag * (0.6 + Math.random() * 0.5);
        expectedValue += (Math.random() - 0.5) * sampleMag * 0.3;
        if (gamesPlayed <= 3) expectedValue *= 0.7;
      }
      expectedValue = Math.round(expectedValue);

      return { player, stats, gamesPlayed, avgProfit, recent, expectedValue };
    }).filter(Boolean) as {
      player: Player; stats: PlayerStats | undefined; gamesPlayed: number;
      avgProfit: number; recent: RecentAnalysis; expectedValue: number;
    }[];

    // Zero-sum balance
    const total = playerAnalysis.reduce((s, p) => s + p.expectedValue, 0);
    const adj = total / playerAnalysis.length;
    playerAnalysis.forEach(p => { p.expectedValue = Math.round(p.expectedValue - adj); });

    return playerAnalysis.map(f => {
      let outcome: 'big_win' | 'win' | 'slight_win' | 'neutral' | 'slight_loss' | 'loss' | 'big_loss';
      if (f.expectedValue > 100) outcome = 'big_win';
      else if (f.expectedValue > 40) outcome = 'win';
      else if (f.expectedValue > 10) outcome = 'slight_win';
      else if (f.expectedValue >= -10) outcome = 'neutral';
      else if (f.expectedValue >= -40) outcome = 'slight_loss';
      else if (f.expectedValue >= -100) outcome = 'loss';
      else outcome = 'big_loss';

      const sentence = f.gamesPlayed === 0
        ? getNewPlayerSentence(f.player.name)
        : generateCreativeSentence(f.player.name, f.stats!, f.recent, outcome, false);

      return {
        player: f.player,
        expected: f.expectedValue,
        sentence,
        highlights: f.recent.highlights,
        gamesPlayed: f.gamesPlayed,
        isSurprise: false,
        recent: f.recent
      };
    }).sort((a, b) => b.expected - a.expected);
  };

  // Share forecast as screenshot to WhatsApp (splits into multiple images if many players).
  // Pass `fromPublished` so חברים (ללא מודל פתוח) יכולים לשתף את התחזית שפורסמה מהענן.
  const shareForecast = async (fromPublished?: PendingForecast | null) => {
    if (isSharing) return;

    let sortedForecasts: any[];
    let isAI: boolean;
    let preGameTeaserText: string | undefined;
    let modelLabel: string;
    let comboSnapshot: ComboHistory | null;
    let today: string;

    if (fromPublished) {
      if (!fromPublished.forecasts.length) return;
      sortedForecasts = [...fromPublished.forecasts].sort((a, b) => b.expectedProfit - a.expectedProfit);
      isAI = !!fromPublished.aiModel;
      preGameTeaserText = fromPublished.preGameTeaser;
      modelLabel = fromPublished.aiModel || '';
      comboSnapshot = getComboHistory(fromPublished.playerIds);
      today = new Date(fromPublished.createdAt).toLocaleDateString('he-IL', {
        weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
      });
    } else {
      const forecasts = aiForecasts || cachedForecasts;
      if (!forecasts || forecasts.length === 0) return;
      sortedForecasts = [...forecasts].sort((a: any, b: any) => {
        const aProfit = a.expectedProfit ?? a.expected ?? 0;
        const bProfit = b.expectedProfit ?? b.expected ?? 0;
        return bProfit - aProfit;
      });
      isAI = !!aiForecasts;
      preGameTeaserText = aiForecasts?.[0]?.preGameTeaser;
      modelLabel = aiModelName;
      comboSnapshot = comboHistory;
      today = new Date().toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' });
    }

    setIsSharing(true);

    try {
      const { default: html2canvas } = await import('html2canvas');
      const PLAYERS_PER_PAGE = 4;
      const files: File[] = [];

      const hasTeaser = isAI && !!preGameTeaserText;

      // Build combo history HTML for screenshot
      const buildComboScreenshotHtml = (): string => {
        if (!comboSnapshot) return '';
        if (comboSnapshot.isFirstTime) {
          if (comboSnapshot.nearCombo) {
            const nc = comboSnapshot.nearCombo;
            const diffNames = nc.differingPlayerNames.join(', ');
            const currentYear = new Date().getFullYear();
            const timeCtx = nc.gamesThisYear === 0
              ? (nc.lastPlayedDateStr ? ` (אף לא פעם אחת ב-${currentYear}! מאז ${nc.lastPlayedDateStr})` : ` (0 ב-${currentYear})`)
              : ` (מתוכם ${nc.gamesThisYear} ב-${currentYear})`;
            const afmHtml = nc.almostFullMatch ? (() => {
              const afm = nc.almostFullMatch;
              const afmDiff = formatHebrewNames(afm.differingPlayerNames);
              const afmTimeStr = formatTimeAttribution(
                afm.gamesPlayedTogether,
                afm.gamesThisYear,
                afm.gamesThisHalf,
                afm.lastPlayedDateStr,
                afm.monthsSinceLastPlayed
              );
              return `<div style="font-size: 0.78rem; color: #38bdf8; margin-top: 0.35rem; border-top: 1px solid rgba(59, 130, 246, 0.2); padding-top: 0.35rem;">
                💡 <strong>בנוסף:</strong> ${afm.coreCount} מתוך ${comboSnapshot.playerCount} השחקנים (ללא ${afmDiff}) כבר שיחקו יחד ${afmTimeStr}.
              </div>`;
            })() : '';
            return `<div style="padding: 0.75rem 1rem; margin-top: 1rem; border-radius: 12px; background: linear-gradient(135deg, rgba(59, 130, 246, 0.10), rgba(37, 99, 235, 0.08)); border: 1px solid rgba(59, 130, 246, 0.3); font-size: 0.85rem; color: #e2e8f0;">
              <span style="font-size: 1rem;">🔄</span> <strong style="color: #60a5fa;">גרעין שולחן ותיק (${nc.coreCount}/${comboSnapshot.playerCount}):</strong> ${nc.corePlayerNames.join(', ')} שיחקו יחד ${nc.gamesPlayedTogether} פעמים בכל הזמנים${timeCtx}, בתוספת ${diffNames}.${afmHtml}
            </div>`;
          }
          return `<div style="padding: 0.75rem 1rem; margin-top: 1rem; border-radius: 12px; background: linear-gradient(135deg, rgba(34, 197, 94, 0.10), rgba(16, 185, 129, 0.08)); border: 1px solid rgba(34, 197, 94, 0.3); font-size: 0.85rem; color: #e2e8f0;">
            <span style="font-size: 1rem;">🆕</span> <strong style="color: #4ade80;">הרכב חדש!</strong> זו הפעם הראשונה שבדיוק ${comboSnapshot.playerCount} השחקנים האלה משחקים יחד. מה יקרה?
          </div>`;
        }
        const currentYear = new Date().getFullYear();
        const returningTimeCtx = comboSnapshot.gamesThisYear > 0
          ? `, מתוכם ${comboSnapshot.gamesThisYear} ב-${currentYear}`
          : comboSnapshot.lastPlayedDateStr ? `, מאז ${comboSnapshot.lastPlayedDateStr}` : '';
        const lcHtml = comboSnapshot.largerCore ? (() => {
          const lc = comboSnapshot.largerCore;
          const lcDiff = formatHebrewNames(lc.differingPlayerNames);
          const lcTimeStr = formatTimeAttribution(
            lc.gamesPlayedTogether,
            lc.gamesThisYear,
            lc.gamesThisHalf,
            lc.lastPlayedDateStr,
            lc.monthsSinceLastPlayed
          );
          return `<div style="font-size: 0.76rem; color: #38bdf8; margin-top: 0.35rem; border-top: 1px solid rgba(251, 191, 36, 0.2); padding-top: 0.35rem;">
            💡 <strong>עומק היסטורי:</strong> ${lc.coreCount} מתוך ${comboSnapshot.playerCount} השחקנים (ללא ${lcDiff}) שיחקו יחד עוד יותר — ${lcTimeStr}.
          </div>`;
        })() : '';
        const headerHtml = `<div style="margin-bottom: 0.75rem;">
            <div style="font-size: 0.88rem; color: #e2e8f0;"><span style="font-size: 1rem;">🔄</span> <strong style="color: #fbbf24;">הרכב חוזר!</strong></div>
            <div style="font-size: 0.76rem; color: #94a3b8; margin-top: 0.2rem;">פעם ${comboSnapshot.totalGamesWithCombo + 1} שאותם ${comboSnapshot.playerCount} שחקנים נפגשים (${comboSnapshot.totalGamesWithCombo} פעמים בכל הזמנים${returningTimeCtx})</div>
            ${lcHtml}
          </div>`;

        if (comboSnapshot.totalGamesWithCombo === 1) {
          const game = comboSnapshot.previousGames[0];
          const dateStr = (() => { try { return new Date(game.date).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: '2-digit' }); } catch { return game.date; } })();
          const daysAgo = Math.round((Date.now() - new Date(game.date).getTime()) / (1000 * 60 * 60 * 24));
          const timeAgoStr = daysAgo <= 1 ? 'אתמול' : daysAgo <= 7 ? `לפני ${daysAgo} ימים` : daysAgo <= 30 ? `לפני ${Math.round(daysAgo / 7)} שבועות` : daysAgo <= 60 ? 'לפני חודש' : `לפני ${Math.round(daysAgo / 30)} חודשים`;
          const topRebuyer = [...game.results].sort((a, b) => b.rebuys - a.rebuys)[0];
          const winnersCount = game.results.filter(r => r.profit > 0).length;

          const insightsHtml: string[] = [];
          if (topRebuyer && topRebuyer.rebuys >= 3 && topRebuyer.playerName !== game.winnerName) {
            insightsHtml.push(`<div style="font-size: 0.76rem; color: #f59e0b;">💸 ${topRebuyer.playerName} קנה הכי הרבה (${topRebuyer.rebuys}) אבל לא ניצח</div>`);
          } else if (topRebuyer && topRebuyer.playerName === game.winnerName && topRebuyer.rebuys >= 3) {
            insightsHtml.push(`<div style="font-size: 0.76rem; color: #4ade80;">🔥 ${topRebuyer.playerName} קנה הכי הרבה (${topRebuyer.rebuys}) ובכל זאת ניצח</div>`);
          }
          if (winnersCount === 1) {
            insightsHtml.push(`<div style="font-size: 0.76rem; color: #a78bfa;">🎯 רק מנצח אחד מתוך ${game.results.length} — ערב קשה</div>`);
          } else if (winnersCount >= Math.ceil(game.results.length / 2)) {
            insightsHtml.push(`<div style="font-size: 0.76rem; color: #94a3b8;">⚖️ ${winnersCount} מתוך ${game.results.length} סיימו ברווח — ערב מאוזן</div>`);
          }
          const loserRebuys = game.results[game.results.length - 1]?.rebuys || 0;
          if (loserRebuys <= 1) {
            insightsHtml.push(`<div style="font-size: 0.76rem; color: #f87171;">😱 ${game.loserName} הפסיד הכי הרבה עם רק קנייה אחת</div>`);
          }

          return `<div style="padding: 0.85rem 1rem; margin-top: 1rem; border-radius: 12px; background: linear-gradient(135deg, rgba(251, 191, 36, 0.10), rgba(245, 158, 11, 0.08)); border: 1px solid rgba(251, 191, 36, 0.3);">
            ${headerHtml}
            <div style="padding: 0.4rem 0.55rem; border-radius: 8px; background: rgba(255,255,255,0.04); margin-bottom: 0.5rem;">
              <div style="color: #64748b; font-size: 0.7rem; margin-bottom: 0.2rem;">${dateStr} (${timeAgoStr})</div>
              <div style="font-size: 0.8rem;"><span style="color: #4ade80;">👑 ${game.winnerName} (\u200E+${Math.round(game.winnerProfit)})</span>  <span style="color: #f87171;">💀 ${game.loserName} (\u200E${Math.round(game.loserProfit)})</span></div>
              <div style="font-size: 0.72rem; color: #64748b; margin-top: 0.2rem;">${game.totalRebuys} קניות סה"כ • ${game.results.length} שחקנים</div>
            </div>
            ${insightsHtml.length > 0 ? `<div style="display: flex; flex-direction: column; gap: 0.2rem;">${insightsHtml.join('')}</div>` : ''}
          </div>`;
        }

        const top = comboSnapshot.playerStats[0];
        const bottom = comboSnapshot.playerStats[comboSnapshot.playerStats.length - 1];
        const alwaysWon = comboSnapshot.playerStats.filter(p => p.alwaysWon);
        const alwaysLost = comboSnapshot.playerStats.filter(p => p.alwaysLost);

        let patternsHtml = '';
        if (alwaysWon.length > 0) patternsHtml += `<div style="font-size: 0.78rem; color: #4ade80;">⭐ תמיד ברווח: ${alwaysWon.map(p => `${p.playerName} (${p.wins}/${comboSnapshot.totalGamesWithCombo})`).join(', ')}</div>`;
        if (alwaysLost.length > 0) patternsHtml += `<div style="font-size: 0.78rem; color: #f87171;">⚠️ תמיד בהפסד: ${alwaysLost.map(p => p.playerName).join(', ')}</div>`;
        if (comboSnapshot.uniqueWinners.length === comboSnapshot.totalGamesWithCombo) patternsHtml += `<div style="font-size: 0.78rem; color: #a78bfa;">🎲 מנצח שונה בכל משחק — מי הפעם?</div>`;
        if (comboSnapshot.repeatWinners.length > 0) patternsHtml += `<div style="font-size: 0.78rem; color: #fbbf24;">🏆 ניצחו יותר מפעם: ${comboSnapshot.repeatWinners.map(w => `${w.name} (${w.count}/${comboSnapshot.totalGamesWithCombo})`).join(', ')}</div>`;

        const avgRebuys = Math.round(comboSnapshot.playerStats.reduce((s, p) => s + p.totalRebuys, 0) / comboSnapshot.totalGamesWithCombo);
        const biggestWin = comboSnapshot.playerStats.reduce((best, p) => p.bestResult > best.profit ? { name: p.playerName, profit: p.bestResult } : best, { name: '', profit: 0 });
        let insightsHtml = '';
        if (avgRebuys > 0) insightsHtml += `<div style="font-size: 0.76rem; color: #94a3b8;">📊 ממוצע ${avgRebuys} קניות למשחק בהרכב הזה</div>`;
        if (biggestWin.profit > 0) insightsHtml += `<div style="font-size: 0.76rem; color: #94a3b8;">🏆 רווח שיא: ${biggestWin.name} \u200E+${Math.round(biggestWin.profit)}</div>`;
        if (comboSnapshot.spanDays > 30) insightsHtml += `<div style="font-size: 0.76rem; color: #94a3b8;">📅 ההרכב הזה משחק יחד כבר ${Math.round(comboSnapshot.spanDays / 30)} חודשים</div>`;

        const gamesHtml = comboSnapshot.previousGames.slice(-3).map(game => {
          const dateStr = (() => { try { return new Date(game.date).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: '2-digit' }); } catch { return game.date; } })();
          return `<div style="padding: 0.35rem 0.5rem; border-radius: 6px; background: rgba(255,255,255,0.03); font-size: 0.76rem; color: #94a3b8;">
            <div style="color: #64748b; font-size: 0.7rem; margin-bottom: 0.15rem;">${dateStr}</div>
            <div><span style="color: #4ade80;">👑 ${game.winnerName} (\u200E+${Math.round(game.winnerProfit)})</span>  <span style="color: #f87171;">💀 ${game.loserName} (\u200E${Math.round(game.loserProfit)})</span></div>
          </div>`;
        }).join('');

        return `<div style="padding: 0.85rem 1rem; margin-top: 1rem; border-radius: 12px; background: linear-gradient(135deg, rgba(251, 191, 36, 0.10), rgba(245, 158, 11, 0.08)); border: 1px solid rgba(251, 191, 36, 0.3);">
          ${headerHtml}
          <div style="display: flex; flex-direction: column; gap: 0.4rem; margin-bottom: 0.75rem; padding: 0.5rem 0.65rem; border-radius: 8px; background: rgba(255,255,255,0.04); font-size: 0.8rem; color: #e2e8f0;">
            <div>👑 <span style="color: #fbbf24; font-weight: 600;">מוביל ההרכב:</span> ${top.playerName} <span style="color: ${top.totalProfit >= 0 ? '#4ade80' : '#f87171'};">(${top.totalProfit >= 0 ? '\u200E+' : '\u200E'}${Math.round(top.totalProfit)})</span> <span style="color: #64748b; font-size: 0.72rem;">ממוצע ${top.avgProfit >= 0 ? '\u200E+' : '\u200E'}${Math.round(top.avgProfit)} • ${top.wins}/${comboSnapshot.totalGamesWithCombo} נצחונות</span></div>
            <div>📉 <span style="font-weight: 600;">תחתית ההרכב:</span> ${bottom.playerName} <span style="color: #f87171;">(${bottom.totalProfit >= 0 ? '\u200E+' : '\u200E'}${Math.round(bottom.totalProfit)})</span> <span style="color: #64748b; font-size: 0.72rem;">ממוצע ${bottom.avgProfit >= 0 ? '\u200E+' : '\u200E'}${Math.round(bottom.avgProfit)}</span></div>
          </div>
          ${patternsHtml ? `<div style="display: flex; flex-direction: column; gap: 0.3rem; margin-bottom: 0.75rem;">${patternsHtml}</div>` : ''}
          ${insightsHtml ? `<div style="display: flex; flex-direction: column; gap: 0.2rem; margin-bottom: 0.6rem;">${insightsHtml}</div>` : ''}
          <div style="font-size: 0.75rem; color: #64748b; font-weight: 600; margin-bottom: 0.3rem;">📅 משחקים קודמים:</div>
          <div style="display: flex; flex-direction: column; gap: 0.3rem; margin-bottom: 0.6rem;">${gamesHtml}</div>
        </div>`;
      };

      // Page 1: Teaser as its own dedicated card (if exists)
      if (hasTeaser) {
        const comboHtml = buildComboScreenshotHtml();
        const teaserContainer = document.createElement('div');
        teaserContainer.style.cssText = 'position: absolute; left: -9999px; top: 0; width: 375px; padding: 1.25rem; background: #1a1a2e; border-radius: 12px; font-family: system-ui, -apple-system, sans-serif;';
        teaserContainer.innerHTML = `
          <div style="text-align: center; margin-bottom: 1.25rem;">
            <div style="font-size: 2rem; margin-bottom: 0.25rem;">🤖</div>
            <h3 style="margin: 0; font-size: 1.2rem; font-weight: 700; color: #f1f5f9;">טיזר המשחק</h3>
            <div style="font-size: 0.75rem; color: #A855F7; margin-top: 0.25rem;">Powered by Gemini ✨</div>
            ${modelLabel ? `<div style="font-size: 0.55rem; color: #64748b; margin-top: 0.1rem; opacity: 0.7;">model: ${modelLabel}</div>` : ''}
            <div style="font-size: 0.8rem; color: #94a3b8; margin-top: 0.25rem;">${today}</div>
          </div>
          <div style="padding: 1rem 1.1rem; border-radius: 12px; background: linear-gradient(135deg, rgba(139, 92, 246, 0.12), rgba(59, 130, 246, 0.10)); border: 1px solid rgba(139, 92, 246, 0.35);">
            <div style="display: flex; align-items: center; gap: 0.4rem; margin-bottom: 0.6rem; flex-direction: ${isRTL ? 'row-reverse' : 'row'}; justify-content: center;">
              <span style="font-size: 1.2rem;">🎙️</span>
              <span style="font-size: 0.85rem; font-weight: 700; color: #a78bfa; letter-spacing: 0.5px;">טיזר המשחק</span>
            </div>
            <div style="font-size: 0.9rem; color: #e2e8f0; line-height: 1.8; font-weight: 400;">${preGameTeaserText}</div>
          </div>
          ${comboHtml}
          <div style="text-align: center; margin-top: 1.25rem; font-size: 0.75rem; color: #64748b; opacity: 0.7;">Poker Manager 🎲</div>
        `;
        document.body.appendChild(teaserContainer);
        const teaserCanvas = await html2canvas(teaserContainer, {
          backgroundColor: '#0f172a',
          scale: FORECAST_SHARE_CAPTURE_SCALE,
          logging: false,
          useCORS: true,
        });
        document.body.removeChild(teaserContainer);
        const teaserBase = `pfc-teaser-${new Date().toISOString().split('T')[0]}`;
        files.push(await canvasToForecastShareFile(teaserCanvas, teaserBase));
      }

      // Split sorted forecasts into chunks (players only, no teaser)
      const chunks: any[][] = [];
      for (let i = 0; i < sortedForecasts.length; i += PLAYERS_PER_PAGE) {
        chunks.push(sortedForecasts.slice(i, i + PLAYERS_PER_PAGE));
      }

      // Create a screenshot for each player chunk
      for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
        const chunk = chunks[chunkIndex];
        const totalPages = chunks.length + (hasTeaser ? 1 : 0);
        const pageNumber = chunkIndex + (hasTeaser ? 2 : 1);
        const pageNum = totalPages > 1 ? ` (${pageNumber}/${totalPages})` : '';

        const container = document.createElement('div');
        container.style.cssText = 'position: absolute; left: -9999px; top: 0; width: 375px; padding: 1.25rem; background: #1a1a2e; border-radius: 12px; font-family: system-ui, -apple-system, sans-serif;';

        container.innerHTML = `
          <div style="text-align: center; margin-bottom: 1.25rem;">
            <div style="font-size: 2rem; margin-bottom: 0.25rem;">${isAI ? '🤖' : '🔮'}</div>
            <h3 style="margin: 0; font-size: 1.2rem; font-weight: 700; color: #f1f5f9;">
              ${isAI ? 'תחזית AI' : 'תחזית המשחק'}${pageNum}
            </h3>
            ${isAI ? '<div style="font-size: 0.75rem; color: #A855F7; margin-top: 0.25rem;">Powered by Gemini ✨</div>' : ''}
            ${isAI && modelLabel ? `<div style="font-size: 0.55rem; color: #64748b; margin-top: 0.1rem; opacity: 0.7;">model: ${modelLabel}</div>` : ''}
            <div style="font-size: 0.8rem; color: #94a3b8; margin-top: 0.25rem;">${today}</div>
          </div>
          <div style="margin-bottom: 1rem;">
            ${chunk.map((forecast: any, index: number) => {
          const isFirst = chunkIndex === 0 && index === 0;
          const isSurprise = forecast.isSurprise || forecast.surprise;
          const expected = forecast.expectedProfit ?? forecast.expected ?? 0;
          const sentence = forecast.sentence || '';
          const highlight = forecast.highlight || '';
          const name = forecast.name || forecast.playerName || '';

          let bgColor = expected >= 0 ? 'rgba(34, 197, 94, 0.12)' : 'rgba(239, 68, 68, 0.12)';
          let borderColor = expected >= 0 ? '#22c55e' : '#ef4444';

          if (isSurprise) {
            bgColor = 'rgba(168, 85, 247, 0.15)';
            borderColor = '#a855f7';
          }

          return `
                <div style="padding: 0.75rem 0.85rem; margin-bottom: 0.5rem; border-radius: 10px; background: ${bgColor}; ${isRTL ? `border-right: 4px solid ${borderColor}` : `border-left: 4px solid ${borderColor}`};">
                  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.4rem;">
                    <span style="font-weight: 700; font-size: 1rem; color: #f1f5f9;">
                      ${isFirst && expected > 0 ? '👑 ' : ''}${name}${isSurprise ? ' ⚡' : ''}
                    </span>
                    <span style="font-weight: 700; font-size: 1.05rem; color: #f1f5f9;">
                      ${expected >= 0 ? '\u200E+' : '\u200E-'}${Math.abs(Math.round(expected)).toLocaleString()}
                    </span>
                  </div>
                  ${highlight ? `<div style="font-size: 0.78rem; color: #f1f5f9; opacity: 0.8; margin-bottom: 0.4rem; line-height: 1.4;">${highlight}</div>` : ''}
                  <div style="font-size: 0.85rem; color: #94a3b8; line-height: 1.45; font-style: italic;">
                    ${sentence}
                  </div>
                </div>
              `;
        }).join('')}
          </div>
          <div style="text-align: center; font-size: 0.65rem; color: #94a3b8; opacity: 0.5;">
            Poker Manager 🎲${isAI ? ' + AI' : ''}
          </div>
        `;

        document.body.appendChild(container);

        // Capture screenshot
        const canvas = await html2canvas(container, {
          backgroundColor: '#0f172a',
          scale: FORECAST_SHARE_CAPTURE_SCALE,
          useCORS: true,
          logging: false,
        });

        document.body.removeChild(container);

        const pageBase = totalPages > 1 ? `pfc-page-${String(pageNumber).padStart(2, '0')}` : 'pfc-forecast';
        files.push(await canvasToForecastShareFile(canvas, pageBase));
      }

      await shareImageFilesForWhatsApp(files, {
        showSequentialTip: (count) => new Promise<void>((resolve) => {
          sequentialTipResolverRef.current = resolve;
          setSequentialTip({ count });
        }),
      });
    } catch (error) {
      console.error('Error sharing forecast:', error);
    } finally {
      setIsSharing(false);
    }
  };

  /**
   * Calculate global rankings among ACTIVE players (33% threshold)
   * This matches the Statistics screen's active filter logic
   */
  const calculateGlobalRankings = (): GlobalRankingContext => {
    const allGames = getAllGames().filter(g => g.status === 'completed');
    const allGamePlayers = getAllGamePlayers();
    const allPlayersList = getAllPlayers();
    const currentYear = new Date().getFullYear();
    const currentHalf = new Date().getMonth() < 6 ? 1 : 2;
    const halfStartMonth = currentHalf === 1 ? 0 : 6;

    // Helper to calculate player stats for a date range
    const calculateStatsForPeriod = (
      startDate?: Date,
      endDate?: Date
    ): { playerStats: Map<string, { name: string; profit: number; gamesPlayed: number }>; totalGames: number } => {
      const filteredGames = allGames.filter(g => {
        const gameDate = new Date(g.date);
        if (startDate && gameDate < startDate) return false;
        if (endDate && gameDate > endDate) return false;
        return true;
      });

      const playerStats = new Map<string, { name: string; profit: number; gamesPlayed: number }>();

      for (const gp of allGamePlayers) {
        const game = filteredGames.find(g => g.id === gp.gameId);
        if (!game) continue;

        const player = allPlayersList.find(p => p.id === gp.playerId);
        if (!player) continue;

        const current = playerStats.get(player.name) || { name: player.name, profit: 0, gamesPlayed: 0 };
        playerStats.set(player.name, {
          name: player.name,
          profit: current.profit + gp.profit,
          gamesPlayed: current.gamesPlayed + 1
        });
      }

      return { playerStats, totalGames: filteredGames.length };
    };

    // ALL-TIME rankings
    const { playerStats: allTimeStats, totalGames: allTimeTotalGames } = calculateStatsForPeriod();
    const allTimeThreshold = Math.ceil(allTimeTotalGames * 0.33);
    const allTimeActive = [...allTimeStats.values()]
      .filter(p => p.gamesPlayed >= allTimeThreshold)
      .sort((a, b) => b.profit - a.profit);

    // CURRENT YEAR rankings
    const yearStart = new Date(currentYear, 0, 1);
    const { playerStats: yearStats, totalGames: yearTotalGames } = calculateStatsForPeriod(yearStart);
    const yearThreshold = Math.ceil(yearTotalGames * 0.33);
    const yearActive = [...yearStats.values()]
      .filter(p => p.gamesPlayed >= yearThreshold)
      .sort((a, b) => b.profit - a.profit);

    // CURRENT HALF rankings
    const halfStart = new Date(currentYear, halfStartMonth, 1);
    const halfEnd = new Date(currentYear, halfStartMonth + 6, 0);
    const { playerStats: halfStats, totalGames: halfTotalGames } = calculateStatsForPeriod(halfStart, halfEnd);
    const halfThreshold = Math.ceil(halfTotalGames * 0.33);
    const halfActive = [...halfStats.values()]
      .filter(p => p.gamesPlayed >= halfThreshold)
      .sort((a, b) => b.profit - a.profit);

    return {
      allTime: {
        totalActivePlayers: allTimeActive.length,
        totalGames: allTimeTotalGames,
        threshold: allTimeThreshold,
        rankings: allTimeActive.map((p, i) => ({
          name: p.name,
          rank: i + 1,
          profit: p.profit,
          gamesPlayed: p.gamesPlayed
        }))
      },
      currentYear: {
        year: currentYear,
        totalActivePlayers: yearActive.length,
        totalGames: yearTotalGames,
        threshold: yearThreshold,
        rankings: yearActive.map((p, i) => ({
          name: p.name,
          rank: i + 1,
          profit: p.profit,
          gamesPlayed: p.gamesPlayed
        }))
      },
      currentHalf: {
        half: currentHalf as 1 | 2,
        year: currentYear,
        totalActivePlayers: halfActive.length,
        totalGames: halfTotalGames,
        threshold: halfThreshold,
        rankings: halfActive.map((p, i) => ({
          name: p.name,
          rank: i + 1,
          profit: p.profit,
          gamesPlayed: p.gamesPlayed
        }))
      }
    };
  };

  const handleShowForecast = async (overrideIds?: Set<string>, overrideLocation?: string) => {
    const ids = overrideIds || selectedIds;
    if (ids.size < 2) {
      setError(t('newGame.minPlayers'));
      return;
    }
    if (overrideIds) setSelectedIds(overrideIds);

    // Check if AI is available
    const hasAIKey = !!getGeminiApiKey();

    if (hasAIKey) {
      // Use AI forecasts
      setShowForecast(true);
      setIsLoadingAI(true);
      setAiError(null);
      setAiProxyDown(false);
      setAiForecasts(null);

      try {
        const selectedPlayers = players.filter(p => ids.has(p.id));
        const allGames = getAllGames();
        const gameLocationMap = new Map(allGames.map(g => [g.id, g.location]));

        const playerData: PlayerForecastData[] = selectedPlayers.map(player => {
          const stats = getStatsForPlayer(player.id);
          const daysSince = stats ? getDaysSinceLastGame(stats) : 999;

          return {
            name: player.name,
            isFemale: isFemale(player.name),
            gamesPlayed: stats?.gamesPlayed || 0,
            totalProfit: stats?.totalProfit || 0,
            avgProfit: stats?.avgProfit || 0,
            winCount: stats?.winCount || 0,
            lossCount: stats?.lossCount || 0,
            winPercentage: stats?.winPercentage || 0,
            currentStreak: stats?.currentStreak || 0,
            bestWin: stats?.biggestWin || 0,
            worstLoss: stats?.biggestLoss ? -Math.abs(stats.biggestLoss) : 0,
            gameHistory: (stats?.lastGameResults || []).map(g => {
              const d = new Date(g.date);
              const day = d.getDate().toString().padStart(2, '0');
              const month = (d.getMonth() + 1).toString().padStart(2, '0');
              const year = d.getFullYear();
              return {
                profit: g.profit,
                date: `${day}/${month}/${year}`,
                gameId: g.gameId,
                location: gameLocationMap.get(g.gameId),
              };
            }),
            daysSinceLastGame: daysSince,
            isActive: daysSince <= 60
          };
        });

        const globalRankings = calculateGlobalRankings();

        const settings = getSettings();
        const days = settings.gameNightDays || [4, 6];
        const resolvedMarkers = detectPeriodMarkers(getNextGameNightDate(days), allGames, days);
        const finalMarkers = applyPeriodOverride(resolvedMarkers, periodOverride);
        setPeriodMarkers(finalMarkers);

        const loc = overrideLocation || (gameLocation === 'other' ? customLocation.trim() : gameLocation);

        const combo = getComboHistory(Array.from(ids));
        const comboText = buildComboHistoryText(combo);
        setComboHistory(combo);

        const forecasts = await withAITiming('forecast', () => generateAIForecasts(playerData, globalRankings, finalMarkers, loc || undefined, comboText));
        const modelDisplay = getModelDisplayName(getLastUsedModel());
        setAiForecasts(forecasts);
        setAiModelName(modelDisplay);
        setIsLoadingAI(false);

        const forecastsToSave: GameForecast[] = forecasts.map(f => ({
          playerName: f.name,
          expectedProfit: f.expectedProfit,
          highlight: f.highlight,
          sentence: f.sentence,
          isSurprise: f.isSurprise
        }));
        savePendingForecast(Array.from(ids), forecastsToSave, forecasts[0]?.preGameTeaser, modelDisplay, loc || undefined);
        setPublishedForecast(getPendingForecast());
      } catch (err: any) {
        console.error('AI forecast error:', err);
        setIsLoadingAI(false);

        if (err.message === 'NO_API_KEY' || err.message?.includes('aiKeyRequired')) {
          // No key configured — fall back to the static forecast silently.
          // The <AIKeyMissingNotice/> beneath the forecast button row
          // already explains why "AI" was unavailable; surfacing a red
          // error on top of that would be redundant noise.
          //
          // BUT: if a key IS configured (personal device key or group key)
          // and the server still said "no key", the key reached the server
          // empty / was rejected at the gate. Staying silent here is what
          // made a mis-saved personal key look like "the app ignores my
          // key" — so surface a clear pointer to the Settings key test.
          if (getGeminiApiKey()) {
            setAiError(t('forecast.keyRejected'));
          } else {
            setAiError(null);
          }
          setCachedForecasts(generateForecasts());
        } else if (err.message === 'AI_PROXY_UNAVAILABLE' || err.message?.includes('aiProxyUnavailable')) {
          // Localhost dev / undeployed env — same UX shape as NO_API_KEY:
          // silently fall back to the static forecast and let the
          // proxy-unavailable notice in the modal tell the story.
          setAiError(null);
          setAiProxyDown(true);
          setCachedForecasts(generateForecasts());
        } else if (err.message?.startsWith('FORECAST_FAILED:')) {
          // Every model rejected the key (invalid / API disabled / restricted).
          // Show the real Google reason + the "test your key" pointer, and
          // fall back to the static forecast so the night still has one.
          const reason = err.message.replace('FORECAST_FAILED:', '').trim();
          setAiError(`${t('forecast.keyRejected')}${reason ? ` (${reason})` : ''}`);
          setCachedForecasts(generateForecasts());
        } else if (err.message?.includes('rate limit') || err.message?.includes('Rate limit') || err.message?.includes('unavailable') || err.message?.includes('503') || err.message?.includes('high demand') || err.message?.includes('timed out')) {
          // Start countdown timer for rate limit or transient Google overload
          const is503 = err.message?.includes('503') || err.message?.includes('high demand') || err.message?.includes('timed out');
          setAiError(is503 ? '⏳ שרתי גוגל בעומס רגעי. ספירה לאחור לניסיון חוזר...' : '⏳ Rate limit reached. Retry countdown starting...');
          setRetryCountdown(is503 ? 15 : 60);

          // Clear any existing timer
          if (retryTimerRef.current) clearInterval(retryTimerRef.current);

          // Start countdown
          retryTimerRef.current = setInterval(() => {
            setRetryCountdown(prev => {
              if (prev === null || prev <= 1) {
                if (retryTimerRef.current) clearInterval(retryTimerRef.current);
                setAiError('✅ מוכן לניסיון חוזר! לחץ שוב על כפתור התחזית.');
                return null;
              }
              return prev - 1;
            });
          }, 1000);

          // Don't fallback to static - let user retry
        } else {
          setAiError(`AI error: ${err.message}. Using static forecasts.`);
          setCachedForecasts(generateForecasts());
        }
      }
    } else {
      // Use static forecasts
      const staticForecasts = generateForecasts();
      setCachedForecasts(staticForecasts);
      setShowForecast(true);

      // Save to pending forecast storage
      const forecastsToSave: GameForecast[] = staticForecasts.map(f => ({
        playerName: f.player.name,
        expectedProfit: f.expected,
        sentence: f.sentence
      }));
      const loc = overrideLocation || (gameLocation === 'other' ? customLocation.trim() : gameLocation);
      savePendingForecast(Array.from(ids), forecastsToSave, undefined, undefined, loc || undefined);
      setPublishedForecast(getPendingForecast());
    }
  };

  const renderComboHistoryCard = (ch: ComboHistory) => (
    <div style={{
      padding: '0.85rem 1rem',
      marginBottom: '1rem',
      borderRadius: '12px',
      background: ch.isFirstTime
        ? (ch.nearCombo
          ? 'linear-gradient(135deg, rgba(59, 130, 246, 0.10), rgba(37, 99, 235, 0.08))'
          : 'linear-gradient(135deg, rgba(34, 197, 94, 0.10), rgba(16, 185, 129, 0.08))')
        : 'linear-gradient(135deg, rgba(251, 191, 36, 0.10), rgba(245, 158, 11, 0.08))',
      border: `1px solid ${ch.isFirstTime ? (ch.nearCombo ? 'rgba(59, 130, 246, 0.3)' : 'rgba(34, 197, 94, 0.3)') : 'rgba(251, 191, 36, 0.3)'}`,
      textAlign: isRTL ? 'right' : 'left',
    }}>
      {ch.isFirstTime ? (
        ch.nearCombo ? (() => {
          const nc = ch.nearCombo;
          const diffPlayers = nc.differingPlayerNames;
          const joinVerb = diffPlayers.length > 1
            ? (diffPlayers.every(n => isPlayerFemale(n)) ? 'מצטרפות' : 'מצטרפים')
            : (diffPlayers.length === 1 && isPlayerFemale(diffPlayers[0]) ? 'מצטרפת' : 'מצטרף');
          const formattedCore = formatHebrewNames(nc.corePlayerNames);
          const formattedDiffering = formatHebrewNames(diffPlayers);
          const ncTimeStr = formatTimeAttribution(
            nc.gamesPlayedTogether,
            nc.gamesThisYear,
            nc.gamesThisHalf,
            nc.lastPlayedDateStr,
            nc.monthsSinceLastPlayed
          );
          const formatRelDaysAgo = (dateVal: string) => {
            const daysAgo = Math.round((Date.now() - new Date(dateVal).getTime()) / (1000 * 60 * 60 * 24));
            return daysAgo <= 1 ? 'אתמול' : daysAgo <= 7 ? `לפני ${daysAgo} ימים` : daysAgo <= 30 ? `לפני ${Math.round(daysAgo / 7)} שבועות` : daysAgo <= 60 ? 'לפני חודש' : `לפני ${Math.round(daysAgo / 30)} חודשים`;
          };
          const cs = nc.coreStats;
          return (
            <div style={{ fontSize: '0.85rem', color: '#e2e8f0' }}>
              <span style={{ fontSize: '1rem' }}>🔄</span>{' '}
              <strong style={{ color: '#60a5fa' }}>גרעין שולחן ותיק ({nc.coreCount} מתוך {ch.playerCount} שחקנים)</strong>
              <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: '0.25rem' }}>
                {formattedCore} שיחקו יחד {ncTimeStr}, כשאליהם {joinVerb} הפעם {formattedDiffering}.
              </div>
              {cs && (
                <div style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.32rem',
                  marginTop: '0.5rem',
                  padding: '0.48rem 0.6rem',
                  borderRadius: '8px',
                  background: 'rgba(255, 255, 255, 0.04)',
                  fontSize: '0.78rem',
                }}>
                  <div style={{ color: '#e2e8f0' }}>
                    👑 <span style={{ color: '#fbbf24', fontWeight: 600 }}>מוביל בגרעין ({nc.coreCount}):</span>{' '}
                    {cs.leader.playerName}{' '}
                    <span style={{ color: cs.leader.totalProfit >= 0 ? '#4ade80' : '#f87171' }}>
                      ({cs.leader.totalProfit >= 0 ? '\u200E+' : '\u200E'}{Math.round(cs.leader.totalProfit)})
                    </span>
                    <span style={{ color: '#64748b', fontSize: '0.72rem' }}>
                      {' '}ממוצע {cs.leader.avgProfit >= 0 ? '\u200E+' : '\u200E'}{Math.round(cs.leader.avgProfit)} • {cs.leader.profitableGames}/{nc.gamesPlayedTogether} ברווח{cs.leader.firstPlaces > 0 ? ` • ${cs.leader.firstPlaces}x מקום 1` : ''}
                    </span>
                  </div>
                  <div style={{ color: '#e2e8f0' }}>
                    📉 <span style={{ fontWeight: 600 }}>בתחתית הגרעין:</span>{' '}
                    {cs.bottom.playerName}{' '}
                    <span style={{ color: '#f87171' }}>
                      ({cs.bottom.totalProfit >= 0 ? '\u200E+' : '\u200E'}{Math.round(cs.bottom.totalProfit)})
                    </span>
                    <span style={{ color: '#64748b', fontSize: '0.72rem' }}>
                      {' '}ממוצע {cs.bottom.avgProfit >= 0 ? '\u200E+' : '\u200E'}{Math.round(cs.bottom.avgProfit)} • {cs.bottom.lossGames}/{nc.gamesPlayedTogether} בהפסד
                    </span>
                  </div>
                  {cs.alwaysProfitNames.length > 0 && (
                    <div style={{ color: '#4ade80', fontSize: '0.75rem' }}>
                      ⭐ תמיד ברווח בגרעין הזה: {cs.alwaysProfitNames.join(', ')} ({nc.gamesPlayedTogether}/{nc.gamesPlayedTogether})
                    </div>
                  )}
                  {cs.lastGame && (() => {
                    const lastDateStr = (() => { try { return new Date(cs.lastGame.date).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: '2-digit' }); } catch { return cs.lastGame.date; } })();
                    return (
                      <div style={{
                        marginTop: '0.15rem',
                        paddingTop: '0.32rem',
                        borderTop: '1px solid rgba(255,255,255,0.06)',
                        fontSize: '0.75rem',
                        color: '#94a3b8',
                      }}>
                        <span style={{ color: '#64748b' }}>מפגש אחרון של הגרעין ({lastDateStr}, {formatRelDaysAgo(cs.lastGame.date)}):</span>{' '}
                        <span style={{ color: '#4ade80' }}>👑 {cs.lastGame.winnerName} ({'\u200E'}+{Math.round(cs.lastGame.winnerProfit)})</span>
                        {'  '}
                        <span style={{ color: '#f87171' }}>💀 {cs.lastGame.loserName} ({'\u200E'}{Math.round(cs.lastGame.loserProfit)})</span>
                      </div>
                    );
                  })()}
                </div>
              )}
              {nc.almostFullMatch && (() => {
                const afm = nc.almostFullMatch;
                const afmDiff = formatHebrewNames(afm.differingPlayerNames);
                const afmTimeStr = formatTimeAttribution(
                  afm.gamesPlayedTogether,
                  afm.gamesThisYear,
                  afm.gamesThisHalf,
                  afm.lastPlayedDateStr,
                  afm.monthsSinceLastPlayed
                );
                const afmCs = afm.coreStats;
                return (
                  <div style={{
                    fontSize: '0.78rem',
                    color: '#38bdf8',
                    marginTop: '0.4rem',
                    borderTop: '1px solid rgba(59, 130, 246, 0.2)',
                    paddingTop: '0.4rem',
                  }}>
                    <div>
                      💡 <strong>בנוסף:</strong> {afm.coreCount} מתוך {ch.playerCount} השחקנים (ללא {afmDiff}) כבר שיחקו יחד {afmTimeStr}.
                    </div>
                    {afmCs && afm.gamesPlayedTogether >= 2 && (
                      <div style={{ fontSize: '0.74rem', color: '#94a3b8', marginTop: '0.2rem' }}>
                        במפגשי ה-{afm.coreCount}:{' '}
                        <span style={{ color: '#4ade80' }}>👑 מוביל {afmCs.leader.playerName} ({afmCs.leader.totalProfit >= 0 ? '\u200E+' : '\u200E'}{Math.round(afmCs.leader.totalProfit)}, {afmCs.leader.profitableGames}/{afm.gamesPlayedTogether} ברווח)</span>
                        {' • '}
                        <span style={{ color: '#f87171' }}>📉 בתחתית {afmCs.bottom.playerName} ({'\u200E'}{Math.round(afmCs.bottom.totalProfit)})</span>
                      </div>
                    )}
                  </div>
                );
              })()}
              <div style={{
                fontSize: '0.76rem',
                color: '#4ade80',
                marginTop: '0.4rem',
                borderTop: '1px solid rgba(59, 130, 246, 0.2)',
                paddingTop: '0.35rem',
              }}>
                🆕 <strong>הרכב מלא חדש:</strong> בדיוק {ch.playerCount} השחקנים האלה יושבים יחד בפעם הראשונה.
              </div>
            </div>
          );
        })() : (
          <div style={{ fontSize: '0.85rem', color: '#e2e8f0' }}>
            <span style={{ fontSize: '1rem' }}>🆕</span>{' '}
            <strong style={{ color: '#4ade80' }}>{t('newGame.newCombo')}</strong>{' '}
            {t('newGame.newComboIntro', { count: ch.playerCount })}
          </div>
        )
      ) : (
        <div>
          {/* Header */}
          <div style={{ marginBottom: '0.75rem' }}>
            <div style={{ fontSize: '0.88rem', color: '#e2e8f0' }}>
              <span style={{ fontSize: '1rem' }}>🔄</span>{' '}
              <strong style={{ color: '#fbbf24' }}>{t('newGame.returningCombo')}</strong>
            </div>
            <div style={{ fontSize: '0.76rem', color: '#94a3b8', marginTop: '0.2rem' }}>
              {t('newGame.comboTimes', { count: ch.totalGamesWithCombo + 1, players: ch.playerCount })}{' '}
              ({formatTimeAttribution(ch.totalGamesWithCombo, ch.gamesThisYear, ch.gamesThisHalf, ch.lastPlayedDateStr, ch.monthsSinceLastPlayed)})
            </div>
            {ch.largerCore && (() => {
              const lc = ch.largerCore;
              const lcDiff = formatHebrewNames(lc.differingPlayerNames);
              const lcTimeStr = formatTimeAttribution(
                lc.gamesPlayedTogether,
                lc.gamesThisYear,
                lc.gamesThisHalf,
                lc.lastPlayedDateStr,
                lc.monthsSinceLastPlayed
              );
              return (
                <div style={{
                  fontSize: '0.76rem',
                  color: '#38bdf8',
                  marginTop: '0.35rem',
                  borderTop: '1px solid rgba(251, 191, 36, 0.2)',
                  paddingTop: '0.35rem',
                }}>
                  💡 <strong>עומק היסטורי:</strong> {lc.coreCount} מתוך {ch.playerCount} השחקנים (ללא {lcDiff}) שיחקו יחד עוד יותר — {lcTimeStr}.
                </div>
              );
            })()}
          </div>

          {ch.totalGamesWithCombo === 1 ? (
            /* === SINGLE GAME: compact result + unique insights === */
            (() => {
              const game = ch.previousGames[0];
              if (!game) return null;
              const dateStr = (() => { try { return new Date(game.date).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: '2-digit' }); } catch { return game.date; } })();
              const daysAgo = Math.round((Date.now() - new Date(game.date).getTime()) / (1000 * 60 * 60 * 24));
              const timeAgoStr = daysAgo <= 1 ? 'אתמול' : daysAgo <= 7 ? `לפני ${daysAgo} ימים` : daysAgo <= 30 ? `לפני ${Math.round(daysAgo / 7)} שבועות` : daysAgo <= 60 ? 'לפני חודש' : `לפני ${Math.round(daysAgo / 30)} חודשים`;
              const topRebuyer = [...game.results].sort((a, b) => b.rebuys - a.rebuys)[0];
              const winnersCount = game.results.filter(r => r.profit > 0).length;

              const insights: { emoji: string; text: string; color: string }[] = [];
              if (topRebuyer && topRebuyer.rebuys >= 3 && topRebuyer.playerName !== game.winnerName) {
                insights.push({ emoji: '💸', text: `${topRebuyer.playerName} קנה הכי הרבה (${topRebuyer.rebuys}) אבל לא ניצח`, color: '#f59e0b' });
              } else if (topRebuyer && topRebuyer.playerName === game.winnerName && topRebuyer.rebuys >= 3) {
                insights.push({ emoji: '🔥', text: `${topRebuyer.playerName} קנה הכי הרבה (${topRebuyer.rebuys}) ובכל זאת ניצח`, color: '#4ade80' });
              }
              if (winnersCount === 1) {
                insights.push({ emoji: '🎯', text: `רק מנצח אחד מתוך ${game.results.length} — ערב קשה`, color: '#a78bfa' });
              } else if (winnersCount >= Math.ceil(game.results.length / 2)) {
                insights.push({ emoji: '⚖️', text: `${winnersCount} מתוך ${game.results.length} סיימו ברווח — ערב מאוזן`, color: '#94a3b8' });
              }
              const loserRebuys = game.results[game.results.length - 1]?.rebuys || 0;
              if (loserRebuys <= 1) {
                insights.push({ emoji: '😱', text: `${game.loserName} הפסיד הכי הרבה עם רק קנייה אחת`, color: '#f87171' });
              }

              return (
                <div>
                  <div style={{ padding: '0.4rem 0.55rem', borderRadius: '8px', background: 'rgba(255,255,255,0.04)', marginBottom: '0.5rem' }}>
                    <div style={{ color: '#64748b', fontSize: '0.7rem', marginBottom: '0.2rem' }}>{dateStr} ({timeAgoStr})</div>
                    <div style={{ fontSize: '0.8rem' }}>
                      <span style={{ color: '#4ade80' }}>👑 {game.winnerName} ({'\u200E'}+{Math.round(game.winnerProfit)})</span>
                      {'  '}
                      <span style={{ color: '#f87171' }}>💀 {game.loserName} ({'\u200E'}{Math.round(game.loserProfit)})</span>
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '0.2rem' }}>
                      {game.totalRebuys} קניות סה"כ • {game.results.length} שחקנים
                    </div>
                  </div>
                  {insights.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', marginBottom: '0.3rem' }}>
                      {insights.map((ins, i) => (
                        <div key={i} style={{ fontSize: '0.76rem', color: ins.color }}>
                          {ins.emoji} {ins.text}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()
          ) : (
            /* === MULTIPLE GAMES: Leader/bottom + patterns + insights === */
            <div>
              {/* Combo leader + bottom with avg */}
              {ch.playerStats.length >= 2 && (() => {
                const top = ch.playerStats[0];
                const bottom = ch.playerStats[ch.playerStats.length - 1];
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', marginBottom: '0.75rem', padding: '0.5rem 0.65rem', borderRadius: '8px', background: 'rgba(255,255,255,0.04)', textAlign: isRTL ? 'right' : 'left' }}>
                    <div style={{ fontSize: '0.8rem', color: '#e2e8f0' }}>
                      👑 <span style={{ color: '#fbbf24', fontWeight: 600 }}>{t('newGame.comboLeader')}</span>{' '}
                      {top.playerName}{' '}
                      <span style={{ color: top.totalProfit >= 0 ? '#4ade80' : '#f87171' }}>
                        ({top.totalProfit >= 0 ? '\u200E+' : '\u200E'}{Math.round(top.totalProfit)})
                      </span>
                      <span style={{ color: '#64748b', fontSize: '0.72rem' }}>
                        {' '}ממוצע {top.avgProfit >= 0 ? '\u200E+' : '\u200E'}{Math.round(top.avgProfit)} • {top.wins}/{ch.totalGamesWithCombo} ברווח{top.firstPlaces > 0 ? ` • ${top.firstPlaces}x מקום 1` : ''}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.8rem', color: '#e2e8f0' }}>
                      📉 <span style={{ fontWeight: 600 }}>{t('newGame.comboBottom')}</span>{' '}
                      {bottom.playerName}{' '}
                      <span style={{ color: '#f87171' }}>
                        ({bottom.totalProfit >= 0 ? '\u200E+' : '\u200E'}{Math.round(bottom.totalProfit)})
                      </span>
                      <span style={{ color: '#64748b', fontSize: '0.72rem' }}>
                        {' '}ממוצע {bottom.avgProfit >= 0 ? '\u200E+' : '\u200E'}{Math.round(bottom.avgProfit)} • {bottom.losses}/{ch.totalGamesWithCombo} בהפסד
                      </span>
                    </div>
                  </div>
                );
              })()}

              {/* Patterns */}
              {(ch.playerStats.some(p => p.alwaysWon) || ch.playerStats.some(p => p.alwaysLost) || (ch.totalGamesWithCombo === 2 && ch.playerStats.some(p => p.wins === 2)) || (ch.uniqueWinners.length === ch.totalGamesWithCombo) || ch.repeatWinners.length > 0) && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', marginBottom: '0.75rem', textAlign: isRTL ? 'right' : 'left' }}>
                  {ch.playerStats.filter(p => p.alwaysWon).length > 0 && (
                    <div style={{ fontSize: '0.78rem', color: '#4ade80' }}>
                      {t('newGame.alwaysProfit')}{' '}
                      {ch.playerStats.filter(p => p.alwaysWon).map(p => `${p.playerName} (${p.wins}/${ch.totalGamesWithCombo} ברווח)`).join(', ')}
                    </div>
                  )}
                  {ch.totalGamesWithCombo === 2 && ch.playerStats.filter(p => p.wins === 2).length > 0 && (
                    <div style={{ fontSize: '0.78rem', color: '#4ade80' }}>
                      📈 2/2 ברווח בהרכב הזה:{' '}
                      {ch.playerStats.filter(p => p.wins === 2).map(p => p.playerName).join(', ')}
                    </div>
                  )}
                  {ch.playerStats.filter(p => p.alwaysLost).length > 0 && (
                    <div style={{ fontSize: '0.78rem', color: '#f87171' }}>
                      {t('newGame.alwaysLoss')}{' '}
                      {ch.playerStats.filter(p => p.alwaysLost).map(p => `${p.playerName} (${p.losses}/${ch.totalGamesWithCombo} בהפסד)`).join(', ')}
                    </div>
                  )}
                  {ch.uniqueWinners.length === ch.totalGamesWithCombo && (
                    <div style={{ fontSize: '0.78rem', color: '#a78bfa' }}>
                      {t('newGame.differentWinner')}
                    </div>
                  )}
                  {ch.repeatWinners.length > 0 && (
                    <div style={{ fontSize: '0.78rem', color: '#fbbf24' }}>
                      {t('newGame.multiWinners')}{' '}
                      {ch.repeatWinners.map(w => `${w.name} (${w.count}/${ch.totalGamesWithCombo})`).join(', ')}
                    </div>
                  )}
                </div>
              )}

              {/* Combo insights */}
              {(() => {
                const insights: string[] = [];
                const avgRebuys = Math.round(ch.playerStats.reduce((s, p) => s + p.totalRebuys, 0) / ch.totalGamesWithCombo);
                const biggestWin = ch.playerStats.reduce((best, p) => p.bestResult > best.profit ? { name: p.playerName, profit: p.bestResult } : best, { name: '', profit: 0 });
                const biggestLoss = ch.playerStats.reduce((worst, p) => p.worstResult < worst.profit ? { name: p.playerName, profit: p.worstResult } : worst, { name: '', profit: 0 });

                if (avgRebuys > 0) insights.push(`📊 ממוצע ${avgRebuys} קניות למשחק בהרכב הזה`);
                if (biggestWin.profit > 0) insights.push(`🏆 רווח שיא: ${biggestWin.name} \u200E+${Math.round(biggestWin.profit)}`);
                if (biggestLoss.profit < 0) insights.push(`💸 הפסד שיא: ${biggestLoss.name} \u200E${Math.round(biggestLoss.profit)}`);
                if (ch.spanDays > 30) insights.push(`📅 ההרכב הזה משחק יחד כבר ${Math.round(ch.spanDays / 30)} חודשים`);

                if (insights.length === 0) return null;
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', marginBottom: '0.6rem', textAlign: isRTL ? 'right' : 'left' }}>
                    {insights.map((insight, i) => (
                      <div key={i} style={{ fontSize: '0.76rem', color: '#94a3b8' }}>{insight}</div>
                    ))}
                  </div>
                );
              })()}

              {/* Previous games (newest first) */}
              <div style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 600, marginBottom: '0.3rem', textAlign: isRTL ? 'right' : 'left' }}>
                {t('newGame.previousGames')}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', marginBottom: '0.6rem' }}>
                {[...ch.previousGames].slice(-3).reverse().map((game, i) => {
                  const dateStr = (() => { try { return new Date(game.date).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: '2-digit' }); } catch { return game.date; } })();
                  const daysAgo = Math.round((Date.now() - new Date(game.date).getTime()) / (1000 * 60 * 60 * 24));
                  const timeAgoStr = daysAgo <= 1 ? 'אתמול' : daysAgo <= 7 ? `לפני ${daysAgo} ימים` : daysAgo <= 30 ? `לפני ${Math.round(daysAgo / 7)} שבועות` : daysAgo <= 60 ? 'לפני חודש' : `לפני ${Math.round(daysAgo / 30)} חודשים`;
                  return (
                    <div key={i} style={{ padding: '0.35rem 0.5rem', borderRadius: '6px', background: 'rgba(255,255,255,0.03)', fontSize: '0.76rem', color: '#94a3b8', textAlign: isRTL ? 'right' : 'left' }}>
                      <div style={{ color: '#64748b', fontSize: '0.7rem', marginBottom: '0.15rem' }}>{dateStr} ({timeAgoStr})</div>
                      <div>
                        <span style={{ color: '#4ade80' }}>👑 {game.winnerName} ({'\u200E'}+{Math.round(game.winnerProfit)})</span>
                        {'  '}
                        <span style={{ color: '#f87171' }}>💀 {game.loserName} ({'\u200E'}{Math.round(game.loserProfit)})</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );


  const renderPlayerTile = (player: Player, index: number) => (
    <div
      key={player.id}
      onClick={() => togglePlayer(player.id)}
      style={{
        padding: '0.35rem 0.3rem',
        borderRadius: '8px',
        fontSize: '0.8rem',
        fontWeight: '600',
        cursor: 'pointer',
        border: selectedIds.has(player.id) ? '2px solid var(--primary)' : '2px solid var(--border)',
        background: selectedIds.has(player.id) ? 'rgba(16, 185, 129, 0.15)' : 'var(--surface)',
        color: selectedIds.has(player.id) ? 'var(--primary)' : 'var(--text)',
        transition: 'all 0.15s ease',
        textAlign: 'center',
        animation: 'scaleIn 0.2s ease-out backwards',
        animationDelay: `${index * 0.03}s`,
      }}
    >
      {selectedIds.has(player.id) && '✓ '}{player.name}
    </div>
  );

  return (
    <div className="fade-in">
      {/* Resume Active Game Banner */}
      {activeGame && (
        <div style={{
          background: 'linear-gradient(135deg, #F59E0B 0%, #D97706 100%)',
          borderRadius: '12px',
          padding: '1rem',
          marginBottom: '1rem',
          boxShadow: '0 4px 12px rgba(245, 158, 11, 0.3)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
            <span style={{ fontSize: '1.5rem' }}>⚠️</span>
            <div>
              <div style={{ fontWeight: '700', color: 'white', fontSize: '1rem' }}>
                {t('newGame.activeGame')}
              </div>
              <div style={{ color: 'rgba(255,255,255,0.9)', fontSize: '0.8rem' }}>
                {activeGame.status === 'live' ? t('newGame.stageLive') : t('newGame.stageChips')}
              </div>
            </div>
          </div>

          <div style={{ color: 'rgba(255,255,255,0.9)', fontSize: '0.75rem', marginBottom: '0.75rem' }}>
            <div style={{ marginBottom: '0.25rem' }}>
              📅 {new Date(activeGame.createdAt).toLocaleDateString('he-IL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
            </div>
            <div>
              👥 {activeGamePlayers.slice(0, 4).join(', ')}{activeGamePlayers.length > 4 ? ` +${activeGamePlayers.length - 4}` : ''}
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              onClick={handleResumeGame}
              style={{
                flex: 2,
                background: 'white',
                color: '#D97706',
                border: 'none',
                borderRadius: '8px',
                padding: '0.6rem 1rem',
                fontWeight: '700',
                fontSize: '0.9rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.5rem'
              }}
            >
              {t('newGame.resumeGame')}
            </button>
            {isAdmin && (
              <button
                onClick={() => setShowAbandonConfirm(true)}
                style={{
                  flex: 1,
                  background: 'rgba(255,255,255,0.2)',
                  color: 'white',
                  border: '1px solid rgba(255,255,255,0.3)',
                  borderRadius: '8px',
                  padding: '0.6rem',
                  fontWeight: '600',
                  fontSize: '0.8rem',
                  cursor: 'pointer'
                }}
              >
                {t('newGame.abandonGame')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── Home mode: dashboard, no admin form ──
          The HomeDashboard component owns the full dashboard stack —
          including the training banner — so this file no longer
          renders any home-only content above it. Sign-out lives in
          the dedicated home-mode account header at the very top of
          the screen (see above). */}
      {mode === 'home' && (
        <>
          {/* Premium home dashboard — schedule + last-game + personal
              stats + monthly leaderboard + rotating trivia. Reads
              from the in-memory cache so realtime updates flow through
              without an explicit subscription. */}
          <HomeDashboard
            playerName={playerName}
            playerStats={playerStats}
            isAdmin={isAdmin}
            trainingEnabled={trainingEnabled}
            hasActiveGame={!!activeGame}
          />

          {/* The brand-new-group "what's coming" teaser used to live here
              as a member-only card. It now lives inside HomeDashboard
              (NewGroupTeaserCard) so it shows for ALL roles — admins
              and super admins also benefit from a preview when they
              first land in a fresh group, and there's no longer a need
              to maintain two parallel empty-state messages. */}
        </>
      )}

      {/* ── New-game mode: admin action header + form ──
          Sign-out lives in the global GroupSwitcher header at the top
          of the app, so this header only carries page-specific
          actions (back + title + select-all). */}
      {mode === 'new-game' && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <button
              onClick={() => navigate('/')}
              className="btn btn-sm btn-secondary"
              style={{ fontSize: '0.75rem', padding: '0.25rem 0.55rem', display: 'flex', alignItems: 'center', gap: '0.2rem' }}
              title={t('common.back')}
            >
              <span style={{ fontSize: '0.9rem', lineHeight: 1 }}>›</span>
              <span>{t('common.back')}</span>
            </button>
            <h1 className="page-title" style={{ fontSize: '1.25rem', margin: 0 }}>{t('newGame.title')}</h1>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {isAdmin && permanentPlayers.length > 0 && (
              <button className="btn btn-sm btn-secondary" onClick={selectAll} style={{ fontSize: '0.7rem', padding: '0.25rem 0.5rem' }}>
                {permanentPlayers.every(p => selectedIds.has(p.id)) ? t('newGame.deselectAll') : t('newGame.selectAll')}
              </button>
            )}
          </div>
        </div>
      )}

      {mode === 'new-game' && error && (
        <div style={{ background: 'rgba(239, 68, 68, 0.1)', padding: '0.5rem', borderRadius: '6px', marginBottom: '0.5rem', borderLeft: '3px solid var(--danger)' }}>
          <p style={{ color: 'var(--danger)', fontSize: '0.85rem', margin: 0 }}>{error}</p>
        </div>
      )}

      {/* Game Creation — admin form. Only renders on the /new-game
          route; the home dashboard has its own "Start New Game" CTA
          that navigates here. The `!isMember` gate is defensive: App.tsx
          already redirects members away from /new-game, so this should
          never be reached by a member, but if it ever is we render
          nothing rather than leaking the form. */}
      {mode === 'new-game' && !isMember && (<>
        <div className="card" style={{ padding: '0.5rem', marginBottom: '0.4rem' }}>
          {permanentPlayers.length === 0 && permanentGuestPlayers.length === 0 && guestPlayers.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '0.5rem' }}>
              <div style={{ fontSize: '1.3rem' }}>👥</div>
              <p style={{ margin: '0.2rem 0', fontWeight: '500', fontSize: '0.8rem' }}>{t('newGame.noPlayers')}</p>
            </div>
          ) : (
            <>
              {permanentPlayers.length > 0 && (
                <>
                  <div style={{
                    fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-muted)',
                    marginBottom: '0.35rem',
                  }}>
                    {t('newGame.permanentPlayers')} ({permanentPlayers.length})
                  </div>
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(75px, 1fr))',
                    gap: '0.3rem'
                  }}>
                    {permanentPlayers.map(renderPlayerTile)}
                  </div>
                </>
              )}
            </>
          )}

          <button
            onClick={() => setShowAddPlayer(true)}
            style={{
              width: '100%',
              marginTop: permanentPlayers.length > 0 ? '0.4rem' : '0',
              padding: '0.3rem',
              border: '2px dashed var(--border)',
              borderRadius: '6px',
              background: 'transparent',
              color: 'var(--text-muted)',
              fontSize: '0.75rem',
              cursor: 'pointer'
            }}
          >
            {t('newGame.addPlayer')}
          </button>
        </div>

        {/* Guests Section */}
        {permanentGuestPlayers.length > 0 && (
          <div className="card" style={{ padding: '0.5rem', marginBottom: '0.4rem' }}>
            <button
              onClick={() => setShowPermanentGuests(!showPermanentGuests)}
              style={{
                width: '100%',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                padding: 0,
                color: 'var(--text)'
              }}
            >
              <span style={{ fontSize: '0.8rem', fontWeight: '600', color: 'var(--text-muted)' }}>
                {t('newGame.guestPlayers', { count: permanentGuestPlayers.length })}
              </span>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                {showPermanentGuests ? '▲' : '▼'}
              </span>
            </button>

            {showPermanentGuests && (
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(75px, 1fr))',
                gap: '0.3rem',
                marginTop: '0.35rem'
              }}>
                {permanentGuestPlayers.map(renderPlayerTile)}
              </div>
            )}
          </div>
        )}

        {/* Occasional Players Section */}
        {guestPlayers.length > 0 && (
          <div className="card" style={{ padding: '0.5rem', marginBottom: '0.4rem' }}>
            <button
              onClick={() => setShowGuests(!showGuests)}
              style={{
                width: '100%',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                padding: 0,
                color: 'var(--text)'
              }}
            >
              <span style={{ fontSize: '0.8rem', fontWeight: '600', color: 'var(--text-muted)' }}>
                {t('newGame.occasionalPlayers', { count: guestPlayers.length })}
              </span>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                {showGuests ? '▲' : '▼'}
              </span>
            </button>

            {showGuests && (
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(75px, 1fr))',
                gap: '0.3rem',
                marginTop: '0.35rem'
              }}>
                {guestPlayers.map(renderPlayerTile)}
              </div>
            )}
          </div>
        )}

        {/* Location Selector */}
        <div className="card" style={{ padding: '0.6rem', marginBottom: '0.6rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', marginRight: '0.2rem' }}>{t('newGame.location')}</span>
            {(getSettings().locations ?? DEFAULT_LOCATIONS).map(loc => (
              <button
                key={loc}
                onClick={() => { setGameLocation(gameLocation === loc ? '' : loc); setCustomLocation(''); }}
                style={{
                  padding: '0.3rem 0.55rem',
                  borderRadius: '6px',
                  fontSize: '0.72rem',
                  border: gameLocation === loc ? '2px solid var(--primary)' : '1px solid var(--border)',
                  background: gameLocation === loc ? 'rgba(16, 185, 129, 0.15)' : 'var(--surface)',
                  color: gameLocation === loc ? 'var(--primary)' : 'var(--text-muted)',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {loc}
              </button>
            ))}
            <button
              onClick={() => setGameLocation(gameLocation === 'other' ? '' : 'other')}
              style={{
                padding: '0.3rem 0.55rem',
                borderRadius: '6px',
                fontSize: '0.72rem',
                border: gameLocation === 'other' ? '2px solid var(--primary)' : '1px solid var(--border)',
                background: gameLocation === 'other' ? 'rgba(16, 185, 129, 0.15)' : 'var(--surface)',
                color: gameLocation === 'other' ? 'var(--primary)' : 'var(--text-muted)',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {t('newGame.other')}
            </button>
          </div>
          {gameLocation === 'other' && (
            <input
              type="text"
              value={customLocation}
              onChange={(e) => setCustomLocation(e.target.value)}
              placeholder={t('newGame.locationPlaceholder')}
              style={{
                marginTop: '0.4rem',
                width: '100%',
                padding: '0.4rem',
                borderRadius: '6px',
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--text)',
                fontSize: '0.8rem'
              }}
            />
          )}
        </div>

        <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.75rem', alignItems: 'stretch' }}>
          {canUseAI && (
            <button
              className="btn btn-secondary"
              onClick={() => handleShowForecast()}
              disabled={selectedIds.size < 2}
              style={{ padding: '0.5rem 0.4rem', fontSize: '0.7rem', minWidth: '0', flex: '0 0 auto' }}
            >
              {t('newGame.forecast')}
            </button>
          )}
          {isAdmin && (
            <>
              {periodMarkers && isAdmin && (() => {
                const autoValue = getAutoDetectedPeriodValue(periodMarkers);
                const activeValue = periodOverride || autoValue;
                const isOverridden = periodOverride !== null && periodOverride !== autoValue;
                return (
                  <div style={{ flex: '1 1 0', minWidth: '0' }}>
                    <button
                      ref={periodTriggerRef}
                      onClick={() => setShowPeriodDropdown(!showPeriodDropdown)}
                      style={{
                        width: '100%',
                        height: '100%',
                        padding: '0.5rem 0.35rem',
                        borderRadius: '8px',
                        fontSize: '0.7rem',
                        fontWeight: 600,
                        background: activeValue === 'regular'
                          ? 'rgba(100, 116, 139, 0.15)'
                          : 'rgba(139, 92, 246, 0.2)',
                        color: activeValue === 'regular' ? '#94a3b8' : '#a78bfa',
                        border: `1px solid ${activeValue === 'regular' ? 'rgba(100, 116, 139, 0.25)' : 'rgba(139, 92, 246, 0.35)'}`,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '0.2rem',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{periodLabel(activeValue)}</span>
                      {isOverridden && <span style={{ fontSize: '0.5rem', opacity: 0.6, flexShrink: 0 }}>{t('newGame.manual')}</span>}
                      <span style={{ fontSize: '0.55rem', opacity: 0.5, flexShrink: 0 }}>▼</span>
                    </button>
                    {/* Popover is portal'd to document.body and positioned
                      with `position: fixed` so it can't get trapped in
                      any ancestor stacking context (and so it sits
                      above the bottom-nav and any modal/banner). Opens
                      UPWARD by anchoring the popover's bottom to the
                      trigger's top — preserves the original "opens
                      above" behavior because this control lives near
                      the bottom of the new-game form, just above the
                      action buttons. */}
                    {showPeriodDropdown && periodTriggerRect && createPortal(
                      <>
                        <div
                          onClick={() => setShowPeriodDropdown(false)}
                          style={{ position: 'fixed', inset: 0, zIndex: 9999 }}
                        />
                        <div style={{
                          position: 'fixed',
                          left: periodTriggerRect.left,
                          bottom: window.innerHeight - periodTriggerRect.top + 4,
                          width: periodTriggerRect.width,
                          minWidth: 200,
                          maxHeight: '60vh',
                          background: 'var(--surface)',
                          border: '1px solid var(--border)',
                          borderRadius: '8px',
                          boxShadow: '0 -4px 16px rgba(0,0,0,0.3)',
                          zIndex: 10000,
                          overflow: 'hidden',
                        }}>
                          <div style={{ padding: '0.4rem 0.6rem', fontSize: '0.65rem', color: 'var(--text-muted)', borderBottom: '1px solid var(--border)', textAlign: isRTL ? 'right' : 'left' }}>
                            {t('newGame.autoDetected', { period: periodLabel(autoValue) })}
                          </div>
                          {PERIOD_OPTIONS.map(opt => (
                            <button
                              key={opt.value}
                              onClick={() => {
                                const newOverride = opt.value === autoValue ? null : opt.value;
                                setPeriodOverride(newOverride);
                                setPeriodMarkers(applyPeriodOverride(periodMarkers, newOverride));
                                setShowPeriodDropdown(false);
                              }}
                              style={{
                                width: '100%',
                                padding: '0.5rem 0.6rem',
                                background: activeValue === opt.value ? 'rgba(139, 92, 246, 0.15)' : 'transparent',
                                border: 'none',
                                borderBottom: '1px solid rgba(255,255,255,0.05)',
                                color: activeValue === opt.value ? '#a78bfa' : 'var(--text)',
                                fontSize: '0.78rem',
                                cursor: 'pointer',
                                textAlign: isRTL ? 'right' : 'left',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'flex-start',
                                gap: '0.4rem',
                              }}
                            >
                              <span style={{ flex: 1, textAlign: isRTL ? 'right' : 'left' }}>{periodLabel(opt.value)}</span>
                              {opt.value === autoValue && <span style={{ fontSize: '0.6rem', color: 'var(--text-muted)', flexShrink: 0 }}>{t('newGame.auto')}</span>}
                              {activeValue === opt.value && <span style={{ fontSize: '0.7rem', flexShrink: 0 }}>✓</span>}
                            </button>
                          ))}
                        </div>
                      </>,
                      document.body,
                    )}
                  </div>
                );
              })()}
            </>
          )}
          <button
            className="btn btn-primary"
            onClick={handleStartGame}
            disabled={selectedIds.size < 2}
            style={{ padding: '0.5rem 0.6rem', flex: isAdmin ? '1.2 1 0' : '1', fontSize: '0.8rem', minWidth: '0' }}
          >
            {t('newGame.startGame', { count: selectedIds.size })}
          </button>
        </div>
        {/* No-AI-key explainer for the forecast row. Surfaces the WHY
          before the user taps Forecast — otherwise we silently fall
          back to a static forecast and the user wonders where the
          AI summary, surprises, and pre-game teaser went. Owner-only
          (member view stays clean; the forecast still works for them
          via the static path). */}
        {isOwner && !getGeminiApiKey() && (
          <div style={{ padding: '0 0.75rem', marginTop: '0.4rem' }}>
            <AIKeyMissingNotice feature="forecast" />
          </div>
        )}
      </>)}

      {/* Published Forecast - visible to all roles when published, admin can see hidden */}
      {publishedForecast && !publishedForecast.linkedGameId && (
        <div className="card" style={{ padding: '1rem', marginTop: '0.5rem', opacity: publishedForecast.published ? 1 : 0.7 }}>
          {/* Mismatch warning banner */}
          {forecastMismatch && (
            <div style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.6rem',
              padding: '0.6rem 0.8rem',
              marginBottom: '0.75rem',
              borderRadius: '8px',
              background: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.4)',
              color: '#fca5a5',
              fontSize: '0.8rem',
              textAlign: isRTL ? 'right' : 'left',
            }}>
              <span style={{ fontSize: '1.2rem', lineHeight: 1 }}>⚠️</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, color: '#f87171', marginBottom: '0.2rem' }}>
                  {t('newGame.forecastMismatchWarning')}
                </div>
                <div style={{ fontSize: '0.75rem', opacity: 0.9, lineHeight: 1.4 }}>
                  {forecastMismatch.removed.length > 0 && <div><strong>{t('newGame.removed')}</strong> {forecastMismatch.removed.join(', ')}</div>}
                  {forecastMismatch.added.length > 0 && <div><strong>{t('newGame.joined')}</strong> {forecastMismatch.added.join(', ')}</div>}
                </div>
                <div style={{ fontSize: '0.7rem', opacity: 0.75, marginTop: '0.2rem' }}>
                  {t('newGame.forecastMismatchDesc')}
                </div>
              </div>
            </div>
          )}

          {/* Hidden state banner for admin */}
          {!publishedForecast.published && isAdmin && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0.5rem 0.75rem',
              marginBottom: '0.75rem',
              borderRadius: '8px',
              background: 'rgba(234, 179, 8, 0.08)',
              border: '1px solid rgba(234, 179, 8, 0.25)',
            }}>
              <span style={{ fontSize: '0.75rem', color: '#eab308' }}>
                {t('newGame.forecastHidden')}
              </span>
              <button
                onClick={handlePublishForecast}
                style={{
                  padding: '0.3rem 0.6rem',
                  borderRadius: '6px',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  background: 'rgba(16, 185, 129, 0.1)',
                  color: '#10b981',
                  fontSize: '0.7rem',
                  fontWeight: '600',
                  cursor: 'pointer',
                }}
              >
                {t('newGame.publishForecast')}
              </button>
            </div>
          )}

          <div
            onClick={() => setPublishedExpanded(!publishedExpanded)}
            style={{ textAlign: 'center', marginBottom: publishedExpanded ? '0.75rem' : 0, cursor: 'pointer' }}
          >
            <div style={{ fontSize: '1.5rem', marginBottom: '0.2rem' }}>🔮</div>
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: '700', color: 'var(--text)' }}>
              {publishedForecast.aiModel ? t('newGame.forecastTitle') : t('newGame.plainForecast')}
            </h3>
            {publishedForecast.aiModel && (
              <div style={{ fontSize: '0.65rem', color: '#A855F7', marginTop: '0.15rem' }}>
                Powered by Gemini ✨ · {publishedForecast.aiModel}
              </div>
            )}
            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
              {new Date(publishedForecast.createdAt).toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}
            </div>
            {publishedForecast.published && (
              <div
                onClick={e => e.stopPropagation()}
                style={{ marginTop: '0.55rem', display: 'flex', justifyContent: 'center' }}
              >
                <button
                  type="button"
                  onClick={() => void shareForecast(publishedForecast)}
                  disabled={isSharing}
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 600,
                    padding: '0.35rem 0.75rem',
                    borderRadius: '8px',
                    border: '1px solid rgba(34, 197, 94, 0.35)',
                    background: 'rgba(34, 197, 94, 0.12)',
                    color: '#4ade80',
                    cursor: isSharing ? 'wait' : 'pointer',
                    opacity: isSharing ? 0.8 : 1,
                  }}
                >
                  {isSharing ? t('newGame.sharingForecast') : t('newGame.shareForecast')}
                </button>
              </div>
            )}
            {!publishedExpanded && (
              <div style={{ fontSize: '0.7rem', color: '#a78bfa', marginTop: '0.4rem' }}>
                {t('newGame.showForecast')}
              </div>
            )}
          </div>

          {publishedExpanded && publishedForecast.preGameTeaser && (
            <div style={{
              padding: '0.75rem',
              marginBottom: '0.75rem',
              borderRadius: '10px',
              background: 'linear-gradient(135deg, rgba(139, 92, 246, 0.1), rgba(59, 130, 246, 0.08))',
              border: '1px solid rgba(139, 92, 246, 0.25)',
              textAlign: isRTL ? 'right' : 'left',
            }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#a78bfa', marginBottom: '0.3rem' }}>{t('newGame.teaserTitle')}</div>
              <div style={{ fontSize: '0.85rem', color: '#e2e8f0', lineHeight: 1.6 }}>
                {publishedForecast.preGameTeaser}
              </div>
            </div>
          )}

          {publishedExpanded && publishedComboHistory && renderComboHistoryCard(publishedComboHistory)}

          {publishedExpanded && <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {[...publishedForecast.forecasts].sort((a, b) => b.expectedProfit - a.expectedProfit).map((f, idx) => {
              const getStyle = () => {
                if (f.isSurprise) return { bg: 'rgba(168, 85, 247, 0.15)', border: '#a855f7' };
                if (f.expectedProfit >= 0) return { bg: 'rgba(34, 197, 94, 0.12)', border: '#22c55e' };
                return { bg: 'rgba(239, 68, 68, 0.12)', border: '#ef4444' };
              };
              const s = getStyle();
              return (
                <div key={f.playerName} style={{
                  padding: '0.65rem 0.75rem',
                  borderRadius: '10px',
                  background: s.bg,
                  ...(isRTL ? { borderRight: `4px solid ${s.border}` } : { borderLeft: `4px solid ${s.border}` }),
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: f.highlight || f.sentence ? '0.3rem' : 0 }}>
                    <span style={{ fontWeight: '700', fontSize: '0.95rem', color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      {idx === 0 && f.expectedProfit > 0 && <span>👑</span>}
                      {f.playerName}
                      {f.isSurprise && <span>⚡</span>}
                    </span>
                    <span style={{ fontWeight: '700', fontSize: '0.95rem', color: 'var(--text)', fontFamily: 'system-ui' }}>
                      {f.expectedProfit >= 0 ? '\u200E+' : '\u200E-'}{cleanNumber(Math.abs(f.expectedProfit))}
                    </span>
                  </div>
                  {f.highlight && (
                    <div style={{ fontSize: '0.75rem', color: 'var(--text)', opacity: 0.8, marginBottom: '0.3rem', lineHeight: 1.4 }}>
                      {f.highlight}
                    </div>
                  )}
                  {f.sentence && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', lineHeight: 1.45, fontStyle: 'italic' }}>
                      {f.sentence}
                    </div>
                  )}
                </div>
              );
            })}
          </div>}

          {publishedExpanded && isAdmin && (
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', justifyContent: 'center', flexWrap: 'wrap' }}>
              <button
                onClick={handleSharePublished}
                style={{
                  padding: '0.4rem 0.8rem',
                  borderRadius: '6px',
                  border: '1px solid rgba(34, 197, 94, 0.3)',
                  background: 'rgba(34, 197, 94, 0.1)',
                  color: '#22c55e',
                  fontSize: '0.75rem',
                  cursor: 'pointer',
                }}
              >
                {t('common.share')}
              </button>
              <button
                onClick={() => handleShowForecast(forecastMismatch && selectedIds.size > 0 ? selectedIds : new Set(publishedForecast!.playerIds), publishedForecast!.location)}
                style={{
                  padding: '0.4rem 0.8rem',
                  borderRadius: '6px',
                  border: forecastMismatch ? '1px solid #ef4444' : '1px solid rgba(139, 92, 246, 0.3)',
                  background: forecastMismatch ? 'rgba(239, 68, 68, 0.15)' : 'rgba(139, 92, 246, 0.1)',
                  color: forecastMismatch ? '#f87171' : '#a78bfa',
                  fontSize: '0.75rem',
                  fontWeight: forecastMismatch ? 700 : 500,
                  cursor: 'pointer',
                }}
              >
                {forecastMismatch ? `🔄 ${t('newGame.refresh')}` : t('newGame.refresh')}
              </button>
              {publishedForecast.published ? (
                <button
                  onClick={handleUnpublishForecast}
                  style={{
                    padding: '0.4rem 0.8rem',
                    borderRadius: '6px',
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                    color: 'var(--text-muted)',
                    fontSize: '0.75rem',
                    cursor: 'pointer',
                  }}
                >
                  {t('newGame.hideForecast')}
                </button>
              ) : (
                <button
                  onClick={handlePublishForecast}
                  style={{
                    padding: '0.4rem 0.8rem',
                    borderRadius: '6px',
                    border: '1px solid rgba(16, 185, 129, 0.3)',
                    background: 'rgba(16, 185, 129, 0.1)',
                    color: '#10b981',
                    fontSize: '0.75rem',
                    cursor: 'pointer',
                  }}
                >
                  {t('newGame.publishForecast')}
                </button>
              )}
              <button
                onClick={handleDeleteForecast}
                style={{
                  padding: '0.4rem 0.8rem',
                  borderRadius: '6px',
                  border: '1px solid rgba(239, 68, 68, 0.3)',
                  background: 'rgba(239, 68, 68, 0.1)',
                  color: '#ef4444',
                  fontSize: '0.75rem',
                  cursor: 'pointer',
                }}
              >
                {t('newGame.deleteForecast')}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Add Player Modal */}
      {showAddPlayer && (
        <div className="modal-overlay" onClick={() => setShowAddPlayer(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">{t('newGame.addPlayerTitle')}</h3>
              <button className="modal-close" onClick={() => setShowAddPlayer(false)}>×</button>
            </div>
            <div className="input-group">
              <label className="label">{t('newGame.playerName')}</label>
              <input
                type="text"
                className="input"
                placeholder={t('newGame.enterName')}
                value={newPlayerName}
                onChange={e => setNewPlayerName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleAddPlayer()}
                autoFocus
              />
            </div>

            {/* Player Type Toggle */}
            <div className="input-group">
              <label className="label">{t('newGame.playerType')}</label>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setNewPlayerType('permanent')}
                  style={{
                    flex: 1,
                    minWidth: '80px',
                    padding: '0.5rem',
                    borderRadius: '8px',
                    border: newPlayerType === 'permanent' ? '2px solid var(--primary)' : '2px solid var(--border)',
                    background: newPlayerType === 'permanent' ? 'rgba(16, 185, 129, 0.15)' : 'var(--surface)',
                    color: newPlayerType === 'permanent' ? 'var(--primary)' : 'var(--text-muted)',
                    cursor: 'pointer',
                    fontWeight: '600',
                    fontSize: '0.75rem'
                  }}
                >
                  {t('newGame.permanent')}
                </button>
                <button
                  type="button"
                  onClick={() => setNewPlayerType('permanent_guest')}
                  style={{
                    flex: 1,
                    minWidth: '80px',
                    padding: '0.5rem',
                    borderRadius: '8px',
                    border: newPlayerType === 'permanent_guest' ? '2px solid var(--text-muted)' : '2px solid var(--border)',
                    background: newPlayerType === 'permanent_guest' ? 'rgba(100, 100, 100, 0.15)' : 'var(--surface)',
                    color: newPlayerType === 'permanent_guest' ? 'var(--text)' : 'var(--text-muted)',
                    cursor: 'pointer',
                    fontWeight: '600',
                    fontSize: '0.75rem'
                  }}
                >
                  {t('settings.players.guest')}
                </button>
                <button
                  type="button"
                  onClick={() => setNewPlayerType('guest')}
                  style={{
                    flex: 1,
                    minWidth: '80px',
                    padding: '0.5rem',
                    borderRadius: '8px',
                    border: newPlayerType === 'guest' ? '2px solid var(--primary)' : '2px solid var(--border)',
                    background: newPlayerType === 'guest' ? 'rgba(16, 185, 129, 0.15)' : 'var(--surface)',
                    color: newPlayerType === 'guest' ? 'var(--primary)' : 'var(--text-muted)',
                    cursor: 'pointer',
                    fontWeight: '600',
                    fontSize: '0.75rem'
                  }}
                >
                  {t('settings.players.occasional')}
                </button>
              </div>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
                {newPlayerType === 'permanent' && t('settings.players.permanentDesc')}
                {newPlayerType === 'permanent_guest' && t('settings.players.guestDesc')}
                {newPlayerType === 'guest' && t('settings.players.occasionalDesc')}
              </p>
            </div>

            <div className="actions">
              <button className="btn btn-secondary" onClick={() => setShowAddPlayer(false)}>
                {t('common.cancel')}
              </button>
              <button className="btn btn-primary" onClick={handleAddPlayer}>
                {t('newGame.addPlayer')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Forecast Modal - AI or Static */}
      {showForecast && (
        <div className="modal-overlay" onClick={() => { setShowForecast(false); setCachedForecasts(null); setAiForecasts(null); setAiError(null); }}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxHeight: '85vh', overflow: 'auto', maxWidth: '420px' }}>
            {/* Loading state for AI */}
            {isLoadingAI && (
              <div style={{ padding: '3rem 2rem', textAlign: 'center' }}>
                <div style={{ fontSize: '3rem', marginBottom: '1rem', animation: 'pulse 1.5s ease-in-out infinite' }}>🤖</div>
                <h3 style={{ margin: '0 0 0.5rem', color: 'var(--text)' }}>{t('newGame.aiAnalyzing')}</h3>
                <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>{t('newGame.creatingForecast')}</p>
                <AIProgressBar operationKey="forecast" />
              </div>
            )}

            {/* AI Error message with countdown */}
            {aiError && (
              <div style={{
                padding: '0.75rem',
                margin: '0.75rem',
                borderRadius: '8px',
                background: retryCountdown ? 'rgba(59, 130, 246, 0.1)' : 'rgba(234, 179, 8, 0.1)',
                borderLeft: `4px solid ${retryCountdown ? '#3B82F6' : '#EAB308'}`,
                fontSize: '0.85rem',
                color: retryCountdown ? '#3B82F6' : '#EAB308'
              }}>
                {retryCountdown ? (
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: '1.5rem', fontWeight: 'bold', marginBottom: '0.25rem' }}>
                      ⏳ {retryCountdown}s
                    </div>
                    <div>{t('newGame.rateLimit')}</div>
                    <div style={{ marginTop: '0.5rem' }}>
                      <button
                        onClick={() => {
                          // Clear AI state and generate local forecast
                          setAiForecasts(null);
                          setAiError(null);
                          setRetryCountdown(null);
                          if (retryTimerRef.current) clearInterval(retryTimerRef.current);
                          // Generate local forecasts
                          const localForecasts = generateForecasts();
                          setCachedForecasts(localForecasts);
                          console.log('📊 Generated local forecast for', localForecasts.length, 'players');
                        }}
                        style={{
                          padding: '0.4rem 0.8rem',
                          fontSize: '0.8rem',
                          background: 'transparent',
                          border: '1px solid #3B82F6',
                          borderRadius: '6px',
                          color: '#3B82F6',
                          cursor: 'pointer'
                        }}
                      >
                        {t('newGame.localForecast')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>⚠️ {aiError}</>
                )}
              </div>
            )}

            {/* AI Forecasts */}
            {aiForecasts && !isLoadingAI && (
              <div ref={forecastRef} style={{ padding: '1.25rem', background: '#1a1a2e', borderRadius: '12px' }}>
                {/* Header with AI badge */}
                <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
                  <div style={{ fontSize: '2rem', marginBottom: '0.25rem' }}>🤖</div>
                  <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: '700', color: 'var(--text)' }}>
                    {t('newGame.forecastTitle')}
                  </h3>
                  <div style={{ fontSize: '0.75rem', color: '#A855F7', marginTop: '0.25rem' }}>
                    Powered by Gemini ✨
                  </div>
                  {aiModelName && (
                    <div style={{ fontSize: '0.6rem', color: 'var(--text-muted)', marginTop: '0.15rem', opacity: 0.7 }}>
                      model: {aiModelName}
                    </div>
                  )}
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                    {new Date().toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })}
                  </div>
                </div>

                {/* Pre-Game Teaser card */}
                {aiForecasts[0]?.preGameTeaser && (
                  <div style={{
                    padding: '1rem 1.1rem',
                    marginBottom: '1.25rem',
                    borderRadius: '14px',
                    background: 'linear-gradient(135deg, rgba(139, 92, 246, 0.12), rgba(59, 130, 246, 0.10))',
                    border: '1px solid rgba(139, 92, 246, 0.35)',
                    textAlign: isRTL ? 'right' : 'left',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.5rem', flexDirection: isRTL ? 'row-reverse' : 'row', justifyContent: 'center' }}>
                      <span style={{ fontSize: '1.1rem' }}>🎙️</span>
                      <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#a78bfa', letterSpacing: '0.5px' }}>{t('newGame.teaserTitle')}</span>
                    </div>
                    <div style={{ fontSize: '0.92rem', color: '#e2e8f0', lineHeight: 1.7, fontWeight: 400 }}>
                      {aiForecasts[0].preGameTeaser}
                    </div>
                  </div>
                )}

                {/* Combo History indicator */}
                {comboHistory && renderComboHistoryCard(comboHistory)}

                {/* AI Player forecasts - sorted by expected profit (highest first) */}
                <div style={{ marginBottom: '1rem' }}>
                  {[...aiForecasts].sort((a, b) => b.expectedProfit - a.expectedProfit).map((forecast, index) => {
                    const { name, expectedProfit, sentence, highlight, isSurprise } = forecast;

                    const getStyle = () => {
                      if (isSurprise) return { bg: 'rgba(168, 85, 247, 0.15)', border: '#a855f7' };
                      if (expectedProfit >= 0) return { bg: 'rgba(34, 197, 94, 0.12)', border: '#22c55e' };
                      return { bg: 'rgba(239, 68, 68, 0.12)', border: '#ef4444' };
                    };

                    const style = getStyle();

                    return (
                      <div
                        key={name}
                        style={{
                          padding: '0.75rem 0.85rem',
                          marginBottom: '0.5rem',
                          borderRadius: '10px',
                          background: style.bg,
                          ...(isRTL ? { borderRight: `4px solid ${style.border}` } : { borderLeft: `4px solid ${style.border}` }),
                        }}
                      >
                        {/* Name and amount */}
                        <div style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: '0.4rem'
                        }}>
                          <span style={{
                            fontWeight: '700',
                            fontSize: '1rem',
                            color: 'white',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.3rem'
                          }}>
                            {index === 0 && expectedProfit > 0 && <span>👑</span>}
                            {name}
                            {isSurprise && <span>⚡</span>}
                          </span>
                          <span style={{
                            fontWeight: '700',
                            fontSize: '1.05rem',
                            color: 'white',
                            fontFamily: 'system-ui'
                          }}>
                            {expectedProfit >= 0 ? '\u200E+' : '\u200E-'}{cleanNumber(Math.abs(expectedProfit))}
                          </span>
                        </div>

                        {/* AI Highlight */}
                        {highlight && (
                          <div style={{
                            fontSize: '0.78rem',
                            color: 'var(--text)',
                            opacity: 0.8,
                            marginBottom: '0.4rem',
                            fontFamily: 'system-ui',
                            lineHeight: '1.4'
                          }}>
                            {highlight}
                          </div>
                        )}

                        {/* AI Creative sentence */}
                        <div style={{
                          fontSize: '0.85rem',
                          color: 'var(--text-muted)',
                          lineHeight: '1.45',
                          fontStyle: 'italic'
                        }}>
                          {sentence}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Footer */}
                <div style={{
                  textAlign: 'center',
                  marginTop: '0.75rem',
                  fontSize: '0.65rem',
                  color: 'var(--text-muted)',
                  opacity: 0.5
                }}>
                  Poker Manager 🎲 + AI
                </div>
              </div>
            )}

            {/* Static Forecasts (fallback) */}
            {cachedForecasts && !aiForecasts && !isLoadingAI && (
              <div ref={forecastRef} style={{ padding: '1.25rem', background: '#1a1a2e', borderRadius: '12px' }}>
                {/* Header */}
                <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
                  <div style={{ fontSize: '2rem', marginBottom: '0.25rem' }}>🔮</div>
                  <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: '700', color: 'var(--text)' }}>
                    {t('newGame.staticForecastHeading')}
                  </h3>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                    {new Date().toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })}
                  </div>
                </div>
                {/* Explain WHY this is the static fallback (not the AI
                    one) right inside the modal — the user is staring
                    at "🔮 static forecast" and otherwise has no clue
                    where the AI version went. The notice card under
                    the forecast button is hidden behind the modal
                    overlay, so we surface it again here for owners
                    with no Gemini key. */}
                {isOwner && !aiProxyDown && !getGeminiApiKey() && (
                  <div style={{ marginBottom: '1rem' }}>
                    <AIKeyMissingNotice feature="forecast" />
                  </div>
                )}

                {/* Same modal-context need, different reason: the AI
                    proxy isn't reachable from this environment (e.g.
                    localhost dev). Shown after a failed call so it
                    explains why the static forecast is the only thing
                    in the modal. */}
                {aiProxyDown && (
                  <div style={{ marginBottom: '1rem' }}>
                    <AIKeyMissingNotice feature="forecast" reason="proxyUnavailable" />
                  </div>
                )}

                {/* Player forecasts - sorted by expected profit (highest first) */}
                <div style={{ marginBottom: '1rem' }}>
                  {[...cachedForecasts].sort((a, b) => b.expected - a.expected).map((forecast, index) => {
                    const { player, expected, sentence, highlights, gamesPlayed, isSurprise } = forecast;

                    const getStyle = () => {
                      if (isSurprise) return { bg: 'rgba(168, 85, 247, 0.15)', border: '#a855f7' };
                      if (expected >= 0) return { bg: 'rgba(34, 197, 94, 0.12)', border: '#22c55e' };
                      return { bg: 'rgba(239, 68, 68, 0.12)', border: '#ef4444' };
                    };

                    const style = getStyle();

                    return (
                      <div
                        key={player.id}
                        style={{
                          padding: '0.75rem 0.85rem',
                          marginBottom: '0.5rem',
                          borderRadius: '10px',
                          background: style.bg,
                          ...(isRTL ? { borderRight: `4px solid ${style.border}` } : { borderLeft: `4px solid ${style.border}` }),
                        }}
                      >
                        {/* Name and amount */}
                        <div style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: '0.4rem'
                        }}>
                          <span style={{
                            fontWeight: '700',
                            fontSize: '1rem',
                            color: 'white',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.3rem'
                          }}>
                            {index === 0 && expected > 0 && <span>👑</span>}
                            {player.name}
                          </span>
                          <span style={{
                            fontWeight: '700',
                            fontSize: '1.05rem',
                            color: 'white',
                            fontFamily: 'system-ui'
                          }}>
                            {expected >= 0 ? '\u200E+' : '\u200E-'}{cleanNumber(Math.abs(expected))}
                          </span>
                        </div>

                        {/* Dynamic personalized highlight */}
                        {gamesPlayed > 0 && highlights && (
                          <div style={{
                            fontSize: '0.78rem',
                            color: 'var(--text)',
                            opacity: 0.8,
                            marginBottom: '0.4rem',
                            fontFamily: 'system-ui',
                            lineHeight: '1.4'
                          }}>
                            {highlights}
                          </div>
                        )}

                        {/* Creative forecast sentence */}
                        <div style={{
                          fontSize: '0.85rem',
                          color: 'var(--text-muted)',
                          lineHeight: '1.45',
                          fontStyle: 'italic'
                        }}>
                          {sentence}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Legend */}
                <div style={{
                  display: 'flex',
                  justifyContent: 'center',
                  gap: '1.25rem',
                  fontSize: '0.7rem',
                  color: 'var(--text-muted)',
                  paddingTop: '0.75rem',
                  borderTop: '1px solid rgba(255,255,255,0.1)'
                }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                    <span style={{ width: '10px', height: '10px', borderRadius: '3px', background: '#22c55e' }}></span>
                    {t('newGame.expectedProfit')}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                    <span style={{ width: '10px', height: '10px', borderRadius: '3px', background: '#ef4444' }}></span>
                    {t('newGame.expectedLoss')}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                    <span style={{ width: '10px', height: '10px', borderRadius: '3px', background: '#a855f7' }}></span>
                    {t('newGame.surprise')}
                  </span>
                </div>

                {/* Footer */}
                <div style={{
                  textAlign: 'center',
                  marginTop: '0.75rem',
                  fontSize: '0.65rem',
                  color: 'var(--text-muted)',
                  opacity: 0.5
                }}>
                  Poker Manager 🎲
                </div>
              </div>
            )}

            {/* Action buttons - outside screenshot */}
            {(aiForecasts || cachedForecasts) && !isLoadingAI && (
              <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <div className="actions">
                  <button
                    className="btn btn-secondary"
                    onClick={() => { setShowForecast(false); setCachedForecasts(null); setAiForecasts(null); setAiError(null); }}
                  >
                    {t('common.close')}
                  </button>
                  <button
                    className="btn btn-primary"
                    onClick={() => void shareForecast()}
                    disabled={isSharing}
                  >
                    {isSharing ? t('common.capturing') : t('common.share')}
                  </button>
                  {isAdmin && (() => {
                    const alreadyPublished = !!publishedForecast?.published;
                    return (
                      <button
                        className="btn btn-secondary"
                        onClick={() => handlePublishForecast()}
                        disabled={alreadyPublished}
                        style={{
                          color: alreadyPublished ? '#6ee7b7' : '#10b981',
                          borderColor: alreadyPublished ? 'rgba(16, 185, 129, 0.2)' : 'rgba(16, 185, 129, 0.4)',
                          opacity: alreadyPublished ? 0.7 : 1,
                          cursor: alreadyPublished ? 'default' : 'pointer',
                        }}
                      >
                        {alreadyPublished ? t('newGame.forecastPublished') : t('newGame.publishForAll')}
                      </button>
                    );
                  })()}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Forecast Mismatch Dialog */}
      {showMismatchDialog && mismatchInfo && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.85)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '1rem'
        }}>
          <div style={{
            background: 'var(--card-bg)',
            borderRadius: '16px',
            padding: '1.5rem',
            maxWidth: '380px',
            width: '100%',
            textAlign: 'center',
          }}>
            <div style={{ fontSize: '2.5rem', marginBottom: '0.75rem' }}>⚠️</div>
            <h3 style={{ marginBottom: '0.5rem', color: 'var(--text)' }}>{t('newGame.playersChanged')}</h3>
            <p style={{ marginBottom: '0.75rem', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              {t('newGame.mismatchDesc', { date: mismatchInfo.pendingDate })}
            </p>

            {/* Changes summary */}
            <div style={{
              background: 'var(--surface)',
              borderRadius: '10px',
              padding: '0.75rem',
              marginBottom: '1rem',
              fontSize: '0.85rem',
              textAlign: isRTL ? 'right' : 'left'
            }}>
              {mismatchInfo.removedPlayers.length > 0 && (
                <div style={{ marginBottom: '0.5rem', color: '#ef4444' }}>
                  <strong>{t('newGame.removed')}</strong> {mismatchInfo.removedPlayers.join(', ')}
                </div>
              )}
              {mismatchInfo.addedPlayers.length > 0 && (
                <div style={{ color: '#22c55e' }}>
                  <strong>{t('newGame.joined')}</strong> {mismatchInfo.addedPlayers.join(', ')}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              <button
                className="btn btn-primary"
                onClick={handleUpdateForecast}
                style={{ width: '100%' }}
              >
                {t('newGame.newForecast')}
              </button>
              <button
                className="btn btn-secondary"
                onClick={handleKeepOldForecast}
                style={{ width: '100%' }}
              >
                {t('newGame.keepForecast')}
                <div style={{ fontSize: '0.7rem', opacity: 0.7, marginTop: '0.2rem' }}>
                  {t('newGame.onlyMatched')}
                </div>
              </button>
              <button
                onClick={handleStartWithoutForecast}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-muted)',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                  padding: '0.5rem'
                }}
              >
                {t('newGame.noForecast')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Abandon Game Confirmation Modal */}
      {showAbandonConfirm && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.8)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '1rem'
        }}>
          <div style={{
            background: 'var(--card-bg)',
            borderRadius: '16px',
            padding: '1.5rem',
            maxWidth: '320px',
            width: '100%',
            textAlign: 'center'
          }}>
            <div style={{ fontSize: '3rem', marginBottom: '0.75rem' }}>🗑️</div>
            <h3 style={{ marginBottom: '0.5rem', color: 'var(--text)' }}>{t('newGame.abandonConfirm')}</h3>
            <p style={{ marginBottom: '1.25rem', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
              {t('newGame.abandonWarning')}
            </p>
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center' }}>
              <button
                className="btn btn-secondary"
                onClick={() => setShowAbandonConfirm(false)}
                style={{ flex: 1 }}
              >
                {t('newGame.abandonBack')}
              </button>
              <button
                className="btn btn-danger"
                onClick={handleAbandonGame}
                style={{ flex: 1 }}
              >
                {t('newGame.abandonDelete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sequential-share tip — shown once per session before the first
          multi-image WhatsApp share. Replaces the old window.alert() so
          the chrome matches the rest of the app. The share loop awaits
          the resolver, so the user keeps full control over pacing. */}
      {sequentialTip && (
        <div className="modal-overlay" onClick={() => {
          const resolve = sequentialTipResolverRef.current;
          sequentialTipResolverRef.current = null;
          setSequentialTip(null);
          resolve?.();
        }}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 380, direction: 'rtl' }}>
            <div className="modal-header">
              <h3 className="modal-title">📤 {t('newGame.sequentialShareTipTitle')}</h3>
            </div>
            <p style={{ fontSize: '0.9rem', marginBottom: '1rem', lineHeight: 1.6, color: 'var(--text)' }}>
              {t('newGame.sequentialShareTipBody', { count: sequentialTip.count })}
            </p>
            <div className="actions">
              <button
                className="btn"
                onClick={() => {
                  const resolve = sequentialTipResolverRef.current;
                  sequentialTipResolverRef.current = null;
                  setSequentialTip(null);
                  resolve?.();
                }}
                style={{
                  background: '#10b981', color: '#fff', fontWeight: 600,
                }}
              >
                {t('common.confirm')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default NewGameScreen;