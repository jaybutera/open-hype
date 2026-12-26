// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Wallet, TypedDataEncoder, recoverAddress, Signature } from 'ethers';
import { useMarketStore } from '../../../store/useMarketStore.ts';
import { useWalletStore } from '../../../store/useWalletStore.ts';
import { useSettingsStore } from '../../../store/useSettingsStore.ts';
import { useLiveAccountStore } from '../../../store/useLiveAccountStore.ts';
import { actionHash } from '../signing.ts';
import {
  prepareOrder, placeLiveOrder, cancelLiveOrders, closeLivePosition, placeLivePositionTrigger, submitPrepared,
  modifyLiveTrigger, prepareTriggerMove, modifyLiveLimit, restLiveTps,
} from '../liveTrader.ts';
import type { LiveOpenOrder } from '../../../store/useLiveAccountStore.ts';
import { stubHyperliquidFetch, META, XYZ_META } from '../../../test/hlMocks.ts';
import type { Meta } from '../../../types/market.ts';

const agent = new Wallet('0x' + '33'.repeat(32));
const master = '0x' + '44'.repeat(20);

/** Recover the L1 signer exactly as the exchange does (mainnet phantom agent). */
function recoverL1(req: { action: unknown; nonce: number; signature: { r: string; s: string; v: number }; vaultAddress?: string }) {
  const digest = TypedDataEncoder.hash(
    { name: 'Exchange', version: '1', chainId: 1337, verifyingContract: '0x0000000000000000000000000000000000000000' },
    { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }] },
    { source: 'a', connectionId: actionHash(req.action, req.nonce, req.vaultAddress) },
  );
  return recoverAddress(digest, Signature.from(req.signature));
}

const ok = (statuses: unknown[]) => ({ status: 'ok', response: { type: 'order', data: { statuses } } });

beforeEach(() => {
  useMarketStore.setState({
    meta: META as unknown as Meta, xyzMeta: XYZ_META as unknown as Meta,
    allMids: { BTC: '60000', ETH: '3000', 'xyz:TSLA': '250' },
  });
  useLiveAccountStore.getState().reset();
  useWalletStore.getState().disconnect();
  useWalletStore.getState().connectApiKey(agent.privateKey, master);
  useSettingsStore.setState({ makerTp: false, tpLeadPct: 0.02 });
});
afterEach(() => vi.unstubAllGlobals());

