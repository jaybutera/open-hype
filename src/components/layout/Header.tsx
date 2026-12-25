import { AssetSelector } from '../common/AssetSelector.tsx';
import { StablePrice } from '../common/StablePrice.tsx';
import { ModeToggle } from '../common/ModeToggle.tsx';
import { PaperAccountSelector } from '../common/PaperAccountSelector.tsx';
import { WalletConnect } from '../account/WalletConnect.tsx';
import { LiveAccountSelector } from '../account/LiveAccountSelector.tsx';
import { SettingsMenu } from '../common/SettingsMenu.tsx';
import { useLiveAccountStore } from '../../store/useLiveAccountStore.ts';
import { useWalletStore } from '../../store/useWalletStore.ts';
import { JournalCapture } from '../journal/JournalCapture.tsx';
import { Logo } from './Logo.tsx';
import { useSettingsStore } from '../../store/useSettingsStore.ts';
import { useAccountStore } from '../../store/useAccountStore.ts';
import { useMarketStore } from '../../store/useMarketStore.ts';
import { useReplayStore } from '../../store/useReplayStore.ts';
import { useThemeStore } from '../../store/useThemeStore.ts';

export function Header() {
  const mode = useSettingsStore(s => s.mode);
  const favorites = useSettingsStore(s => s.favorites);
  const paperBalance = useAccountStore(s => s.paperBalance);
  const liveAddress = useWalletStore(s => s.address);
  const liveValue = useLiveAccountStore(s => s.accountValue);
  const liveWithdrawable = useLiveAccountStore(s => s.withdrawable);
  const livePerp = useLiveAccountStore(s => s.perpValue);
  const liveSpot = useLiveAccountStore(s => s.spotValue);
  const liveSyncError = useLiveAccountStore(s => s.syncError);
  const activePane = useMarketStore(s => s.panes[s.activePaneId] ?? s.panes.primary);
  const currentAsset = activePane?.asset ?? 'BTC';
  const splitView = useMarketStore(s => s.splitView);
  const toggleSplitView = useMarketStore(s => s.toggleSplitView);
  const allMids = useMarketStore(s => s.allMids);
  const setAsset = useMarketStore(s => s.setAsset);
  const loadCandles = useMarketStore(s => s.loadCandles);
  const replayActive = useReplayStore(s => s.active);
  const replaySetup = useReplayStore(s => s.showSetup);
  const setShowSetup = useReplayStore(s => s.setShowSetup);
  const exitReplay = useReplayStore(s => s.exitReplay);
  const showOptionsLink = useThemeStore(s => s.showOptionsLink);

  const handleFavClick = (coin: string) => {
    setAsset(coin);
    loadCandles();
  };

  return (
    <header style={{
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: 12,
      rowGap: 8,
      padding: '8px 16px',
      background: '#0d1117',
      borderBottom: '1px solid #1a1f2e',
      position: 'relative',
      zIndex: 200,
    }}>
      <Logo height={22} />

      <a
        href="#/pnl"
        style={{
          fontSize: 12, fontWeight: 600, color: '#8a8f98',
          textDecoration: 'none', padding: '4px 10px',
          background: 'transparent', border: '1px solid #2a2f3e',
          borderRadius: 0, flexShrink: 0,
        }}
      >
        PnL
      </a>

      {showOptionsLink && <a
        href="#/options"
        style={{
          fontSize: 12, fontWeight: 600, color: '#8a8f98',
          textDecoration: 'none', padding: '4px 10px',
          background: 'transparent', border: '1px solid #2a2f3e',
          borderRadius: 0, flexShrink: 0,
        }}
      >
        Options
      </a>}

      {/* Split button: the label opens the journal page, the pen writes a note here. */}
      <div style={{ display: 'flex', flexShrink: 0 }}>
        <a
          href="#/journal"
          style={{
            fontSize: 12, fontWeight: 600, color: '#8a8f98',
            textDecoration: 'none', padding: '4px 10px',
            background: 'transparent', border: '1px solid #2a2f3e', borderRight: 'none',
            borderRadius: 0, flexShrink: 0,
          }}
        >
          Journal
        </a>
        <JournalCapture />
      </div>

      <button
        onClick={toggleSplitView}
        style={{
          fontSize: 12, fontWeight: 700,
          color: splitView ? '#fff' : '#e1e4e8',
          background: splitView ? '#3861fb' : '#1a1f2e',
          padding: '4px 12px', cursor: 'pointer',
          border: `1px solid ${splitView ? '#3861fb' : '#2a2f3e'}`,
          borderRadius: 0, flexShrink: 0,
        }}
        title="Toggle split chart view"
      >
        {splitView ? 'Split: ON' : 'Split'}
      </button>

      {(replayActive || replaySetup) && <button
        onClick={() => replayActive ? exitReplay() : setShowSetup(!replaySetup)}
        style={{
          fontSize: 12, fontWeight: 700,
          color: replayActive ? '#0d1117' : '#e1e4e8',
          background: replayActive ? '#f0b90b' : '#1a1f2e',
          padding: '4px 12px', cursor: 'pointer',
          border: `1px solid ${replayActive || replaySetup ? '#f0b90b' : '#2a2f3e'}`,
          borderRadius: 0, flexShrink: 0,
        }}
        title={replayActive ? 'End replay' : 'Replay recorded history'}
      >
        {replayActive ? 'Replay: ON' : 'Replay'}
      </button>}

      <AssetSelector />

      {/* Favorite chips */}
      {favorites.length > 0 && (
        <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
          {favorites.map(coin => {
            const mid = allMids[coin];
            const isActive = coin === currentAsset;
            const shortName = coin.startsWith('xyz:') ? coin.slice(4) : coin;
            return (
              <button
                key={coin}
                className={`btn-chip${isActive ? ' active' : ''}`}
                onClick={() => handleFavClick(coin)}
                style={{ padding: '4px 10px', fontWeight: 600, whiteSpace: 'nowrap' }}
              >
                {shortName}
                {mid && (
                  <StablePrice
                    text={parseFloat(mid).toLocaleString()}
                    resetKey={coin}
                    style={{ marginLeft: 6, fontWeight: 400, color: '#555' }}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}

      <ModeToggle />

      {mode === 'paper' && (
        <>
          <PaperAccountSelector />
          <span style={{ fontSize: 13, color: '#f0b90b', fontWeight: 600, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
            PAPER ${parseFloat(paperBalance).toFixed(2)}
          </span>
        </>
      )}

      {mode === 'live' && (
        <>
          <LiveAccountSelector />
          {liveAddress && (
            <span
              data-testid="live-balance"
              title={liveSyncError ? `Sync error: ${liveSyncError}` : `Perps $${livePerp.toFixed(2)} + Spot $${liveSpot.toFixed(2)}; available $${liveWithdrawable.toFixed(2)}`}
              style={{ fontSize: 13, color: liveSyncError ? 'var(--down)' : 'var(--up)', fontWeight: 600, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}
            >
              LIVE ${liveValue.toFixed(2)}
            </span>
          )}
        </>
      )}

      <div style={{ marginLeft: 'auto', flexShrink: 0, display: 'flex', gap: 8, alignItems: 'center' }}>
        <WalletConnect />
        <SettingsMenu />
      </div>
    </header>
  );
}
