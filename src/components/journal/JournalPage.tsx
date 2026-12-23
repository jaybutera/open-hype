import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useJournalStore } from '../../store/useJournalStore.ts';
import { appNow } from '../../services/replay/clock.ts';
import { dayOf, daysOf, timelineOf, type TimelineDay, type TimelineEvent } from '../../services/journal/timeline.ts';
import type { JournalNote, JournalTrade } from '../../services/journal/types.ts';
import { JournalChart } from './JournalChart.tsx';
import { useRemembered } from '../../hooks/useRemembered.ts';

// Times are New York time, like the chart axis.
const TZ = 'America/New_York';

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString([], { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function fmtClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
}

/** "YYYY-MM-DD" in words. */
function fmtDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString([], { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric',
    ...(day.slice(0, 4) === dayOf(appNow()).slice(0, 4) ? {} : { year: 'numeric' as const }),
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
const fmtPx = (n: number) => String(parseFloat(n.toPrecision(6)));
const fmtPnl = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
const pnlColor = (n: number) => (n >= 0 ? 'var(--up)' : 'var(--down)');

export function JournalPage() {
  const { books, trades: allTrades, notes: allNotes, loaded, error, refresh } = useJournalStore();

  useEffect(() => {
    void refresh();
    const id = setInterval(() => { if (!document.hidden) void refresh(); }, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const [pickedBook, setBookId] = useRemembered('hl-journal-book', '');
  // An account that is gone (deleted paper account) reads as all accounts.
  const bookId = books.some(b => b.id === pickedBook) ? pickedBook : '';
  const trades = useMemo(() => allTrades.filter(t => !bookId || t.book === bookId), [allTrades, bookId]);
  const notes = useMemo(() => allNotes.filter(n => !bookId || !n.book || n.book === bookId), [allNotes, bookId]);
  const stale = books.filter(b => b.error && (!bookId || b.id === bookId));

  // Without a selected trade the days are shown, scrolled to `jump`.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [jump, setJump] = useState({ day: dayOf(appNow()) });
  const selected = allTrades.find(w => w.id === selectedId) ?? null;
  const showDay = (day: string) => { setJump({ day }); setSelectedId(null); };
  /** `from`: the day it was clicked on, to come back to. */
  const openTrade = (t: JournalTrade, from = dayOf(t.entryTime)) => { setJump({ day: from }); setSelectedId(t.id); };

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
        <select aria-label="Account" value={bookId} onChange={e => setBookId(e.target.value)} style={selectStyle}>
          <option value="">All accounts</option>
          {books.map(b => <option key={b.id} value={b.id}>{b.mode === 'paper' ? `Paper: ${b.name}` : b.name}</option>)}
        </select>
        <input
          type="date" aria-label="Go to day" title="Go to day" value={jump.day} max={dayOf(appNow())}
          onChange={e => { if (e.target.value) showDay(e.target.value); }}
          style={{ ...selectStyle, colorScheme: 'dark' }}
        />
        {error && <span style={{ fontSize: 12, color: 'var(--down)' }}>Journal not loaded: {error}</span>}
        {stale.map(b => (
          <span key={b.id} style={{ fontSize: 12, color: 'var(--down)' }}>
            {b.name}: {b.error}{b.syncedAt ? `, trades as of ${fmtTime(b.syncedAt)}` : ''}
          </span>
        ))}
        <span style={{ fontSize: 12, color: '#8a8f98', marginLeft: 'auto' }}>
          {trades.length} trades · {notes.length} notes
        </span>
      </div>

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div style={{
          width: 300, flexShrink: 0, borderRight: '1px solid #1a1f2e',
          overflowY: 'auto',
        }}>
          <div
            onClick={() => showDay(dayOf(appNow()))}
            style={{
              padding: '12px 14px', borderBottom: '2px solid #2a2f3e', cursor: 'pointer', fontSize: 13,
              background: selected ? 'transparent' : '#1a1f2e',
              borderLeft: `3px solid ${selected ? 'transparent' : '#3861fb'}`,
            }}
          >
            Today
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
                onClick={() => openTrade(w)}
                style={{
                  padding: '10px 14px',
                  borderBottom: '1px solid #1a1f2e',
                  cursor: 'pointer',
                  background: isSel ? '#1a1f2e' : 'transparent',
                  borderLeft: `3px solid ${isSel ? '#3861fb' : 'transparent'}`,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontSize: 13 }}>
                    {w.coin}{' '}
                    <span style={{ color: w.direction === 'long' ? 'var(--up)' : 'var(--down)', fontSize: 11 }}>
                      {w.direction}
                    </span>
                    {w.mode === 'paper' && <span style={tagStyle}>paper</span>}
                  </span>
                  <span style={{ color: pnlColor, fontSize: 13 }}>
                    {w.realizedPnl >= 0 ? '+' : ''}{w.realizedPnl.toFixed(2)}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: '#8a8f98', marginTop: 3 }}>
                  {fmtTime(w.entryTime)} · {fmtDuration(w.entryTime, w.exitTime)}
                </div>
                {w.notes.length > 0 && (
                  <div style={{ fontSize: 11, color: '#c9ccd1', marginTop: 3 }}>
                    {w.notes.length} note{w.notes.length !== 1 ? 's' : ''}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          {selected
            ? <TradeDetail key={selected.id} trade={selected} onBack={() => setSelectedId(null)} backTo={jump.day} />
            : <Days jump={jump} trades={trades} notes={notes} onTrade={openTrade} />}
        </div>
      </div>
    </div>
  );
}

/** Days shown at first and added by each "Older days". */
const DAYS_STEP = 30;

/** Every day under the last, today first. */
function Days({ jump, trades, notes, onTrade }: {
  jump: { day: string };
  trades: JournalTrade[];
  notes: JournalNote[];
  onTrade: (t: JournalTrade, from: string) => void;
}) {
  const today = dayOf(appNow());
  const days = useMemo(() => daysOf(trades, notes, appNow()), [trades, notes, today]);
  const [extra, setExtra] = useState(0);
  // A picked day with nothing on it goes to the one before it.
  const found = days.findIndex(d => d.day <= jump.day);
  const target = found < 0 ? days.length - 1 : found;
  const shown = days.slice(0, Math.max(DAYS_STEP, target + DAYS_STEP) + extra);

  const targetRef = useRef<HTMLDivElement>(null);
  const loaded = useJournalStore(s => s.loaded);
  // Only when a day is asked for, not on every poll.
  useLayoutEffect(() => { targetRef.current?.scrollIntoView({ block: 'start' }); }, [jump, loaded]);

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
      {shown.map((d, i) => (
        <div key={d.day} ref={i === target ? targetRef : undefined}>
          <DayHeader day={d} today={today} />
          <div style={{ padding: '2px 16px 18px', borderBottom: '1px solid #1a1f2e' }}>
            {d.held.map(t => (
              <div key={t.id} onClick={() => onTrade(t, d.day)} style={{ padding: '3px 0', fontSize: 12, color: '#6b7078', cursor: 'pointer' }}>
                Holding {t.coin} {t.direction} since {fmtTime(t.entryTime)}
                {t.mode === 'paper' && <span style={tagStyle}>paper</span>}
              </div>
            ))}
            <Events events={d.events} trades={trades} onTrade={t => onTrade(t, d.day)} />
            {d.day === today && <Composer placeholder="What are you thinking?" />}
          </div>
        </div>
      ))}
      {shown.length < days.length && (
        <button onClick={() => setExtra(n => n + DAYS_STEP)} style={{ ...iconBtn, color: '#3861fb', fontSize: 12, padding: '0 16px 20px' }}>
          Older days
        </button>
      )}
    </div>
  );
}

function DayHeader({ day: d, today }: { day: TimelineDay; today: string }) {
  const totals = (['live', 'paper'] as const).flatMap(mode => {
    const of = d.events.flatMap(e => (e.kind === 'close' && e.trade.mode === mode ? [e.trade] : []));
    return of.length ? [{ mode, count: of.length, pnl: of.reduce((n, t) => n + t.realizedPnl, 0) }] : [];
  });
  return (
    <div style={{
      position: 'sticky', top: 0, zIndex: 1, display: 'flex', alignItems: 'center', gap: 14, padding: '14px 16px 6px',
      background: '#0d1117', fontSize: 12, color: '#8a8f98',
    }}>
      <span style={{ fontWeight: 600, fontSize: 13, color: '#c9ccd1' }}>{d.day === today ? 'Today, ' : ''}{fmtDay(d.day)}</span>
      <span style={{ marginLeft: 'auto', display: 'flex', gap: 14 }}>
        {totals.map(x => (
          <span key={x.mode}>
            {x.count} {x.mode} closed <span style={{ color: pnlColor(x.pnl) }}>{fmtPnl(x.pnl)}</span>
          </span>
        ))}
      </span>
    </div>
  );
}

function TradeDetail({ trade, onBack, backTo }: { trade: JournalTrade; onBack: () => void; backTo: string }) {
  const events = useMemo(() => timelineOf([trade], trade.notes), [trade]);
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', borderBottom: '1px solid #1a1f2e', flexShrink: 0, fontSize: 12, color: '#8a8f98' }}>
        <button onClick={onBack} style={{ ...iconBtn, color: '#3861fb', fontSize: 12, fontWeight: 600 }}>
          &larr; {fmtDay(backTo)}
        </button>
        <span>
          {trade.coin} {trade.direction.toUpperCase()} · {fmtDuration(trade.entryTime, trade.exitTime)}
          {` · size ${fmtPx(trade.maxSize)} · fees ${trade.fees.toFixed(2)}`}
          {trade.partial ? ' · opened before the first known fill' : ''}
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 320 }}>
        <JournalChart trade={trade} />
      </div>
      <div style={{
        maxHeight: '45%', flexShrink: 0, overflowY: 'auto', borderTop: '1px solid #1a1f2e',
        padding: '12px 16px',
      }}>
        <Events events={events} trades={[trade]} dates />
        <Composer tradeId={trade.id} placeholder="Add a note to this trade" />
      </div>
    </>
  );
}

function Events({ events, trades, onTrade, dates }: {
  events: TimelineEvent[];
  trades: JournalTrade[];
  onTrade?: (t: JournalTrade) => void;
  /** Show the date with the time, for events that span days. */
  dates?: boolean;
}) {
  return (
    <>
      {events.map(e => (
        <div key={e.kind === 'note' ? e.note.id : `${e.kind}:${e.trade.id}`} style={{ display: 'flex', gap: 12 }}>
          <span style={{ width: dates ? 106 : 56, flexShrink: 0, fontSize: 11, lineHeight: '18px', color: '#6b7078', padding: `${e.kind === 'note' ? 8 : 3}px 0` }}>
            {dates ? fmtTime(e.t) : fmtClock(e.t)}
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            {e.kind === 'note'
              ? <NoteCard note={e.note} about={onTrade && trades.find(t => t.id === e.note.tradeId)} onTrade={onTrade} />
              : <TradeRow kind={e.kind} trade={e.trade} onTrade={onTrade} />}
          </div>
        </div>
      ))}
    </>
  );
}

function TradeRow({ kind, trade: t, onTrade }: { kind: 'open' | 'close'; trade: JournalTrade; onTrade?: (t: JournalTrade) => void }) {
  const px = kind === 'open' ? t.avgEntryPx : t.avgExitPx;
  return (
    <div
      onClick={() => onTrade?.(t)}
      style={{ display: 'flex', gap: 6, padding: '3px 0', fontSize: 12, lineHeight: '18px', color: '#8a8f98', cursor: onTrade ? 'pointer' : 'default' }}
    >
      <span>
        {kind === 'open' ? 'Opened' : 'Closed'} {t.coin}{' '}
        <span style={{ color: t.direction === 'long' ? 'var(--up)' : 'var(--down)' }}>{t.direction}</span>
        {px !== null && ` ${fmtPx(px)}`}
      </span>
      {t.mode === 'paper' && <span style={tagStyle}>paper</span>}
      {kind === 'close' && <span style={{ color: pnlColor(t.realizedPnl) }}>{fmtPnl(t.realizedPnl)}</span>}
    </div>
  );
}

/** Writes a note for now; with a trade, linked to it. */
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
      await add(text, tradeId);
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

function NoteCard({ note, about, onTrade }: {
  note: JournalNote;
  /** The trade it was written on, where that is not already clear. */
  about?: JournalTrade;
  onTrade?: (t: JournalTrade) => void;
}) {
  const edit = useJournalStore(s => s.edit);
  const remove = useJournalStore(s => s.remove);
  const [hover, setHover] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.text);
  const [error, setError] = useState<string | null>(null);

  const run = async (p: Promise<void>, done?: () => void) => {
    setError(null);
    try { await p; done?.(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <div
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)} onBlur={() => setHover(false)}
      style={{ padding: '6px 0' }}
    >
      {editing ? (
        <div>
          <textarea value={draft} onChange={e => setDraft(e.target.value)} autoFocus style={{ ...areaStyle, minHeight: 60 }} />
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <button onClick={() => void run(edit(note.id, { text: draft }), () => setEditing(false))} style={{ ...iconBtn, color: 'var(--up)' }}>save</button>
            <button onClick={() => setEditing(false)} style={iconBtn}>cancel</button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0, maxWidth: 760, fontSize: 14, color: '#f0f2f5', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.55 }}>{note.text}</div>
          <span style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexShrink: 0, marginLeft: 'auto', fontSize: 11, color: '#6b7078' }}>
            {about
              ? <button onClick={() => onTrade?.(about)} style={{ ...iconBtn, color: '#3861fb' }}>on {about.coin} {about.direction}, {fmtTime(about.entryTime)}</button>
              : note.coin && !note.tradeId && <span>{note.coin}{note.interval ? ` ${note.interval}` : ''}</span>}
            <button onClick={() => { setDraft(note.text); setEditing(true); }} style={{ ...iconBtn, opacity: hover ? 1 : 0 }}>edit</button>
            <button onClick={() => void run(remove(note.id))} style={{ ...iconBtn, opacity: hover ? 1 : 0 }}>delete</button>
          </span>
        </div>
      )}
      {error && <div style={{ fontSize: 11, color: 'var(--down)', marginTop: 4 }}>{error}</div>}
    </div>
  );
}

const tagStyle: React.CSSProperties = { marginLeft: 4, fontSize: 11, color: '#6b7078' };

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