describe('prepareOrder builds valid exchange wires', () => {
  it('limit order: lot-rounded size, tick-rounded price, GTC', async () => {
    const p = await prepareOrder({ coin: 'BTC', side: 'buy', size: '0.0012345', kind: 'limit', price: '59999.99', leverage: 5 });
    expect(p.wires).toEqual([{ a: 0, b: true, p: '60000', s: '0.00123', r: false, t: { limit: { tif: 'Gtc' } } }]);
    expect(p.grouping).toBe('na');
    expect(p.summary).toMatchObject({ coin: 'BTC', size: '0.00123', price: '60000', network: 'mainnet' });
  });

  it('market order: IOC capped 5% through mid', async () => {
    const buy = await prepareOrder({ coin: 'ETH', side: 'buy', size: '0.01', kind: 'market' });
    expect(buy.wires[0]).toMatchObject({ a: 1, p: '3150', t: { limit: { tif: 'Ioc' } } });
    const sell = await prepareOrder({ coin: 'ETH', side: 'sell', size: '0.01', kind: 'market' });
    expect(sell.wires[0].p).toBe('2850');
  });

  it('bracket: entry + reduce-only market TP/SL grouped normalTpsl', async () => {
    const p = await prepareOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000, tp: 63000, sl: 58000 });
    expect(p.grouping).toBe('normalTpsl');
    expect(p.wires.slice(1)).toEqual([
      { a: 0, b: false, p: '56700', s: '0.001', r: true, t: { trigger: { isMarket: true, triggerPx: '63000', tpsl: 'tp' } } },
      { a: 0, b: false, p: '52200', s: '0.001', r: true, t: { trigger: { isMarket: true, triggerPx: '58000', tpsl: 'sl' } } },
    ]);
  });

  it('maker TP: limit trigger 0.02% before the TP with its limit at the TP; SL stays market', async () => {
    useSettingsStore.setState({ makerTp: true });
    const p = await prepareOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000, tp: 63000, sl: 58000 });
    expect(p.wires.slice(1)).toEqual([
      { a: 0, b: false, p: '63000', s: '0.001', r: true, t: { trigger: { isMarket: false, triggerPx: '62987', tpsl: 'tp' } } },
      { a: 0, b: false, p: '52200', s: '0.001', r: true, t: { trigger: { isMarket: true, triggerPx: '58000', tpsl: 'sl' } } },
    ]);
    // A short's TP triggers above it; a lead under one tick still leaves a tick.
    useSettingsStore.setState({ tpLeadPct: 0.0001 });
    const s = await prepareOrder({ coin: 'BTC', side: 'sell', size: '0.001', kind: 'limit', price: 60000, tp: 57000 });
    expect(s.wires[1].t).toEqual({ trigger: { isMarket: false, triggerPx: '57001', tpsl: 'tp' } });
    expect(s.wires[1].p).toBe('57000');
  });

  it('HIP-3 asset ids come from perpDexs', async () => {
    stubHyperliquidFetch();
    const p = await prepareOrder({ coin: 'xyz:TSLA', side: 'sell', size: '0.1234', kind: 'limit', price: '250.123' });
    expect(p.wires[0]).toMatchObject({ a: 110001, s: '0.123', p: '250.12' });
  });

  it('reloads the asset list when it is missing, and says so when the reload fails', async () => {
    const original = useMarketStore.getState().loadMeta;
    try {
      const loadMeta = vi.fn(async () => { useMarketStore.setState({ meta: META as unknown as Meta }); });
      useMarketStore.setState({ meta: null, loadMeta });
      const p = await prepareOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000 });
      expect(p.asset.assetId).toBe(0);
      expect(loadMeta).toHaveBeenCalledTimes(1);

      useMarketStore.setState({ meta: null, loadMeta: async () => { throw new Error('info 429'); } });
      await expect(prepareOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000 })).rejects.toThrow(/Could not load .*asset list/);
    } finally {
      useMarketStore.setState({ loadMeta: original });
    }
  });

  it('a failed xyz fetch leaves the xyz list as it was', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      if (JSON.parse(String(init.body)).dex === 'xyz') return new Response('rate limited', { status: 429 });
      return new Response(JSON.stringify([META, []]), { status: 200 });
    }));
    useMarketStore.setState({ xyzMeta: null });
    await useMarketStore.getState().loadMeta();
    expect(useMarketStore.getState().xyzMeta).toBeNull();
    expect(useMarketStore.getState().meta).toEqual(META);
  });

  it('rejects before signing: below $10, TP/SL on wrong side, unknown or delisted asset, no price', async () => {
    await expect(prepareOrder({ coin: 'BTC', side: 'buy', size: '0.0001', kind: 'limit', price: 60000 })).rejects.toThrow(/below .*\$10 minimum/);
    await expect(prepareOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000, tp: 59000 })).rejects.toThrow(/TP .* wrong side/);
    await expect(prepareOrder({ coin: 'BTC', side: 'sell', size: '0.001', kind: 'limit', price: 60000, sl: 59000 })).rejects.toThrow(/SL .* wrong side/);
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) =>
      new Response(JSON.stringify([JSON.parse(String(init.body)).dex === 'xyz' ? XYZ_META : META, []]), { status: 200 })));
    await expect(prepareOrder({ coin: 'NOPE', side: 'buy', size: 1, kind: 'market' })).rejects.toThrow(/not tradable/);
    await expect(prepareOrder({ coin: 'HPOS', side: 'buy', size: 100, kind: 'limit', price: 1 })).rejects.toThrow(/delisted/);
    await expect(prepareOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit' })).rejects.toThrow(/Limit price required/);
    // Reduce-only closes may be below the minimum.
    await expect(prepareOrder({ coin: 'BTC', side: 'sell', size: '0.0001', kind: 'market', reduceOnly: true })).resolves.toBeTruthy();
  });
});

