import { useEffect, useState, Component, type ReactNode } from 'react';
import { AppLayout } from './components/layout/AppLayout.tsx';
import { PnlCalendar } from './components/pnl/PnlCalendar.tsx';
import { OptionsPage } from './components/options/OptionsPage.tsx';
import { JournalPage } from './components/journal/JournalPage.tsx';
import { useMarketStore } from './store/useMarketStore.ts';
import { useReplayStore } from './store/useReplayStore.ts';
import { usePaperEngine } from './hooks/useEngine.ts';
import { useWebSocket } from './hooks/useWebSocket.ts';
import { useLiveAccountSync } from './hooks/useLiveAccountSync.ts';
import { startJournalSync } from './store/useJournalStore.ts';
import { startAiLink } from './services/ai/link.ts';

function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return hash;
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 40, color: 'var(--down)', fontFamily: 'monospace' }}>
          <h2>Runtime Error</h2>
          <pre style={{ marginTop: 16, color: '#e1e4e8' }}>{this.state.error}</pre>
          <button
            className="btn-secondary"
            onClick={() => this.setState({ error: null })}
            style={{ marginTop: 16, padding: '8px 16px' }}
          >
            Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppInner() {
  const engine = usePaperEngine();
  const [ready, setReady] = useState(false);
  const hash = useHashRoute();

  useWebSocket(engine);
  useLiveAccountSync();

  // Replay mode drives this engine with historical candles when active.
  useEffect(() => {
    useReplayStore.getState().registerEngine(engine);
  }, [engine]);

  // Dev-server link for AI chart snapshots and overlays (no-op in production builds).
  useEffect(() => {
    startAiLink(engine);
  }, [engine]);

  useEffect(() => startJournalSync(), []);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Orders, leverage limits and the asset list all need the metadata, so a failed load retries until it is in.
    const loadMeta = async () => {
      try {
        await useMarketStore.getState().loadMeta();
      } catch (e) {
        console.error('Asset list failed to load:', e);
      }
      const { meta, xyzMeta } = useMarketStore.getState();
      if (!stopped && (!meta || !xyzMeta)) timer = setTimeout(() => void loadMeta(), 5000);
    };
    const init = async () => {
      await loadMeta();
      try {
        await useMarketStore.getState().loadAllMids();
        await useMarketStore.getState().loadCandles();
      } catch (e) {
        console.error('Init failed:', e);
      }
      setReady(true);
    };
    init();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);

  if (!ready) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#8a8f98' }}>
        Loading market data...
      </div>
    );
  }

  if (hash === '#/pnl') {
    return <PnlCalendar />;
  }

  if (hash === '#/options') {
    return <OptionsPage engine={engine} />;
  }

  if (hash === '#/journal') {
    return <JournalPage />;
  }

  return <AppLayout engine={engine} />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppInner />
    </ErrorBoundary>
  );
}
