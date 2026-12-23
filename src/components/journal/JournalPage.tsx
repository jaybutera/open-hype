import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { usePaperAccountsStore } from '../../store/usePaperAccountsStore.ts';
import { liveBookId, paperBookId, useJournalStore } from '../../store/useJournalStore.ts';
import { selectActiveAccount, useWalletStore } from '../../store/useWalletStore.ts';
import { useSettingsStore } from '../../store/useSettingsStore.ts';
import { appNow } from '../../services/replay/clock.ts';
import type { JournalNote, JournalTrade } from '../../services/journal/types.ts';
import { JournalChart } from './JournalChart.tsx';

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString([], {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function fmtDuration(start: number, end: number | null): string {
  if (end === null) return 'open';
  const ms = end - start;
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const POLL_MS = 10_000;
/** Trades offered in a note's "move to" list. */
const MOVE_TARGETS = 50;

function tradeLabel(t: JournalTrade): string {
  return `${t.coin} ${t.direction} ${fmtTime(t.entryTime)}`;
}

export function JournalPage() {
  const { books, trades: allTrades, general, loaded, error, refresh } = useJournalStore();
  const mode = useSettingsStore(s => s.mode);
  const address = useWalletStore(selectActiveAccount);
  const paperId = usePaperAccountsStore(s => s.activeAccountId);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => { if (!document.hidden) void refresh(); }, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  // Until one is picked, follow the account being traded.
  const [picked, setPicked] = useState<string | null>(null);
  const current = mode === 'live' ? (address ? liveBookId(address) : '') : paperBookId(paperId);
  const bookId = picked ?? (books.some(b => b.id === current) ? current : '');
  const trades = useMemo(() => allTrades.filter(t => !bookId || t.book === bookId), [allTrades, bookId]);
  const stale = books.filter(b => b.error && (!bookId || b.id === bookId));

  // null shows the general journal
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = allTrades.find(w => w.id === selectedId) ?? null;

  return (
    <div style={{ height: '100%', overflow: 'hidden', background: '#0d1117', color: '#e1e4e8', display: 'flex', flexDirection: 'column' }}>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px',
        borderBottom: '1px solid #1a1f2e', flexShrink: 0,
      }}>
        <a href="#/" style={{ color: '#3861fb', textDecoration: 'none', fontWeight: 600, fontSize: 14 }}>
          &larr; Back to Trading
        </a>
        <a href="#/pnl" style={{ color: '#3861fb', textDecoration: 'none', fontWeight: 600, fontSize: 14 }}>
          PnL
        </a>
        <span style={{ fontWeight: 800, fontSize: 16, color: '#3861fb' }}>Journal</span>
        <select aria-label="Account" value={bookId} onChange={e => setPicked(e.target.value)} style={selectStyle}>
          <option value="">All accounts</option>
          {books.map(b => <option key={b.id} value={b.id}>{b.mode === 'paper' ? `Paper: ${b.name}` : b.name}</option>)}
        </select>
        {error && <span style={{ fontSize: 12, color: 'var(--down)' }}>Journal not loaded: {error}</span>}
        {stale.map(b => (
          <span key={b.id} style={{ fontSize: 12, color: 'var(--down)' }}>
            {b.name}: {b.error}{b.syncedAt ? `, trades as of ${fmtTime(b.syncedAt)}` : ''}
          </span>
        ))}
        <span style={{ fontSize: 12, color: '#8a8f98', marginLeft: 'auto' }}>
          {trades.length} trades · {general.length + trades.reduce((n, t) => n + t.notes.length, 0)} notes
        </span>
      </div>

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div style={{
          width: 300, flexShrink: 0, borderRight: '1px solid #1a1f2e',
          overflowY: 'auto',
        }}>
          <div
            onClick={() => setSelectedId(null)}
            style={{
              padding: '12px 14px', borderBottom: '2px solid #2a2f3e', cursor: 'pointer',
              background: selected ? 'transparent' : '#1a1f2e',
              borderLeft: `3px solid ${selected ? 'transparent' : '#3861fb'}`,
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 13 }}>General journal</div>
            <div style={{ fontSize: 11, color: '#8a8f98', marginTop: 3 }}>
              {general.length} note{general.length !== 1 ? 's' : ''}
              {general.length > 0 && ` · last ${fmtTime(general[0].timestamp)}`}
            </div>
          </div>
          {trades.length === 0 && (
            <div style={{ padding: 16, color: '#8a8f98', fontSize: 13 }}>
              {loaded ? 'No trades on this account yet.' : 'Loading trades…'}
            </div>
          )}
          {trades.map(w => {
            const isSel = w.id === selectedId;
            const pnlColor = w.realizedPnl >= 0 ? 'var(--up)' : 'var(--down)';
            return (
              <div
                key={w.id}
                onClick={() => setSelectedId(w.id)}
                style={{
                  padding: '10px 14px',
                  borderBottom: '1px solid #1a1f2e',
                  cursor: 'pointer',
                  background: isSel ? '#1a1f2e' : 'transparent',
                  borderLeft: `3px solid ${isSel ? '#3861fb' : 'transparent'}`,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontWeight: 700, fontSize: 13 }}>
                    {w.coin}{' '}
                    <span style={{ color: w.direction === 'long' ? 'var(--up)' : 'var(--down)', fontSize: 11 }}>
                      {w.direction.toUpperCase()}
                    </span>
                  </span>
                  <span style={{ color: pnlColor, fontWeight: 700, fontSize: 13 }}>
                    {w.realizedPnl >= 0 ? '+' : ''}{w.realizedPnl.toFixed(2)}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: '#8a8f98', marginTop: 3 }}>
                  {fmtTime(w.entryTime)} · {fmtDuration(w.entryTime, w.exitTime)}
                </div>
                {w.notes.length > 0 && (
                  <div style={{ fontSize: 11, color: '#f0b90b', marginTop: 3 }}>
                    📝 {w.notes.length} note{w.notes.length !== 1 ? 's' : ''}
                  </div>
                )}
              </div>
            );
          })}

        </div>

        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          {selected
            ? <TradeDetail key={selected.id} trade={selected} trades={trades} />
            : <GeneralJournal notes={general} trades={trades} />}
        </div>
      </div>
    </div>
  );
}

