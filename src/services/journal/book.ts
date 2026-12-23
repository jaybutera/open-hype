import { buildTradeWindows, type JournalFill } from './tradeWindows.ts';
import type { PaperAccount } from '../../engine/paper/persistence.ts';
import type { BookInfo, JournalNote, JournalTrade, JournalView } from './types.ts';

/** Journal logic shared by the dev server and its tests: no file, network or browser access. */

export class JournalError extends Error {}

export interface StoredBook extends BookInfo {
  address?: string;
  network?: 'mainnet' | 'testnet';
  fills: JournalFill[];
  /** Paper: the rest of the account, so an empty browser can be given it back. Gone once deleted there. */
  account?: Omit<PaperAccount, 'fills' | 'journalEntries'>;
  active?: boolean;
  rev?: number;
  client?: string;
  /** Deleted by the user: its trades stay in the journal, the account is not handed out again. */
  closed?: boolean;
}

export interface NoteInput {
  text?: unknown;
  timestamp?: unknown;
  coin?: unknown;
  book?: unknown;
  tradeId?: unknown;
  scope?: unknown;
}

const MAX_TEXT = 20_000;
/** A note written in the seconds around an entry still belongs to that entry. */
const ENTRY_SLACK_MS = 5000;

export function tradeIdOf(book: string, coin: string, entryTime: number): string {
  return `${book}/${coin}@${entryTime}`;
}

export function tradesOf(books: StoredBook[]): JournalTrade[] {
  return books
    .flatMap(b => buildTradeWindows(b.fills).map(w => ({
      ...w, id: tradeIdOf(b.id, w.coin, w.entryTime), book: b.id, mode: b.mode,
    })))
    .sort((a, b) => b.entryTime - a.entryTime);
}

function tradeFor(note: JournalNote, trades: JournalTrade[]): JournalTrade | undefined {
  if (note.scope === 'general') return undefined;
  if (note.tradeId) return trades.find(t => t.id === note.tradeId);
  if (note.scope === 'trade') {
    // trades are newest first
    return trades.find(t => t.book === note.book && t.coin === note.coin && t.entryTime <= note.timestamp + ENTRY_SLACK_MS);
  }
  const during = trades.filter(t =>
    (!note.coin || t.coin === note.coin) && t.entryTime <= note.timestamp && (t.exitTime === null || note.timestamp <= t.exitTime));
  // The old journal showed only its own paper account's trades, so a note stays where the user saw it.
  return during.find(t => t.book === note.book) ?? during.find(t => t.mode === 'live');
}

export function composeJournal(books: StoredBook[], notes: JournalNote[]): JournalView {
  const trades = tradesOf(books);
  const general: JournalNote[] = [];
  for (const n of notes) (tradeFor(n, trades)?.notes ?? general).push(n);
  for (const t of trades) t.notes.sort((a, b) => a.timestamp - b.timestamp);
  general.sort((a, b) => b.timestamp - a.timestamp);
  return {
    books: books.map(({ id, mode, name, syncedAt, error }) => ({ id, mode, name, syncedAt, ...(error ? { error } : {}) })),
    trades,
    general,
  };
}

function cleanText(v: unknown): string {
  const text = typeof v === 'string' ? v.trim() : '';
  if (!text) throw new JournalError('text: a non-empty string is required');
  if (text.length > MAX_TEXT) throw new JournalError(`text: at most ${MAX_TEXT} characters`);
  return text;
}

function knownTrade(id: unknown, trades: JournalTrade[]): JournalTrade {
  const t = trades.find(x => x.id === id);
  if (!t) throw new JournalError(`tradeId: no trade ${JSON.stringify(id)}`);
  return t;
}