describe('order lifecycle against a stubbed exchange', () => {
  it('sets leverage, then sends a signed order; signer recovers to the agent', async () => {
    const net = stubHyperliquidFetch({
      exchange: b => (b.action.type === 'order' ? ok([{ resting: { oid: 571364614362 } }]) : { status: 'ok', response: { type: 'default' } }),
    });
    const r = await placeLiveOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000, leverage: 7 });
    expect(r).toMatchObject({ ok: true, message: 'resting #571364614362' });

    const [lev, order] = net.exchangeCalls();
    expect(lev.action).toEqual({ type: 'updateLeverage', asset: 0, isCross: true, leverage: 7 });
    expect(order.action).toEqual({ type: 'order', orders: [{ a: 0, b: true, p: '60000', s: '0.001', r: false, t: { limit: { tif: 'Gtc' } } }], grouping: 'na' });
    expect(order.nonce).toBeGreaterThan(lev.nonce);
    expect(recoverL1(lev)).toBe(agent.address);
    expect(recoverL1(order)).toBe(agent.address);

    // Same leverage again: no second updateLeverage.
    await placeLiveOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000, leverage: 7 });
    expect(net.exchangeCalls().map(c => c.action.type)).toEqual(['updateLeverage', 'order', 'order']);
  });

  it('isolated-only assets get isolated leverage', async () => {
    const net = stubHyperliquidFetch({ exchange: b => (b.action.type === 'order' ? ok([{ resting: { oid: 1 } }]) : { status: 'ok', response: { type: 'default' } }) });
    await placeLiveOrder({ coin: 'xyz:TSLA', side: 'buy', size: '0.1', kind: 'limit', price: 250, leverage: 50 });
    expect(net.exchangeCalls()[0].action).toEqual({ type: 'updateLeverage', asset: 110001, isCross: false, leverage: 10 });
  });

  it('reports fills and per-order rejections', async () => {
    stubHyperliquidFetch({ exchange: () => ok([{ filled: { totalSz: '0.001', avgPx: '60010.5', oid: 9 } }, 'waitingForFill', { error: 'Order must have minimum value of $10.' }]) });
    const r = await placeLiveOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'market', tp: 70000, sl: 50000 });
    expect(r.ok).toBe(false);
    expect(r.message).toBe('filled 0.001 @ 60010.5 | waitingForFill | rejected: Order must have minimum value of $10.');
  });

  it('request-level rejection from an unapproved signer disables trading', async () => {
    stubHyperliquidFetch({ exchange: () => ({ status: 'err', response: `User or API Wallet ${agent.address.toLowerCase()} does not exist.` }) });
    const r = await placeLiveOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000 });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/does not exist/) });
    expect(useWalletStore.getState().error).toMatch(/not approved/);
  });

  it('HTTP errors and non-JSON bodies are reported, not swallowed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 429, text: async () => 'rate limited' })));
    const r = await placeLiveOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000 });
    expect(r).toEqual({ ok: false, message: 'HTTP 429: rate limited' });
  });

  it('refuses to sign when trading is not enabled', async () => {
    const net = stubHyperliquidFetch();
    useWalletStore.getState().disconnect();
    const r = await placeLiveOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000 });
    expect(r).toEqual({ ok: false, message: 'Connect a wallet and enable trading first' });
    expect(net.exchangeCalls()).toHaveLength(0);
  });
});

