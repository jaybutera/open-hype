import type { TradeWindow } from './tradeWindows.ts';

/**
 * Where a note belongs.
 *   general: the day's running journal, tied to no trade.
 *   trade:   a trade. `tradeId` names it; without one it is the latest trade of `book` + `coin`
 *            opened by the note's time (written from the chart, before the fill may be known here).
 *   auto:    imported from the old browser-only journal, which kept no link; matched by time.
 */
export type NoteScope = 'general' | 'trade' | 'auto';

export interface JournalNote {
  id: string;
  /** Chart time in ms: now, or the replay clock in a replay. */
  timestamp: number;
  text: string;
  scope: NoteScope;
  /** Asset on the chart when it was written. */
  coin?: string;
  book?: string;
  tradeId?: string;
  editedAt?: number;
}

/** One account's trades: `paper:<account id>` or `live:<address>` (`live-testnet:<address>`). */
export interface BookInfo {
  id: string;
  mode: 'paper' | 'live';
  name: string;
  /** When its fills were last read; for live books, from Hyperliquid. */
  syncedAt: number | null;
  /** Why the last read of a live book failed; its trades are then as of syncedAt. */
  error?: string;
}

export interface JournalTrade extends TradeWindow {
  book: string;
  mode: 'paper' | 'live';
}

export interface JournalView {
  books: BookInfo[];
  /** Newest entry first. */
  trades: JournalTrade[];
  /** Newest first. */
  general: JournalNote[];
}
