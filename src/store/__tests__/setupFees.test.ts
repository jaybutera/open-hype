import { describe, it, expect, beforeEach } from 'vitest';
import { tpOutcome, useTradeSetupStore } from '../useTradeSetupStore.ts';
import { useSettingsStore } from '../useSettingsStore.ts';
import { useFeeStore } from '../useFeeStore.ts';
import { useMarketStore } from '../useMarketStore.ts';

const at = { paneId: 'primary' as const, asset: 'BTC' };
const M = 0.00015;
const T = 0.00045;

function draw(side: 'buy' | 'sell', entry: number, sl: number, ...tps: number[]) {
  const s = useTradeSetupStore.getState();
  s.startSetupAt(side, entry, null, at);
  s.addClick(sl, null, at, true);
  for (const tp of tps) s.addClick(tp, null, at, true);
  return s.finishPending()!;
}
const current = () => useTradeSetupStore.getState().activeSetups[0];

beforeEach(() => {
  useTradeSetupStore.setState({ activeSetups: [], pendingSetup: null });
  useFeeStore.getState().resetToDefaults();
  useMarketStore.setState({ allMids: { BTC: '100500' } });
  useSettingsStore.setState({ mode: 'paper', riskUsdc: '100', setupFees: true, makerTp: false });
});

describe('setups with fees counted', () => {
  it('loses exactly the risk at the SL and reports net R, long and short', () => {
    for (const [side, sl, tp] of [['buy', 99800, 100400], ['sell', 100200, 99600]] as const) {
      const s = draw(side, 100000, sl, tp);
      const lossAtSl = s.assetSize * (200 + 100000 * M + sl * T);
      expect(lossAtSl).toBeCloseTo(100, 8);
      const gain = s.assetSize * (400 - 100000 * M - tp * T);
      expect(s.potentialPnl).toBeCloseTo(gain, 8);
      expect(s.rr).toBeCloseTo(gain / 100, 8);
      expect(s.rr).toBeLessThan(2);
      useTradeSetupStore.getState().removeSetup(s.id);
    }
  });

  it('splits net P&L over several TPs', () => {
    const s = draw('buy', 100000, 99800, 100400, 100600);
    const legs = s.tps.map(t => tpOutcome(s, t));
    expect(legs[0].pnl + legs[1].pnl).toBeCloseTo(s.potentialPnl, 8);
    expect((legs[0].r + legs[1].r) / 2).toBeCloseTo(s.rr, 8);
  });

  it('goes negative when fees outweigh the move to the TP', () => {
    expect(draw('buy', 100000, 99800, 100020).potentialPnl).toBeLessThan(0);
  });

  it('follows the toggle and the fee tier on setups already drawn', () => {
    draw('buy', 100000, 99800, 100400);
    const net = current().rr;
    useFeeStore.setState({ makerRate: '0', takerRate: '0.0002' });
    expect(current().rr).toBeGreaterThan(net);
    useSettingsStore.getState().setSetupFees(false);
    expect(current().rr).toBeCloseTo(2, 10);
    expect(current().assetSize).toBeCloseTo(0.5, 10);
    expect(current().feeRates).toBeUndefined();
  });

  it('counts a live entry through the market as taker, a resting one as maker', () => {
    useSettingsStore.setState({ mode: 'live' });
    expect(draw('buy', 100000, 99800, 100400).feeRates).toEqual({ entry: M, tp: T, sl: T });
    useMarketStore.setState({ allMids: { BTC: '99900' } });
    draw('buy', 100000, 99800, 100400);
    expect(useTradeSetupStore.getState().activeSetups[1].feeRates).toEqual({ entry: T, tp: T, sl: T });
  });

  it('uses the HIP-3 rates of an xyz market', () => {
    useMarketStore.setState({
      xyzMeta: { universe: [{ name: 'xyz:SP500', deployerFeeScale: '1.0', growthMode: 'enabled' }] } as never,
    });
    const s = useTradeSetupStore.getState();
    const on = { ...at, asset: 'xyz:SP500' };
    s.startSetupAt('buy', 7000, null, on);
    s.addClick(6990, null, on, true);
    const r = s.addClick(7020, null, on)!.feeRates!;
    expect(r.entry).toBeCloseTo(0.00003, 10);
    expect(r.tp).toBeCloseTo(0.00009, 10);
    expect(r.sl).toBeCloseTo(0.00009, 10);
  });

  it('counts a maker TP exit at the maker rate and the SL at taker', () => {
    useSettingsStore.getState().setMakerTp({ makerTp: true });
    const s = draw('buy', 100000, 99800, 100400);
    expect(s.feeRates).toEqual({ entry: M, tp: M, sl: T });
    expect(s.assetSize * (200 + 100000 * M + 99800 * T)).toBeCloseTo(100, 8);
    expect(s.potentialPnl).toBeCloseTo(s.assetSize * (400 - 100000 * M - 100400 * M), 8);
    const withMaker = s.rr;
    useSettingsStore.getState().setMakerTp({ makerTp: false });
    expect(current().rr).toBeLessThan(withMaker);
  });
});