describe('position management', () => {
  beforeEach(() => {
    useLiveAccountStore.setState({
      user: master, lastSync: Date.now(),
      positions: [{ coin: 'BTC', szi: -0.03992, entryPx: 61000, positionValue: 2400, unrealizedPnl: 5, returnOnEquity: 0, liquidationPx: 70000, marginUsed: 200, leverage: { type: 'isolated', value: 10 } }],
    });
  });

  it('market close is reduce-only, sized to the position, opposite side', async () => {
    const net = stubHyperliquidFetch({ exchange: () => ok([{ filled: { totalSz: '0.03992', avgPx: '60000', oid: 5 } }]) });
    expect((await closeLivePosition('BTC')).ok).toBe(true);
    expect(net.exchangeCalls()[0].action.orders).toEqual([{ a: 0, b: true, p: '63000', s: '0.03992', r: true, t: { limit: { tif: 'Ioc' } } }]);
  });

  it('position TP closes the full size', async () => {
    const net = stubHyperliquidFetch({ exchange: () => ok(['waitingForTrigger']) });
    await placeLivePositionTrigger('BTC', 'tp', 55000);
    expect(net.exchangeCalls()[0].action.orders[0]).toEqual(
      { a: 0, b: true, p: '60500', s: '0.03992', r: true, t: { trigger: { isMarket: true, triggerPx: '55000', tpsl: 'tp' } } });
  });

  it('maker TP on a held position is a resting reduce-only GTC limit at the TP', async () => {
    useSettingsStore.setState({ makerTp: true });
    const net = stubHyperliquidFetch({ exchange: () => ok([{ resting: { oid: 9 } }]) });
    await placeLivePositionTrigger('BTC', 'tp', 55000);
    expect(net.exchangeCalls()[0].action.orders[0]).toEqual(
      { a: 0, b: true, p: '55000', s: '0.03992', r: true, t: { limit: { tif: 'Gtc' } } });
  });

  it('swaps a live TP trigger for a resting limit at the TP, limit first; leaves one waiting on its entry', async () => {
    useSettingsStore.setState({ makerTp: true });
    const tp = (oid: number, extra: Partial<LiveOpenOrder> = {}): LiveOpenOrder => ({
      coin: 'BTC', oid, side: 'buy', limitPx: '55000', sz: '0.03992', origSz: '0.03992', orderType: 'Take Profit Limit',
      isTrigger: true, triggerPx: '55011', triggerCondition: 'Price below 55011', reduceOnly: true, isPositionTpsl: false, timestamp: 1, ...extra,
    });
    useLiveAccountStore.setState({
      openOrders: [
        tp(101),
        // A market TP from before maker TPs: rests at its trigger price.
        tp(102, { orderType: 'Take Profit Market', limitPx: '60500', triggerPx: '54000', sz: '0.01' }),
        // Waiting on an unfilled entry: not touched.
        tp(103),
        { ...tp(104), orderType: 'Limit', isTrigger: false, reduceOnly: false, side: 'sell', limitPx: '62000', childOids: [103] },
      ],
    });
    const net = stubHyperliquidFetch({
      exchange: b => (b.action.type === 'cancel' ? { status: 'ok', response: { type: 'cancel', data: { statuses: ['success'] } } } : ok([{ resting: { oid: 9 } }])),
    });
    await restLiveTps();
    const acts = net.exchangeCalls().map(c => c.action);
    expect(acts).toEqual([
      { type: 'order', grouping: 'na', orders: [{ a: 0, b: true, p: '55000', s: '0.03992', r: true, t: { limit: { tif: 'Gtc' } } }] },
      { type: 'cancel', cancels: [{ a: 0, o: 101 }] },
      { type: 'order', grouping: 'na', orders: [{ a: 0, b: true, p: '54000', s: '0.01', r: true, t: { limit: { tif: 'Gtc' } } }] },
      { type: 'cancel', cancels: [{ a: 0, o: 102 }] },
    ]);
    // Run again on the same (stale) list: nothing is sent twice.
    await restLiveTps();
    expect(net.exchangeCalls()).toHaveLength(4);
  });

  it('cancel maps coin to asset id and reports per-order failures', async () => {
    const net = stubHyperliquidFetch({ exchange: () => ({ status: 'ok', response: { type: 'cancel', data: { statuses: ['success', { error: 'Order was never placed, already canceled, or filled.' }] } } }) });
    const r = await cancelLiveOrders([{ coin: 'BTC', oid: 571364614362 }, { coin: 'xyz:TSLA', oid: 2 }]);
    expect(net.exchangeCalls()[0].action).toEqual({ type: 'cancel', cancels: [{ a: 0, o: 571364614362 }, { a: 110001, o: 2 }] });
    expect(r).toEqual({ ok: false, message: 'Order was never placed, already canceled, or filled.' });
  });
});

