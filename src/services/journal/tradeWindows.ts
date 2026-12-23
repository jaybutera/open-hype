import Decimal from 'decimal.js';
import type { LedgerEntry } from '../../engine/paper/ledger.ts';
import type { JournalNote } from './types.ts';

/**
 * A reconstructed round-trip trade: a contiguous span where a position in one
 * coin was open, from the fill that opened it (flat -> non-flat) to the fill
 * that flattened it (non-flat -> flat). Built purely from the ledger so that
 * journal notes can be associated by timestamp, with no stored linkage.
 */
export interface TradeWindow {
  id: string; // id of the opening fill
  coin: string;
  direction: 'long' | 'short';
  entryTime: number; // ms
  exitTime: number | null; // ms, null if still open
  entryPx: number;
  exitPx: number | null;
  realizedPnl: number;
  /** Fees paid; a fill that flips the position is split between the two trades by size. */
  fees: number;
  /** Largest absolute position size held. */
  maxSize: number;
  /** Size-weighted price of every fill that added to the position. */
  avgEntryPx: number;
  /** Size-weighted price of every fill that reduced it; null before the first one. */
  avgExitPx: number | null;
  /** The position was opened before the first known fill, so entryTime is that fill's time. */
  partial?: boolean;
  fills: LedgerEntry[];
  notes: JournalNote[];
}

/** A ledger fill, plus the signed position before it when the exchange reports one. */
export type JournalFill = LedgerEntry & { startPosition?: string };

function isOptionFill(f: LedgerEntry): boolean {
  return f.kind === 'option-open' || f.kind === 'option-close' || f.kind === 'option-expire';
}

interface OpenState {
  size: Decimal;
  window: TradeWindow;
  inSz: Decimal; inCost: Decimal;
  outSz: Decimal; outCost: Decimal;
}

function openWindow(f: JournalFill, direction: 'long' | 'short', px: number): OpenState {
  return {
    size: new Decimal(0), inSz: new Decimal(0), inCost: new Decimal(0), outSz: new Decimal(0), outCost: new Decimal(0),
    window: {
      id: f.id, coin: f.coin, direction, entryTime: f.timestamp, exitTime: null,
      entryPx: px, exitPx: null, realizedPnl: 0, fees: 0, maxSize: 0, avgEntryPx: px, avgExitPx: null,
      fills: [], notes: [],
    },
  };
}

/** Add `signed` of the fill to a window: same sign as the position grows it, opposite reduces it. */
function applyTo(st: OpenState, f: JournalFill, signed: Decimal, pnl: number): void {
  const w = st.window;
  const abs = signed.abs();
  const cost = abs.mul(f.price);
  if ((signed.gt(0)) === (w.direction === 'long')) {
    st.inSz = st.inSz.plus(abs); st.inCost = st.inCost.plus(cost);
    w.avgEntryPx = st.inCost.div(st.inSz).toNumber();
  } else {
    st.outSz = st.outSz.plus(abs); st.outCost = st.outCost.plus(cost);
    w.avgExitPx = st.outCost.div(st.outSz).toNumber();
  }
  st.size = st.size.plus(signed);
  w.maxSize = Math.max(w.maxSize, st.size.abs().toNumber());
  w.realizedPnl += pnl;
  w.fees += parseFloat(f.fee || '0') * abs.div(f.size).toNumber();
  w.fills.push(f);
  if (st.size.isZero()) {
    w.exitTime = f.timestamp;
    w.exitPx = parseFloat(f.price);
  }
}

/**
 * Reconstruct perp round-trip trades from a fill ledger. Tracks signed size per
 * coin; a window opens when size leaves zero and closes when it returns to zero.
 * A direction flip (long straight to short) closes one window and opens another.
 * Option fills are excluded: they don't map to a single underlying price chart
 * the way perps do. Exchange fills carry `startPosition`, which corrects the
 * running size when the ledger starts in the middle of a position.
 */
export function buildTradeWindows(fills: JournalFill[]): TradeWindow[] {
  const perpFills = fills
    .filter(f => !isOptionFill(f) && parseFloat(f.size) > 0)
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp);

  const windows: TradeWindow[] = [];
  const open = new Map<string, OpenState>();

  for (const f of perpFills) {
    const signed = f.side === 'buy' ? new Decimal(f.size) : new Decimal(f.size).neg();
    const pnl = parseFloat(f.realizedPnl);
    let st = open.get(f.coin);

    if (f.startPosition !== undefined) {
      const start = new Decimal(f.startPosition);
      // Fills are missing in between: the known window ended or turned out of sight.
      if (st && (start.isZero() || start.s !== st.size.s)) {
        st.window.exitTime = st.window.fills[st.window.fills.length - 1].timestamp;
        st.window.partial = true;
        open.delete(f.coin);
        st = undefined;
      }
      if (!st && !start.isZero()) {
        // Opened before the first known fill. A closing fill gives the entry back through its PnL.
        const dir = start.gt(0) ? 1 : -1;
        const px = parseFloat(f.price);
        const closing = signed.s !== start.s;
        const closed = Decimal.min(signed.abs(), start.abs()).toNumber();
        st = openWindow(f, dir > 0 ? 'long' : 'short', closing ? px - (dir * pnl) / closed : px);
        st.window.partial = true;
        st.window.maxSize = start.abs().toNumber();
        windows.push(st.window);
        open.set(f.coin, st);
      }
      if (st) st.size = start;
    }

    if (!st) {
      st = openWindow(f, signed.gt(0) ? 'long' : 'short', parseFloat(f.price));
      windows.push(st.window);
      open.set(f.coin, st);
    }

    const flips = !st.size.isZero() && signed.s !== st.size.s && signed.abs().gt(st.size.abs());
    if (!flips) {
      applyTo(st, f, signed, pnl);
      if (st.size.isZero()) open.delete(f.coin);
      continue;
    }

    // Direction flip: this fill closes the current window and opens the next with what is left.
    const rest = signed.plus(st.size);
    applyTo(st, f, st.size.neg(), pnl);
    const next = openWindow(f, rest.gt(0) ? 'long' : 'short', parseFloat(f.price));
    applyTo(next, f, rest, 0);
    windows.push(next.window);
    open.set(f.coin, next);
  }

  return windows;
}
