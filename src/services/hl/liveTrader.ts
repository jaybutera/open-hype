import Decimal from 'decimal.js';
import { API_BASE } from '../../config/constants.ts';
import { IS_MAINNET, NETWORK } from './network.ts';
import { postInfo } from '../api/client.ts';
import { useMarketStore } from '../../store/useMarketStore.ts';
import { useWalletStore, selectActiveAccount } from '../../store/useWalletStore.ts';
import { useLiveAccountStore, type LiveOpenOrder } from '../../store/useLiveAccountStore.ts';
import { buildAssetIndex, type AssetInfo } from './assets.ts';
import { formatPrice, formatSize } from './format.ts';
import { ExchangeClient, ExchangeError, isUnknownSignerError, type Grouping, type OrderStatus } from './exchange.ts';
import type { OrderWire, Side, TIF, TpSl } from '../../types/order.ts';
import { makerTpOn, tpTriggerPx, isLiveLimitTp } from '../tpOrder.ts';
import { hlTick } from '../chase/chase.ts';

/** Worst-price cap for market (IOC) orders, same default as the official SDK. */
export const MARKET_SLIPPAGE = 0.05;
/** Worst-price cap applied to market TP/SL once triggered. */
export const TRIGGER_SLIPPAGE = 0.1;
/** Exchange minimum order value for opening orders. */
export const MIN_ORDER_USD = 10;

export interface LiveOrderInput {
  coin: string;
  side: Side;
  /** Size in asset units. Rounded down to the asset's lot size. */
  size: Decimal.Value;
  kind: 'limit' | 'market';
  /** Required for limit orders. */
  price?: Decimal.Value;
  tif?: TIF;
  reduceOnly?: boolean;
  /** Optional bracket: reduce-only market TP/SL sent atomically with the entry. */
  tp?: Decimal.Value;
  sl?: Decimal.Value;
  leverage?: number;
}

export interface PreparedOrder {
  asset: AssetInfo;
  wires: OrderWire[];
  grouping: Grouping;
  leverage?: number;
  /** Sub-account the order was reviewed for (null = master). Sent as vaultAddress. */
  vaultAddress: string | null;
  summary: {
    coin: string; side: Side; size: string; price: string; notional: number; network: string; kind: string;
    /** Account label shown on the review card. */
    account: string;
  };
}

function accountLabel(sub: string | null): string {
  if (!sub) return 'Master account';
  const name = useWalletStore.getState().subAccounts.find(a => a.address === sub)?.name;
  const short = `${sub.slice(0, 6)}…${sub.slice(-4)}`;
  return name ? `Sub-account ${name} (${short})` : `Sub-account ${short}`;
}

export interface LiveResult { ok: boolean; message: string; statuses?: OrderStatus[] }

let perpDexsPromise: Promise<({ name: string } | null)[]> | null = null;
function perpDexs() {
  perpDexsPromise ??= postInfo<({ name: string } | null)[]>({ type: 'perpDexs' }).catch(e => { perpDexsPromise = null; throw e; });
  return perpDexsPromise;
}

export async function resolveAsset(coin: string): Promise<AssetInfo> {
  const dexs = coin.includes(':') ? await perpDexs() : [];
  const find = () => {
    const { meta, xyzMeta } = useMarketStore.getState();
    return buildAssetIndex(meta, [{ dex: 'xyz', meta: xyzMeta }], dexs).get(coin);
  };
  let a = find();
  if (!a) {
    // The list may have failed to load at startup, or the coin was listed since: fetch it again before refusing.
    const loaded = await useMarketStore.getState().loadMeta().then(() => true, () => false);
    a = find();
    const { meta, xyzMeta } = useMarketStore.getState();
    if (!a && (!loaded || !(coin.startsWith('xyz:') ? xyzMeta : meta))) {
      throw new Error(`Could not load Hyperliquid's asset list to look up ${coin}. Try again.`);
    }
  }
  if (!a) throw new Error(`${coin} is not tradable on Hyperliquid ${NETWORK}`);
  if (a.isDelisted) throw new Error(`${coin} is delisted`);
  return a;
}

