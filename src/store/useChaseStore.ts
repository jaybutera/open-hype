import Decimal from 'decimal.js';
import { create } from 'zustand';
import { Chase, DEFAULT_CHASE, hlTick, type ChaseConfig, type ChaseState, type ChaseVenue } from '../services/chase/chase.ts';
import { topOfBook } from '../services/hl/book.ts';
import { formatPrice } from '../services/hl/format.ts';
import {
  cancelChaseLimit, findLiveOrderByCloid, liveChaseTarget, liveChaseValid, livePositionSize, liveSzDecimals,
  marketCloseSize, moveChaseLimit, placeChaseLimit, refreshLiveAccount, type ChaseSend,
} from '../services/hl/liveTrader.ts';
import type { PaperEngine } from '../engine/paper/PaperEngine.ts';
import { useMarketStore } from './useMarketStore.ts';
import { useSettingsStore } from './useSettingsStore.ts';

type Mode = 'paper' | 'live';
const key = (mode: Mode, coin: string) => `${mode}:${coin}`;
const STEP_MS = 250;
/** Finished chases stay on screen this long so the outcome can be read. */
const KEEP_DONE_MS = 8_000;

interface ChaseStore {
  chases: Record<string, ChaseState>;
  start: (mode: Mode, coin: string, engine?: PaperEngine) => Promise<void>;
  stop: (mode: Mode, coin: string) => void;
}

const running = new Map<string, Chase>();

function chaseConfig(): ChaseConfig {
  const s = useSettingsStore.getState();
  return { ...DEFAULT_CHASE, timeoutMs: s.chaseTimeoutSec * 1000, maxAdverse: s.chaseMaxAdversePct / 100 };
}

function bookOf(coin: string) {
  const b = topOfBook(coin);
  return b ? { bid: new Decimal(b.bid), ask: new Decimal(b.ask) } : null;
}

function pricing(szDecimals: number) {
  return {
    tick: (px: Decimal) => hlTick(px, szDecimals),
    round: (px: Decimal) => new Decimal(formatPrice(px, szDecimals)),
  };
}

async function liveVenue(coin: string): Promise<ChaseVenue> {
  const t = liveChaseTarget(coin);
  const sz = await liveSzDecimals(coin);
  let lastCloid: string | undefined;
  const map = (r: ChaseSend) => {
    if (r.kind === 'resting') { lastCloid = r.cloid; return { kind: 'resting' as const, oid: String(r.oid) }; }
    if (r.kind === 'unknown') { lastCloid = r.cloid; return { kind: 'unknown' as const }; }
    return r;
  };
  return {
    ...pricing(sz),
    position: () => livePositionSize(t),
    book: () => bookOf(coin),
    place: async (isBuy, px, size) => map(await placeChaseLimit(t, isBuy, px, size)),
    move: async (oid, isBuy, px, size) => map(await moveChaseLimit(t, Number(oid), isBuy, px, size)),
    findOrder: async () => {
      if (!lastCloid) return null;
      const oid = await findLiveOrderByCloid(t, lastCloid).catch(() => null);
      return oid == null ? null : String(oid);
    },
    cancel: oid => cancelChaseLimit(t, Number(oid)),
    marketClose: async () => {
      const pos = await livePositionSize(t);
      if (pos.isZero()) return { ok: true, message: 'already flat' };
      return marketCloseSize(t, pos);
    },
    valid: () => liveChaseValid(t) && useSettingsStore.getState().mode === 'live',
  };
}

async function paperVenue(coin: string, engine: PaperEngine): Promise<ChaseVenue> {
  const sz = await liveSzDecimals(coin).catch(() => 2);
  const place = async (isBuy: boolean, px: Decimal, size: Decimal) => {
    const r = engine.placeOrder({
      coin, side: isBuy ? 'buy' : 'sell', price: px.toString(), size: size.toString(),
      reduceOnly: true, orderType: { limit: { tif: 'Alo' } },
    });
    return r.success && r.oid != null ? { kind: 'resting' as const, oid: String(r.oid) } : { kind: 'rejected' as const, message: r.error ?? 'rejected' };
  };
  return {
    ...pricing(sz),
    position: async () => engine.getPosition(coin)?.szi ?? new Decimal(0),
    book: () => bookOf(coin),
    place,
    // The paper engine has no modify: cancel, and if the order was still open, place at the new price.
    move: async (oid, isBuy, px, size) => {
      if (!engine.cancelOrder(oid)) return { kind: 'filled' };
      return place(isBuy, px, size);
    },
    cancel: async oid => { engine.cancelOrder(oid); },
    marketClose: async () => {
      const mid = useMarketStore.getState().allMids[coin];
      if (!mid) return { ok: false, message: `no price for ${coin}` };
      const r = engine.marketClose(coin, mid);
      return { ok: r.success, message: r.success ? `filled @ ${mid}` : r.error ?? 'failed' };
    },
    valid: () => useSettingsStore.getState().mode === 'paper',
  };
}

export const useChaseStore = create<ChaseStore>((set, get) => ({
  chases: {},

  start: async (mode, coin, engine) => {
    const k = key(mode, coin);
    if (running.has(k)) return;
    const update = (s: ChaseState) => set(st => ({ chases: { ...st.chases, [k]: s } }));
    let venue: ChaseVenue;
    try {
      if (mode === 'paper' && !engine) throw new Error('No paper engine');
      venue = mode === 'live' ? await liveVenue(coin) : await paperVenue(coin, engine!);
    } catch (e) {
      update({ coin, phase: 'failed', startedAt: Date.now(), message: e instanceof Error ? e.message : String(e) });
      return;
    }
    const chase = new Chase(coin, venue, chaseConfig(), update);
    running.set(k, chase);
    update(chase.state);
    let errors = 0;
    try {
      for (;;) {
        try {
          if (!(await chase.step())) break;
          errors = 0;
        } catch (e) {
          // Ride out a dropped request or two; a third in a row ends the chase.
          if (++errors >= 3) throw e;
        }
        await new Promise(r => setTimeout(r, STEP_MS));
      }
    } catch (e) {
      // A thrown step (network) ends the chase; take the limit off so nothing is left behind.
      chase.stop();
      await chase.step().catch(() => {});
      update({ coin, phase: 'failed', startedAt: chase.state.startedAt, message: `Chase stopped: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      running.delete(k);
      if (mode === 'live') refreshLiveAccount();
      const endState = get().chases[k];
      setTimeout(() => {
        if (get().chases[k] === endState) set(st => { const c = { ...st.chases }; delete c[k]; return { chases: c }; });
      }, KEEP_DONE_MS);
    }
  },

  stop: (mode, coin) => running.get(key(mode, coin))?.stop(),
}));

export const chaseKey = key;
