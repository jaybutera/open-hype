import { useChaseStore, chaseKey } from '../../store/useChaseStore.ts';
import type { PaperEngine } from '../../engine/paper/PaperEngine.ts';

const PHASE_TEXT = { filled: 'Closed with limits', market: 'Market closed', stopped: 'Chase stopped', failed: 'Chase failed' } as const;

/** Chase close: works the position out with a post-only limit at the touch; Stop chase while it runs. */
export function ChaseButton({ mode, coin, engine, disabled, confirm }: {
  mode: 'paper' | 'live';
  coin: string;
  engine?: PaperEngine;
  disabled?: boolean;
  /** Asked before starting; false cancels. */
  confirm?: () => boolean;
}) {
  const state = useChaseStore(s => s.chases[chaseKey(mode, coin)]);
  const start = useChaseStore(s => s.start);
  const stop = useChaseStore(s => s.stop);

  if (state?.phase === 'chasing') {
    const secs = Math.floor((Date.now() - state.startedAt) / 1000);
    return (
      <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, verticalAlign: 'bottom' }}>
        <span data-testid={`chase-status-${coin}`} style={{ fontSize: 11, color: '#f0b90b', whiteSpace: 'nowrap' }} title={state.message}>
          {state.px ? `Limit ${state.px}` : 'Placing…'} · {secs}s
        </span>
        <button
          className="btn-secondary"
          data-testid={`chase-stop-${coin}`}
          onClick={() => stop(mode, coin)}
          style={{ fontSize: 12, padding: '5px 10px', fontWeight: 600 }}
        >
          Stop chase
        </button>
      </span>
    );
  }

  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, verticalAlign: 'bottom' }}>
      {state && (
        <span data-testid={`chase-status-${coin}`} title={state.message}
          style={{ fontSize: 11, color: state.phase === 'failed' ? 'var(--down)' : '#8a8f98', whiteSpace: 'nowrap' }}>
          {PHASE_TEXT[state.phase]}
        </span>
      )}
      <button
        className="btn-secondary"
        data-testid={`chase-${coin}`}
        disabled={disabled}
        onClick={() => { if (!confirm || confirm()) void start(mode, coin, engine); }}
        title="Close with a post-only limit that follows the best price; market closes the rest after the limits in settings"
        style={{ fontSize: 12, padding: '5px 10px', fontWeight: 600 }}
      >
        Chase
      </button>
    </span>
  );
}