function GeneralJournal({ notes, trades }: { notes: JournalNote[]; trades: JournalTrade[] }) {
  const day = (n: JournalNote) => new Date(n.timestamp).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 16px' }}>
      <Composer placeholder="What are you thinking?" />
      {notes.map((n, i) => (
        <div key={n.id}>
          {(i === 0 || day(notes[i - 1]) !== day(n)) && (
            <div style={{ fontSize: 11, fontWeight: 700, color: '#8a8f98', margin: '14px 0 8px' }}>{day(n)}</div>
          )}
          <NoteCard note={n} trades={trades} />
        </div>
      ))}
    </div>
  );
}

function TradeDetail({ trade, trades }: { trade: JournalTrade; trades: JournalTrade[] }) {
  return (
    <>
      <div style={{ flex: 1, minHeight: 320 }}>
        <JournalChart trade={trade} />
      </div>
      <div style={{
        maxHeight: '45%', flexShrink: 0, overflowY: 'auto', borderTop: '1px solid #1a1f2e',
        padding: '12px 16px',
      }}>
        <div style={{ fontSize: 12, color: '#8a8f98', marginBottom: 10 }}>
          {trade.coin} {trade.direction.toUpperCase()} · {trade.partial ? 'first known fill' : 'entry'} {fmtTime(trade.entryTime)}
          {trade.exitTime !== null ? ` · exit ${fmtTime(trade.exitTime)}` : ' · still open'}
          {` · size ${trade.maxSize} · fees ${trade.fees.toFixed(2)}`}
        </div>
        {trade.notes.map(n => (
          <NoteCard key={n.id} note={n} trades={trades} trade={trade} />
        ))}
        <Composer tradeId={trade.id} placeholder="Add a note to this trade" />
      </div>
    </>
  );
}

