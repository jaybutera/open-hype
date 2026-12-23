import { useState, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useMarketStore } from '../../store/useMarketStore.ts';
import { useSettingsStore } from '../../store/useSettingsStore.ts';
import { useAccountStore } from '../../store/useAccountStore.ts';
import { useLiveAccountStore } from '../../store/useLiveAccountStore.ts';
import { usePaperAccountsStore } from '../../store/usePaperAccountsStore.ts';
import { liveBookId, paperBookId, useJournalStore } from '../../store/useJournalStore.ts';
import { appNow } from '../../services/replay/clock.ts';

/** Coins with an open perp position in the account being traded, and the journal book of that account. */
function useOpenTrades(): { coins: string[]; book: string | null } {
  const live = useSettingsStore(s => s.mode) === 'live';
  const user = useLiveAccountStore(s => s.user);
  const liveCoins = useLiveAccountStore(useShallow(s => s.positions.filter(p => p.szi !== 0).map(p => p.coin)));
  const paperCoins = useAccountStore(useShallow(s => s.paperPositions.filter(p => !p.szi.isZero()).map(p => p.coin)));
  const accountId = usePaperAccountsStore(s => s.activeAccountId);
  return live
    ? { coins: liveCoins, book: user ? liveBookId(user) : null }
    : { coins: paperCoins, book: paperBookId(accountId) };
}

/**
 * Floating "quick note" button and popover on the trading view. A note goes to
 * the open trade on the charted asset, or to the general journal when there is
 * none; the row of buttons shows which and lets the user pick another.
 */
export function JournalCapture() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  // Fixed when the popover opens: a trade that stops out while its note is being typed keeps the note.
  const [target, setTarget] = useState<{ coin: string; book: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const activePane = useMarketStore(s => s.panes[s.activePaneId] ?? s.panes.primary);
  const coin = activePane?.asset ?? 'BTC';
  const { coins, book } = useOpenTrades();
  const add = useJournalStore(s => s.add);

  const show = () => {
    setTarget(book && coins.includes(coin) ? { coin, book } : null);
    setError(null);
    setOpen(true);
  };
  const close = () => { setText(''); setOpen(false); };

  useEffect(() => {
    if (open) textareaRef.current?.focus();
  }, [open]);

  const save = async () => {
    if (saving) return;
    if (!text.trim()) { setOpen(false); return; }
    setSaving(true);
    setError(null);
    try {
      await add(target
        ? { text, timestamp: appNow(), scope: 'trade', coin: target.coin, book: target.book }
        : { text, timestamp: appNow(), scope: 'general', coin });
      close();
    } catch (e) {
      setError(`Not saved: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const targets = [...new Set([...(target ? [target.coin] : []), ...coins])];

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') close();
    // Cmd/Ctrl+Enter to save quickly.
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); }
  };

  return (
    <div style={{ position: 'fixed', right: 20, bottom: 20, zIndex: 300 }}>
      {open && (
        <div style={{
          position: 'absolute', right: 0, bottom: 52, width: 300,
          background: '#141820', border: '1px solid #2a2f3e',
          boxShadow: '0 6px 24px rgba(0,0,0,0.5)', padding: 12,
        }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            <button style={targetBtn(target === null)} onClick={() => setTarget(null)}>General</button>
            {targets.map(c => (
              <button
                key={c}
                style={targetBtn(target?.coin === c)}
                onClick={() => { const b = target?.coin === c ? target.book : book; if (b) setTarget({ coin: c, book: b }); }}
              >
                {c} trade
              </button>
            ))}
          </div>
          <textarea
            ref={textareaRef}
            value={text}
            onChange={e => setText(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="What are you thinking?"
            style={{
              width: '100%', minHeight: 90, background: '#0d1117', color: '#e1e4e8',
              border: '1px solid #2a2f3e', padding: 8, fontSize: 13, fontFamily: 'inherit',
              boxSizing: 'border-box', resize: 'vertical',
            }}
          />
          {error && <div style={{ fontSize: 11, color: 'var(--down)', marginTop: 6 }}>{error}</div>}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
            <span style={{ fontSize: 10, color: '#5a5f68' }}>⌘/Ctrl+Enter</span>
            <span style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={close}
                style={{
                  background: 'transparent', border: '1px solid #2a2f3e', color: '#8a8f98',
                  padding: '4px 12px', fontSize: 12, cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                onClick={() => void save()}
                disabled={saving}
                style={{
                  background: '#3861fb', border: '1px solid #3861fb', color: '#fff',
                  padding: '4px 14px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                }}
              >
                Save
              </button>
            </span>
          </div>
        </div>
      )}
      <button
        onClick={() => (open ? setOpen(false) : show())}
        title="Quick journal note"
        style={{
          width: 44, height: 44, borderRadius: '50%',
          background: open ? '#2a2f3e' : '#3861fb', color: '#fff',
          border: 'none', cursor: 'pointer', fontSize: 20, fontWeight: 700,
          boxShadow: '0 4px 14px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}
      >
        {open ? '×' : '✎'}
      </button>
    </div>
  );
}

const targetBtn = (on: boolean): React.CSSProperties => ({
  background: on ? '#2a2f3e' : 'transparent', border: '1px solid #2a2f3e',
  color: on ? '#e1e4e8' : '#8a8f98', padding: '2px 8px', fontSize: 11, cursor: 'pointer',
});
