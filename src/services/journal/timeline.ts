import type { JournalNote, JournalTrade } from './types.ts';

export type TimelineEvent =
  | { kind: 'open' | 'close'; t: number; trade: JournalTrade }
  | { kind: 'note'; t: number; note: JournalNote };

const ORDER = { open: 0, note: 1, close: 2 };

/** Trade opens and closes and notes, oldest first. */
export function timelineOf(trades: JournalTrade[], notes: JournalNote[]): TimelineEvent[] {
  const events: TimelineEvent[] = notes.map(note => ({ kind: 'note', t: note.timestamp, note }));
  for (const trade of trades) {
    events.push({ kind: 'open', t: trade.entryTime, trade });
    if (trade.exitTime !== null) events.push({ kind: 'close', t: trade.exitTime, trade });
  }
  return events.sort((a, b) => a.t - b.t || ORDER[a.kind] - ORDER[b.kind]);
}

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** New York calendar day, "YYYY-MM-DD", as on the chart axis. */
export const dayOf = (ms: number): string => DAY.format(ms);
