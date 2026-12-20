import { describe, it, expect, beforeEach } from 'vitest';
import { PaperEngine } from '../PaperEngine.ts';

const M = 0.00015;
const T = 0.00045;

let engine: PaperEngine;

function longBtc() {
  engine.loadState({
    balance: '100000',
    positions: [{ coin: 'BTC', szi: '1', entryPx: '100000', unrealizedPnl: '0', realizedPnl: '0', marginUsed: '10000' }],
    openOrders: [],
    fills: [],
  });
}

const makerTp = (extra: Record<string, unknown> = {}) => engine.placeOrder({
  coin: 'BTC', side: 'sell', price: '101000', size: '1', reduceOnly: true,
  orderType: { trigger: { isMarket: false, triggerPx: '100980', tpsl: 'tp' } }, ...extra,
});
const fills = () => engine.getFills();

beforeEach(() => {
  engine = new PaperEngine({ initialBalance: '100000', leverage: 10 });
});

describe('maker TP on paper', () => {
  it('rests a limit at the TP once the trigger is reached, and fills it as maker', () => {
    longBtc();
    expect(makerTp().success).toBe(true);
    engine.onPriceUpdate('BTC', '100900');
    expect(engine.getOpenOrders()[0].type).toBe('trigger');
    engine.onPriceUpdate('BTC', '100985');
    const o = engine.getOpenOrders()[0];
    expect(o).toMatchObject({ type: 'limit', tpsl: 'tp', reduceOnly: true });
    expect(o.price.toString()).toBe('101000');
    expect(fills()).toHaveLength(0);
    engine.onPriceUpdate('BTC', '101000');
    expect(fills()).toHaveLength(1);
    expect(fills()[0].price).toBe('101000');
    expect(+fills()[0].fee).toBeCloseTo(101000 * M, 8);
    expect(engine.getPosition('BTC')).toBeNull();
  });

  it('fills at once as taker when price jumps through the TP', () => {
    longBtc();
    makerTp();
    engine.onPriceUpdate('BTC', '101050');
    expect(fills()).toHaveLength(1);
    expect(fills()[0].price).toBe('101050');
    expect(+fills()[0].fee).toBeCloseTo(101050 * T, 8);
  });

  it('fills as maker on a candle whose wick went through the TP, not on one that only reached the trigger', () => {
    longBtc();
    makerTp();
    engine.onCandleUpdate('BTC', '100990', '100800');
    expect(engine.getOpenOrders()[0].type).toBe('limit');
    expect(fills()).toHaveLength(0);
    engine.onCandleUpdate('BTC', '101010', '100800');
    // Already a resting limit: candles do not fill paper limits; the mid or the dwell rule does.
    expect(fills()).toHaveLength(0);

    engine = new PaperEngine({ initialBalance: '100000', leverage: 10 });
    longBtc();
    makerTp();
    engine.onCandleUpdate('BTC', '101010', '100800');
    expect(fills()).toHaveLength(1);
    expect(fills()[0].price).toBe('101000');
    expect(+fills()[0].fee).toBeCloseTo(101000 * M, 8);
  });

  it('waits for its entry to fill', () => {
    const entry = engine.placeOrder({ coin: 'BTC', side: 'buy', price: '99000', size: '1', reduceOnly: false, orderType: { limit: { tif: 'Gtc' } } });
    engine.placeOrder({
      coin: 'BTC', side: 'sell', price: '101000', size: '1', reduceOnly: false,
      orderType: { trigger: { isMarket: false, triggerPx: '100980', tpsl: 'tp' } }, parentOid: String(entry.oid),
    });
    engine.onPriceUpdate('BTC', '100990');
    expect(engine.getOpenOrders().find(o => o.tpsl === 'tp')?.type).toBe('trigger');
  });

  it('the resting TP limit goes when the SL closes the position', () => {
    longBtc();
    makerTp();
    engine.placeOrder({
      coin: 'BTC', side: 'sell', price: '99000', size: '1', reduceOnly: true,
      orderType: { trigger: { isMarket: true, triggerPx: '99000', tpsl: 'sl' } },
    });
    engine.onPriceUpdate('BTC', '100985');
    engine.onPriceUpdate('BTC', '98990');
    expect(engine.getPosition('BTC')).toBeNull();
    expect(engine.getOpenOrders()).toHaveLength(0);
  });
});
