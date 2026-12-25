// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { Wallet } from 'ethers';
import { OrderPanel } from '../OrderPanel.tsx';
import { TradeBoxPrimitive } from '../../chart/TradeBoxPrimitive.ts';
import { useTradeSetupStore, type TradeSetup } from '../../../store/useTradeSetupStore.ts';
import { useSettingsStore } from '../../../store/useSettingsStore.ts';
import { useMarketStore } from '../../../store/useMarketStore.ts';
import { useWalletStore } from '../../../store/useWalletStore.ts';
import { useLiveAccountStore } from '../../../store/useLiveAccountStore.ts';
import { MockWalletProvider, stubHyperliquidFetch, META, XYZ_META } from '../../../test/hlMocks.ts';
import type { PaperEngine } from '../../../engine/paper/PaperEngine.ts';
import type { Meta } from '../../../types/market.ts';

const SETUP: TradeSetup = {
  id: 'setup-1', side: 'buy', entryPrice: 59000, slPrice: 58900, tpPrice: 59300,
  tps: [{ id: 'tp-1', price: 59300, pct: 100 }],
  assetSize: 0.1, riskUsdc: 10, potentialPnl: 30, potentialLoss: 10, rr: 3,
  paneId: 'primary', asset: 'BTC',
};

const WIDTH = 800;
const ENTRY_Y = 200;

/** A primitive attached to a fake series with the entry at y=200, drawn once at width 800. */
function chartBox() {
  const st = useTradeSetupStore.getState();
  const prim = new TradeBoxPrimitive(SETUP, {
    onExecute: st.requestExecute, onRemove: st.removeSetup, onDrag: st.updateSetup,
    onAddTp: st.startAddTp, onRemoveTp: st.removeTp, onNudgeTp: st.nudgeTpPct,
  });
  const series = { priceToCoordinate: (p: number) => (p === SETUP.entryPrice ? ENTRY_Y : p > SETUP.entryPrice ? 100 : 300) };
  prim.attached({ series, requestUpdate: () => {} } as any);
  prim._width = WIDTH;
  return prim;
}

function clickExecute(prim: TradeBoxPrimitive) {
  const r = prim.layout()!.execute;
  let took = false;
  act(() => { took = prim.handleButtonClick(r.x + r.w / 2, r.y + r.h / 2); });
  return took;
}

let scrolled: Element[];

beforeEach(() => {
  localStorage.clear();
  useMarketStore.setState({ meta: META as unknown as Meta, xyzMeta: XYZ_META as unknown as Meta, allMids: { BTC: '60000' } });
  useTradeSetupStore.setState({ activeSetups: [SETUP], pendingSetup: null, executeRequest: null });
  useSettingsStore.setState({ riskUsdc: '10', leverage: 3, side: 'buy', sizeUsdc: '120', makerTp: false });
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); } as any;
});
afterEach(() => {
  useSettingsStore.setState({ mode: 'paper' });
  vi.unstubAllGlobals();
});

