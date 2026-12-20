import { useSettingsStore } from '../store/useSettingsStore.ts';
import type { OrderType, Side } from '../types/order.ts';

/**
 * Maker TP: instead of a market trigger at the TP, a limit trigger whose trigger sits `tpLeadPct`
 * before the TP and whose limit is the TP. When price reaches the trigger the limit goes on the
 * book ahead of price and fills as maker; if price jumps through the TP it fills at once as taker,
 * at the TP or better.
 */
export function makerTpOn(): boolean {
  return useSettingsStore.getState().makerTp;
}

/** Trigger price for a maker TP at `tp` closed by `closeSide` (sell closes a long: trigger below the TP). */
export function tpTriggerPx(tp: number, closeSide: Side): number {
  const lead = tp * useSettingsStore.getState().tpLeadPct / 100;
  const px = closeSide === 'sell' ? tp - lead : tp + lead;
  return +px.toPrecision(10);
}

/** Order type of a TP at `tp`: a maker limit trigger when the setting is on, a market trigger otherwise. */
export function tpOrderType(tp: number | string, closeSide: Side): OrderType {
  const px = Number(tp);
  return makerTpOn()
    ? { trigger: { isMarket: false, triggerPx: String(tpTriggerPx(px, closeSide)), tpsl: 'tp' } }
    : { trigger: { isMarket: true, triggerPx: String(tp), tpsl: 'tp' } };
}

/** The price an exit order closes at, as the user set it: the limit of a limit TP, else the trigger (or limit). */
export function paperExitPx<T extends { tpsl?: 'tp' | 'sl'; isMarket?: boolean; triggerPx?: T['price']; price: { toNumber(): number } }>(o: T): T['price'] {
  return o.tpsl === 'tp' && o.isMarket === false ? o.price : (o.triggerPx ?? o.price);
}

/** Live: a "Take Profit Limit" trigger rests a limit at limitPx; its TP price is that limit. */
export function isLiveLimitTp(o: { isTrigger: boolean; orderType: string }): boolean {
  return o.isTrigger && /take profit/i.test(o.orderType) && !/market/i.test(o.orderType);
}

export function liveExitPx(o: { isTrigger: boolean; orderType: string; triggerPx: string; limitPx: string }): string {
  return o.isTrigger && !isLiveLimitTp(o) ? o.triggerPx : o.limitPx;
}