describe('sub-account trading', () => {
  const sub = '0x035605fc2f24d65300227189025e90a0d947f16c';
  beforeEach(() => {
    useWalletStore.setState({ subAccounts: [{ name: 'Scalps', address: '0x035605fC2f24d65300227189025e90a0d947F16c', accountValue: 50 }] });
    useWalletStore.getState().selectAccount(sub);
  });

  it('orders, leverage and cancels carry vaultAddress, and it is part of the signed hash', async () => {
    const net = stubHyperliquidFetch({
      exchange: b => (b.action.type === 'order' ? ok([{ resting: { oid: 9 } }])
        : b.action.type === 'cancel' ? { status: 'ok', response: { type: 'cancel', data: { statuses: ['success'] } } }
        : { status: 'ok', response: { type: 'default' } }),
    });
    const p = await prepareOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000, leverage: 4 });
    expect(p.vaultAddress).toBe('0x035605fC2f24d65300227189025e90a0d947F16c');
    expect(p.summary.account).toBe('Sub-account Scalps (0x0356…F16c)');
    expect((await submitPrepared(p)).ok).toBe(true);
    await cancelLiveOrders([{ coin: 'BTC', oid: 9 }]);

    const calls = net.exchangeCalls();
    expect(calls.map(c => c.action.type)).toEqual(['updateLeverage', 'order', 'cancel']);
    for (const c of calls) {
      expect(c.vaultAddress).toBe(sub);
      expect(recoverL1(c)).toBe(agent.address);
      // Without the vault in the hash the signature would recover to some other address.
      expect(recoverL1({ ...c, vaultAddress: undefined })).not.toBe(agent.address);
    }
    // Account data is read from the sub-account, not the master.
    const infoUsers = net.calls.filter(c => c.body?.type === 'clearinghouseState').map(c => c.body.user);
    expect(infoUsers).toContain('0x035605fC2f24d65300227189025e90a0d947F16c');
    expect(infoUsers).not.toContain(master);
  });

  it('master account orders carry no vaultAddress', async () => {
    useWalletStore.getState().selectAccount(null);
    const net = stubHyperliquidFetch({ exchange: () => ok([{ resting: { oid: 1 } }]) });
    await placeLiveOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000 });
    expect(net.exchangeCalls()[0]).not.toHaveProperty('vaultAddress');
  });

  it('refuses to send an order reviewed for a different account', async () => {
    const net = stubHyperliquidFetch();
    const p = await prepareOrder({ coin: 'BTC', side: 'buy', size: '0.001', kind: 'limit', price: 60000 });
    useWalletStore.getState().selectAccount(null);
    expect(await submitPrepared(p)).toMatchObject({ ok: false, message: 'Account changed after review; review the order again' });
    expect(net.exchangeCalls()).toHaveLength(0);
  });
});