function mid(coin: string): Decimal {
  const m = useMarketStore.getState().allMids[coin];
  if (!m || !(parseFloat(m) > 0)) throw new Error(`No live price for ${coin}`);
  return new Decimal(m);
}

function triggerWire(asset: AssetInfo, closeIsBuy: boolean, triggerPx: Decimal.Value, size: string, tpsl: TpSl): OrderWire {
  if (tpsl === 'tp' && makerTpOn()) return makerTpWire(asset, closeIsBuy, triggerPx, size);
  const px = new Decimal(triggerPx);
  const limit = closeIsBuy ? px.mul(1 + TRIGGER_SLIPPAGE) : px.mul(1 - TRIGGER_SLIPPAGE);
  return {
    a: asset.assetId, b: closeIsBuy,
    p: formatPrice(limit, asset.szDecimals), s: size, r: true,
    t: { trigger: { isMarket: true, triggerPx: formatPrice(px, asset.szDecimals), tpsl } },
  };
}

/** Trigger price just before `tp` for a maker TP, on the exchange's price grid and at least a tick before the TP. */
function makerTpTrigger(asset: AssetInfo, closeIsBuy: boolean, tp: Decimal): string {
  const want = new Decimal(tpTriggerPx(tp.toNumber(), closeIsBuy ? 'buy' : 'sell'));
  let trig = new Decimal(formatPrice(want, asset.szDecimals));
  if (closeIsBuy ? trig.lte(tp) : trig.gte(tp)) {
    const tick = hlTick(tp, asset.szDecimals);
    trig = new Decimal(formatPrice(closeIsBuy ? tp.plus(tick) : tp.minus(tick), asset.szDecimals));
  }
  return formatPrice(trig, asset.szDecimals);
}

/** Maker TP: limit trigger, trigger just before the TP, limit at the TP (see services/tpOrder). */
function makerTpWire(asset: AssetInfo, closeIsBuy: boolean, tpPx: Decimal.Value, size: string): OrderWire {
  const tp = new Decimal(formatPrice(tpPx, asset.szDecimals));
  return {
    a: asset.assetId, b: closeIsBuy, p: formatPrice(tp, asset.szDecimals), s: size, r: true,
    t: { trigger: { isMarket: false, triggerPx: makerTpTrigger(asset, closeIsBuy, tp), tpsl: 'tp' } },
  };
}

/** A TP as a plain resting order: reduce-only GTC limit at the TP. */
function tpLimitWire(asset: AssetInfo, closeIsBuy: boolean, px: Decimal.Value, size: string): OrderWire {
  return { a: asset.assetId, b: closeIsBuy, p: formatPrice(px, asset.szDecimals), s: size, r: true, t: { limit: { tif: 'Gtc' } } };
}

