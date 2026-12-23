import { expect, it } from 'vitest';
import { dayOf, daysOf, timelineOf } from '../timeline.ts';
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

it('lists today, days with events and days a position was held through, newest first', () => {
  const t = (id: string, entry: string, exit: string | null) =>
    ({ id, entryTime: Date.parse(entry), exitTime: exit && Date.parse(exit) }) as JournalTrade;
  const days = daysOf(
    [t('open', '2026-12-21T15:00:00Z', null), t('closed', '2026-12-17T15:00:00Z', '2026-12-18T15:00:00Z')],
    [], Date.parse('2026-12-23T15:00:00Z'),
  );
  expect(days.map(d => [d.day, d.held.map(x => x.id), d.events.map(e => e.kind)])).toEqual([
    ['2026-12-23', ['open'], []],
    ['2026-12-22', ['open'], []],
    ['2026-12-21', [], ['open']],
    ['2026-12-18', ['closed'], ['close']],
    ['2026-12-17', [], ['open']],
  ]);
});
