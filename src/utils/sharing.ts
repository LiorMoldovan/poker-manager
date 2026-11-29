import { GamePlayer, Settlement, SkippedTransfer, ChipValue } from '../types';
import { cleanNumber, formatChips } from './calculations';

// Calculate total chips for a player. Migration 080 — branch on
// entryMode so quick-total players (chip_counts = {}) report their
// real total instead of 0 in the WhatsApp share text. Color mode
// (today's behavior) sums per-color counts.
const getTotalChipsForPlayer = (player: GamePlayer, chipValues: ChipValue[]): number => {
  if (player.entryMode === 'total') {
    return player.totalChipCount ?? 0;
  }
  let total = 0;
  for (const [chipId, count] of Object.entries(player.chipCounts)) {
    const chip = chipValues.find(c => c.id === chipId);
    if (chip) {
      total += count * chip.value;
    }
  }
  return total;
};

export const generateGameSummary = (
  date: string,
  players: GamePlayer[],
  settlements: Settlement[],
  skippedTransfers: SkippedTransfer[],
  chipGap?: number | null,
  chipGapPerPlayer?: number | null,
  _rebuyValue?: number,
  chipValues?: ChipValue[]
): string => {
  const d = new Date(date);
  const gameDate = `${d.getDate()}/${d.getMonth() + 1}`;
  const weekday = d.toLocaleDateString('he-IL', { weekday: 'long' });

  // LTR mark to force left-to-right display in WhatsApp
  const LTR = '\u200E';

  let summary = `🃏 *ערב פוקר* | ${weekday} ${gameDate}\n`;
  summary += `━━━━━━━━━━━━━━━━━━━━\n\n`;

  // Sort players by profit (winners first)
  const sortedPlayers = [...players].sort((a, b) => b.profit - a.profit);

  // Results section
  summary += `📊 *RESULTS*\n`;
  summary += `┌──────────────────────┐\n`;
  
  sortedPlayers.forEach((player, index) => {
    // Medal for top 3 (after player name)
    let medal = '';
    if (index === 0 && player.profit > 0) medal = ' 🥇';
    else if (index === 1 && player.profit > 0) medal = ' 🥈';
    else if (index === 2 && player.profit > 0) medal = ' 🥉';
    
    const profitText = player.profit >= 0 
      ? `\u200E+${cleanNumber(player.profit)}` 
      : `-${cleanNumber(Math.abs(player.profit))}`;
    
    const chipsText = chipValues ? formatChips(getTotalChipsForPlayer(player, chipValues)) : '';
    
    summary += `${LTR}│ ${player.playerName}${medal}\n`;
    summary += `${LTR}│    ${profitText} • ${chipsText} chips • ${player.rebuys} buyins\n`;
  });
  
  summary += `└──────────────────────┘\n`;

  // Show chip gap adjustment if present
  if (chipGap && chipGap !== 0) {
    summary += `\n⚠️ Chip adjustment: `;
    if (chipGap > 0) {
      summary += `${cleanNumber(Math.abs(chipGapPerPlayer || 0))}/player (extra chips)\n`;
    } else {
      summary += `\u200E+${cleanNumber(Math.abs(chipGapPerPlayer || 0))}/player (missing chips)\n`;
    }
  }

  // Settlements section
  if (settlements.length > 0) {
    summary += `\n💸 *PAYMENTS*\n`;
    settlements.forEach(s => {
      summary += `${LTR}• ${s.from} ➜ ${s.to}: *${cleanNumber(s.amount)}*\n`;
    });
  }

  // Small amounts section
  if (skippedTransfers.length > 0) {
    summary += `\n💡 _Small amounts (optional):_\n`;
    skippedTransfers.forEach(s => {
      summary += `${LTR}• ${s.from} ➜ ${s.to}: ${cleanNumber(s.amount)}\n`;
    });
  }

  summary += `\n━━━━━━━━━━━━━━━━━━━━\n`;
  summary += `_Poker Manager_ 🎲`;

  return summary;
};

export const shareToWhatsApp = (text: string): void => {
  const encoded = encodeURIComponent(text);
  window.open(`https://wa.me/?text=${encoded}`, '_blank');
};