/** Validate and build the exact wires that will be signed. Throws with a user-facing message. */
export async function prepareOrder(input: LiveOrderInput): Promise<PreparedOrder> {
  const asset = await resolveAsset(input.coin);
  const isBuy = input.side === 'buy';
  const size = formatSize(input.size, asset.szDecimals);
  if (new Decimal(size).lte(0)) throw new Error(`Size rounds to zero at ${asset.szDecimals} decimals`);

  let price: string;
  let tif: TIF;
  if (input.kind === 'market') {
    const m = mid(input.coin);
    price = formatPrice(isBuy ? m.mul(1 + MARKET_SLIPPAGE) : m.mul(1 - MARKET_SLIPPAGE), asset.szDecimals);
    tif = 'Ioc';
  } else {
    if (input.price == null || !(new Decimal(input.price).gt(0))) throw new Error('Limit price required');
    price = formatPrice(input.price, asset.szDecimals);
    tif = input.tif ?? 'Gtc';
  }

  const refPx = input.kind === 'market' ? mid(input.coin) : new Decimal(price);
  const notional = refPx.mul(size).toNumber();
  if (!input.reduceOnly && notional < MIN_ORDER_USD) {
    throw new Error(`Order value $${notional.toFixed(2)} is below Hyperliquid's $${MIN_ORDER_USD} minimum`);
  }

  for (const [label, px] of [['TP', input.tp], ['SL', input.sl]] as const) {
    if (px == null) continue;
    const d = new Decimal(px);
    const above = d.gt(refPx);
    const wantAbove = (label === 'TP') === isBuy;
    if (above !== wantAbove) {
      throw new Error(`${label} ${d.toString()} is on the wrong side of entry ${refPx.toString()} for a ${input.side}`);
    }
  }

  const wires: OrderWire[] = [{
    a: asset.assetId, b: isBuy, p: price, s: size, r: !!input.reduceOnly, t: { limit: { tif } },
  }];
  if (input.tp != null) wires.push(triggerWire(asset, !isBuy, input.tp, size, 'tp'));
  if (input.sl != null) wires.push(triggerWire(asset, !isBuy, input.sl, size, 'sl'));

  return {
    asset,
    wires,
    grouping: wires.length > 1 ? 'normalTpsl' : 'na',
    leverage: input.reduceOnly ? undefined : input.leverage,
    vaultAddress: vault(),
    summary: { coin: input.coin, side: input.side, size, price, notional, network: NETWORK, kind: input.kind, account: accountLabel(vault()) },
  };
}

let client: ExchangeClient | null = null;
function exchange(): ExchangeClient {
  const { agent, tradingStatus } = useWalletStore.getState();
  if (!agent || tradingStatus !== 'ready') throw new Error('Connect a wallet and enable trading first');
  if (client?.signerAddress !== agent.address) client = new ExchangeClient(agent, { apiBase: API_BASE, isMainnet: IS_MAINNET });
  return client;
}

/** Sub-account to act on (sent as vaultAddress), or null for the master account. */
function vault(): string | null {
  return useWalletStore.getState().subAccount;
}

function refreshAccount() {
  const user = selectActiveAccount(useWalletStore.getState());
  if (user) void useLiveAccountStore.getState().refresh(user);
}

/** Positions in the account store must belong to the account the action targets; load them if not. */
export async function ensureSynced() {
  const want = selectActiveAccount(useWalletStore.getState());
  const store = useLiveAccountStore.getState();
  if (want && (store.user !== want || store.lastSync == null)) await store.refresh(want);
}

async function run(fn: () => Promise<LiveResult>): Promise<LiveResult> {
  try {
    return await fn();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (e instanceof ExchangeError && isUnknownSignerError(message)) {
      useWalletStore.getState().invalidateAgent(
        useWalletStore.getState().source === 'browser'
          ? 'Trading key is not approved for this account on Hyperliquid; enable trading again'
          : 'This API wallet is not approved for that account (or the account has no deposit)',
      );
    }
    return { ok: false, message };
  } finally {
    refreshAccount();
  }
}

function describeStatuses(statuses: OrderStatus[]): LiveResult {
  const parts = statuses.map(s => {
    switch (s.kind) {
      case 'resting': return `resting #${s.oid}`;
      case 'filled': return `filled ${s.totalSz} @ ${s.avgPx}`;
      case 'pending': return s.detail;
      case 'error': return `rejected: ${s.message}`;
    }
  });
  return { ok: statuses.length > 0 && statuses.every(s => s.kind !== 'error'), message: parts.join(' | ') || 'No status returned', statuses };
}

/** Leverage this session already set, keyed by signer, account and coin. */
const appliedLeverage = new Map<string, number>();

/** Align account leverage for the asset before an opening order. Skips when it already matches. */
async function ensureLeverage(asset: AssetInfo, leverage: number, vaultAddress: string | null) {
  const lev = Math.max(1, Math.min(Math.floor(leverage), asset.maxLeverage));
  const ex = exchange();
  const key = `${ex.signerAddress}:${vaultAddress ?? 'master'}:${asset.coin}`;
  const pos = useLiveAccountStore.getState().positions.find(p => p.coin === asset.coin);
  if (pos ? pos.leverage.value === lev : appliedLeverage.get(key) === lev) return;
  const isCross = pos ? pos.leverage.type === 'cross' : !asset.onlyIsolated;
  await ex.updateLeverage(asset.assetId, isCross, lev, vaultAddress);
  appliedLeverage.set(key, lev);
}

