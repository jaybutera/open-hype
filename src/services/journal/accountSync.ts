import type { PaperAccount, PaperAccountsData } from '../../engine/paper/persistence.ts';

/**
 * Paper accounts live in the browser's local storage; the dev server keeps a
 * copy (journal-store.ts). This decides, before the app starts, what a browser
 * takes from that copy. No store may be imported here: they read local storage
 * as they load, which must happen after the restore.
 */

const ACCOUNTS_KEY = 'hl-paper-accounts';
const REVS_KEY = 'hl-paper-revs';
const CLIENT_KEY = 'hl-client-id';
/** What a browser held before a newer server copy replaced it. */
const REPLACED_KEY = 'hl-paper-accounts-replaced';
const RESTORE_TIMEOUT_MS = 3000;

export interface ServerAccount {
  account: PaperAccount;
  active: boolean;
  /** Counts saves of this account on the server. */
  rev: number;
  /** Browser that saved it last. */
  client: string;
}

type Revs = Record<string, number>;

function readJson<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
}

export const getRevs = (): Revs => readJson<Revs>(REVS_KEY) ?? {};

export function setRev(id: string, rev: number): void {
  localStorage.setItem(REVS_KEY, JSON.stringify({ ...getRevs(), [id]: rev }));
}

export function clientId(): string {
  let id = localStorage.getItem(CLIENT_KEY);
  if (!id) {
    id = `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(CLIENT_KEY, id);
  }
  return id;
}

/** The account every new browser starts with, never used. */
export function isUntouched(a: PaperAccount): boolean {
  return a.name === 'Default' && a.initialBalance === '10000' && a.balance === '10000'
    && !a.fills?.length && !a.openOrders?.length && !a.positions?.length
    && !a.optionPositions?.length && !a.journalEntries?.length;
}

/**
 * What local storage should hold, or null to leave it alone. An empty or unused
 * browser takes every server account. Otherwise only the accounts it already has
 * are updated, and only when another browser saved them since.
 */
export function reconcile(
  local: PaperAccountsData | null, server: ServerAccount[], revs: Revs, me: string,
): { data: PaperAccountsData; revs: Revs } | null {
  if (server.length === 0) return null;
  if (!local?.accounts?.length || local.accounts.every(isUntouched)) {
    return {
      data: { activeAccountId: (server.find(s => s.active) ?? server[0]).account.id, accounts: server.map(s => s.account) },
      revs: Object.fromEntries(server.map(s => [s.account.id, s.rev])),
    };
  }
  const newer = new Map(server.filter(s => s.client !== me && s.rev > (revs[s.account.id] ?? 0)).map(s => [s.account.id, s]));
  if (!local.accounts.some(a => newer.has(a.id))) return null;
  const nextRevs = { ...revs };
  const accounts = local.accounts.map(a => {
    const s = newer.get(a.id);
    if (!s) return a;
    nextRevs[a.id] = s.rev;
    return s.account;
  });
  return { data: { ...local, accounts }, revs: nextRevs };
}

/** Run before the app loads. Without an answer the browser keeps what it has. */
export async function restorePaperAccounts(): Promise<void> {
  try {
    const res = await fetch('/api/journal/accounts', { signal: AbortSignal.timeout(RESTORE_TIMEOUT_MS) });
    if (!res.ok) return;
    const { accounts } = await res.json() as { accounts: ServerAccount[] };
    const local = readJson<PaperAccountsData>(ACCOUNTS_KEY);
    const next = reconcile(local, accounts, getRevs(), clientId());
    if (!next) return;
    if (local?.accounts?.some(a => !isUntouched(a))) localStorage.setItem(REPLACED_KEY, JSON.stringify(local));
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(next.data));
    localStorage.setItem(REVS_KEY, JSON.stringify(next.revs));
  } catch (e) {
    console.warn('[journal] paper accounts not restored from the server', e);
  }
}

/** Changes when something worth saving did. Unrealized PnL moves on every tick and is recomputed on load. */
export function accountVersion(a: PaperAccount, active: boolean): string {
  const last = a.fills[a.fills.length - 1];
  return JSON.stringify([
    active, a.name, a.balance, a.fills.length, last?.id, last?.timestamp,
    a.positions.map(p => ({ ...p, unrealizedPnl: 0 })), a.openOrders, a.optionPositions ?? [],
  ]);
}