// Poll sharing now uses screenshot capture (see PollShareCard in ScheduleTab.tsx)
// instead of text — keeps WhatsApp output consistent with the rest of the app.

// Maximum CSS-px height a single share slice is allowed to be before
// the splitter cuts it into multiple images. Originally 1200 — chosen
// to mirror a "single phone screenshot's worth" of vertical real
// estate. Raised to 1900 in v5.33.1 because the v5.31.3 +20%
// typography bump on the confirmation share card pushed it ~50px
// past 1200 with a typical 6-10 player leaderboard, splitting an
// otherwise-readable card into two cropped halves. WhatsApp itself
// has no hard height cap — the chat preview just shows the top
// portion and a tap-to-expand affordance, which is far better UX
// than a forcibly-split image. 1900 covers the realistic worst
// case (10–12 player leaderboard + admin note + boarding hero) while
// still feeling like one image rather than a vertical scroll. Polls
// with more attendees will still split, just at a more meaningful
// height.
const MAX_SLICE_HEIGHT = 1900;

// Floor on slice height (in canvas px). When the boundary-aware splitter
// snaps interior slice boundaries to data-share-split anchors, we refuse
// any snap that would shrink the previous OR next slice below this — so
// we never produce a degenerate sliver that's too short to be useful.
// 300 canvas px ≈ 150 CSS px at the default scale of 2.
const MIN_SLICE_HEIGHT_CANVAS = 300;

// Gather y-offsets (in canvas px, top-edge of each splittable child)
// declared by the caller via `data-share-split="true"`. Returned values
// are relative to `root`, sorted ascending, with anchors at 0 or
// >= rootHeight filtered out (they're not interior splits). Caller uses
// these as preferred snap points when slicing an overflowing canvas so
// cuts land between semantic blocks (e.g. between two date cards in a
// poll-share invitation) instead of through them.
function collectSplitAnchorsCanvas(root: HTMLElement, scale: number): number[] {
  const rootRect = root.getBoundingClientRect();
  const rootTop = rootRect.top;
  const rootHeightCss = rootRect.height;
  const anchors: number[] = [];
  const els = root.querySelectorAll<HTMLElement>('[data-share-split="true"]');
  for (const el of els) {
    const rect = el.getBoundingClientRect();
    let offsetCss = rect.top - rootTop;
    // If there is a preceding sibling with a gap, cut in the middle of the gap
    // so both adjacent slices get visual margin/padding instead of cutting right on the border!
    const prevEl = el.previousElementSibling as HTMLElement | null;
    if (prevEl) {
      const prevRect = prevEl.getBoundingClientRect();
      const gap = rect.top - prevRect.bottom;
      if (gap > 0) {
        offsetCss = (prevRect.bottom - rootTop) + Math.round(gap / 2);
      }
    }
    // Only interior anchors are useful — top (0) and below-bottom anchors
    // wouldn't change any slice boundary.
    if (offsetCss <= 0 || offsetCss >= rootHeightCss) continue;
    anchors.push(Math.round(offsetCss * scale));
  }
  anchors.sort((a, b) => a - b);
  return anchors;
}

/**
 * Temporarily disables all CSS animations/transitions on an element tree
 * so html2canvas captures the final rendered state (not mid-animation opacity:0).
 * Returns a cleanup function that restores original styles.
 */
function freezeAnimations(root: HTMLElement): () => void {
  const saved: { el: HTMLElement; animation: string; transition: string; opacity: string }[] = [];
  const elements = [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))];
  for (const el of elements) {
    const cs = getComputedStyle(el);
    if (cs.animation !== 'none' || cs.opacity !== '1' || cs.transition !== 'all 0s ease 0s') {
      saved.push({
        el,
        animation: el.style.animation,
        transition: el.style.transition,
        opacity: el.style.opacity,
      });
      el.style.animation = 'none';
      el.style.transition = 'none';
      el.style.opacity = '1';
    }
  }
  return () => {
    for (const { el, animation, transition, opacity } of saved) {
      el.style.animation = animation;
      el.style.transition = transition;
      el.style.opacity = opacity;
    }
  };
}

