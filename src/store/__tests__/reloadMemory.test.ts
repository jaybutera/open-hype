// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

/** The stores as a freshly loaded page has them. */
async function load() {
  vi.resetModules();
  const { useSettingsStore } = await import('../useSettingsStore.ts');
  const { useMarketStore } = await import('../useMarketStore.ts');
  return { settings: useSettingsStore, market: useMarketStore };
}

beforeEach(() => localStorage.clear());

it('starts on paper and BTC 5m in a new browser', async () => {
  const { settings, market } = await load();
  expect(settings.getState().mode).toBe('paper');
  expect(market.getState().panes.primary).toMatchObject({ asset: 'BTC', interval: '5m' });
});

it('comes back to the mode and chart it was left on', async () => {
  const a = await load();
  a.settings.getState().setMode('live');
  a.market.getState().setAsset('HYPE');
  a.market.getState().setInterval('15m');
  const b = await load();
  expect(b.settings.getState().mode).toBe('live');
  expect(b.market.getState().panes.primary).toMatchObject({ asset: 'HYPE', interval: '15m' });
});
