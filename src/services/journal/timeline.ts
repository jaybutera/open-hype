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

export interface TimelineDay {
  day: string;
  /** Trades opened on an earlier day and still open when this one began. */
  held: JournalTrade[];
  events: TimelineEvent[];
}

const nextDay = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Newest day first: today, every day with an event, and every day a position was held through. */
export function daysOf(trades: JournalTrade[], notes: JournalNote[], now: number): TimelineDay[] {
  const today = dayOf(now);
  const days = new Map<string, TimelineDay>();
  const at = (day: string): TimelineDay => {
    let d = days.get(day);
    if (!d) days.set(day, d = { day, held: [], events: [] });
    return d;
  };
  at(today);
  for (const e of timelineOf(trades, notes)) at(dayOf(e.t)).events.push(e);
  for (const t of trades) {
    const last = t.exitTime === null ? today : dayOf(t.exitTime);
    for (let d = nextDay(dayOf(t.entryTime)); d <= last; d = nextDay(d)) at(d).held.push(t);
  }
  return [...days.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
}
