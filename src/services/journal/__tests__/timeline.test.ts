import { expect, it } from 'vitest';
import { dayOf, timelineOf } from '../timeline.ts';
import type { JournalNote, JournalTrade } from '../types.ts';

it('merges notes with opens and closes, oldest first', () => {
  const trade = (id: string, entryTime: number, exitTime: number | null) => ({ id, entryTime, exitTime }) as JournalTrade;
  const note = (id: string, timestamp: number): JournalNote => ({ id, timestamp, text: id });
  const got = timelineOf([trade('b', 50, null), trade('a', 10, 30)], [note('n2', 30), note('n1', 5)]);
  expect(got.map(e => (e.kind === 'note' ? e.note.id : `${e.kind} ${e.trade.id}`))).toEqual(['n1', 'open a', 'n2', 'close a', 'open b']);
});

it('days are New York days', () => {
  expect(dayOf(Date.parse('2026-12-23T04:59:00Z'))).toBe('2026-12-22');
  expect(dayOf(Date.parse('2026-07-01T04:00:00Z'))).toBe('2026-07-01');
});
