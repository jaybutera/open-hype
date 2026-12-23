// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { JournalCapture } from '../JournalCapture.tsx';
import { useSettingsStore } from '../../../store/useSettingsStore.ts';
import { useLiveAccountStore, type LivePosition } from '../../../store/useLiveAccountStore.ts';
import { useMarketStore } from '../../../store/useMarketStore.ts';
import { useJournalStore } from '../../../store/useJournalStore.ts';

const USER = '0xAbc';
const add = vi.fn();
const position = (coin: string) => ({ coin, szi: 1 }) as LivePosition;

beforeEach(() => {
  add.mockReset().mockResolvedValue(undefined);
  useJournalStore.setState({ add });
  useSettingsStore.setState({ mode: 'live' });
  useMarketStore.setState(s => ({ panes: { ...s.panes, primary: { ...s.panes.primary!, asset: 'HYPE' } } }));
  useLiveAccountStore.setState({ user: USER, positions: [] });
});

async function write(text: string, pick?: string) {
  const user = userEvent.setup();
  render(<JournalCapture />);
  await user.click(screen.getByTitle('Quick journal note'));
  if (pick) await user.click(screen.getByRole('button', { name: pick }));
  await user.type(screen.getByPlaceholderText('What are you thinking?'), text);
  return user;
}

describe('JournalCapture', () => {
  it('saves to the general journal when flat', async () => {
    const user = await write('chop, waiting');
    await user.click(screen.getByText('Save'));
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ text: 'chop, waiting', scope: 'general', coin: 'HYPE' }));
  });

  it('saves to the open trade on the charted asset, also if it closes while typing', async () => {
    useLiveAccountStore.setState({ positions: [position('HYPE')] });
    const user = await write('holding');
    useLiveAccountStore.setState({ positions: [] });
    await user.click(screen.getByText('Save'));
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ scope: 'trade', coin: 'HYPE', book: 'live:0xabc' }));
  });

  it('goes to general when the open trade is on another asset, unless that trade is picked', async () => {
    useLiveAccountStore.setState({ positions: [position('BTC')] });
    const user = await write('about btc', 'BTC trade');
    await user.click(screen.getByText('Save'));
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ scope: 'trade', coin: 'BTC' }));
  });

  it('keeps the text and says so when saving fails', async () => {
    add.mockRejectedValue(new Error('the dev server did not answer'));
    const user = await write('do not lose me');
    await user.click(screen.getByText('Save'));
    await waitFor(() => expect(screen.getByText(/Not saved/)).toBeInTheDocument());
    expect(screen.getByDisplayValue('do not lose me')).toBeInTheDocument();
  });
});