export function submitPrepared(p: PreparedOrder): Promise<LiveResult> {
  return run(async () => {
    const v = p.vaultAddress;
    if (v !== vault()) throw new Error('Account changed after review; review the order again');
    if (p.leverage) { await ensureSynced(); await ensureLeverage(p.asset, p.leverage, v); }
    return describeStatuses(await exchange().placeOrders(p.wires, p.grouping, v));
  });
}

export async function placeLiveOrder(input: LiveOrderInput): Promise<LiveResult> {
  let prepared: PreparedOrder;
  try { prepared = await prepareOrder(input); } catch (e) { return { ok: false, message: e instanceof Error ? e.message : String(e) }; }
  return submitPrepared(prepared);
}

/**
 * Entry with several TPs: one entry + TP + SL bracket per TP, each on its share of the size.
 * Hyperliquid does not document what one TP filling does to the shared SL of an order-attached group,
 * so every share carries its own SL and a TP fill only ever ends its own bracket.
 * All brackets are validated before the first is sent, and sending stops at the first failure.
 * `placed` counts the brackets whose entry the exchange took, so a caller never resends those.
 */
export async function placeLiveSplit(
  input: Omit<LiveOrderInput, 'tp'>, tps: { price: number; pct: number }[],
): Promise<LiveResult & { placed: number }> {
  const prepared: PreparedOrder[] = [];
  try {
    const { szDecimals } = await resolveAsset(input.coin);
    const lots = (x: Decimal) => x.toDecimalPlaces(szDecimals, Decimal.ROUND_DOWN);
    const total = lots(new Decimal(input.size));
    let left = total;
    for (const [i, tp] of tps.entries()) {
      // The last bracket takes what rounding leaves, so the shares add up to the whole size.
      const size = i === tps.length - 1 ? left : lots(total.mul(tp.pct).div(100));
      left = left.minus(size);
      try {
        if (size.lte(0)) throw new Error('its share of the size rounds to zero');
        prepared.push(await prepareOrder({ ...input, size, tp: tp.price }));
      } catch (e) {
        throw new Error(`TP${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } catch (e) {
    return { ok: false, placed: 0, message: e instanceof Error ? e.message : String(e) };
  }

  const messages: string[] = [];
  for (const [i, p] of prepared.entries()) {
    const r = await submitPrepared(p);
    messages.push(`TP${i + 1}: ${r.message}`);
    if (!r.ok) {
      const entry = r.statuses?.[0];
      const placed = i + (entry && entry.kind !== 'error' ? 1 : 0);
      const head = placed ? `Only ${placed} of ${prepared.length} entries placed, check your orders. ` : '';
      return { ok: false, placed, message: head + messages.join(' | ') };
    }
  }
  return { ok: true, placed: prepared.length, message: messages.join(' | ') };
}

/**
 * TP or SL for the whole open position. With maker TP on, a TP is a resting reduce-only limit at the
 * TP (on the book now, so it pays maker); otherwise, and for an SL, a reduce-only market trigger.
 */
export function placeLivePositionTrigger(coin: string, tpsl: TpSl, triggerPx: Decimal.Value): Promise<LiveResult> {
  return run(async () => {
    await ensureSynced();
    const v = vault();
    const pos = useLiveAccountStore.getState().positions.find(p => p.coin === coin);
    if (!pos) throw new Error(`No open ${coin} position`);
    const asset = await resolveAsset(coin);
    if (tpsl === 'tp' && makerTpOn()) {
      const closeIsBuy = pos.szi < 0;
      const px = new Decimal(formatPrice(triggerPx, asset.szDecimals));
      const m = mid(coin);
      if (closeIsBuy ? px.gte(m) : px.lte(m)) throw new Error(`TP ${px.toString()} must be ${closeIsBuy ? 'below' : 'above'} the current price ${m.toString()}`);
      return describeStatuses(await exchange().placeOrders([tpLimitWire(asset, closeIsBuy, px, formatSize(Math.abs(pos.szi), asset.szDecimals))], 'na', v));
    }
    const wire = triggerWire(asset, pos.szi < 0, triggerPx, formatSize(Math.abs(pos.szi), asset.szDecimals), tpsl);
    return describeStatuses(await exchange().placeOrders([wire], 'na', v));
  });
}

export function closeLivePosition(coin: string): Promise<LiveResult> {
  return run(async () => {
    await ensureSynced();
    const v = vault();
    const pos = useLiveAccountStore.getState().positions.find(p => p.coin === coin);
    if (!pos) throw new Error(`No open ${coin} position`);
    const p = await prepareOrder({ coin, side: pos.szi > 0 ? 'sell' : 'buy', size: Math.abs(pos.szi), kind: 'market', reduceOnly: true });
    return describeStatuses(await exchange().placeOrders(p.wires, 'na', v));
  });
}

export function cancelLiveOrders(orders: { coin: string; oid: number }[]): Promise<LiveResult> {
  return run(async () => {
    if (!orders.length) return { ok: true, message: 'Nothing to cancel' };
    const v = vault();
    const cancels = await Promise.all(orders.map(async o => ({ a: (await resolveAsset(o.coin)).assetId, o: o.oid })));
    const res = await exchange().cancel(cancels, v);
    const failed = res.filter(r => !r.ok) as { ok: false; message: string }[];
    return failed.length
      ? { ok: false, message: failed.map(f => f.message).join(' | ') }
      : { ok: true, message: `Cancelled ${res.length} order${res.length === 1 ? '' : 's'}` };
  });
}

/** TP or SL kind from Hyperliquid's order type label ("Take Profit Market", "Stop Limit"...). */
export function triggerKind(orderType: string): TpSl | undefined {
  if (/take profit/i.test(orderType)) return 'tp';
  if (/stop/i.test(orderType)) return 'sl';
  return undefined;
}

/**
 * Build the batchModify wire that moves a live TP/SL trigger to `newTriggerPx`, keeping
 * its side, size, reduce-only flag and market/limit type. Throws with a user-facing message.
 */
export async function prepareTriggerMove(order: LiveOpenOrder, newTriggerPx: Decimal.Value): Promise<{ oid: number; order: OrderWire; triggerPx: string }> {
  const tpsl = triggerKind(order.orderType);
  if (!order.isTrigger || !tpsl) throw new Error(`Order #${order.oid} is not a TP/SL trigger`);
  const asset = await resolveAsset(order.coin);
  const px = new Decimal(newTriggerPx);
  if (!px.isFinite() || px.lte(0)) throw new Error(`Invalid trigger price ${newTriggerPx}`);
  const closeIsBuy = order.side === 'buy';
  const sz = new Decimal(order.sz);

  // A limit TP's line is its limit (the TP); move the limit there and keep the trigger just before it.
  if (isLiveLimitTp(order)) {
    const tp = new Decimal(formatPrice(px, asset.szDecimals));
    const m = mid(order.coin);
    if (closeIsBuy ? tp.gte(m) : tp.lte(m)) {
      throw new Error(`TP ${tp.toString()} must be ${closeIsBuy ? 'below' : 'above'} the current price ${m.toString()}`);
    }
    const triggerPx = makerTpTrigger(asset, closeIsBuy, tp);
    return {
      oid: order.oid,
      triggerPx: tp.toString(),
      order: {
        a: asset.assetId, b: closeIsBuy, p: formatPrice(tp, asset.szDecimals),
        s: sz.gt(0) ? formatSize(sz, asset.szDecimals) : '0', r: order.reduceOnly,
        t: { trigger: { isMarket: false, triggerPx, tpsl: 'tp' } },
      },
    };
  }

  const triggerPx = formatPrice(px, asset.szDecimals);

  // A trigger dropped through the current price would fire at once; refuse instead.
  const m = mid(order.coin);
  const wantAbove = (tpsl === 'tp') !== closeIsBuy;
  const t = new Decimal(triggerPx);
  if (wantAbove ? t.lte(m) : t.gte(m)) {
    throw new Error(`${tpsl.toUpperCase()} ${triggerPx} must be ${wantAbove ? 'above' : 'below'} the current price ${m.toString()}`);
  }

  const isMarket = /market/i.test(order.orderType);
  const limit = isMarket
    ? (closeIsBuy ? t.mul(1 + TRIGGER_SLIPPAGE) : t.mul(1 - TRIGGER_SLIPPAGE))
    // Limit triggers keep their offset from the trigger.
    : new Decimal(order.limitPx).plus(t.minus(order.triggerPx));
  if (limit.lte(0)) throw new Error(`Limit price for #${order.oid} would be ${limit.toString()}`);
  return {
    oid: order.oid,
    triggerPx,
    order: {
      a: asset.assetId, b: closeIsBuy, p: formatPrice(limit, asset.szDecimals),
      s: sz.gt(0) ? formatSize(sz, asset.szDecimals) : '0', r: order.reduceOnly,
      t: { trigger: { isMarket, triggerPx, tpsl } },
    },
  };
}

/** A resting live limit order (not a trigger), the kind a chart drag can move. */
export function isLiveLimit(order: { isTrigger: boolean; orderType: string }): boolean {
  return !order.isTrigger && /limit/i.test(order.orderType);
}

/**
 * Build the batchModify wire that moves a resting live limit order to `newPx`, keeping
 * its side, remaining size, reduce-only flag and time in force. Throws with a user-facing message.
 */
export async function prepareLimitMove(order: LiveOpenOrder, newPx: Decimal.Value): Promise<{ oid: number; order: OrderWire; px: string }> {
  if (!isLiveLimit(order)) throw new Error(`Order #${order.oid} is not a resting limit order`);
  const asset = await resolveAsset(order.coin);
  const raw = new Decimal(newPx);
  if (!raw.isFinite() || raw.lte(0)) throw new Error(`Invalid limit price ${newPx}`);
  const px = formatPrice(raw, asset.szDecimals);

  // A limit dragged through the current price would fill at once as a taker; refuse instead.
  const m = mid(order.coin);
  const isBuy = order.side === 'buy';
  const p = new Decimal(px);
  if (isBuy ? p.gte(m) : p.lte(m)) {
    throw new Error(`${isBuy ? 'Buy' : 'Sell'} limit ${px} must be ${isBuy ? 'below' : 'above'} the current price ${m.toString()}`);
  }
  const tif: TIF = order.tif === 'Alo' || order.tif === 'Ioc' ? order.tif : 'Gtc';
  return {
    oid: order.oid,
    px,
    order: {
      a: asset.assetId, b: isBuy, p: px,
      s: formatSize(order.sz, asset.szDecimals), r: order.reduceOnly,
      t: { limit: { tif } },
    },
  };
}

/** Move a resting live limit order to a new price in place (batchModify). */
export function modifyLiveLimit(order: LiveOpenOrder, newPx: Decimal.Value): Promise<LiveResult> {
  return run(async () => {
    const m = await prepareLimitMove(order, newPx);
    const statuses = await exchange().batchModify([{ oid: m.oid, order: m.order }], vault());
    const res = statuses.length ? describeStatuses(statuses) : { ok: true, message: '', statuses };
    return res.ok ? { ...res, message: `Limit ${order.side} moved to ${m.px}` } : res;
  });
}

/** Move a live TP/SL trigger order to a new trigger price in place (batchModify). */
export function modifyLiveTrigger(order: LiveOpenOrder, newTriggerPx: Decimal.Value): Promise<LiveResult> {
  return run(async () => {
    const m = await prepareTriggerMove(order, newTriggerPx);
    const statuses = await exchange().batchModify([{ oid: m.oid, order: m.order }], vault());
    // Request-level rejections throw; a bare `default` response with no statuses means it was accepted.
    const res = statuses.length ? describeStatuses(statuses) : { ok: true, message: '', statuses };
    return res.ok ? { ...res, message: `${triggerKind(order.orderType)!.toUpperCase()} moved to ${m.triggerPx}` } : res;
  });
}

/* Chase close: post-only reduce-only limits that follow the touch (see services/chase). */

function randomCloid(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return '0x' + Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

function chaseWire(asset: AssetInfo, isBuy: boolean, px: Decimal.Value, size: Decimal.Value, cloid: string): OrderWire {
  return {
    a: asset.assetId, b: isBuy, p: formatPrice(px, asset.szDecimals),
    s: formatSize(size, asset.szDecimals), r: true, t: { limit: { tif: 'Alo' } }, c: cloid,
  };
}

/** The live account and sub-account a chase acts on, fixed when it starts. */
export interface LiveChaseTarget { coin: string; user: string; vault: string | null; signer: string }

export function liveChaseTarget(coin: string): LiveChaseTarget {
  const user = selectActiveAccount(useWalletStore.getState());
  if (!user) throw new Error('Connect a wallet first');
  return { coin, user, vault: vault(), signer: exchange().signerAddress };
}

export function liveChaseValid(t: LiveChaseTarget): boolean {
  const w = useWalletStore.getState();
  return w.tradingStatus === 'ready' && w.agent?.address === t.signer
    && selectActiveAccount(w) === t.user && vault() === t.vault;
}

/** Signed position size straight from the exchange, not the polled store. */
export async function livePositionSize(t: LiveChaseTarget): Promise<Decimal> {
  const dex = t.coin.includes(':') ? t.coin.split(':')[0] : '';
  const state = await postInfo<{ assetPositions?: { position: { coin: string; szi: string } }[] }>(
    { type: 'clearinghouseState', user: t.user, ...(dex ? { dex } : {}) });
  const p = state?.assetPositions?.find(ap => ap.position.coin === t.coin);
  return new Decimal(p?.position.szi ?? 0);
}

export type ChaseSend = { kind: 'resting'; oid: number; cloid: string } | { kind: 'filled' } | { kind: 'unknown'; cloid: string } | { kind: 'rejected'; message: string };

function chaseResult(statuses: OrderStatus[], cloid: string): ChaseSend {
  const s = statuses[0];
  if (!s) return { kind: 'unknown', cloid };
  if (s.kind === 'resting') return { kind: 'resting', oid: s.oid, cloid };
  if (s.kind === 'filled') return { kind: 'filled' };
  if (s.kind === 'error') return { kind: 'rejected', message: s.message };
  return { kind: 'unknown', cloid };
}

async function chaseSend(t: LiveChaseTarget, send: (ex: ExchangeClient, cloid: string, asset: AssetInfo) => Promise<OrderStatus[]>): Promise<ChaseSend> {
  const cloid = randomCloid();
  try {
    return chaseResult(await send(exchange(), cloid, await resolveAsset(t.coin)), cloid);
  } catch (e) {
    return { kind: 'rejected', message: e instanceof Error ? e.message : String(e) };
  }
}

export function placeChaseLimit(t: LiveChaseTarget, isBuy: boolean, px: Decimal.Value, size: Decimal.Value): Promise<ChaseSend> {
  return chaseSend(t, (ex, cloid, asset) => ex.placeOrders([chaseWire(asset, isBuy, px, size, cloid)], 'na', t.vault));
}

export function moveChaseLimit(t: LiveChaseTarget, oid: number, isBuy: boolean, px: Decimal.Value, size: Decimal.Value): Promise<ChaseSend> {
  return chaseSend(t, (ex, cloid, asset) => ex.batchModify([{ oid, order: chaseWire(asset, isBuy, px, size, cloid) }], t.vault));
}

/** Oid of a resting order by its client order id, or null. */
export async function findLiveOrderByCloid(t: LiveChaseTarget, cloid: string): Promise<number | null> {
  const dex = t.coin.includes(':') ? t.coin.split(':')[0] : '';
  const orders = await postInfo<{ oid: number; cloid?: string | null }[]>(
    { type: 'frontendOpenOrders', user: t.user, ...(dex ? { dex } : {}) });
  return orders.find(o => o.cloid?.toLowerCase() === cloid.toLowerCase())?.oid ?? null;
}

export async function cancelChaseLimit(t: LiveChaseTarget, oid: number): Promise<void> {
  const asset = await resolveAsset(t.coin);
  await exchange().cancel([{ a: asset.assetId, o: oid }], t.vault);
}

/** Reduce-only IOC market close of `signedSize` (the size just read from the exchange). */
export function marketCloseSize(t: LiveChaseTarget, signedSize: Decimal): Promise<LiveResult> {
  return run(async () => {
    const p = await prepareOrder({ coin: t.coin, side: signedSize.gt(0) ? 'sell' : 'buy', size: signedSize.abs(), kind: 'market', reduceOnly: true });
    return describeStatuses(await exchange().placeOrders(p.wires, 'na', t.vault));
  });
}

export async function liveSzDecimals(coin: string): Promise<number> {
  return (await resolveAsset(coin)).szDecimals;
}

export function refreshLiveAccount(): void {
  refreshAccount();
}

/** TP triggers being swapped for a resting limit, and ones that failed recently (oid -> retry after). */
const resting = new Set<number>();
const retryAfter = new Map<number, number>();
const RETRY_MS = 30_000;

/**
 * Once an entry has filled its TP trigger is live; swap it for a reduce-only GTC limit at the TP, so the
 * TP sits on the book and pays maker. The limit goes on before the trigger is cancelled, so the
 * position is never without a TP. TPs still waiting on an unfilled entry are left alone.
 */
export async function restLiveTps(): Promise<void> {
  if (!makerTpOn()) return;
  const w = useWalletStore.getState();
  if (w.tradingStatus !== 'ready') return;
  const { positions, openOrders } = useLiveAccountStore.getState();
  const waiting = new Set(openOrders.flatMap(o => o.childOids ?? []));
  const now = Date.now();
  for (const o of openOrders) {
    if (!o.isTrigger || triggerKind(o.orderType) !== 'tp' || waiting.has(o.oid) || resting.has(o.oid)) continue;
    if ((retryAfter.get(o.oid) ?? 0) > now) continue;
    const pos = positions.find(p => p.coin === o.coin);
    if (!pos || (pos.szi < 0) !== (o.side === 'buy')) continue;
    resting.add(o.oid);
    try {
      const asset = await resolveAsset(o.coin);
      const posSz = new Decimal(Math.abs(pos.szi));
      const sz = new Decimal(o.sz);
      const size = formatSize(sz.gt(0) && sz.lt(posSz) ? sz : posSz, asset.szDecimals);
      const px = isLiveLimitTp(o) ? o.limitPx : o.triggerPx;
      const v = vault();
      // A limit already there (an earlier swap whose cancel failed) is enough; only the trigger goes.
      const pxWire = formatPrice(px, asset.szDecimals);
      const already = openOrders.some(x => x.coin === o.coin && !x.isTrigger && x.reduceOnly && x.side === o.side
        && formatPrice(x.limitPx, asset.szDecimals) === pxWire);
      if (!already) {
        const placed = await exchange().placeOrders([tpLimitWire(asset, o.side === 'buy', px, size)], 'na', v);
        if (placed[0]?.kind === 'error') throw new Error(placed[0].message);
      }
      await exchange().cancel([{ a: asset.assetId, o: o.oid }], v);
      // Until the account refresh drops it, a stale list still shows the trigger: don't swap it twice.
      retryAfter.set(o.oid, now + 60_000);
    } catch {
      retryAfter.set(o.oid, now + RETRY_MS);
    } finally {
      resting.delete(o.oid);
      refreshAccount();
    }
  }
}
