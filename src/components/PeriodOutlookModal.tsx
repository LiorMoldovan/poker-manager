import { useState, useEffect, useRef, useMemo } from 'react';
import html2canvas from 'html2canvas';
import {
  computePeriodOutlook,
  getAvailableOutlookPeriods,
  buildOutlookKey,
  PeriodOutlookData,
} from '../utils/periodOutlook';
import { getGraphInsights, saveGraphInsights } from '../database/storage';
import { generatePeriodOutlookAI, getGeminiApiKey } from '../utils/geminiAI';
import { canUserGenerateAI } from '../utils/aiEligibility';
import { shareFiles } from '../utils/sharing';
import { usePermissions } from '../App';
import { StyledSelect, type StyledSelectOption } from './StyledSelect';

interface PeriodOutlookModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialYear: number;
  initialMonth: number;
}

export const PeriodOutlookModal = ({
  isOpen,
  onClose,
  initialYear,
  initialMonth,
}: PeriodOutlookModalProps) => {
  const { role, isSuperAdmin, isOwner, playerName, multiGroup } = usePermissions();
  const isObserver = multiGroup?.isObservingNonMember ?? false;
  const effectivePlayerName = isObserver ? null : playerName;
  const isAdmin = role === 'admin' || isSuperAdmin || isOwner;
  const canGenerateAI = canUserGenerateAI(isOwner, isAdmin);

  const [year, setYear] = useState<number>(initialYear);
  const [month, setMonth] = useState<number>(initialMonth);
  const [selectedFinaleScope, setSelectedFinaleScope] = useState<'year' | 'half'>('year');

  const [aiText, setAiText] = useState<string>('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [isSharing, setIsSharing] = useState(false);

  const finaleCardRef = useRef<HTMLDivElement>(null); // Finale Spotlight (when June / Dec)
  const part1Ref = useRef<HTMLDivElement>(null); // Overtake Battles (or Finale+Battles when not finale)
  const part2Ref = useRef<HTMLDivElement>(null); // Milestones & Club Benchmarks
  const part3Ref = useRef<HTMLDivElement>(null); // AI Commentary
  const autoGenAttemptedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (isOpen) {
      setYear(initialYear);
      setMonth(initialMonth);
    }
  }, [isOpen, initialYear, initialMonth]);

  const availablePeriods = useMemo(() => {
    if (!isOpen) return [];
    return getAvailableOutlookPeriods();
  }, [isOpen]);

  const periodOptions = useMemo<StyledSelectOption<string>[]>(() => {
    return availablePeriods.map(p => ({
      value: p.key,
      label: p.label,
    }));
  }, [availablePeriods]);

  // Live month: recompute whenever the data cache changes (a game just finished, realtime sync, etc.)
  const [dataTick, setDataTick] = useState(0);
  useEffect(() => {
    if (!isOpen) return;
    const bump = () => setDataTick(t => t + 1);
    window.addEventListener('supabase-cache-updated', bump);
    return () => window.removeEventListener('supabase-cache-updated', bump);
  }, [isOpen]);

  const outlook: PeriodOutlookData | null = useMemo(() => {
    if (!isOpen) return null;
    return computePeriodOutlook(year, month, effectivePlayerName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, year, month, effectivePlayerName, dataTick]);

  useEffect(() => {
    if (outlook) {
      if (outlook.isYearFinale) setSelectedFinaleScope('year');
      else if (outlook.isHalfFinale) setSelectedFinaleScope('half');
    }
  }, [outlook]);

  // Load saved AI narrative from graph_insights when period changes, or auto-generate if missing
  useEffect(() => {
    if (!outlook) {
      setAiText('');
      setAiError(null);
      return;
    }
    let cancelled = false;
    const targetKey = outlook.periodKey;
    const saved = getGraphInsights(targetKey);

    if (saved?.text) {
      setAiText(saved.text);
      setAiError(null);
    } else {
      setAiText('');
      setAiError(null);
      if (canGenerateAI && getGeminiApiKey() && !autoGenAttemptedRef.current.has(targetKey)) {
        autoGenAttemptedRef.current.add(targetKey);
        (async () => {
          setAiLoading(true);
          try {
            const allPlayerNames = Array.from(
              new Set([
                ...outlook.allTimeStandings.map(s => s.playerName),
                ...outlook.yearStandings.map(s => s.playerName),
              ])
            );
            const res = await generatePeriodOutlookAI({
              title: outlook.title,
              shortLabel: outlook.shortLabel,
              monthName: outlook.monthName,
              year: outlook.year,
              isHalfFinale: outlook.isHalfFinale,
              isYearFinale: outlook.isYearFinale,
              expectedGameNightsCount: outlook.expectedGameNightsCount,
              halfLabel: outlook.halfLabel,
              yearLabel: outlook.yearLabel,
              aiContextSummary: outlook.aiContextSummary,
              allPlayerNames,
            });
            if (!cancelled) {
              setAiText(res.text);
            }
            saveGraphInsights(targetKey, res.text, res.model);
          } catch (err) {
            if (!cancelled) {
              console.error('Auto outlook AI error:', err);
              setAiError(err instanceof Error ? err.message : 'שגיאה ביצירת תחזית AI');
            }
          } finally {
            if (!cancelled) {
              setAiLoading(false);
            }
          }
        })();
      }
    }

    return () => {
      cancelled = true;
    };
  }, [outlook, canGenerateAI]);

  if (!isOpen || !outlook) return null;

  const currentKey = buildOutlookKey(year, month);

  const handlePeriodSelect = (selectedKey: string) => {
    const found = availablePeriods.find(p => p.key === selectedKey);
    if (!found) return;
    setYear(found.year);
    setMonth(found.month);
  };

  const handleGenerateAI = async () => {
    if (!outlook || aiLoading) return;
    if (!getGeminiApiKey()) {
      setAiError('מפתח Gemini API לא מוגדר בהגדרות הקבוצה');
      return;
    }
    setAiLoading(true);
    setAiError(null);
    const targetKey = outlook.periodKey;
    try {
      const allPlayerNames = Array.from(
        new Set([
          ...outlook.allTimeStandings.map(s => s.playerName),
          ...outlook.yearStandings.map(s => s.playerName),
        ])
      );
      const res = await generatePeriodOutlookAI({
        title: outlook.title,
        shortLabel: outlook.shortLabel,
        monthName: outlook.monthName,
        year: outlook.year,
        isHalfFinale: outlook.isHalfFinale,
        isYearFinale: outlook.isYearFinale,
        expectedGameNightsCount: outlook.expectedGameNightsCount,
        halfLabel: outlook.halfLabel,
        yearLabel: outlook.yearLabel,
        aiContextSummary: outlook.aiContextSummary,
        allPlayerNames,
      });
      if (outlook.periodKey === targetKey) {
        setAiText(res.text);
      }
      saveGraphInsights(targetKey, res.text, res.model);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'שגיאה ביצירת תחזית AI');
    } finally {
      setAiLoading(false);
    }
  };

  const hasFinaleCard = Boolean(outlook.isHalfFinale && outlook.finaleSpotlights.length > 0);

  const handleShareInfographic = async () => {
    if (isSharing) return;
    setIsSharing(true);
    // Allow React one render frame so any `!isSharing` controls disappear before capture
    await new Promise(r => setTimeout(r, 60));
    try {
      const files: File[] = [];

      const captureCard = async (ref: React.RefObject<HTMLDivElement | null>, filename: string) => {
        if (!ref.current) return;
        const c = await html2canvas(ref.current, {
          backgroundColor: '#0f172a',
          scale: 2,
          useCORS: true,
          logging: false,
        });
        const blob = await new Promise<Blob | null>(resolve => c.toBlob(resolve, 'image/png'));
        if (blob) {
          files.push(new File([blob], filename, { type: 'image/png' }));
        }
      };

      const fk = outlook.periodKey.replace(/[^\w-]/g, '_');
      if (hasFinaleCard && finaleCardRef.current) {
        await captureCard(finaleCardRef, `poker-outlook-${fk}-1-finale.png`);
      }

      await captureCard(part1Ref, `poker-outlook-${fk}-${hasFinaleCard ? '2' : '1'}-battles.png`);

      if (outlook.milestones.length > 0) {
        await captureCard(part2Ref, `poker-outlook-${fk}-${hasFinaleCard ? '3' : '2'}-milestones.png`);
      }

      if (aiText) {
        await captureCard(part3Ref, `poker-outlook-${fk}-${hasFinaleCard ? '4' : '3'}-commentary.png`);
      }

      if (files.length > 0) {
        await shareFiles(files, outlook.title);
      }
    } catch (err) {
      console.error('Share outlook failed:', err);
    } finally {
      setIsSharing(false);
    }
  };

  const activeFinaleSpotlight = outlook.finaleSpotlights.find(f => f.scope === selectedFinaleScope) || outlook.finaleSpotlights[0];

  const partsCount =
    (hasFinaleCard ? 1 : 0) +
    1 +
    (outlook.milestones.length > 0 ? 1 : 0) +
    (aiText ? 1 : 0);

  return (
    <div
      className="modal-overlay"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(2, 6, 23, 0.88)',
        backdropFilter: 'blur(8px)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0.5rem',
        direction: 'rtl',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '430px',
          maxHeight: '92vh',
          background: '#0f172a',
          borderRadius: '18px',
          border: '1px solid rgba(255, 255, 255, 0.1)',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.75)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: '#f8fafc',
        }}
      >
        {/* Top Header Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0.5rem 0.85rem',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            gap: '0.6rem',
            background: 'rgba(30, 41, 59, 0.5)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: '1.1rem', flexShrink: 0 }}>🔭</span>
            {availablePeriods.length > 1 ? (
              <StyledSelect<string>
                value={currentKey}
                onChange={handlePeriodSelect}
                options={periodOptions}
                size="sm"
                variant="default"
              />
            ) : (
              <span
                style={{
                  fontWeight: 700,
                  fontSize: '0.88rem',
                  color: '#f8fafc',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {outlook.title}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="סגור"
            style={{
              background: 'rgba(255, 255, 255, 0.08)',
              border: 'none',
              color: '#e2e8f0',
              width: '28px',
              height: '28px',
              borderRadius: '50%',
              fontSize: '1.15rem',
              lineHeight: 1,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>

        {/* Scrollable Content */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '0.85rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.85rem',
          }}
        >
          {/* Personal Radar Card (Only on screen for the logged-in user, not in group WhatsApp capture) */}
          {outlook.personal && outlook.personal.missions.length > 0 && (
            <div
              style={{
                background: 'linear-gradient(145deg, rgba(59, 130, 246, 0.16) 0%, rgba(15, 23, 42, 0.92) 100%)',
                border: '1px solid rgba(59, 130, 246, 0.38)',
                borderRadius: '16px',
                padding: '0.8rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.55rem',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.35rem',
                  borderBottom: '1px solid rgba(59, 130, 246, 0.2)',
                  paddingBottom: '0.4rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', minWidth: 0 }}>
                  <span style={{ fontSize: '1.15rem', flexShrink: 0 }}>🎯</span>
                  <div>
                    <div style={{ fontSize: '0.9rem', fontWeight: 900, color: '#ffffff' }}>
                      היעדים שלך ב{outlook.monthName}, {outlook.personal.playerName}
                    </div>
                    <div style={{ fontSize: '0.64rem', color: '#93c5fd' }}>
                      מוקד אישי לקראת החודש הקרוב
                    </div>
                  </div>
                </div>
                {outlook.personal.targetMonthAvgProfit !== null && outlook.personal.targetMonthGamesCount >= 2 && (
                  <span
                    style={{
                      fontSize: '0.62rem',
                      fontWeight: 700,
                      padding: '0.15rem 0.5rem',
                      borderRadius: '999px',
                      background: outlook.personal.targetMonthAvgProfit >= 0
                        ? 'rgba(16, 185, 129, 0.16)'
                        : 'rgba(248, 113, 113, 0.14)',
                      color: outlook.personal.targetMonthAvgProfit >= 0 ? '#6ee7b7' : '#fca5a5',
                      border: '1px solid rgba(255,255,255,0.1)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    ממוצע עבר ב{outlook.monthName}:{' '}
                    <span style={{ direction: 'ltr', unicodeBidi: 'isolate', display: 'inline-block' }}>
                      {outlook.personal.targetMonthAvgProfit >= 0 ? '+' : '-'}₪{Math.abs(outlook.personal.targetMonthAvgProfit).toLocaleString('he-IL')}
                    </span>
                  </span>
                )}
              </div>

              {/* Quick Standing Strip for Viewer */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 1fr)',
                  gap: '0.35rem',
                }}
              >
                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.65)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '8px',
                    padding: '0.3rem',
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: '0.58rem', color: '#94a3b8' }}>{outlook.halfLabel}</div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#f8fafc', marginTop: '0.05rem' }}>
                    {outlook.personal.halfRank ? `#${outlook.personal.halfRank}` : '—'}{' '}
                    <span style={{ fontSize: '0.7rem', color: outlook.personal.halfProfit >= 0 ? '#4ade80' : '#f87171', direction: 'ltr', unicodeBidi: 'isolate', display: 'inline-block' }}>
                      ({outlook.personal.halfProfit >= 0 ? '+' : '-'}₪{Math.abs(outlook.personal.halfProfit).toLocaleString('he-IL')})
                    </span>
                  </div>
                </div>

                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.65)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '8px',
                    padding: '0.3rem',
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: '0.58rem', color: '#94a3b8' }}>{outlook.yearLabel}</div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#f8fafc', marginTop: '0.05rem' }}>
                    {outlook.personal.yearRank ? `#${outlook.personal.yearRank}` : '—'}{' '}
                    <span style={{ fontSize: '0.7rem', color: outlook.personal.yearProfit >= 0 ? '#4ade80' : '#f87171', direction: 'ltr', unicodeBidi: 'isolate', display: 'inline-block' }}>
                      ({outlook.personal.yearProfit >= 0 ? '+' : '-'}₪{Math.abs(outlook.personal.yearProfit).toLocaleString('he-IL')})
                    </span>
                  </div>
                </div>

                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.65)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '8px',
                    padding: '0.3rem',
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: '0.58rem', color: '#94a3b8' }}>כל הזמנים</div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#f8fafc', marginTop: '0.05rem' }}>
                    {outlook.personal.allTimeRank ? `#${outlook.personal.allTimeRank}` : '—'}{' '}
                    <span style={{ fontSize: '0.7rem', color: outlook.personal.allTimeProfit >= 0 ? '#4ade80' : '#f87171', direction: 'ltr', unicodeBidi: 'isolate', display: 'inline-block' }}>
                      ({outlook.personal.allTimeProfit >= 0 ? '+' : '-'}₪{Math.abs(outlook.personal.allTimeProfit).toLocaleString('he-IL')})
                    </span>
                  </div>
                </div>
              </div>

              {/* Personal Missions */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.32rem' }}>
                {outlook.personal.missions.map(m => (
                  <div
                    key={m.id}
                    style={{
                      background: 'rgba(15, 23, 42, 0.65)',
                      border: '1px solid rgba(59, 130, 246, 0.22)',
                      borderRadius: '10px',
                      padding: '0.4rem 0.55rem',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '0.45rem',
                    }}
                  >
                    <span style={{ fontSize: '1.05rem', lineHeight: 1.1, flexShrink: 0 }}>{m.icon}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.35rem' }}>
                        <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#f8fafc', flex: 1, minWidth: 0 }}>{m.title}</span>
                        <span
                          style={{
                            fontSize: '0.64rem',
                            fontWeight: 700,
                            padding: '0.08rem 0.45rem',
                            borderRadius: '999px',
                            background: 'rgba(59, 130, 246, 0.2)',
                            color: '#93c5fd',
                            border: '1px solid rgba(59, 130, 246, 0.35)',
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                          }}
                        >
                          {m.badge}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.78rem', fontWeight: 500, color: '#e2e8f0', lineHeight: 1.5, marginTop: '0.18rem' }}>
                        {m.description}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Special Finale Card for June (H1) or December (Year + H2) — Captured as its own standalone image */}
          {hasFinaleCard && activeFinaleSpotlight && (
            <div
              ref={finaleCardRef}
              style={{
                background: 'linear-gradient(165deg, #0f172a 0%, #1e293b 100%)',
                border: '1px solid rgba(245, 158, 11, 0.42)',
                borderRadius: '16px',
                padding: '0.85rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.6rem',
              }}
            >
              {/* Header Finale Card */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: '0.45rem',
                  borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                  paddingBottom: '0.45rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: '1.2rem', flexShrink: 0 }}>👑</span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: '0.96rem', fontWeight: 900, color: '#ffffff', lineHeight: 1.25 }}>
                      {outlook.title}
                    </div>
                    <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#fbbf24', marginTop: '0.08rem' }}>
                      {outlook.finaleTitle}
                    </div>
                  </div>
                </div>

                <span
                  style={{
                    fontSize: '0.64rem',
                    fontWeight: 800,
                    padding: '0.14rem 0.5rem',
                    borderRadius: '999px',
                    background: 'rgba(245, 158, 11, 0.16)',
                    border: '1px solid rgba(245, 158, 11, 0.4)',
                    color: '#fbbf24',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  {outlook.isYearFinale ? 'נעילת עונה' : 'נעילת חציון'}
                </span>
              </div>

              <div style={{ fontSize: '0.78rem', fontWeight: 500, color: '#e2e8f0', lineHeight: 1.5 }}>
                {outlook.finaleSubtitle}
              </div>

              {/* Toggle between Year Championship and H2 Championship in December */}
              {outlook.finaleSpotlights.length > 1 && !isSharing && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, 1fr)',
                    gap: '0.35rem',
                    background: 'rgba(15, 23, 42, 0.6)',
                    padding: '0.2rem',
                    borderRadius: '8px',
                  }}
                >
                  {outlook.finaleSpotlights.map(sp => {
                    const active = sp.scope === activeFinaleSpotlight.scope;
                    return (
                      <button
                        key={sp.scope}
                        type="button"
                        onClick={() => setSelectedFinaleScope(sp.scope)}
                        style={{
                          padding: '0.28rem 0.4rem',
                          borderRadius: '6px',
                          border: active ? '1px solid rgba(245, 158, 11, 0.5)' : '1px solid transparent',
                          background: active ? 'rgba(245, 158, 11, 0.2)' : 'transparent',
                          color: active ? '#fde68a' : '#94a3b8',
                          fontSize: '0.68rem',
                          fontWeight: 800,
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                        }}
                      >
                        {sp.scope === 'year' ? `🏆 אליפות ${outlook.year}` : `🏅 תואר ${outlook.halfLabel}`}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Contenders Table for the Finale */}
              <div
                style={{
                  background: 'rgba(15, 23, 42, 0.72)',
                  borderRadius: '10px',
                  padding: '0.5rem 0.6rem',
                  border: '1px solid rgba(245, 158, 11, 0.22)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                  <span style={{ fontSize: '0.73rem', fontWeight: 800, color: '#fde68a' }}>
                    {activeFinaleSpotlight.title}
                  </span>
                  <span style={{ fontSize: '0.58rem', color: '#94a3b8' }}>
                    {activeFinaleSpotlight.gamesCount} מש׳ · סף פעילות: {activeFinaleSpotlight.activeThreshold}
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.24rem' }}>
                  {activeFinaleSpotlight.contenders.map((c, idx) => {
                    const medals = ['🥇', '🥈', '🥉'];
                    const isMe = !isSharing && effectivePlayerName === c.playerName;
                    return (
                      <div
                        key={c.playerId}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '0.26rem 0.48rem',
                          borderRadius: '6px',
                          background: isMe ? 'rgba(59, 130, 246, 0.16)' : 'rgba(255, 255, 255, 0.03)',
                          border: isMe ? '1px solid rgba(59, 130, 246, 0.35)' : '1px solid rgba(255, 255, 255, 0.05)',
                          fontSize: '0.78rem',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.38rem', minWidth: 0 }}>
                          <span style={{ minWidth: '1.35rem', fontWeight: 800, fontSize: '0.72rem', color: idx < 3 ? '#fbbf24' : '#94a3b8' }}>
                            {idx < 3 ? medals[idx] : `#${c.rank}`}
                          </span>
                          <span style={{ fontWeight: 700, color: isMe ? '#60a5fa' : '#f8fafc', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {c.playerName}
                          </span>
                          <span style={{ fontSize: '0.58rem', color: '#64748b', whiteSpace: 'nowrap', flexShrink: 0 }}>
                            ({c.gamesPlayed} מש׳ · {c.winRate}%)
                          </span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexShrink: 0 }}>
                          {c.gapToAbove !== null && (
                            <span style={{ fontSize: '0.58rem', color: '#94a3b8', whiteSpace: 'nowrap' }}>
                              (פער ₪{c.gapToAbove.toLocaleString('he-IL')})
                            </span>
                          )}
                          <span
                            style={{
                              fontWeight: 800,
                              color: c.profit >= 0 ? '#4ade80' : '#f87171',
                              direction: 'ltr',
                              unicodeBidi: 'isolate',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {c.profit >= 0 ? '+' : '-'}₪{Math.abs(c.profit).toLocaleString('he-IL')}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Card Part 2 (or Part 1 in regular months): Overtake Battles (Captured as standalone card for WhatsApp) */}
          <div
            ref={part1Ref}
            style={{
              background: 'linear-gradient(165deg, #0f172a 0%, #1e293b 100%)',
              border: '1px solid rgba(56, 189, 248, 0.28)',
              borderRadius: '16px',
              padding: '0.85rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem',
            }}
          >
            {/* Header Overtake Battles Card */}
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: '0.45rem',
                borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                paddingBottom: '0.45rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flex: 1, minWidth: 0 }}>
                <span style={{ fontSize: '1.15rem', flexShrink: 0 }}>⚔️</span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: '0.96rem', fontWeight: 900, color: '#ffffff', lineHeight: 1.25 }}>
                    {outlook.title}
                  </div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#38bdf8', marginTop: '0.08rem' }}>
                    קרבות דירוג ועקיפות ({outlook.cutoffLabel})
                  </div>
                </div>
              </div>

              <span
                style={{
                  fontSize: '0.64rem',
                  fontWeight: 800,
                  padding: '0.14rem 0.5rem',
                  borderRadius: '999px',
                  background: 'rgba(56, 189, 248, 0.14)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  color: '#38bdf8',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                מאבקי מיקום
              </span>
            </div>

            {/* Overtake Battles List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.38rem' }}>

              {outlook.battles.length === 0 ? (
                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.5)',
                    borderRadius: '10px',
                    padding: '0.6rem',
                    fontSize: '0.7rem',
                    color: '#94a3b8',
                    textAlign: 'center',
                  }}
                >
                  הטבלאות פתוחות למאבקים חדשים בחודש {outlook.monthName}!
                </div>
              ) : (
                outlook.battles.map(b => (
                  <div
                    key={b.id}
                    style={{
                      background: 'rgba(15, 23, 42, 0.7)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      borderRadius: '10px',
                      padding: '0.45rem 0.6rem',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '0.5rem',
                    }}
                  >
                    <span style={{ fontSize: '1.12rem', lineHeight: 1, marginTop: '0.05rem', flexShrink: 0 }}>
                      {b.icon}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.3rem' }}>
                        <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#f8fafc', flex: 1, minWidth: 0 }}>
                          {b.title}
                        </span>
                        <span
                          style={{
                            fontSize: '0.64rem',
                            fontWeight: 700,
                            padding: '0.08rem 0.45rem',
                            borderRadius: '999px',
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                            background:
                              b.badgeVariant === 'amber'
                                ? 'rgba(245, 158, 11, 0.18)'
                                : b.badgeVariant === 'green'
                                ? 'rgba(16, 185, 129, 0.18)'
                                : b.badgeVariant === 'purple'
                                ? 'rgba(168, 85, 247, 0.18)'
                                : 'rgba(56, 189, 248, 0.18)',
                            color:
                              b.badgeVariant === 'amber'
                                ? '#fde68a'
                                : b.badgeVariant === 'green'
                                ? '#6ee7b7'
                                : b.badgeVariant === 'purple'
                                ? '#d8b4fe'
                                : '#7dd3fc',
                            border: '1px solid rgba(255, 255, 255, 0.12)',
                          }}
                        >
                          {b.badge}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.78rem', fontWeight: 500, color: '#e2e8f0', lineHeight: 1.55, marginTop: '0.18rem' }}>
                        {b.description}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Card Part 2: Milestones, Streaks & Historical Monthly Benchmarks (Captured as Part 2 for WhatsApp) */}
          {outlook.milestones.length > 0 && (
            <div
              ref={part2Ref}
              style={{
                background: 'linear-gradient(165deg, #0f172a 0%, #1e293b 100%)',
                border: '1px solid rgba(16, 185, 129, 0.28)',
                borderRadius: '16px',
                padding: '0.85rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.65rem',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: '0.45rem',
                  borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                  paddingBottom: '0.45rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: '1.15rem', flexShrink: 0 }}>🚀</span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: '0.96rem', fontWeight: 900, color: '#ffffff', lineHeight: 1.25 }}>
                      {outlook.title}
                    </div>
                    <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#34d399', marginTop: '0.08rem' }}>
                      שיאים, רצפים ואבני דרך על הכוונת
                    </div>
                  </div>
                </div>

                <span
                  style={{
                    fontSize: '0.64rem',
                    fontWeight: 800,
                    padding: '0.14rem 0.5rem',
                    borderRadius: '999px',
                    background: 'rgba(16, 185, 129, 0.14)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    color: '#34d399',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  ראדאר הישגים
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {outlook.milestones.map(ms => (
                  <div
                    key={ms.id}
                    style={{
                      background: 'rgba(15, 23, 42, 0.7)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      borderRadius: '10px',
                      padding: '0.45rem 0.6rem',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '0.5rem',
                    }}
                  >
                    <span style={{ fontSize: '1.15rem', lineHeight: 1, marginTop: '0.05rem', flexShrink: 0 }}>
                      {ms.icon}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.3rem' }}>
                        <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#f8fafc', flex: 1, minWidth: 0 }}>
                          {ms.title}
                        </span>
                        <span
                          style={{
                            fontSize: '0.64rem',
                            fontWeight: 700,
                            padding: '0.08rem 0.45rem',
                            borderRadius: '999px',
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                            background:
                              ms.badgeVariant === 'gold'
                                ? 'rgba(234, 179, 8, 0.18)'
                                : ms.badgeVariant === 'green'
                                ? 'rgba(16, 185, 129, 0.18)'
                                : ms.badgeVariant === 'purple'
                                ? 'rgba(168, 85, 247, 0.18)'
                                : ms.badgeVariant === 'amber'
                                ? 'rgba(245, 158, 11, 0.18)'
                                : 'rgba(56, 189, 248, 0.18)',
                            color:
                              ms.badgeVariant === 'gold'
                                ? '#fef08a'
                                : ms.badgeVariant === 'green'
                                ? '#6ee7b7'
                                : ms.badgeVariant === 'purple'
                                ? '#d8b4fe'
                                : ms.badgeVariant === 'amber'
                                ? '#fde68a'
                                : '#7dd3fc',
                            border: '1px solid rgba(255, 255, 255, 0.12)',
                          }}
                        >
                          {ms.badge}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.78rem', fontWeight: 500, color: '#e2e8f0', lineHeight: 1.55, marginTop: '0.18rem' }}>
                        {ms.description}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Top 3 All-Time Months Mini-Strip */}
              {outlook.topHistoricalMonths.length >= 3 && (
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.06)',
                    borderRadius: '10px',
                    padding: '0.45rem 0.55rem',
                  }}
                >
                  <div style={{ fontSize: '0.64rem', fontWeight: 800, color: '#94a3b8', marginBottom: '0.3rem' }}>
                    🏛️ טופ 3 החודשים הרווחיים בתולדות המועדון (הרף לשבירה):
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.35rem' }}>
                    {outlook.topHistoricalMonths.slice(0, 3).map((hm, i) => {
                      const medals = ['🥇', '🥈', '🥉'];
                      return (
                        <div
                          key={`${hm.playerName}_${hm.monthLabel}`}
                          style={{
                            background: 'rgba(15, 23, 42, 0.65)',
                            border: '1px solid rgba(255, 255, 255, 0.06)',
                            borderRadius: '8px',
                            padding: '0.3rem 0.35rem',
                            textAlign: 'center',
                          }}
                        >
                          <div style={{ fontSize: '0.68rem', fontWeight: 800, color: '#f8fafc', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {medals[i]} {hm.playerName}
                          </div>
                          <div style={{ fontSize: '0.74rem', fontWeight: 900, color: '#4ade80', direction: 'ltr', marginTop: '0.05rem' }}>
                            +₪{hm.profit.toLocaleString('he-IL')}
                          </div>
                          <div style={{ fontSize: '0.56rem', color: '#64748b' }}>
                            {hm.monthLabel}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Card Part 3: AI Commentator Preview (Captured as Part 3 for WhatsApp) */}
          {(aiText || aiLoading) && (
            <div
              ref={part3Ref}
              style={{
                background: 'linear-gradient(165deg, #0f172a 0%, #1e293b 100%)',
                border: '1px solid rgba(168, 85, 247, 0.3)',
                borderRadius: '16px',
                padding: '0.85rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.65rem',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: '0.45rem',
                  borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                  paddingBottom: '0.45rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: '1.15rem', flexShrink: 0 }}>🎙️</span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: '0.96rem', fontWeight: 900, color: '#ffffff', lineHeight: 1.25 }}>
                      {outlook.title}
                    </div>
                    <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#c084fc', marginTop: '0.08rem' }}>
                      תחזית הפרשן — ניתוח המרוץ
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexShrink: 0 }}>
                  <span
                    style={{
                      fontSize: '0.64rem',
                      fontWeight: 800,
                      padding: '0.14rem 0.5rem',
                      borderRadius: '999px',
                      background: 'rgba(168, 85, 247, 0.15)',
                      border: '1px solid rgba(168, 85, 247, 0.4)',
                      color: '#d8b4fe',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    טור פתיחה
                  </span>
                  {aiText && canGenerateAI && !isSharing && (
                    <button
                      type="button"
                      onClick={handleGenerateAI}
                      disabled={aiLoading}
                      title="יצירה מחדש של תחזית AI"
                      style={{
                        background: 'transparent',
                        border: '1px solid rgba(255,255,255,0.18)',
                        color: '#cbd5e1',
                        borderRadius: '6px',
                        padding: '0.12rem 0.4rem',
                        fontSize: '0.62rem',
                        cursor: aiLoading ? 'wait' : 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      {aiLoading ? 'מעדכן...' : '🔄 צור מחדש'}
                    </button>
                  )}
                </div>
              </div>

              {aiLoading && !aiText ? (
                <div
                  style={{
                    background: 'rgba(168, 85, 247, 0.06)',
                    border: '1px dashed rgba(168, 85, 247, 0.3)',
                    borderRadius: '10px',
                    padding: '0.75rem 0.85rem',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.6rem',
                  }}
                >
                  <span style={{ fontSize: '1.1rem' }}>✨</span>
                  <div style={{ fontSize: '0.72rem', color: '#cbd5e1' }}>
                    הפרשן מנתח את פערי הדירוג ומכין תחזית לקראת {outlook.monthName}...
                  </div>
                </div>
              ) : (
                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.7)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '12px',
                    padding: '0.75rem 0.9rem',
                    fontSize: '0.82rem',
                    fontWeight: 500,
                    color: '#f8fafc',
                    lineHeight: 1.65,
                    whiteSpace: 'pre-line',
                  }}
                >
                  {aiText}
                </div>
              )}
            </div>
          )}

          {aiError && (
            <div style={{ textAlign: 'center', marginTop: '0.2rem' }}>
              <div style={{ fontSize: '0.7rem', color: '#fca5a5' }}>{aiError}</div>
              {canGenerateAI && (
                <button
                  type="button"
                  onClick={handleGenerateAI}
                  disabled={aiLoading}
                  style={{
                    background: 'transparent',
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    color: '#93c5fd',
                    borderRadius: '6px',
                    padding: '0.2rem 0.55rem',
                    fontSize: '0.66rem',
                    marginTop: '0.35rem',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  🔄 נסה שוב
                </button>
              )}
            </div>
          )}

          {/* WhatsApp Share CTA Button */}
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: '0.2rem', paddingBottom: '0.5rem' }}>
            <button
              type="button"
              onClick={handleShareInfographic}
              disabled={isSharing}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.22), rgba(16, 185, 129, 0.1))',
                border: '1px solid rgba(16, 185, 129, 0.45)',
                color: '#34d399',
                borderRadius: '999px',
                padding: '0.55rem 1.4rem',
                fontSize: '0.84rem',
                fontWeight: 700,
                cursor: isSharing ? 'wait' : 'pointer',
                boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
                transition: 'all 0.2s ease',
                fontFamily: 'inherit',
              }}
            >
              <span style={{ fontSize: '0.95rem' }}>📤</span>
              <span>
                {isSharing
                  ? `מכין ${partsCount} תמונות לשיתוף...`
                  : `שתף תחזית חודש בוואטסאפ (${partsCount} חלקים)`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PeriodOutlookModal;
