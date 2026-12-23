// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { JournalCapture } from '../JournalCapture.tsx';
import { useSettingsStore } from '../../../store/useSettingsStore.ts';
import { useLiveAccountStore, type LivePosition } from '../../../store/useLiveAccountStore.ts';
import { useMarketStore } from '../../../store/useMarketStore.ts';

const posts: Record<string, unknown>[] = [];
let ok = true;

beforeEach(() => {
  posts.length = 0;
  ok = true;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(ok ? { books: [], trades: [], notes: [] } : { error: 'disk full' }), { status: ok ? 200 : 500 });
  });
  useSettingsStore.setState({ mode: 'live' });
  useMarketStore.setState(s => ({ panes: { ...s.panes, primary: { ...s.panes.primary!, asset: 'BTC', interval: '5m' } } }));
  useLiveAccountStore.setState({ user: '0xAbc', positions: [{ coin: 'HYPE', szi: -2, entryPx: 65 } as LivePosition] });
});
afterEach(() => vi.unstubAllGlobals());

async function write(text: string) {
  const user = userEvent.setup();
  render(<JournalCapture />);
  await user.click(screen.getByTitle('Quick journal note'));
  await user.type(screen.getByPlaceholderText('What are you thinking?'), text);
  await user.click(screen.getByText('Save'));
}

it('saves the text with the chart, account and open positions', async () => {
  await write('btc looks heavy');
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({
    text: 'btc looks heavy', coin: 'BTC', interval: '5m', book: 'live:0xabc',
    positions: [{ coin: 'HYPE', side: 'short', size: 2, entryPx: 65 }],
  });
  expect(posts[0].tradeId).toBeUndefined();
});

it('keeps the text and says so when saving fails', async () => {
  ok = false;
  await write('do not lose me');
  await waitFor(() => expect(screen.getByText('Not saved: disk full')).toBeInTheDocument());
  expect(screen.getByDisplayValue('do not lose me')).toBeInTheDocument();
});
