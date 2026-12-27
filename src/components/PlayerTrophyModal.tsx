import { PlayerTrophyCabinet, RecapPeriodType } from '../utils/periodRecap';

interface PlayerTrophyModalProps {
  cabinet: PlayerTrophyCabinet | null;
  onClose: () => void;
  onOpenPeriodRecap: (periodType: RecapPeriodType, year: number, month?: number) => void;
}

export const PlayerTrophyModal = ({
  cabinet,
  onClose,
  onOpenPeriodRecap,
}: PlayerTrophyModalProps) => {
  if (!cabinet) return null;

  const coreHonors = [
    {
      icon: '👑',
      label: 'אליפויות עונה',
      count: cabinet.yearlyChamps.length,
      color: '#fbbf24',
      bg: 'rgba(245, 158, 11, 0.12)',
      border: 'rgba(245, 158, 11, 0.35)',
    },
    {
      icon: '🏆',
      label: 'אליפויות חציון',
      count: cabinet.halfChamps.length,
      color: '#f59e0b',
      bg: 'rgba(245, 158, 11, 0.08)',
      border: 'rgba(245, 158, 11, 0.25)',
    },
    {
      icon: '🥇',
      label: 'אליפויות חודש',
      count: cabinet.monthlyChamps,
      color: '#eab308',
      bg: 'rgba(234, 179, 8, 0.1)',
      border: 'rgba(234, 179, 8, 0.28)',
    },
    {
      icon: '🏅',
      label: 'סה״כ פודיומים',
      count: cabinet.yearlyPodiums + cabinet.halfPodiums + cabinet.monthlyPodiums,
      color: '#38bdf8',
      bg: 'rgba(56, 189, 248, 0.1)',
      border: 'rgba(56, 189, 248, 0.25)',
    },
  ];

  return (
    <div
      className="modal-overlay"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(2, 6, 23, 0.88)',
        backdropFilter: 'blur(8px)',
        zIndex: 9998,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0.6rem',
        direction: 'rtl',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '430px',
          maxHeight: '90vh',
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
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0.75rem 0.95rem',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            background: 'rgba(30, 41, 59, 0.5)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '1.3rem' }}>🏆</span>
            <div>
              <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#ffffff' }}>
                ארון הגביעים — {cabinet.playerName}
              </h3>
              <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
                הישגים מרכזיים ותארי אליפות
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="סגור"
            style={{
              background: 'rgba(255, 255, 255, 0.08)',
              border: 'none',
              color: '#e2e8f0',
              width: '32px',
              height: '32px',
              borderRadius: '50%',
              fontSize: '1.15rem',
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
            gap: '0.75rem',
          }}
        >
          {/* Top 4 Core Honors Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: '0.4rem',
            }}
          >
            {coreHonors.map(item => (
              <div
                key={item.label}
                style={{
                  background: item.count > 0 ? item.bg : 'rgba(255, 255, 255, 0.02)',
                  border: `1px solid ${item.count > 0 ? item.border : 'rgba(255, 255, 255, 0.06)'}`,
                  borderRadius: '12px',
                  padding: '0.5rem 0.25rem',
                  textAlign: 'center',
                  opacity: item.count > 0 ? 1 : 0.45,
                }}
              >
                <div style={{ fontSize: '1.15rem', lineHeight: 1.1 }}>{item.icon}</div>
                <div
                  style={{
                    fontSize: '1.1rem',
                    fontWeight: 900,
                    color: item.count > 0 ? item.color : '#64748b',
                    marginTop: '0.1rem',
                  }}
                >
                  {item.count}
                </div>
                <div style={{ fontSize: '0.66rem', fontWeight: 700, color: '#e2e8f0', marginTop: '0.05rem' }}>
                  {item.label}
                </div>
              </div>
            ))}
          </div>

          {/* Section title */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingTop: '0.2rem',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
            }}
          >
            <span style={{ fontSize: '0.78rem', color: '#94a3b8', fontWeight: 800 }}>
              📜 זכיות מרכזיות לפי עונות
            </span>
            <span style={{ fontSize: '0.66rem', color: '#64748b' }}>
              לחץ לצפייה בסיכום התקופה
            </span>
          </div>

          {/* Season Cards */}
          {cabinet.yearsMatrix.map(ym => {
            const totalGamesInYear = ym.months.reduce((acc, m) => acc + m.playerGames, 0);

            // Collect major 1st place wins and championships
            interface MajorWin {
              id: string;
              icon: string;
              title: string;
              subtitle: string;
              periodType: RecapPeriodType;
              year: number;
              month?: number;
              color: string;
              bg: string;
              border: string;
            }

            const majorWins: MajorWin[] = [];

            // 1. Season & Half-Year Podiums (1st, 2nd, 3rd)
            const seasonPodiums: MajorWin[] = [];
            const fmtProfit = (val: number) =>
              `${val >= 0 ? '+' : '-'}₪${Math.abs(val).toLocaleString('he-IL')}`;

            if (ym.yearPodiumRank === 1) {
              seasonPodiums.push({
                id: `year-${ym.year}`,
                icon: '👑',
                title: `אלוף עונת ${ym.year}`,
                subtitle: `מקום ראשון שנתי · ${fmtProfit(ym.yearProfit)}`,
                periodType: 'year',
                year: ym.year,
                color: '#fbbf24',
                bg: 'linear-gradient(135deg, rgba(245, 158, 11, 0.18), rgba(245, 158, 11, 0.08))',
                border: 'rgba(245, 158, 11, 0.45)',
              });
            } else if (ym.yearPodiumRank === 2) {
              seasonPodiums.push({
                id: `year-podium-${ym.year}`,
                icon: '🥈',
                title: `סגן אלוף עונת ${ym.year}`,
                subtitle: `מקום שני שנתי · ${fmtProfit(ym.yearProfit)}`,
                periodType: 'year',
                year: ym.year,
                color: '#e2e8f0',
                bg: 'linear-gradient(135deg, rgba(148, 163, 184, 0.16), rgba(148, 163, 184, 0.07))',
                border: 'rgba(148, 163, 184, 0.4)',
              });
            } else if (ym.yearPodiumRank === 3) {
              seasonPodiums.push({
                id: `year-podium-${ym.year}`,
                icon: '🥉',
                title: `מקום 3 בעונת ${ym.year}`,
                subtitle: `פודיום שנתי · ${fmtProfit(ym.yearProfit)}`,
                periodType: 'year',
                year: ym.year,
                color: '#fdba74',
                bg: 'linear-gradient(135deg, rgba(217, 119, 6, 0.16), rgba(217, 119, 6, 0.07))',
                border: 'rgba(217, 119, 6, 0.4)',
              });
            }

            if (ym.h1PodiumRank === 1) {
              seasonPodiums.push({
                id: `h1-${ym.year}`,
                icon: '🏆',
                title: 'אלוף חציון א׳',
                subtitle: `מקום ראשון בחציון א׳${ym.h1Profit !== undefined ? ` · ${fmtProfit(ym.h1Profit)}` : ''}`,
                periodType: 'h1',
                year: ym.year,
                color: '#fbbf24',
                bg: 'rgba(245, 158, 11, 0.12)',
                border: 'rgba(245, 158, 11, 0.35)',
              });
            } else if (ym.h1PodiumRank === 2) {
              seasonPodiums.push({
                id: `h1-podium-${ym.year}`,
                icon: '🥈',
                title: 'סגן אלוף חציון א׳',
                subtitle: `מקום שני בחציון א׳${ym.h1Profit !== undefined ? ` · ${fmtProfit(ym.h1Profit)}` : ''}`,
                periodType: 'h1',
                year: ym.year,
                color: '#e2e8f0',
                bg: 'rgba(148, 163, 184, 0.12)',
                border: 'rgba(148, 163, 184, 0.35)',
              });
            } else if (ym.h1PodiumRank === 3) {
              seasonPodiums.push({
                id: `h1-podium-${ym.year}`,
                icon: '🥉',
                title: 'מקום 3 בחציון א׳',
                subtitle: `פודיום בחציון א׳${ym.h1Profit !== undefined ? ` · ${fmtProfit(ym.h1Profit)}` : ''}`,
                periodType: 'h1',
                year: ym.year,
                color: '#fdba74',
                bg: 'rgba(217, 119, 6, 0.12)',
                border: 'rgba(217, 119, 6, 0.35)',
              });
            }

            if (ym.h2PodiumRank === 1) {
              seasonPodiums.push({
                id: `h2-${ym.year}`,
                icon: '🏆',
                title: 'אלוף חציון ב׳',
                subtitle: `מקום ראשון בחציון ב׳${ym.h2Profit !== undefined ? ` · ${fmtProfit(ym.h2Profit)}` : ''}`,
                periodType: 'h2',
                year: ym.year,
                color: '#fbbf24',
                bg: 'rgba(245, 158, 11, 0.12)',
                border: 'rgba(245, 158, 11, 0.35)',
              });
            } else if (ym.h2PodiumRank === 2) {
              seasonPodiums.push({
                id: `h2-podium-${ym.year}`,
                icon: '🥈',
                title: 'סגן אלוף חציון ב׳',
                subtitle: `מקום שני בחציון ב׳${ym.h2Profit !== undefined ? ` · ${fmtProfit(ym.h2Profit)}` : ''}`,
                periodType: 'h2',
                year: ym.year,
                color: '#e2e8f0',
                bg: 'rgba(148, 163, 184, 0.12)',
                border: 'rgba(148, 163, 184, 0.35)',
              });
            } else if (ym.h2PodiumRank === 3) {
              seasonPodiums.push({
                id: `h2-podium-${ym.year}`,
                icon: '🥉',
                title: 'מקום 3 בחציון ב׳',
                subtitle: `פודיום בחציון ב׳${ym.h2Profit !== undefined ? ` · ${fmtProfit(ym.h2Profit)}` : ''}`,
                periodType: 'h2',
                year: ym.year,
                color: '#fdba74',
                bg: 'rgba(217, 119, 6, 0.12)',
                border: 'rgba(217, 119, 6, 0.35)',
              });
            }

            // 2. Month Championships
            ym.months.forEach(m => {
              if (m.isChamp) {
                majorWins.push({
                  id: `m-champ-${m.month}`,
                  icon: '🥇',
                  title: `אלוף חודש ${m.monthName}`,
                  subtitle: `רווח נקי: +₪${m.profit.toLocaleString('he-IL')} (${m.playerGames} מש׳)`,
                  periodType: 'month',
                  year: ym.year,
                  month: m.month,
                  color: '#fbbf24',
                  bg: 'rgba(245, 158, 11, 0.1)',
                  border: 'rgba(245, 158, 11, 0.3)',
                });
              }
            });

            // Collect secondary podiums & awards for clean summary
            const silverMonths = ym.months.filter(m => m.isSilver);
            const bronzeMonths = ym.months.filter(m => m.isBronze);
            const sniperMonths = ym.months.filter(m => m.isSniper);
            const bigHitMonths = ym.months.filter(m => m.isBigHit);

            return (
              <div
                key={ym.year}
                style={{
                  background: 'rgba(255, 255, 255, 0.03)',
                  border: ym.isYearChamp
                    ? '1.5px solid rgba(245, 158, 11, 0.45)'
                    : '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: '14px',
                  padding: '0.75rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.55rem',
                }}
              >
                {/* Year Header Bar */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.45rem',
                    borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
                    paddingBottom: '0.5rem',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '0.35rem',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '0.98rem', fontWeight: 900, color: '#ffffff' }}>
                        עונת {ym.year}
                      </span>
                      {ym.yearPodiumRank === 1 && (
                        <span
                          style={{
                            fontSize: '0.68rem',
                            fontWeight: 800,
                            padding: '0.12rem 0.45rem',
                            borderRadius: '999px',
                            background: 'rgba(245, 158, 11, 0.2)',
                            border: '1px solid rgba(245, 158, 11, 0.45)',
                            color: '#fbbf24',
                          }}
                        >
                          👑 אלוף העונה
                        </span>
                      )}
                      {ym.yearPodiumRank === 2 && (
                        <span
                          style={{
                            fontSize: '0.68rem',
                            fontWeight: 800,
                            padding: '0.12rem 0.45rem',
                            borderRadius: '999px',
                            background: 'rgba(148, 163, 184, 0.18)',
                            border: '1px solid rgba(148, 163, 184, 0.4)',
                            color: '#e2e8f0',
                          }}
                        >
                          🥈 סגן אלוף העונה
                        </span>
                      )}
                      {ym.yearPodiumRank === 3 && (
                        <span
                          style={{
                            fontSize: '0.68rem',
                            fontWeight: 800,
                            padding: '0.12rem 0.45rem',
                            borderRadius: '999px',
                            background: 'rgba(217, 119, 6, 0.18)',
                            border: '1px solid rgba(217, 119, 6, 0.4)',
                            color: '#fdba74',
                          }}
                        >
                          🥉 מקום 3 בעונה
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenPeriodRecap('year', ym.year)}
                      style={{
                        background: 'rgba(59, 130, 246, 0.1)',
                        border: '1px solid rgba(59, 130, 246, 0.25)',
                        color: '#60a5fa',
                        borderRadius: '6px',
                        padding: '0.2rem 0.5rem',
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      🎬 סיכום
                    </button>
                  </div>

                  {/* Uniform 3-column Season & Half-Year Profit Bar */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, 1fr)',
                      gap: '0.35rem',
                      background: 'rgba(255, 255, 255, 0.025)',
                      border: '1px solid rgba(255, 255, 255, 0.05)',
                      borderRadius: '8px',
                      padding: '0.32rem 0.4rem',
                      textAlign: 'center',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '0.6rem', color: '#94a3b8' }}>סה״כ עונה</div>
                      <div
                        style={{
                          fontSize: '0.74rem',
                          fontWeight: 800,
                          color: ym.yearProfit >= 0 ? '#4ade80' : '#f87171',
                          direction: 'ltr',
                        }}
                      >
                        {fmtProfit(ym.yearProfit)}
                      </div>
                    </div>
                    <div style={{ borderRight: '1px solid rgba(255, 255, 255, 0.06)' }}>
                      <div style={{ fontSize: '0.6rem', color: '#94a3b8' }}>חציון א׳</div>
                      <div
                        style={{
                          fontSize: '0.74rem',
                          fontWeight: 800,
                          color:
                            ym.h1Profit === undefined
                              ? '#64748b'
                              : ym.h1Profit >= 0
                              ? '#4ade80'
                              : '#f87171',
                          direction: 'ltr',
                        }}
                      >
                        {ym.h1Profit !== undefined ? fmtProfit(ym.h1Profit) : '—'}
                      </div>
                    </div>
                    <div style={{ borderRight: '1px solid rgba(255, 255, 255, 0.06)' }}>
                      <div style={{ fontSize: '0.6rem', color: '#94a3b8' }}>חציון ב׳</div>
                      <div
                        style={{
                          fontSize: '0.74rem',
                          fontWeight: 800,
                          color:
                            ym.h2Profit === undefined
                              ? '#64748b'
                              : ym.h2Profit >= 0
                              ? '#4ade80'
                              : '#f87171',
                          direction: 'ltr',
                        }}
                      >
                        {ym.h2Profit !== undefined ? fmtProfit(ym.h2Profit) : '—'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Season & Half-Year Podiums */}
                {seasonPodiums.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    <div style={{ fontSize: '0.66rem', fontWeight: 800, color: '#94a3b8' }}>
                      🏅 פודיום עונה וחציונים
                    </div>
                    {seasonPodiums.map(win => (
                      <button
                        key={win.id}
                        type="button"
                        onClick={() => onOpenPeriodRecap(win.periodType, win.year, win.month)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          background: win.bg,
                          border: `1px solid ${win.border}`,
                          borderRadius: '10px',
                          padding: '0.45rem 0.65rem',
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                          textAlign: 'right',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <span style={{ fontSize: '1.2rem', lineHeight: 1 }}>{win.icon}</span>
                          <div>
                            <div style={{ fontSize: '0.82rem', fontWeight: 800, color: win.color }}>
                              {win.title}
                            </div>
                            <div style={{ fontSize: '0.66rem', color: '#cbd5e1' }}>
                              {win.subtitle}
                            </div>
                          </div>
                        </div>

                        <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                          ←
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Monthly Championships List */}
                {majorWins.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                    {majorWins.map(win => (
                      <button
                        key={win.id}
                        type="button"
                        onClick={() => onOpenPeriodRecap(win.periodType, win.year, win.month)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          background: win.bg,
                          border: `1px solid ${win.border}`,
                          borderRadius: '10px',
                          padding: '0.45rem 0.65rem',
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                          textAlign: 'right',
                          transition: 'all 0.2s ease',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <span style={{ fontSize: '1.2rem', lineHeight: 1 }}>{win.icon}</span>
                          <div>
                            <div style={{ fontSize: '0.82rem', fontWeight: 800, color: win.color }}>
                              {win.title}
                            </div>
                            <div style={{ fontSize: '0.66rem', color: '#cbd5e1' }}>
                              {win.subtitle}
                            </div>
                          </div>
                        </div>

                        <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                          ←
                        </span>
                      </button>
                    ))}
                  </div>
                ) : seasonPodiums.length === 0 ? (
                  <div style={{ fontSize: '0.7rem', color: '#64748b', padding: '0.2rem 0' }}>
                    אין הישגים מרכזיים בעונה זו ({totalGamesInYear} משחקים שוחקו)
                  </div>
                ) : null}

                {/* Secondary Honors Clean Strip */}
                {(silverMonths.length > 0 || bronzeMonths.length > 0 || sniperMonths.length > 0 || bigHitMonths.length > 0) && (
                  <div
                    style={{
                      background: 'rgba(255, 255, 255, 0.02)',
                      border: '1px solid rgba(255, 255, 255, 0.05)',
                      borderRadius: '8px',
                      padding: '0.4rem 0.55rem',
                      fontSize: '0.68rem',
                      color: '#94a3b8',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.3rem',
                    }}
                  >
                    {[
                      { icon: '🥈', label: `${silverMonths.length} סגנויות`, months: silverMonths },
                      { icon: '🥉', label: `${bronzeMonths.length} מקום 3`, months: bronzeMonths },
                      { icon: '🎯', label: 'אחוזי ניצחון', months: sniperMonths },
                      { icon: '💥', label: 'שיא ערב', months: bigHitMonths },
                    ]
                      .filter(g => g.months.length > 0)
                      .map(group => (
                        <div
                          key={group.label}
                          style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem' }}
                        >
                          <span>{group.icon} {group.label}:</span>
                          {group.months.map(m => (
                            <button
                              key={`${group.label}-${m.month}`}
                              type="button"
                              onClick={() => onOpenPeriodRecap('month', ym.year, m.month)}
                              style={{
                                background: 'rgba(255, 255, 255, 0.06)',
                                border: '1px solid rgba(255, 255, 255, 0.12)',
                                borderRadius: '999px',
                                padding: '0.2rem 0.5rem',
                                fontSize: '0.66rem',
                                color: '#cbd5e1',
                                cursor: 'pointer',
                                fontFamily: 'inherit',
                              }}
                            >
                              {m.monthName}
                            </button>
                          ))}
                        </div>
                      ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default PlayerTrophyModal;
