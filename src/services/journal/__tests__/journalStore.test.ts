import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JournalStore } from '../../../../journal-store.ts';
import { filterJournal, type RawLiveFill } from '../book.ts';

const ADDR = '0x' + 'ab'.repeat(20);
const LIVE = `live:${ADDR}`;

let tid = 0;
const raw = (time: number, side: 'A' | 'B', sz: string, startPosition: string, over: Partial<RawLiveFill> = {}): RawLiveFill => ({
  coin: 'HYPE', px: '65', sz, side, time, startPosition, dir: '', closedPnl: '0', fee: '0.1', feeToken: 'USDC', tid: ++tid, ...over,
});
const paperFill = (id: string, timestamp: number, side: 'buy' | 'sell', coin = 'HYPE') =>
  ({ id, timestamp, coin, side, size: '1', price: '65', fee: '0', realizedPnl: '0', balanceAfter: '0' });

let dir: string;
let exchange: RawLiveFill[];
let calls: number[];
const open = () => new JournalStore(join(dir, 'n.json'), join(dir, 'f.json'), () => {}, async (_n, _a, start) => {
  calls.push(start);
  return exchange.filter(f => f.time >= start).slice(0, 3).map(f => ({ ...f }));
});

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'journal-')); exchange = []; calls = []; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('live trades', () => {
  it('pages through fills, drops spot, and survives a restart', async () => {
    exchange = [raw(1000, 'B', '1', '0'), raw(2000, 'B', '1', '1'), raw(2500, 'B', '9', '0', { coin: '@107' }), raw(3000, 'A', '2', '2'), raw(4000, 'A', '1', '0')];
    const s = open();
    s.sync({ mode: 'live', address: ADDR, network: 'mainnet' });
    await s.refreshLive();
    const check = (st: JournalStore) => expect(st.view().trades.map(t => [t.coin, t.direction, t.entryTime, t.exitTime, t.fills.length]))
      .toEqual([['HYPE', 'short', 4000, null, 1], ['HYPE', 'long', 1000, 3000, 3]]);
    check(s);
    check(open());
  });

  it('does not ask Hyperliquid again within the cache time', async () => {
    exchange = [raw(1000, 'B', '1', '0')];
    const s = open();
    s.sync({ mode: 'live', address: ADDR });
    await Promise.all([s.refreshLive(), s.refreshLive()]);
    const n = calls.length;
    await s.refreshLive();
    expect(calls.length).toBe(n);
  });

  it('keeps known trades and names the error when Hyperliquid fails', async () => {
    exchange = [raw(1000, 'B', '1', '0')];
    let s = open();
    s.sync({ mode: 'live', address: ADDR });
    await s.refreshLive();
    s = new JournalStore(join(dir, 'n.json'), join(dir, 'f.json'), () => {}, async () => { throw new Error('down'); });
    await s.refreshLive();
    expect(s.view().trades).toHaveLength(1);
    expect(s.view().books[0].error).toBe('down');
  });
});

