/** Which Hyperliquid network the app talks to: always mainnet. Market data, asset ids and signatures depend on it. */
export type Network = 'mainnet' | 'testnet';

const URLS: Record<Network, { api: string; ws: string }> = {
  mainnet: { api: 'https://api.hyperliquid.xyz', ws: 'wss://api.hyperliquid.xyz/ws' },
  testnet: { api: 'https://api.hyperliquid-testnet.xyz', ws: 'wss://api.hyperliquid-testnet.xyz/ws' },
};

export const NETWORK: Network = 'mainnet';
export const IS_MAINNET = NETWORK === 'mainnet';
export const NETWORK_URLS = URLS[NETWORK];
export const urlsFor = (n: Network) => URLS[n];
