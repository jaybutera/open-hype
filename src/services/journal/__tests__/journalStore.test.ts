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

  it('a general note stays general even while a trade on its coin is open', async () => {
    const s = await withTrades();
    s.add({ text: ' flat thoughts ', coin: 'HYPE', timestamp: 12_000 });
    expect(s.view().general.map(n => n.text)).toEqual(['flat thoughts']);
    expect(notesOf(s, second)).toEqual([]);
  });

  it('a trade note goes to the trade open at its time, also when saved just after the exit', async () => {
    const s = await withTrades();
    s.add({ text: 'late', scope: 'trade', book: LIVE, coin: 'HYPE', timestamp: 2100 });
    s.add({ text: 'now', scope: 'trade', book: LIVE, coin: 'HYPE', timestamp: 11_000 });
    expect(notesOf(s, first)).toEqual(['late']);
    expect(notesOf(s, second)).toEqual(['now']);
  });

  it('adds to a closed trade by id, moves, edits and deletes, and keeps it all on disk', async () => {
    const s = await withTrades();
    const n = s.add({ text: 'hindsight', tradeId: first, timestamp: 99_000 });
    expect(notesOf(s, first)).toEqual(['hindsight']);
    s.edit(n.id, { tradeId: null });
    expect(s.view().general).toHaveLength(1);
    s.edit(n.id, { tradeId: second, text: 'moved' });
    expect(notesOf(open(), second)).toEqual(['moved']);
    s.remove(n.id);
    expect(notesOf(open(), second)).toEqual([]);
  });

  it('refuses empty text and unknown trades', async () => {
    const s = await withTrades();
    expect(() => s.add({ text: '  ' })).toThrow('text');
    expect(() => s.add({ text: 'x', tradeId: 'nope' })).toThrow('no trade');
    expect(s.edit('nope', { text: 'x' })).toBeNull();
  });

  it('imports old notes once, keeps them on the paper trade they were on, and does not bring back a deleted one', async () => {
    const s = await withTrades();
    const paper = {
      mode: 'paper', id: 'pa', name: 'Default', fills: [paperFill('p1', 1400, 'buy'), paperFill('p2', 3500, 'sell')],
      notes: [{ id: 'a', timestamp: 1500, text: 'both open', coin: 'HYPE' }, { id: 'd', timestamp: 1200, text: 'live only', coin: 'HYPE' }, { id: 'b', timestamp: 3000, text: 'paper one', coin: 'HYPE' }, { id: 'c', timestamp: 100, text: 'flat', coin: 'HYPE' }],
    };
    s.sync(paper);
    expect(notesOf(s, first)).toEqual(['live only']);
    expect(notesOf(s, 'paper:pa/HYPE@1400')).toEqual(['both open', 'paper one']);
    expect(s.view().general.map(n => n.text)).toEqual(['flat']);
    s.remove('b');
    s.sync(paper);
    expect(notesOf(s, 'paper:pa/HYPE@1400')).toEqual(['both open']);
    expect(s.view().general).toHaveLength(1);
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
    expect(v.general).toEqual([]);
    expect(filterJournal(s.view(), { mode: 'paper' }).trades).toEqual([]);
  });
});
