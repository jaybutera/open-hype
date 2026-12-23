import { create } from 'zustand';
import { NETWORK } from '../services/hl/network.ts';
import type { JournalNote, JournalTrade, JournalView } from '../services/journal/types.ts';
import { accountVersion, clientId, getRevs, setRev } from '../services/journal/accountSync.ts';
import { useSettingsStore } from './useSettingsStore.ts';
import { usePaperAccountsStore } from './usePaperAccountsStore.ts';
import { selectActiveAccount, useWalletStore } from './useWalletStore.ts';

/** Page side of the journal on the dev server (vite-journal-plugin.ts). */

export const paperBookId = (accountId: string) => `paper:${accountId}`;
export const liveBookId = (address: string) =>
  `${NETWORK === 'testnet' ? 'live-testnet' : 'live'}:${address.toLowerCase()}`;

interface NewNote {
  text: string;
  timestamp: number;
  coin?: string;
  book?: string;
  tradeId?: string;
  scope?: 'general' | 'trade';
}

interface JournalStore extends JournalView {
  loaded: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** These reject when the server did not save, so the caller can keep the text. */
  add: (note: NewNote) => Promise<void>;
  edit: (id: string, patch: { text?: string; tradeId?: string | null }) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

class HttpError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`/api/journal${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('the dev server did not answer');
  }
  const json = await res.json().catch(() => null) as { error?: string } | null;
  if (!res.ok || !json) throw new HttpError(json?.error ?? `the dev server answered ${res.status}`, res.status);
  return json;
}

/** Keep the object of a trade that did not change, so its chart is not reloaded on every poll. */
export function reuseTrades(prev: JournalTrade[], next: JournalTrade[]): JournalTrade[] {
  const known = new Map(prev.map(t => [t.id, t]));
  return next.map(t => {
    const old = known.get(t.id);
    return old && JSON.stringify(old) === JSON.stringify(t) ? old : t;
  });
}

let seq = 0;

export const useJournalStore = create<JournalStore>((set, get) => {
  const change = async (method: string, path: string, body?: unknown) => {
    await call(method, path, body);
    await get().refresh();
  };
  return {
    books: [], trades: [], general: [] as JournalNote[], loaded: false, error: null,
    refresh: async () => {
      const mine = ++seq;
      try {
        const v = await call('GET', '') as JournalView;
        // A slower, older answer must not undo a newer one.
        if (mine === seq) set({ books: v.books, trades: reuseTrades(get().trades, v.trades), general: v.general, loaded: true, error: null });
      } catch (e) {
        if (mine === seq) set({ error: (e as Error).message });
      }
    },
    add: note => change('POST', '/notes', note),
    edit: (id, patch) => change('PATCH', `/notes?id=${encodeURIComponent(id)}`, patch),
    remove: id => change('DELETE', `/notes?id=${encodeURIComponent(id)}`),
  };
});

const SYNC_DELAY_MS = 1000;
const RETRY_MS = 15_000;

/** Report paper accounts and the live address to the server, on load and whenever they change. */
export function startJournalSync(): () => void {
  const hot = import.meta.hot;
  if (!hot) return () => {};
  const sent = new Map<string, string>();
  const deleted = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  const run = async () => {
    if (running) return schedule(SYNC_DELAY_MS);
    running = true;
    let failed = false;
    const post = async (key: string, version: string, body: unknown) => {
      if (sent.get(key) === version) return;
      try {
        const r = await call('POST', '/sync', body) as { rev?: number };
        if (r.rev !== undefined) setRev(key, r.rev);
        sent.set(key, version);
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 409)) { failed = true; return; }
        // Another browser traded this account. Loading the page takes its copy (accountSync.ts);
        // while trading live that waits, since a reload drops the page out of live mode.
        if (useSettingsStore.getState().mode === 'paper') window.location.reload();
        else sent.set(key, version);
      }
    };
    for (const id of deleted) {
      try { await call('POST', '/sync', { mode: 'paper', id, closed: true }); deleted.delete(id); } catch { failed = true; }
    }
    const { accounts, activeAccountId } = usePaperAccountsStore.getState();
    for (const a of accounts) {
      const { fills, journalEntries, ...account } = a;
      const active = a.id === activeAccountId;
      await post(a.id, accountVersion(a, active), {
        mode: 'paper', id: a.id, name: a.name, fills, notes: journalEntries ?? [],
        account, active, base: getRevs()[a.id] ?? 0, client: clientId(),
      });
    }
    const address = selectActiveAccount(useWalletStore.getState());
    if (address) await post(address, NETWORK, { mode: 'live', address, network: NETWORK });
    running = false;
    if (failed) schedule(RETRY_MS);
  };
  const schedule = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), ms);
  };

  // Price ticks also touch the accounts; do not let them keep pushing the timer back.
  let pending = false;
  const scheduleOnce = () => {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; void run(); }, SYNC_DELAY_MS);
  };
  schedule(0);
  const offPaper = usePaperAccountsStore.subscribe((s, p) => {
    if (s.accounts.length < p.accounts.length) {
      for (const a of p.accounts) if (!s.accounts.some(x => x.id === a.id)) deleted.add(a.id);
    }
    if (s.accounts !== p.accounts || s.activeAccountId !== p.activeAccountId) scheduleOnce();
  });
  const offWallet = useWalletStore.subscribe((s, p) => { if (selectActiveAccount(s) !== selectActiveAccount(p)) scheduleOnce(); });
  const onChanged = () => { if (useJournalStore.getState().loaded) void useJournalStore.getState().refresh(); };
  hot.on('hl-journal:changed', onChanged);
  return () => { clearTimeout(timer); offPaper(); offWallet(); hot.off('hl-journal:changed', onChanged); };
}