describe('notes', () => {
  async function withTrades() {
    exchange = [raw(1000, 'B', '1', '0'), raw(2000, 'A', '1', '1'), raw(10_000, 'B', '1', '0')];
    const s = open();
    s.sync({ mode: 'live', address: ADDR });
    await s.refreshLive();
    return s;
  }
  const first = `${LIVE}/HYPE@1000`;
  const second = `${LIVE}/HYPE@10000`;
  const notesOf = (s: JournalStore, id: string) => s.view().trades.find(t => t.id === id)!.notes.map(n => n.text);

  const MIN = 60_000;
  /** Long 100m to 200m, then an open one from 210m. */
  async function spaced() {
    exchange = [raw(100 * MIN, 'B', '1', '0'), raw(200 * MIN, 'A', '1', '1'), raw(210 * MIN, 'B', '1', '0')];
    const s = open();
    s.sync({ mode: 'live', address: ADDR });
    await s.refreshLive();
    return s;
  }

  it('shows a note with the trade open at its time, whatever asset it is about', async () => {
    const s = await spaced();
    s.add({ text: 'btc heavy', coin: 'BTC', book: LIVE, timestamp: 150 * MIN });
    s.add({ text: 'paper thought', coin: 'HYPE', book: 'paper:x', timestamp: 150 * MIN });
    expect(notesOf(s, `${LIVE}/HYPE@${100 * MIN}`)).toEqual(['btc heavy']);
    expect(s.view().notes).toHaveLength(2);
  });

  it('while flat, shows it with the trade just closed or about to open', async () => {
    const s = await spaced();
    const [a, b] = [`${LIVE}/HYPE@${100 * MIN}`, `${LIVE}/HYPE@${210 * MIN}`];
    for (const m of [94, 96, 203, 206, 211]) s.add({ text: String(m), book: LIVE, timestamp: m * MIN });
    expect(notesOf(s, a)).toEqual(['96', '203', '206']);
    expect(notesOf(s, b)).toEqual(['206', '211']);
  });

  it('keeps the context of a note and rejects a broken one', async () => {
    const s = await spaced();
    const positions = [{ coin: 'HYPE', side: 'long', size: 1, entryPx: 65 }];
    s.add({ text: 'x', coin: 'BTC', interval: '5m', book: LIVE, positions, timestamp: 1 });
    expect(open().view().notes[0]).toMatchObject({ coin: 'BTC', interval: '5m', book: LIVE, positions });
    expect(() => s.add({ text: 'x', positions: [{ coin: 1 }] })).toThrow('positions');
  });

  it('a note written on a trade stays on that trade only, and can be edited, unlinked and deleted', async () => {
    const s = await withTrades();
    const n = s.add({ text: 'hindsight', tradeId: first, book: LIVE, timestamp: 99_000 });
    expect(notesOf(s, first)).toEqual(['hindsight']);
    expect(notesOf(s, second)).toEqual([]);
    s.edit(n.id, { tradeId: null, text: 'by time' });
    expect(notesOf(open(), second)).toEqual(['by time']);
    s.remove(n.id);
    expect(open().view().notes).toEqual([]);
  });

  it('refuses empty text and unknown trades', async () => {
    const s = await withTrades();
    expect(() => s.add({ text: '  ' })).toThrow('text');
    expect(() => s.add({ text: 'x', tradeId: 'nope' })).toThrow('no trade');
    expect(s.edit('nope', { text: 'x' })).toBeNull();
  });

  it('imports old notes once on their own account, and does not bring back a deleted one', async () => {
    const s = await withTrades();
    const paper = {
      mode: 'paper', id: 'pa', name: 'Default', fills: [paperFill('p1', 1400, 'buy')],
      notes: [{ id: 'a', timestamp: 1500, text: 'one', coin: 'HYPE' }, { id: 'b', timestamp: 3000, text: 'two', coin: 'HYPE' }],
    };
    s.sync(paper);
    expect(notesOf(s, first)).toEqual([]);
    expect(notesOf(s, 'paper:pa/HYPE@1400')).toEqual(['one', 'two']);
    s.remove('b');
    s.sync({ ...paper, client: '' });
    expect(notesOf(s, 'paper:pa/HYPE@1400')).toEqual(['one']);
  });

  it('sets an unreadable file aside instead of overwriting it', () => {
    writeFileSync(join(dir, 'n.json'), '{broken');
    open().add({ text: 'x' });
    expect(readdirSync(dir).some(f => f.startsWith('n.json.corrupt-'))).toBe(true);
  });

  it('filters by time and keeps a trade with a later note in the window', async () => {
    const s = await withTrades();
    s.add({ text: 'review', tradeId: first, timestamp: 5000 });
    s.add({ text: 'g', timestamp: 7000 });
    const v = filterJournal(s.view(), { from: 4000, to: 6000 });
    expect(v.trades.map(t => t.id)).toEqual([first]);
    expect(v.notes.map(n => n.text)).toEqual(['review']);
    expect(filterJournal(s.view(), { mode: 'paper' }).trades).toEqual([]);
  });
});