/** Writes to the given trade, or to the general journal without one. */
function Composer({ tradeId, placeholder }: { tradeId?: string; placeholder: string }) {
  const add = useJournalStore(s => s.add);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One line until the text needs more.
  const areaRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);

  const save = async () => {
    if (saving || !text.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await add({ text, timestamp: appNow(), ...(tradeId ? { tradeId } : { scope: 'general' as const }) });
      setText('');
    } catch (e) {
      setError(`Not saved: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
        <textarea
          ref={areaRef}
          rows={1}
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }}
          placeholder={`${placeholder} (⌘/Ctrl+Enter saves)`}
          style={{ ...areaStyle, flex: 1, width: 'auto', padding: '5px 8px', resize: 'none', maxHeight: 160 }}
        />
        {text.trim() && (
          <button
            onClick={() => void save()}
            disabled={saving}
            style={{
              background: '#3861fb', border: 'none', color: '#fff', padding: '6px 14px', fontSize: 12, fontWeight: 600,
              cursor: 'pointer', opacity: saving ? 0.5 : 1,
            }}
          >
            Add note
          </button>
        )}
      </div>
      {error && <div style={{ fontSize: 11, color: 'var(--down)', marginTop: 4 }}>{error}</div>}
    </div>
  );
}

function NoteCard({ note, trades, trade }: { note: JournalNote; trades: JournalTrade[]; trade?: JournalTrade }) {
  const edit = useJournalStore(s => s.edit);
  const remove = useJournalStore(s => s.remove);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.text);
  const [error, setError] = useState<string | null>(null);

  const run = async (p: Promise<void>, done?: () => void) => {
    setError(null);
    try { await p; done?.(); } catch (e) { setError((e as Error).message); }
  };
  const after = trade && trade.exitTime !== null && note.timestamp > trade.exitTime;

  return (
    <div style={{
      background: '#141820', border: '1px solid #1a1f2e',
      padding: '8px 10px', marginBottom: 8,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <span style={{ fontSize: 11, color: '#8a8f98' }}>
          {fmtTime(note.timestamp)}{!trade && note.coin ? ` · ${note.coin}` : ''}{after ? ' · after exit' : ''}
        </span>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            aria-label="Move note"
            value=""
            onChange={e => void run(edit(note.id, { tradeId: e.target.value === 'general' ? null : e.target.value }))}
            style={{ ...iconBtn, width: 64 }}
          >
            <option value="" disabled>move to</option>
            {trade && <option value="general">General journal</option>}
            {trades.filter(t => t.id !== trade?.id).slice(0, MOVE_TARGETS).map(t => (
              <option key={t.id} value={t.id}>{tradeLabel(t)}</option>
            ))}
          </select>
          {!editing && (
            <button onClick={() => { setDraft(note.text); setEditing(true); }} style={iconBtn}>edit</button>
          )}
          <button onClick={() => void run(remove(note.id))} style={{ ...iconBtn, color: 'var(--down)' }}>delete</button>
        </span>
      </div>
      {editing ? (
        <div>
          <textarea value={draft} onChange={e => setDraft(e.target.value)} autoFocus style={{ ...areaStyle, minHeight: 60 }} />
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <button
              onClick={() => void run(edit(note.id, { text: draft }), () => setEditing(false))}
              style={{ ...iconBtn, color: 'var(--up)' }}
            >
              save
            </button>
            <button onClick={() => setEditing(false)} style={iconBtn}>cancel</button>
          </div>
        </div>
      ) : (
        <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.45 }}>{note.text}</div>
      )}
      {error && <div style={{ fontSize: 11, color: 'var(--down)', marginTop: 4 }}>{error}</div>}
    </div>
  );
}

const areaStyle: React.CSSProperties = {
  width: '100%', background: '#0d1117', color: '#e1e4e8',
  border: '1px solid #2a2f3e', padding: 8, fontSize: 13, fontFamily: 'inherit',
  boxSizing: 'border-box', resize: 'vertical',
};

const selectStyle: React.CSSProperties = {
  background: '#141820', color: '#e1e4e8', border: '1px solid #2a2f3e', padding: '3px 6px', fontSize: 12,
};

const iconBtn: React.CSSProperties = {
  background: 'transparent', border: 'none', color: '#8a8f98',
  cursor: 'pointer', fontSize: 11, padding: 0,
};