/**
 * Captures a DOM element as screenshot(s), splitting vertically if too tall.
 * Returns an array of File objects ready for navigator.share or download.
 */
/**
 * Temporarily hide one or more elements during a screenshot capture
 * so they don't appear in the snapshot, then restore them.
 *
 * Use case: a card has interactive controls (sort dropdowns, mode
 * buttons) that should be visible in the live UI but excluded from
 * the shareable image. Pass the controls element(s) here, capture
 * the parent card with `captureAndSplit`, then call the returned
 * cleanup function (typically inside a try/finally so a thrown
 * capture error never leaves controls invisible).
 *
 * Null/undefined elements are silently skipped — convenient when
 * the caller passes `someRef.current` without null-guarding.
 */
export function hideForCapture(...elements: (HTMLElement | null | undefined)[]): () => void {
  const restorers: Array<() => void> = [];
  for (const el of elements) {
    if (!el) continue;
    const original = el.style.display;
    el.style.display = 'none';
    restorers.push(() => { el.style.display = original; });
  }
  return () => { for (const r of restorers) r(); };
}

async function sliceCanvasByBoundaries(
  canvas: HTMLCanvasElement,
  boundaries: number[],
  baseName: string
): Promise<File[]> {
  const sliceCount = boundaries.length - 1;
  const files: File[] = [];
  for (let i = 0; i < sliceCount; i++) {
    const y = boundaries[i];
    const h = boundaries[i + 1] - y;
    const slice = document.createElement('canvas');
    slice.width = canvas.width;
    slice.height = h;
    const ctx = slice.getContext('2d')!;
    ctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
    const blob = await new Promise<Blob>((resolve) => {
      slice.toBlob((b) => resolve(b!), 'image/png', 1.0);
    });
    const suffix = sliceCount > 1 ? `-${i + 1}` : '';
    files.push(new File([blob], `${baseName}${suffix}.png`, { type: 'image/png' }));
  }
  return files;
}

export const captureAndSplit = async (
  element: HTMLElement,
  baseName: string,
  options?: {
    scale?: number;
    backgroundColor?: string;
    width?: number;
    windowWidth?: number;
    maxSliceHeight?: number;
    splitOnAnchors?: boolean;
  }
): Promise<File[]> => {
  const { default: html2canvas } = await import('html2canvas');
  const scale = options?.scale ?? 2;
  const bg = options?.backgroundColor ?? '#0f172a';

  const restore = freezeAnimations(element);

  let canvas: HTMLCanvasElement;
  try {
    canvas = await html2canvas(element, {
      backgroundColor: bg,
      scale,
      useCORS: true,
      logging: false,
      ...(options?.width ? { width: options.width } : {}),
      ...(options?.windowWidth ? { windowWidth: options.windowWidth } : {}),
    });
  } finally {
    restore();
  }

  const maxSlice = options?.maxSliceHeight ?? MAX_SLICE_HEIGHT;
  const realHeight = canvas.height / scale;

  // Boundary-aware slicing: if the captured DOM has marked semantic
  // split points (data-share-split="true"), prefer cutting at those
  // boundaries over the naive evenly-spaced ones.
  const anchors = collectSplitAnchorsCanvas(element, scale);

  // If caller explicitly asked to split on semantic anchors and valid anchors exist:
  if (options?.splitOnAnchors && anchors.length > 0) {
    const valid = anchors.filter((a, idx) => {
      const prev = idx === 0 ? 0 : anchors[idx - 1];
      const next = idx === anchors.length - 1 ? canvas.height : anchors[idx + 1];
      return a - prev >= MIN_SLICE_HEIGHT_CANVAS && next - a >= MIN_SLICE_HEIGHT_CANVAS;
    });
    if (valid.length > 0) {
      return sliceCanvasByBoundaries(canvas, [0, ...valid, canvas.height], baseName);
    }
  }

  if (realHeight <= maxSlice) {
    const blob = await new Promise<Blob>((resolve) => {
      canvas.toBlob((b) => resolve(b!), 'image/png', 1.0);
    });
    return [new File([blob], `${baseName}.png`, { type: 'image/png' })];
  }

  const sliceCount = Math.ceil(canvas.height / (maxSlice * scale));

  // If the number of anchors matches the needed interior slices (sliceCount - 1),
  // and all anchors are valid (spaced >= MIN_SLICE_HEIGHT_CANVAS), use them directly!
  if (anchors.length > 0 && anchors.length === sliceCount - 1) {
    let allValid = true;
    for (let i = 0; i < anchors.length; i++) {
      const prev = i === 0 ? 0 : anchors[i - 1];
      const next = i === anchors.length - 1 ? canvas.height : anchors[i + 1];
      if (anchors[i] - prev < MIN_SLICE_HEIGHT_CANVAS || next - anchors[i] < MIN_SLICE_HEIGHT_CANVAS) {
        allValid = false;
        break;
      }
    }
    if (allValid) {
      return sliceCanvasByBoundaries(canvas, [0, ...anchors, canvas.height], baseName);
    }
  }

  const sliceH = Math.ceil(canvas.height / sliceCount);
  const boundaries: number[] = [0];
  for (let i = 1; i < sliceCount; i++) {
    const natural = i * sliceH;
    const prev = boundaries[i - 1];
    let chosen = natural;
    if (anchors.length > 0) {
      // Find candidate anchors that respect minimum slice height and leave room for remaining slices
      const validCandidates = anchors.filter(a =>
        a - prev >= MIN_SLICE_HEIGHT_CANVAS &&
        canvas.height - a >= (sliceCount - i) * MIN_SLICE_HEIGHT_CANVAS
      );
      if (validCandidates.length > 0) {
        let best = validCandidates[0];
        let bestDist = Math.abs(best - natural);
        for (const a of validCandidates) {
          const d = Math.abs(a - natural);
          if (d < bestDist) {
            bestDist = d;
            best = a;
          }
        }
        chosen = best;
      }
    }
    boundaries.push(chosen);
  }
  boundaries.push(canvas.height);

  return sliceCanvasByBoundaries(canvas, boundaries, baseName);
};

