import { create } from 'zustand';
import { DEFAULT_LEVERAGE } from '../config/constants.ts';
import type { Side } from '../types/order.ts';

const FAVORITES_KEY = 'hl-favorites';
const RISK_KEY = 'hl-risk-usdc';
const SETUP_FEES_KEY = 'hl-setup-fees';

function loadFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveFavorites(favs: string[]) {
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(favs));
}

function loadRisk(): string {
  try {
    return localStorage.getItem(RISK_KEY) ?? '';
  } catch { return ''; }
}

function saveRisk(v: string) {
  try { localStorage.setItem(RISK_KEY, v); } catch {}
}

const MODE_KEY = 'hl-mode';
function loadMode(): 'paper' | 'live' {
  try { return localStorage.getItem(MODE_KEY) === 'live' ? 'live' : 'paper'; } catch { return 'paper'; }
}

const MAKER_TP_KEY = 'hl-maker-tp';
function loadMakerTp(): { makerTp: boolean; tpLeadPct: number } {
  try {
    const v = JSON.parse(localStorage.getItem(MAKER_TP_KEY) ?? 'null');
    if (v && typeof v.makerTp === 'boolean' && v.tpLeadPct > 0) return { makerTp: v.makerTp, tpLeadPct: +v.tpLeadPct };
  } catch {}
  return { makerTp: true, tpLeadPct: 0.02 };
}

const CHASE_KEY = 'hl-chase-close';
function loadChase(): { chaseTimeoutSec: number; chaseMaxAdversePct: number } {
  const d = { chaseTimeoutSec: 20, chaseMaxAdversePct: 0.03 };
  try {
    const v = JSON.parse(localStorage.getItem(CHASE_KEY) ?? 'null');
    if (v && v.chaseTimeoutSec > 0 && v.chaseMaxAdversePct > 0) return { chaseTimeoutSec: +v.chaseTimeoutSec, chaseMaxAdversePct: +v.chaseMaxAdversePct };
  } catch {}
  return d;
}

function loadSetupFees(): boolean {
  try { return localStorage.getItem(SETUP_FEES_KEY) === '1'; } catch { return false; }
}

interface SettingsStore {
  mode: 'paper' | 'live';
  leverage: number;
  defaultTif: 'Gtc' | 'Ioc' | 'Alo';
  sizeUsdc: string;
  riskUsdc: string;
  /** Trade setups count trading fees in their size, P&L and R. */
  setupFees: boolean;
  /** TPs go out as a trigger just before the TP that rests a limit at the TP, so a fill pays maker. */
  makerTp: boolean;
  /** How far before the TP price (percent) that trigger sits. */
  tpLeadPct: number;
  /** Chase close gives up and market closes after this many seconds. */
  chaseTimeoutSec: number;
  /** ...or once the mid has moved this many percent against the position. */
  chaseMaxAdversePct: number;
  side: Side;
  /** Order form: kept while moving between pages; a reload starts at limit, not reduce-only. */
  orderType: 'limit' | 'market';
  reduceOnly: boolean;
  favorites: string[];
  setMode: (m: 'paper' | 'live') => void;
  setLeverage: (l: number) => void;
  setDefaultTif: (t: 'Gtc' | 'Ioc' | 'Alo') => void;
  setSizeUsdc: (s: string) => void;
  setRiskUsdc: (s: string) => void;
  setSetupFees: (v: boolean) => void;
  setMakerTp: (v: { makerTp?: boolean; tpLeadPct?: number }) => void;
  setChase: (v: { chaseTimeoutSec?: number; chaseMaxAdversePct?: number }) => void;
  setSide: (s: Side) => void;
  setOrderType: (t: 'limit' | 'market') => void;
  setReduceOnly: (v: boolean) => void;
  toggleFavorite: (coin: string) => void;
  isFavorite: (coin: string) => boolean;
}

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  mode: loadMode(),
  leverage: DEFAULT_LEVERAGE,
  defaultTif: 'Gtc',
  sizeUsdc: '',
  riskUsdc: loadRisk(),
  setupFees: loadSetupFees(),
  ...loadChase(),
  ...loadMakerTp(),
  side: 'buy',
  orderType: 'limit',
  reduceOnly: false,
  favorites: loadFavorites(),
  setMode: (mode) => {
    try { localStorage.setItem(MODE_KEY, mode); } catch {}
    set({ mode });
  },
  setLeverage: (leverage) => set({ leverage }),
  setDefaultTif: (defaultTif) => set({ defaultTif }),
  setSizeUsdc: (sizeUsdc) => set({ sizeUsdc }),
  setRiskUsdc: (riskUsdc) => { saveRisk(riskUsdc); set({ riskUsdc }); },
  setSetupFees: (setupFees) => {
    try { localStorage.setItem(SETUP_FEES_KEY, setupFees ? '1' : '0'); } catch {}
    set({ setupFees });
  },
  setMakerTp: (v) => {
    const cur = get();
    const next = {
      makerTp: v.makerTp ?? cur.makerTp,
      tpLeadPct: v.tpLeadPct && v.tpLeadPct > 0 ? v.tpLeadPct : cur.tpLeadPct,
    };
    try { localStorage.setItem(MAKER_TP_KEY, JSON.stringify(next)); } catch {}
    set(next);
  },
  setChase: (v) => {
    const cur = get();
    const next = {
      chaseTimeoutSec: v.chaseTimeoutSec && v.chaseTimeoutSec > 0 ? v.chaseTimeoutSec : cur.chaseTimeoutSec,
      chaseMaxAdversePct: v.chaseMaxAdversePct && v.chaseMaxAdversePct > 0 ? v.chaseMaxAdversePct : cur.chaseMaxAdversePct,
    };
    try { localStorage.setItem(CHASE_KEY, JSON.stringify(next)); } catch {}
    set(next);
  },
  setSide: (side) => set({ side }),
  setOrderType: (orderType) => set({ orderType }),
  setReduceOnly: (reduceOnly) => set({ reduceOnly }),
  toggleFavorite: (coin) => {
    const favs = get().favorites;
    const next = favs.includes(coin)
      ? favs.filter(f => f !== coin)
      : [...favs, coin];
    saveFavorites(next);
    set({ favorites: next });
  },
  isFavorite: (coin) => get().favorites.includes(coin),
}));
