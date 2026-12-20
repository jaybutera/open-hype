import Decimal from 'decimal.js';
import type { Side, TpSl } from '../../types/order.ts';

export interface PaperOrder {
  id: string;
  coin: string;
  side: Side;
  price: Decimal;
  size: Decimal;
  reduceOnly: boolean;
  type: 'limit' | 'trigger';
  triggerPx?: Decimal;
  tpsl?: TpSl;
  isMarket?: boolean;
  timestamp: number;
  /** If set, this order only activates after the parent order has filled. */
  parentOid?: string;
  /** Set when the parent order fills, used to ignore wicks from before the entry. */
  parentFilledAt?: number;
}

export interface FillResult {
  order: PaperOrder;
  fillPrice: Decimal;
  fillSize: Decimal;
  isMaker: boolean;
}

/**
 * Check if a limit order should fill given the current price.
 */
export function shouldFillLimit(order: PaperOrder, midPrice: Decimal): boolean {
  if (order.type !== 'limit') return false;
  if (order.side === 'buy') return midPrice.lte(order.price);
  return midPrice.gte(order.price);
}

/**
 * Check if a trigger (stop/TP) order should activate given the current price.
 */
export function shouldTrigger(order: PaperOrder, midPrice: Decimal): boolean {
  if (order.type !== 'trigger' || !order.triggerPx) return false;

  if (order.tpsl === 'sl') {
    // Stop loss: long SL triggers when price drops, short SL triggers when price rises
    if (order.side === 'sell') return midPrice.lte(order.triggerPx); // long SL
    return midPrice.gte(order.triggerPx); // short SL
  }
  if (order.tpsl === 'tp') {
    // Take profit: long TP triggers when price rises, short TP triggers when price drops
    if (order.side === 'sell') return midPrice.gte(order.triggerPx); // long TP
    return midPrice.lte(order.triggerPx); // short TP
  }
  return false;
}

/**
 * Check if a trigger order should activate given a candle's high and low.
 * This catches wicks that cross the trigger but where mid price may not.
 */
export function shouldTriggerFromCandle(
  order: PaperOrder,
  high: Decimal,
  low: Decimal,
): boolean {
  if (order.type !== 'trigger' || !order.triggerPx) return false;

  if (order.tpsl === 'sl') {
    if (order.side === 'sell') return low.lte(order.triggerPx);  // long SL
    return high.gte(order.triggerPx);  // short SL
  }
  if (order.tpsl === 'tp') {
    if (order.side === 'sell') return high.gte(order.triggerPx); // long TP
    return low.lte(order.triggerPx);  // short TP
  }
  return false;
}

/**
 * Match trigger orders against candle high/low.
 * Fills at the trigger price (the order would have been hit at that exact level).
 */
export function matchTriggersByCandle(
  orders: PaperOrder[],
  high: Decimal,
  low: Decimal,
  allOpenOrders?: PaperOrder[],
  candleOpenTime?: number,
): FillResult[] {
  const fills: FillResult[] = [];

  for (const order of orders) {
    if (order.type !== 'trigger' || order.isMarket === false) continue;
    // Skip orders whose parent entry hasn't filled yet
    if (order.parentOid && allOpenOrders) {
      if (allOpenOrders.some(o => o.id === order.parentOid)) continue;
    }
    // Skip wicks from before the parent filled — the candle's high/low can include
    // ranges traded before the entry was even live.
    if (
      order.parentFilledAt !== undefined &&
      candleOpenTime !== undefined &&
      order.parentFilledAt >= candleOpenTime
    ) continue;
    if (!shouldTriggerFromCandle(order, high, low)) continue;

    fills.push({
      order,
      fillPrice: order.triggerPx!,  // fill at trigger price
      fillSize: order.size,
      isMaker: false,
    });
  }

  return fills;
}

/**
 * Attempt to fill orders against a new price tick.
 * Returns orders that should be filled this tick.
 */
export function matchOrders(orders: PaperOrder[], midPrice: Decimal, allOpenOrders?: PaperOrder[]): FillResult[] {
  const fills: FillResult[] = [];
  // Track parent orders filled in this batch so children can activate
  const filledParentIds = new Set<string>();

  for (const order of orders) {
    // Skip orders whose parent entry hasn't filled yet
    if (order.parentOid && allOpenOrders) {
      const parentStillOpen = allOpenOrders.some(o => o.id === order.parentOid);
      if (parentStillOpen && !filledParentIds.has(order.parentOid)) continue;
    }

    if (order.type === 'limit') {
      if (shouldFillLimit(order, midPrice)) {
        filledParentIds.add(order.id);
        fills.push({
          order,
          fillPrice: order.price,  // fill at limit price (maker)
          fillSize: order.size,
          isMaker: true,
        });
      }
    } else if (order.type === 'trigger') {
      // Limit triggers are not filled here: the engine turns them into resting limits (activateLimitTriggers).
      if (order.isMarket !== false && shouldTrigger(order, midPrice)) {
        fills.push({
          order,
          fillPrice: midPrice,  // fill at market (taker)
          fillSize: order.size,
          isMaker: false,
        });
      }
    }
  }

  return fills;
}

/** How long the touch price must sit at or through a resting limit before it fills. */
export const LIMIT_DWELL_MS = 2000;

/**
 * Whether a resting limit is at its price: a buy when the touch price for the
 * bid side is at or below the limit, a sell when the ask-side price is at or above.
 * Live passes the last trade for both; replay passes the recorded bid and ask.
 */
export function limitTouched(order: PaperOrder, bidSidePx: Decimal, askSidePx: Decimal): boolean {
  if (order.type !== 'limit') return false;
  return order.side === 'buy' ? bidSidePx.lte(order.price) : askSidePx.gte(order.price);
}

/** Dwell-timer key; a moved order (new price) restarts its timer. */
export function dwellKey(order: PaperOrder): string {
  return `${order.id}|${order.price.toString()}`;
}

/**
 * Limits whose price has been at or through the limit for LIMIT_DWELL_MS.
 * `since` maps dwellKey to the time the touch began. Fills at the limit (maker).
 */
export function matchDwell(
  orders: PaperOrder[],
  since: Map<string, number>,
  now: number,
  allOpenOrders?: PaperOrder[],
): FillResult[] {
  const fills: FillResult[] = [];
  for (const order of orders) {
    if (order.type !== 'limit') continue;
    if (order.parentOid && allOpenOrders?.some(o => o.id === order.parentOid)) continue;
    const t = since.get(dwellKey(order));
    if (t === undefined || now - t < LIMIT_DWELL_MS) continue;
    fills.push({ order, fillPrice: order.price, fillSize: order.size, isMaker: true });
  }
  return fills;
}

/**
 * Limit triggers (maker TPs) whose trigger price was reached, by the mid or a candle's high/low.
 * Same parent rules as market triggers: not before the entry fills, not on a wick from before it.
 */
export function limitTriggersHit(
  orders: PaperOrder[],
  high: Decimal,
  low: Decimal,
  allOpenOrders: PaperOrder[],
  candleOpenTime?: number,
): PaperOrder[] {
  return orders.filter(order => {
    if (order.type !== 'trigger' || order.isMarket !== false) return false;
    if (order.parentOid && allOpenOrders.some(o => o.id === order.parentOid)) return false;
    if (candleOpenTime !== undefined && order.parentFilledAt !== undefined && order.parentFilledAt >= candleOpenTime) return false;
    return shouldTriggerFromCandle(order, high, low);
  });
}