/**
 * Capture the rendered comic + share it as a single PNG via WhatsApp / native share.
 *
 * The comic is always 1 page (square aspect), so we never need the slicing
 * logic that the long-summary share uses. Reuses html2canvas via dynamic
 * import (already a chunk in the bundle).
 */
export const shareComicImage = async (
  element: HTMLElement,
  gameDateLabel: string,
): Promise<void> => {
  const { default: html2canvas } = await import('html2canvas');
  const restore = freezeAnimations(element);

  let canvas: HTMLCanvasElement;
  try {
    canvas = await html2canvas(element, {
      backgroundColor: '#0a0a0a',
      scale: 2,
      useCORS: true,
      logging: false,
    });
  } finally {
    restore();
  }

  const blob = await new Promise<Blob>((resolve) => {
    canvas.toBlob((b) => resolve(b!), 'image/png', 1.0);
  });

  const safeDate = gameDateLabel.replace(/[^\w\u0590-\u05FF\-_.]/g, '_');
  const file = new File([blob], `poker-comic-${safeDate}.png`, { type: 'image/png' });

  await shareFiles([file], 'Poker Manager — Comic');
};

/**
 * Share files via navigator.share if available, otherwise download the first file.
 *
 * `text` becomes the share caption — WhatsApp / Telegram / Messages auto-linkify
 * URLs inside it, so passing a URL here makes it tappable on the recipient's
 * side (the URL inside the rasterised image itself is just pixels). The
 * Web Share API picks up `text` on iOS, Android, and most desktop sheets,
 * though specific apps may render it as a caption, a quoted message body,
 * or drop it entirely — that's why we *also* keep the URL inside the
 * image as a typeable fallback.
 */
export const shareFiles = async (
  files: File[],
  title?: string,
  text?: string,
): Promise<void> => {
  if (files.length === 0) return;
  if (navigator.share && typeof navigator.canShare === 'function' && navigator.canShare({ files })) {
    try {
      await navigator.share({
        files,
        title: title || 'Poker Manager',
        ...(text ? { text } : {}),
      });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      /* fall through to download all files */
    }
  }
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    if (i < files.length - 1) {
      await new Promise(r => setTimeout(r, 180));
    }
  }
};