describe('chart trade box Execute', () => {
  it('button click outside the buttons does nothing', () => {
    const prim = chartBox();
    expect(prim.handleButtonClick(5, 5)).toBe(false);
    expect(useTradeSetupStore.getState().executeRequest).toBeNull();
  });

  it('paper: places entry, TP and SL once, even with two order panels', () => {
    useSettingsStore.setState({ mode: 'paper' });
    const placeOrder = vi.fn().mockReturnValue({ success: true, oid: 'p1' });
    const engine = { getAvailableBalance: () => '100000', setLeverage: vi.fn(), placeOrder, onPriceUpdate: () => {} } as unknown as PaperEngine;
    render(<><OrderPanel engine={engine} /><OrderPanel engine={engine} /></>);

    expect(clickExecute(chartBox())).toBe(true);

    expect(placeOrder).toHaveBeenCalledTimes(3);
    expect(placeOrder.mock.calls[0][0]).toMatchObject({ coin: 'BTC', side: 'buy', price: '59000.00', size: '0.1' });
    expect(placeOrder.mock.calls[1][0].orderType.trigger).toMatchObject({ tpsl: 'tp', triggerPx: '59300.00' });
    expect(placeOrder.mock.calls[2][0].orderType.trigger).toMatchObject({ tpsl: 'sl', triggerPx: '58900.00' });
    expect(useTradeSetupStore.getState().activeSetups).toHaveLength(0);
    expect(useTradeSetupStore.getState().executeRequest).toBeNull();
  });

  it('paper: one TP trigger per leg sized by its share, SL on the whole size', () => {
    useSettingsStore.setState({ mode: 'paper' });
    useTradeSetupStore.setState({
      activeSetups: [{ ...SETUP, tps: [{ id: 'a', price: 59300, pct: 60 }, { id: 'b', price: 59500, pct: 40 }] }],
    });
    const placeOrder = vi.fn().mockReturnValue({ success: true, oid: 'p1' });
    const engine = { getAvailableBalance: () => '100000', setLeverage: vi.fn(), placeOrder, onPriceUpdate: () => {} } as unknown as PaperEngine;
    render(<OrderPanel engine={engine} />);

    act(() => useTradeSetupStore.getState().requestExecute(SETUP.id));

    expect(placeOrder).toHaveBeenCalledTimes(4);
    const [, tp1, tp2, sl] = placeOrder.mock.calls.map(c => c[0]);
    expect(tp1.orderType.trigger).toMatchObject({ tpsl: 'tp', triggerPx: '59300.00' });
    expect(Number(tp1.size)).toBeCloseTo(0.06, 10);
    expect(tp2.orderType.trigger).toMatchObject({ tpsl: 'tp', triggerPx: '59500.00' });
    expect(Number(tp1.size) + Number(tp2.size)).toBe(0.1);
    expect(sl).toMatchObject({ size: '0.1' });
    expect(sl.orderType.trigger).toMatchObject({ tpsl: 'sl' });
    expect(useTradeSetupStore.getState().executeOutcome?.message).toBe('Setup executed — 4 orders placed');
  });

  it('paper with maker TP: the TP leg is a limit trigger 0.02% before the TP, limit at the TP; SL stays market', () => {
    useSettingsStore.setState({ mode: 'paper', makerTp: true, tpLeadPct: 0.02 });
    const placeOrder = vi.fn().mockReturnValue({ success: true, oid: 'p1' });
    const engine = { getAvailableBalance: () => '100000', setLeverage: vi.fn(), placeOrder, onPriceUpdate: () => {} } as unknown as PaperEngine;
    render(<OrderPanel engine={engine} />);
    act(() => useTradeSetupStore.getState().requestExecute(SETUP.id));
    const [, tp, sl] = placeOrder.mock.calls.map(c => c[0]);
    expect(tp.price).toBe('59300.00');
    expect(tp.orderType.trigger).toEqual({ isMarket: false, triggerPx: String(59300 - 59300 * 0.0002), tpsl: 'tp' });
    expect(sl.orderType.trigger).toMatchObject({ isMarket: true, tpsl: 'sl' });
  });

  it('paper: an error is scrolled into view', () => {
    useSettingsStore.setState({ mode: 'paper' });
    const placeOrder = vi.fn().mockReturnValue({ success: false, error: 'Insufficient margin' });
    const engine = { getAvailableBalance: () => '100000', setLeverage: vi.fn(), placeOrder, onPriceUpdate: () => {} } as unknown as PaperEngine;
    render(<OrderPanel engine={engine} />);

    clickExecute(chartBox());

    const err = screen.getByText('Entry failed: Insufficient margin');
    expect(scrolled).toContain(err);
  });

  it('live: sends the order straight to the exchange with no confirm card', async () => {
    useSettingsStore.setState({ mode: 'live' });
    (window as any).ethereum = new MockWalletProvider([new Wallet('0x' + '55'.repeat(32))]);
    const net = stubHyperliquidFetch();
    const owner = new Wallet('0x' + '55'.repeat(32)).address;
    act(() => useWalletStore.getState().connectApiKey(new Wallet('0x' + '66'.repeat(32)).privateKey, owner));
    const placeOrder = vi.fn();
    const engine = { getAvailableBalance: () => '0', setLeverage: () => {}, placeOrder, onPriceUpdate: () => {} } as unknown as PaperEngine;
    render(<OrderPanel engine={engine} />);

    clickExecute(chartBox());

    await waitFor(() => expect(net.exchangeCalls().some(c => c.action.type === 'order')).toBe(true));
    expect(screen.queryByTestId('live-confirm')).toBeNull();
    expect(placeOrder).not.toHaveBeenCalled();
    delete (window as any).ethereum;
    act(() => useWalletStore.getState().disconnect());
  });
  /** Unified account worth $1,682.42 of spot USDC, all of it free after maintenance. */
  const unifiedAccount = (body: any) => {
    switch (body?.type) {
      case 'userAbstraction': return 'unifiedAccount';
      case 'spotClearinghouseState': return {
        balances: [{ coin: 'USDC', token: 0, total: '1682.42', hold: '0' }],
        tokenToAvailableAfterMaintenance: [[0, '1682.42']],
      };
      case 'clearinghouseState': return {
        marginSummary: { accountValue: '1682.42', totalMarginUsed: '0' }, withdrawable: '1682.42', assetPositions: [],
      };
      default: return undefined;
    }
  };

  function liveSetup(setup: TradeSetup, key: string, status: () => unknown = () => ({ resting: { oid: 9 } }), riskUsdc = '20') {
    useSettingsStore.setState({ mode: 'live', riskUsdc, leverage: 10 });
    useMarketStore.setState({ allMids: { BTC: '80922' } });
    useTradeSetupStore.setState({ activeSetups: [setup] });
    useLiveAccountStore.getState().reset();
    const net = stubHyperliquidFetch({
      info: unifiedAccount,
      exchange: b => (b.action.type === 'order'
        ? { status: 'ok', response: { type: 'order', data: { statuses: [status()] } } }
        : { status: 'ok', response: { type: 'default' } }),
    });
    const owner = new Wallet('0x' + key.repeat(32)).address;
    act(() => useWalletStore.getState().connectApiKey(new Wallet('0x' + '77'.repeat(32)).privateKey, owner));
    const engine = { getAvailableBalance: () => '0', setLeverage: vi.fn(), placeOrder: vi.fn(), onPriceUpdate: () => {} } as unknown as PaperEngine;
    render(<OrderPanel engine={engine} />);
    act(() => useTradeSetupStore.getState().requestExecute(setup.id));
    return net;
  }

  it('live: a tight risk-sized stop raises leverage to fit free margin before the order', async () => {
    // $20 risk, entry 80922, SL 80873: 0.40816 BTC, ~$33k notional on $1,682.42 at 10x.
    const net = liveSetup({ ...SETUP, id: 'tight', entryPrice: 80922, slPrice: 80873, tpPrice: 81100, tps: [{ id: 'tp-1', price: 81100, pct: 100 }] }, 'a1');

    await waitFor(() => expect(net.exchangeCalls().some(c => c.action.type === 'order')).toBe(true));
    const calls = net.exchangeCalls();
    expect(calls.map(c => c.action.type)).toEqual(['updateLeverage', 'order']);
    expect(calls[0].action).toMatchObject({ asset: 0, isCross: true });
    expect(calls[0].action.leverage).toBeGreaterThanOrEqual(20);
    expect(calls[0].action.leverage).toBeLessThanOrEqual(21);
    expect(calls[1].action.orders[0]).toMatchObject({ b: true, p: '80922', s: '0.40816' });
    expect(useSettingsStore.getState().leverage).toBe(calls[0].action.leverage);
    expect(await screen.findByText('resting #9')).toBeInTheDocument();
    act(() => useWalletStore.getState().disconnect());
  });

  it('live: a stop too tight for the asset cap shows the error and sends nothing', async () => {
    // $20 over $1: 20 BTC, ~$1.6M notional, past 40x on $1,682.42.
    const net = liveSetup({ ...SETUP, id: 'too-tight', entryPrice: 80922, slPrice: 80921, tpPrice: 81100, tps: [{ id: 'tp-1', price: 81100, pct: 100 }] }, 'a2');

    expect(await screen.findByText(/Position too large: .* caps at 40x .* Widen the stop or lower risk\./)).toBeInTheDocument();
    expect(net.exchangeCalls()).toHaveLength(0);
    expect(useSettingsStore.getState().leverage).toBe(10);
    expect(useTradeSetupStore.getState().activeSetups).toHaveLength(1);
    act(() => useWalletStore.getState().disconnect());
  });

  const SPLIT: TradeSetup = {
    ...SETUP, id: 'split', entryPrice: 80922, slPrice: 80873, tpPrice: 81100,
    tps: [{ id: 'a', price: 81100, pct: 60 }, { id: 'b', price: 81300, pct: 40 }],
  };
  const orderCalls = (net: ReturnType<typeof liveSetup>) => net.exchangeCalls().filter(c => c.action.type === 'order');

  it('live: several TPs send one entry + TP + SL bracket per TP, shares adding up to the whole size', async () => {
    const net = liveSetup(SPLIT, 'a3');
    await waitFor(() => expect(useTradeSetupStore.getState().executeOutcome?.message).toBe('TP1: resting #9 | TP2: resting #9'));
    const actions = orderCalls(net).map(c => c.action);
    expect(actions).toHaveLength(2);
    expect(actions.map(a => a.grouping)).toEqual(['normalTpsl', 'normalTpsl']);
    // 0.40816 BTC in all: 60% rounded down to the lot, the rest on the last TP.
    expect(actions.map(a => a.orders.map((o: any) => o.s))).toEqual([Array(3).fill('0.24489'), Array(3).fill('0.16327')]);
    expect(actions.map(a => a.orders[1].t.trigger)).toMatchObject([{ tpsl: 'tp', triggerPx: '81100' }, { tpsl: 'tp', triggerPx: '81300' }]);
    for (const a of actions) {
      expect(a.orders[0]).toMatchObject({ b: true, p: '80922', r: false });
      expect(a.orders[2]).toMatchObject({ b: false, r: true, t: { trigger: { tpsl: 'sl', triggerPx: '80873' } } });
    }
    expect(useTradeSetupStore.getState().activeSetups).toHaveLength(0);
    act(() => useWalletStore.getState().disconnect());
  });

  it('live: when the second bracket is rejected, it says so and drops the setup so it cannot be sent twice', async () => {
    let n = 0;
    const net = liveSetup(SPLIT, 'a4', () => (++n === 1 ? { resting: { oid: 9 } } : { error: 'Insufficient margin' }));
    expect(await screen.findByText(/Only 1 of 2 entries placed.*TP2: rejected: Insufficient margin/)).toBeInTheDocument();
    expect(orderCalls(net)).toHaveLength(2);
    expect(useTradeSetupStore.getState().activeSetups).toHaveLength(0);
    act(() => useWalletStore.getState().disconnect());
  });

  it('live: when the first bracket is rejected, nothing more is sent and the setup stays', async () => {
    const net = liveSetup(SPLIT, 'a5', () => ({ error: 'Insufficient margin' }));
    expect(await screen.findByText(/^TP1: rejected: Insufficient margin$/)).toBeInTheDocument();
    expect(orderCalls(net)).toHaveLength(1);
    expect(useTradeSetupStore.getState().activeSetups).toHaveLength(1);
    act(() => useWalletStore.getState().disconnect());
  });

  it('live: a TP share under the exchange minimum stops the whole setup before anything is sent', async () => {
    // $0.02 risk over $49: 0.00040 BTC, ~$33; 10% of that is under $10.
    const net = liveSetup({ ...SPLIT, tps: [{ id: 'a', price: 81100, pct: 90 }, { id: 'b', price: 81300, pct: 10 }] }, 'a6', undefined, '0.02');
    expect(await screen.findByText(/^TP2: Order value .* minimum$/)).toBeInTheDocument();
    expect(orderCalls(net)).toHaveLength(0);
    expect(useTradeSetupStore.getState().activeSetups).toHaveLength(1);
    act(() => useWalletStore.getState().disconnect());
  });
});
