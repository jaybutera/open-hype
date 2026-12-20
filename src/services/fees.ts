import { hip3Rates, type DexFee } from '../engine/paper/pnl.ts';
import { useFeeStore } from '../store/useFeeStore.ts';
import { useMarketStore } from '../store/useMarketStore.ts';

/** HIP-3 fee settings from the loaded xyz dex meta. */
export function dexFeeOf(coin: string): DexFee | undefined {
  if (!coin.includes(':')) return undefined;
  const u = useMarketStore.getState().xyzMeta?.universe.find(a => a.name === coin);
  if (!u?.deployerFeeScale) return undefined;
  return { deployerFeeScale: Number(u.deployerFeeScale), growthMode: u.growthMode === 'enabled' };
}

/** Maker and taker rates the account pays on `coin`, as fractions of notional. */
export function feeRatesFor(coin: string): { maker: number; taker: number } {
  const { makerRate, takerRate } = useFeeStore.getState();
  const dex = dexFeeOf(coin);
  const r = dex ? hip3Rates(makerRate, takerRate, dex) : { makerRate, takerRate };
  return { maker: Number(r.makerRate), taker: Number(r.takerRate) };
}