export function makeNote(input: NoteInput, trades: JournalTrade[], id: string, now: number): JournalNote {
  const text = cleanText(input.text);
  const timestamp = input.timestamp === undefined ? now : input.timestamp;
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) throw new JournalError('timestamp: UTC ms');
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const coin = str(input.coin);
  const book = str(input.book);
  if (input.tradeId != null) {
    const t = knownTrade(input.tradeId, trades);
    return { id, timestamp, text, scope: 'trade', coin: t.coin, book: t.book, tradeId: t.id };
  }
  if (input.scope === 'trade') {
    if (!coin || !book) throw new JournalError('scope "trade" needs a tradeId, or book and coin');
    return { id, timestamp, text, scope: 'trade', coin, book };
  }
  if (input.scope !== undefined && input.scope !== 'general') throw new JournalError('scope: "general" or "trade"');
  return { id, timestamp, text, scope: 'general', ...(coin ? { coin } : {}) };
}

/** Change a note's text, or move it: `tradeId` a trade's id, or null for the general journal. */
export function editNote(note: JournalNote, patch: NoteInput, trades: JournalTrade[], now: number): JournalNote {
  let next = { ...note };
  if (patch.text !== undefined) next = { ...next, text: cleanText(patch.text), editedAt: now };
  if (patch.tradeId === null) {
    next.scope = 'general';
    delete next.tradeId;
    delete next.book;
  } else if (patch.tradeId !== undefined) {
    const t = knownTrade(patch.tradeId, trades);
    next = { ...next, scope: 'trade', tradeId: t.id, book: t.book, coin: t.coin };
  }
  return next;
}

/** Notes of the old browser-only journal, minus the ones already here or deleted here since. */
export function importNotes(raw: unknown, book: string, have: JournalNote[], deleted: string[]): JournalNote[] {
  if (!Array.isArray(raw)) return [];
  const skip = new Set([...deleted, ...have.map(n => n.id)]);
  const out: JournalNote[] = [];
  for (const e of raw as Record<string, unknown>[]) {
    if (typeof e?.id !== 'string' || skip.has(e.id)) continue;
    if (typeof e.text !== 'string' || !e.text.trim() || typeof e.timestamp !== 'number') continue;
    skip.add(e.id);
    out.push({ id: e.id, timestamp: e.timestamp, text: e.text, scope: 'auto', book, ...(typeof e.coin === 'string' ? { coin: e.coin } : {}) });
  }
  return out;
}

export interface RawLiveFill {
  coin: string; px: string; sz: string; side: 'A' | 'B'; time: number; startPosition: string; dir: string;
  closedPnl: string; fee: string; feeToken: string; tid: number;
}

/** Perp fills only: spot coins are "@107" or "PURR/USDC" and have no position to open or close. */
export function liveFillsToLedger(raw: RawLiveFill[]): JournalFill[] {
  return raw
    .filter(f => !/^[@#]|\//.test(f.coin))
    .map(f => ({
      id: String(f.tid), timestamp: f.time, coin: f.coin, side: f.side === 'B' ? 'buy' as const : 'sell' as const,
      size: f.sz, price: f.px, fee: f.feeToken === 'USDC' ? f.fee : '0', realizedPnl: f.closedPnl, balanceAfter: '',
      dir: f.dir, startPosition: f.startPosition,
    }));
}

export interface JournalFilter {
  from?: number;
  to?: number;
  coin?: string;
  mode?: string;
  book?: string;
  /** Most recent trades and general notes to keep, each. */
  limit?: number;
}

/** A trade is in the window when it was open during it, or has a note written in it. */
export function filterJournal(view: JournalView, f: JournalFilter): JournalView {
  const from = f.from ?? -Infinity;
  const to = f.to ?? Infinity;
  const inWindow = (n: JournalNote) => n.timestamp >= from && n.timestamp <= to;
  const max = f.limit ?? Infinity;
  return {
    books: view.books,
    trades: view.trades.filter(t =>
      (!f.coin || t.coin === f.coin) && (!f.mode || t.mode === f.mode) && (!f.book || t.book === f.book)
      && ((t.entryTime <= to && (t.exitTime ?? Infinity) >= from) || t.notes.some(inWindow))).slice(0, max),
    general: view.general.filter(n => inWindow(n) && (!f.coin || !n.coin || n.coin === f.coin)).slice(0, max),
  };
}