describe('moving a live TP/SL trigger (chart drag)', () => {
  // Shapes as frontendOpenOrders returns them for a long's bracket legs.
  const sl: LiveOpenOrder = {
    coin: 'BTC', oid: 585048172449, side: 'sell', limitPx: '54000.0', sz: '0.20811', origSz: '0.20811',
    orderType: 'Stop Market', isTrigger: true, triggerPx: '58000.0', triggerCondition: 'Price below 58000',
    reduceOnly: true, isPositionTpsl: false, timestamp: 1,
  };
  const tp: LiveOpenOrder = { ...sl, oid: 585048172448, orderType: 'Take Profit Market', triggerPx: '63000.0', limitPx: '56700.0', triggerCondition: 'Price above 63000' };

  it('sends one signed batchModify with the full trigger spec, rounded to 5 sig figs', async () => {
    const net = stubHyperliquidFetch({ exchange: () => ({ status: 'ok', response: { type: 'batchModify', data: { statuses: [{ resting: { oid: sl.oid } }] } } }) });
    const r = await modifyLiveTrigger(sl, 58123.456);
    expect(r).toMatchObject({ ok: true, message: 'SL moved to 58123' });
    const [call] = net.exchangeCalls();
    expect(call.action).toEqual({
      type: 'batchModify',
      modifies: [{ oid: 585048172449, order: { a: 0, b: false, p: '52311', s: '0.20811', r: true, t: { trigger: { isMarket: true, triggerPx: '58123', tpsl: 'sl' } } } }],
    });
    expect(Object.keys(call.action.modifies[0].order)).toEqual(['a', 'b', 'p', 's', 'r', 't']);
    expect(recoverL1(call)).toBe(agent.address);
  });

  it('a bare default response counts as accepted', async () => {
    stubHyperliquidFetch({ exchange: () => ({ status: 'ok', response: { type: 'default' } }) });
    expect(await modifyLiveTrigger(tp, 64000)).toMatchObject({ ok: true, message: 'TP moved to 64000' });
  });

  it('short legs buy back, with the slippage cap above the trigger; limit triggers keep their offset', async () => {
    const m = await prepareTriggerMove({ ...sl, side: 'buy', orderType: 'Stop Limit', triggerPx: '62000', limitPx: '62100' }, 61500);
    expect(m.order).toEqual({ a: 0, b: true, p: '61600', s: '0.20811', r: true, t: { trigger: { isMarket: false, triggerPx: '61500', tpsl: 'sl' } } });
    const t = await prepareTriggerMove({ ...tp, side: 'buy', triggerPx: '57000' }, 57500);
    expect(t.order).toMatchObject({ b: true, p: '63250', t: { trigger: { isMarket: true, triggerPx: '57500', tpsl: 'tp' } } });
  });

  it('refuses a drop through the current price before signing', async () => {
    const net = stubHyperliquidFetch();
    expect(await modifyLiveTrigger(sl, 60500)).toMatchObject({ ok: false, message: 'SL 60500 must be below the current price 60000' });
    expect(await modifyLiveTrigger(tp, 59000)).toMatchObject({ ok: false, message: 'TP 59000 must be above the current price 60000' });
    await expect(prepareTriggerMove({ ...sl, isTrigger: false, orderType: 'Limit' }, 59000)).rejects.toThrow(/not a TP\/SL trigger/);
    expect(net.exchangeCalls()).toHaveLength(0);
  });

  it('surfaces a per-order rejection', async () => {
    stubHyperliquidFetch({ exchange: () => ({ status: 'ok', response: { type: 'batchModify', data: { statuses: [{ error: 'Cannot modify canceled or filled order' }] } } }) });
    expect(await modifyLiveTrigger(sl, 59000)).toEqual(expect.objectContaining({ ok: false, message: 'rejected: Cannot modify canceled or filled order' }));
  });
});

describe('moving a live limit order (chart drag)', () => {
  const lim: LiveOpenOrder = {
    coin: 'BTC', oid: 585048172447, side: 'buy', limitPx: '59000.0', sz: '0.20811', origSz: '0.20811',
    orderType: 'Limit', isTrigger: false, triggerPx: '0.0', triggerCondition: 'N/A',
    reduceOnly: false, isPositionTpsl: false, timestamp: 1, tif: 'Alo',
  };

  it('sends one signed batchModify keeping side, size and time in force', async () => {
    const net = stubHyperliquidFetch({ exchange: () => ({ status: 'ok', response: { type: 'batchModify', data: { statuses: [{ resting: { oid: lim.oid } }] } } }) });
    expect(await modifyLiveLimit(lim, 58750.4)).toMatchObject({ ok: true, message: 'Limit buy moved to 58750' });
    const [call] = net.exchangeCalls();
    expect(call.action).toEqual({
      type: 'batchModify',
      modifies: [{ oid: lim.oid, order: { a: 0, b: true, p: '58750', s: '0.20811', r: false, t: { limit: { tif: 'Alo' } } } }],
    });
    expect(recoverL1(call)).toBe(agent.address);
  });

  it('refuses a drag through the current price before signing', async () => {
    const net = stubHyperliquidFetch();
    expect(await modifyLiveLimit(lim, 60100)).toMatchObject({ ok: false, message: 'Buy limit 60100 must be below the current price 60000' });
    expect(await modifyLiveLimit({ ...lim, side: 'sell' }, 59900)).toMatchObject({ ok: false, message: 'Sell limit 59900 must be above the current price 60000' });
    expect(net.exchangeCalls()).toHaveLength(0);
  });
});
