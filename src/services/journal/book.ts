import { buildTradeWindows, type JournalFill } from './tradeWindows.ts';
import type { PaperAccount } from '../../engine/paper/persistence.ts';
import type { BookInfo, JournalNote, JournalTrade, JournalView, NotePosition } from './types.ts';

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
  interval?: unknown;
  positions?: unknown;
  replay?: unknown;
}

const MAX_TEXT = 20_000;
/** Notes written this long before the entry and after the exit are shown with the trade. */
export const BEFORE_MS = 5 * 60_000;
export const AFTER_MS = 15 * 60_000;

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

/**
 * The trades a note is shown with. One written on a trade's page is on that trade only. Any other
 * goes by time, whatever asset it was about: the trades of its account open at that moment, or, when
 * flat, the ones just closed or about to open.
 */
function tradesFor(note: JournalNote, trades: JournalTrade[]): JournalTrade[] {
  if (note.tradeId) return trades.filter(t => t.id === note.tradeId);
  const mine = trades.filter(t => !note.book || t.book === note.book);
  const at = note.timestamp;
  const during = mine.filter(t => t.entryTime <= at && (t.exitTime === null || at <= t.exitTime));
  if (during.length) return during;
  return mine.filter(t => t.entryTime - BEFORE_MS <= at && (t.exitTime === null || at <= t.exitTime + AFTER_MS));
}

export function composeJournal(books: StoredBook[], stored: JournalNote[]): JournalView {
  const trades = tradesOf(books);
  const notes = [...stored].sort((a, b) => b.timestamp - a.timestamp);
  for (const n of notes) for (const t of tradesFor(n, trades)) t.notes.unshift(n);
  return {
    books: books.map(({ id, mode, name, syncedAt, error }) => ({ id, mode, name, syncedAt, ...(error ? { error } : {}) })),
    trades,
    notes,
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
  const interval = str(input.interval);
  const book = str(input.book);
  return {
    id, timestamp, text,
    ...(coin ? { coin } : {}),
    ...(interval ? { interval } : {}),
    ...(book ? { book } : {}),
    ...(input.positions === undefined ? {} : { positions: cleanPositions(input.positions) }),
    ...(input.replay === true ? { replay: true } : {}),
    ...(input.tradeId == null ? {} : { tradeId: knownTrade(input.tradeId, trades).id }),
  };
}

function cleanPositions(v: unknown): NotePosition[] {
  const bad = () => new JournalError('positions: a list of { coin, side: "long" | "short", size, entryPx }');
  if (!Array.isArray(v)) throw bad();
  return v.map(p => {
    if (typeof p?.coin !== 'string' || (p.side !== 'long' && p.side !== 'short') || !Number.isFinite(p.size) || !Number.isFinite(p.entryPx)) throw bad();
    return { coin: p.coin, side: p.side, size: p.size, entryPx: p.entryPx };
  });
}

/** Change a note's text, or its link: `tradeId` a trade's id, or null to go by time again. */
export function editNote(note: JournalNote, patch: NoteInput, trades: JournalTrade[], now: number): JournalNote {
  const next = { ...note };
  if (patch.text !== undefined) { next.text = cleanText(patch.text); next.editedAt = now; }
  if (patch.tradeId === null) delete next.tradeId;
  else if (patch.tradeId !== undefined) next.tradeId = knownTrade(patch.tradeId, trades).id;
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
    out.push({ id: e.id, timestamp: e.timestamp, text: e.text, book, ...(typeof e.coin === 'string' ? { coin: e.coin } : {}) });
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
  /** Most recent trades and notes to keep, each. */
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
    notes: view.notes.filter(n =>
      inWindow(n) && (!f.coin || !n.coin || n.coin === f.coin)
      && (!f.mode || !n.book || n.book.startsWith(f.mode)) && (!f.book || !n.book || n.book === f.book)).slice(0, max),
  };
}
