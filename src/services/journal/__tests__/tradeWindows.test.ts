import { describe, it, expect } from 'vitest';
import { buildTradeWindows } from '../tradeWindows.ts';
import type { JournalFill } from '../tradeWindows.ts';

function fill(p: Partial<JournalFill> & { id: string; timestamp: number; coin: string; side: 'buy' | 'sell'; size: string; price: string }): JournalFill {
  return {
    fee: '0', realizedPnl: '0', balanceAfter: '0',
    ...p,
  };
}

describe('buildTradeWindows', () => {
  it('builds a single long round-trip', () => {
    const fills = [
      fill({ id: '1', timestamp: 1000, coin: 'BTC', side: 'buy', size: '1', price: '100' }),
      fill({ id: '2', timestamp: 2000, coin: 'BTC', side: 'sell', size: '1', price: '110', realizedPnl: '10' }),
    ];
    const ws = buildTradeWindows(fills);
    expect(ws).toHaveLength(1);
    expect(ws[0]).toMatchObject({
      coin: 'BTC', direction: 'long', entryTime: 1000, exitTime: 2000,
      entryPx: 100, exitPx: 110, realizedPnl: 10,
    });
  });

  it('leaves a still-open position with null exit', () => {
    const ws = buildTradeWindows([
      fill({ id: '1', timestamp: 1000, coin: 'ETH', side: 'sell', size: '2', price: '50' }),
    ]);
    expect(ws).toHaveLength(1);
    expect(ws[0].direction).toBe('short');
    expect(ws[0].exitTime).toBeNull();
    expect(ws[0].exitPx).toBeNull();
  });

  it('scales in then fully exits as one window', () => {
    const ws = buildTradeWindows([
      fill({ id: '1', timestamp: 1000, coin: 'BTC', side: 'buy', size: '1', price: '100' }),
      fill({ id: '2', timestamp: 1500, coin: 'BTC', side: 'buy', size: '1', price: '102' }),
      fill({ id: '3', timestamp: 2000, coin: 'BTC', side: 'sell', size: '2', price: '110', realizedPnl: '16' }),
    ]);
    expect(ws).toHaveLength(1);
    expect(ws[0].fills).toHaveLength(3);
    expect(ws[0].exitTime).toBe(2000);
  });

  it('splits a direction flip into two windows', () => {
    const ws = buildTradeWindows([
      fill({ id: '1', timestamp: 1000, coin: 'BTC', side: 'buy', size: '1', price: '100' }),
      // sell 2: closes the +1 long and opens a -1 short
      fill({ id: '2', timestamp: 2000, coin: 'BTC', side: 'sell', size: '2', price: '110' }),
      fill({ id: '3', timestamp: 3000, coin: 'BTC', side: 'buy', size: '1', price: '105' }),
    ]);
    expect(ws).toHaveLength(2);
    expect(ws[0]).toMatchObject({ direction: 'long', entryTime: 1000, exitTime: 2000 });
    expect(ws[1]).toMatchObject({ direction: 'short', entryTime: 2000, exitTime: 3000 });
  });

  it('keeps separate coins independent', () => {
    const ws = buildTradeWindows([
      fill({ id: '1', timestamp: 1000, coin: 'BTC', side: 'buy', size: '1', price: '100' }),
      fill({ id: '2', timestamp: 1100, coin: 'ETH', side: 'buy', size: '1', price: '50' }),
      fill({ id: '3', timestamp: 2000, coin: 'BTC', side: 'sell', size: '1', price: '110' }),
    ]);
    expect(ws).toHaveLength(2);
    const eth = ws.find(w => w.coin === 'ETH')!;
    expect(eth.exitTime).toBeNull();
  });

  it('excludes option fills', () => {
    const ws = buildTradeWindows([
      fill({ id: '1', timestamp: 1000, coin: 'BTC-C-100', side: 'buy', size: '1', price: '2', kind: 'option-open', spreadId: 's1' }),
    ]);
    expect(ws).toHaveLength(0);
  });
});

describe('trade figures', () => {
  it('weights entry and exit by size and splits a flip fee between both trades', () => {
    const [a, b] = buildTradeWindows([
      fill({ id: '1', timestamp: 1, coin: 'BTC', side: 'buy', size: '1', price: '100', fee: '1' }),
      fill({ id: '2', timestamp: 2, coin: 'BTC', side: 'buy', size: '3', price: '104', fee: '1' }),
      fill({ id: '3', timestamp: 3, coin: 'BTC', side: 'sell', size: '5', price: '110', fee: '5', realizedPnl: '28' }),
    ]);
    expect(a).toMatchObject({ avgEntryPx: 103, avgExitPx: 110, maxSize: 4, realizedPnl: 28, fees: 6, exitTime: 3 });
    expect(b).toMatchObject({ direction: 'short', maxSize: 1, realizedPnl: 0, fees: 1, exitTime: null });
  });

  it('reads a position opened before the first fill from startPosition', () => {
    const ws = buildTradeWindows([
      fill({ id: '1', timestamp: 1, coin: 'ETH', side: 'sell', size: '2', price: '110', realizedPnl: '20', startPosition: '5' }),
      fill({ id: '2', timestamp: 2, coin: 'ETH', side: 'sell', size: '3', price: '120', realizedPnl: '60', startPosition: '3' }),
      fill({ id: '3', timestamp: 3, coin: 'ETH', side: 'sell', size: '1', price: '130', startPosition: '0' }),
    ]);
    expect(ws).toHaveLength(2);
    expect(ws[0]).toMatchObject({ direction: 'long', partial: true, entryPx: 100, maxSize: 5, exitTime: 2, realizedPnl: 80 });
    expect(ws[1]).toMatchObject({ direction: 'short', exitTime: null });
    expect(ws[1].partial).toBeUndefined();
  });

  it('ends a trade whose closing fill is missing', () => {
    const ws = buildTradeWindows([
      fill({ id: '1', timestamp: 1, coin: 'ETH', side: 'buy', size: '2', price: '100', startPosition: '0' }),
      fill({ id: '2', timestamp: 9, coin: 'ETH', side: 'buy', size: '1', price: '90', startPosition: '0' }),
    ]);
    expect(ws).toHaveLength(2);
    expect(ws[0]).toMatchObject({ exitTime: 1, partial: true });
    expect(ws[1]).toMatchObject({ entryTime: 9, exitTime: null });
  });
});
