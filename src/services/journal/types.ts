import type { TradeWindow } from './tradeWindows.ts';

/** An open position at the moment a note was written. */
export interface NotePosition { coin: string; side: 'long' | 'short'; size: number; entryPx: number }

/**
 * What was written, when, and what was on screen. Nothing here says how to group notes: views
 * work that out from the times. The one stored link is `tradeId`, set when the user writes on
 * a trade's own page, which may be days after it.
 */
export interface JournalNote {
  id: string;
  /** Chart time in ms: now, or the replay clock in a replay. */
  timestamp: number;
  text: string;
  /** Asset and interval on the chart. */
  coin?: string;
  interval?: string;
  /** Account being traded. */
  book?: string;
  /** Open positions of that account; absent on notes from before this was recorded. */
  positions?: NotePosition[];
  replay?: boolean;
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
  /** Newest entry first. `notes` of a trade are worked out from the times, so one note can be on two trades. */
  trades: JournalTrade[];
  /** Every note, newest first. */
  notes: JournalNote[];
}
