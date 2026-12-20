import Decimal from 'decimal.js';
import { describe, it, expect } from 'vitest';
import { Chase, DEFAULT_CHASE, hlTick, type ChaseVenue, type ChaseOrderResult } from '../chase.ts';

const D = (x: Decimal.Value) => new Decimal(x);

function fake(pos: number, bid: number, ask: number, maxAdverse = 1) {
  const f = {
    pos: D(pos),
    bid, ask,
    t: 0,
    order: null as null | { oid: string; px: number; size: number; isBuy: boolean },
    calls: [] as string[],
    nextOid: 1,
    moveResult: null as null | ChaseOrderResult,
    closed: false,
  };
  const venue: ChaseVenue = {
    position: async () => f.pos,
    book: () => ({ bid: D(f.bid), ask: D(f.ask) }),
    tick: () => D(1),
    round: px => px.toDecimalPlaces(0),
    place: async (isBuy, px, size) => {
      f.calls.push(`place ${isBuy ? 'buy' : 'sell'} ${px} ${size}`);
      f.order = { oid: String(f.nextOid++), px: px.toNumber(), size: size.toNumber(), isBuy };
      return { kind: 'resting', oid: f.order.oid };
    },
    move: async (oid, isBuy, px, size) => {
      f.calls.push(`move ${oid} ${px} ${size}`);
      if (f.moveResult) return f.moveResult;
      f.order = { oid: String(f.nextOid++), px: px.toNumber(), size: size.toNumber(), isBuy };
      return { kind: 'resting', oid: f.order.oid };
    },
    cancel: async oid => { f.calls.push(`cancel ${oid}`); f.order = null; },
    marketClose: async () => { f.calls.push(`market ${f.pos}`); f.closed = true; f.pos = D(0); return { ok: true, message: 'filled' }; },
    valid: () => true,
  };
  const chase = new Chase('BTC', venue, { ...DEFAULT_CHASE, maxAdverse }, undefined, () => f.t);
  return { f, chase };
}

describe('Chase', () => {
  it('rests a long close at the ask and stays while it is the touch', async () => {
    const { f, chase } = fake(2, 100, 101);
    await chase.step();
    expect(f.calls).toEqual(['place sell 101 2']);
    f.t = 3000;
    await chase.step();
    expect(f.calls).toHaveLength(1);
    expect(chase.state).toMatchObject({ phase: 'chasing', px: '101', remaining: '2' });
  });

  it('closes a short with a buy at the bid', async () => {
    const { f, chase } = fake(-1, 100, 101);
    await chase.step();
    expect(f.calls).toEqual(['place buy 100 1']);
  });

  it('follows the ask down, at most once a second', async () => {
    const { f, chase } = fake(2, 100, 102);
    await chase.step();
    f.ask = 101; f.bid = 99; f.t = 400;
    await chase.step();
    expect(f.calls).toHaveLength(1);
    f.t = 1000;
    await chase.step();
    expect(f.calls[1]).toBe('move 1 101 2');
  });

  it('steps one tick inside the spread after 5s at the touch, only when there is room', async () => {
    const { f, chase } = fake(1, 100, 103);
    await chase.step();
    f.t = 4999; await chase.step();
    expect(f.calls).toHaveLength(1);
    f.t = 5000; await chase.step();
    expect(f.calls[1]).toBe('move 1 102 1');
    // The book now shows our order as the ask.
    f.ask = 102; f.t = 10_000; await chase.step();
    expect(f.calls[2]).toBe('move 2 101 1');
    f.ask = 101; f.t = 15_000; await chase.step();
    // 100 would meet the bid: no further step.
    expect(f.calls).toHaveLength(3);
  });

  it('finishes when the position is gone', async () => {
    const { f, chase } = fake(1, 100, 101);
    await chase.step();
    f.pos = D(0); f.t = 2000;
    expect(await chase.step()).toBe(false);
    expect(chase.state.phase).toBe('filled');
    expect(f.closed).toBe(false);
  });

  it('works the rest after a partial fill', async () => {
    const { f, chase } = fake(3, 100, 101);
    await chase.step();
    f.pos = D(1); f.ask = 100.5; f.bid = 99; f.t = 1600;
    await chase.step();
    expect(chase.state.remaining).toBe('1');
    expect(f.calls[1]).toBe('move 1 100.5 1');
  });

  it('market closes the rest at the time limit', async () => {
    const { f, chase } = fake(2, 100, 101);
    await chase.step();
    f.t = DEFAULT_CHASE.timeoutMs;
    expect(await chase.step()).toBe(false);
    expect(f.calls.slice(1)).toEqual(['cancel 1', 'market 2']);
    expect(chase.state.phase).toBe('market');
  });

  it('market closes once price moves against the position by the limit', async () => {
    const { f, chase } = fake(1, 10_000, 10_001, DEFAULT_CHASE.maxAdverse);
    await chase.step();
    // Mid 10000.5 -> 9997.5 is 0.02999% down: keep chasing.
    f.bid = 9997; f.ask = 9998; f.t = 500;
    expect(await chase.step()).toBe(true);
    // 9996.5 is 0.04% down: give up.
    f.bid = 9996; f.ask = 9997; f.t = 600;
    expect(await chase.step()).toBe(false);
    expect(f.calls.slice(-2)).toEqual(['cancel 1', 'market 1']);
  });

  it('a stop cancels the limit and leaves the position open', async () => {
    const { f, chase } = fake(1, 100, 101);
    await chase.step();
    chase.stop();
    expect(await chase.step()).toBe(false);
    expect(f.calls.slice(1)).toEqual(['cancel 1']);
    expect(chase.state.phase).toBe('stopped');
    expect(f.closed).toBe(false);
  });

  it('a rejected move cancels the old order and places again', async () => {
    const { f, chase } = fake(1, 100, 102);
    await chase.step();
    f.ask = 101; f.bid = 99; f.t = 1000;
    f.moveResult = { kind: 'rejected', message: 'Post only order would have immediately matched' };
    await chase.step();
    expect(f.calls.slice(1)).toEqual(['move 1 101 1', 'cancel 1']);
    f.moveResult = null; f.t = 1100;
    await chase.step();
    expect(f.calls[3]).toBe('place sell 101 1');
  });
});

describe('hlTick', () => {
  it('follows the 5 significant figure and szDecimals rules', () => {
    expect(hlTick(D(98_123), 5).toString()).toBe('1');
    expect(hlTick(D(6_800.5), 2).toString()).toBe('0.1');
    expect(hlTick(D(3.4567), 0).toString()).toBe('0.0001');
    expect(hlTick(D(3.4567), 4).toString()).toBe('0.01');
    expect(hlTick(D(0.012345), 0).toString()).toBe('0.000001');
  });
});
