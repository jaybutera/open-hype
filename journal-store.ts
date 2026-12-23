import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  composeJournal, editNote, importNotes, liveFillsToLedger, makeNote, tradesOf,
  type NoteInput, type RawLiveFill, type StoredBook,
} from './src/services/journal/book.ts';
import type { JournalFill } from './src/services/journal/tradeWindows.ts';
import { isUntouched, type ServerAccount } from './src/services/journal/accountSync.ts';
import type { PaperAccount } from './src/engine/paper/persistence.ts';
import type { JournalNote, JournalView } from './src/services/journal/types.ts';

/**
 * The journal on disk: notes in one file, each account's fills in another, so a
 * large fill list being rewritten never touches the notes. Paper fills come from
 * the page that runs the engine; live fills are read from Hyperliquid here, by
 * the account's public address, so they stay current with every tab closed.
 */

const API: Record<string, string> = {
  mainnet: 'https://api.hyperliquid.xyz/info',
  testnet: 'https://api.hyperliquid-testnet.xyz/info',
};
const LIVE_TTL_MS = 5000;
const LIVE_TIMEOUT_MS = 8000;
/** Hyperliquid answers at most 2000 fills a request and keeps the latest 10000. */
const MAX_PAGES = 12;

interface NotesFile { notes: JournalNote[]; deleted: string[] }

export interface SyncInput {
  mode?: unknown;
  id?: unknown;
  name?: unknown;
  fills?: unknown;
  address?: unknown;
  network?: unknown;
  notes?: unknown;
  account?: unknown;
  active?: unknown;
  /** The rev this browser last saw, and which browser it is. */
  base?: unknown;
  client?: unknown;
  closed?: unknown;
}

/** Another browser saved this paper account since the sender last read it. */
export class JournalConflict extends Error {}

type FetchFills = (network: string, address: string, startTime: number) => Promise<RawLiveFill[]>;

const fetchFills: FetchFills = async (network, address, startTime) => {
  const res = await fetch(API[network], {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'userFillsByTime', user: address, startTime, aggregateByTime: true }),
    signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Hyperliquid answered ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json)) throw new Error('Hyperliquid did not return a fill list');
  return json as RawLiveFill[];
};

export class JournalStore {
  private notes: JournalNote[] = [];
  private deleted: string[] = [];
  private books = new Map<string, StoredBook>();
  private inflight = new Map<string, Promise<void>>();
  private triedAt = new Map<string, number>();

  constructor(
    private notesFile: string,
    private fillsFile: string,
    private log: (msg: string) => void = () => {},
    private getFills: FetchFills = fetchFills,
  ) {
    const saved = this.read<NotesFile>(notesFile);
    this.notes = saved?.notes ?? [];
    this.deleted = saved?.deleted ?? [];
    for (const b of this.read<{ books: StoredBook[] }>(fillsFile)?.books ?? []) this.books.set(b.id, b);
  }

  private read<T>(file: string): T | null {
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T;
    } catch (e) {
      // Keep the unreadable file: the next save would otherwise replace it.
      const aside = `${file}.corrupt-${Date.now()}`;
      renameSync(file, aside);
      this.log(`cannot read ${file} (${(e as Error).message}); moved to ${aside}`);
      return null;
    }
  }

  private write(file: string, data: unknown): void {
    writeFileSync(`${file}.tmp`, JSON.stringify(data));
    renameSync(`${file}.tmp`, file);
  }

  /** Disk first: a note that could not be saved is an error, never a note that vanishes on restart. */
  private commit(notes: JournalNote[], deleted = this.deleted): void {
    this.write(this.notesFile, { notes, deleted });
    this.notes = notes;
    this.deleted = deleted;
  }

  private saveBooks(): void {
    this.write(this.fillsFile, { books: [...this.books.values()].map(({ error: _e, ...b }) => b) });
  }

  private trades() {
    return tradesOf([...this.books.values()]);
  }

  view(): JournalView {
    return composeJournal([...this.books.values()], this.notes);
  }

  add(input: NoteInput): JournalNote {
    const note = makeNote(input, this.trades(), `j-${randomUUID()}`, Date.now());
    this.commit([...this.notes, note]);
    return note;
  }

  edit(id: string, patch: NoteInput): JournalNote | null {
    const note = this.notes.find(n => n.id === id);
    if (!note) return null;
    const next = editNote(note, patch, this.trades(), Date.now());
    this.commit(this.notes.map(n => (n.id === id ? next : n)));
    return next;
  }

  remove(id: string): boolean {
    if (!this.notes.some(n => n.id === id)) return false;
    this.commit(this.notes.filter(n => n.id !== id), [...this.deleted, id]);
    return true;
  }

  /** The page reports one account: a paper account's fills and old notes, or a live address to follow. */
  sync(input: SyncInput): { id: string; rev?: number } {
    if (input.mode === 'live') {
      const address = String(input.address ?? '').toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(address)) throw new Error('address: 0x and 40 hex characters');
      const network = input.network === 'testnet' ? 'testnet' : 'mainnet';
      const id = `${network === 'testnet' ? 'live-testnet' : 'live'}:${address}`;
      if (!this.books.has(id)) {
        this.books.set(id, { id, mode: 'live', name: `Live ${address.slice(0, 6)}…${address.slice(-4)}`, address, network, syncedAt: null, fills: [] });
        this.saveBooks();
      }
      return { id };
    }
    if (input.mode !== 'paper' || typeof input.id !== 'string' || !input.id) throw new Error('need mode "live" with address, or mode "paper" with id');
    const id = `paper:${input.id}`;
    const known = this.books.get(id);
    if (input.closed === true) {
      if (known) {
        const { account: _a, ...rest } = known;
        this.books.set(id, { ...rest, closed: true });
        this.saveBooks();
      }
      return { id };
    }
    if (!Array.isArray(input.fills)) throw new Error('fills: an array');
    const client = String(input.client ?? '');
    const rev = known?.rev ?? 0;
    if (rev > (Number(input.base) || 0) && known?.client !== client) {
      throw new JournalConflict('another browser changed this paper account');
    }
    const fresh = importNotes(input.notes, id, this.notes, this.deleted);
    if (fresh.length) {
      this.commit([...this.notes, ...fresh]);
      this.log(`imported ${fresh.length} notes from ${id}`);
    }
    const account = input.account && typeof input.account === 'object' ? input.account as PaperAccount : undefined;
    // The unused account every new browser starts with would only be clutter in the list.
    if (known || fresh.length || input.fills.length || (account && !isUntouched(account))) {
      this.books.set(id, {
        id, mode: 'paper', name: typeof input.name === 'string' ? input.name : 'Paper',
        syncedAt: Date.now(), fills: input.fills as JournalFill[],
        rev: rev + 1, client,
        ...(known?.closed ? { closed: true } : account ? { account, active: input.active === true } : {}),
      });
      this.saveBooks();
      return { id, rev: rev + 1 };
    }
    return { id, rev };
  }

  /** Paper accounts as a browser stores them. Their notes are in the journal, not in the account. */
  accounts(): ServerAccount[] {
    return [...this.books.values()].flatMap(b => (b.account && !b.closed
      ? [{ account: { ...b.account, fills: b.fills }, active: b.active === true, rev: b.rev ?? 0, client: b.client ?? '' }]
      : []));
  }

  /** Bring live books up to date. A failure keeps the known fills and is reported on the book. */
  async refreshLive(): Promise<void> {
    await Promise.all([...this.books.values()].filter(b => b.mode === 'live').map(b => {
      const running = this.inflight.get(b.id);
      if (running) return running;
      if (Date.now() - (this.triedAt.get(b.id) ?? 0) < LIVE_TTL_MS) return undefined;
      this.triedAt.set(b.id, Date.now());
      const p = this.pull(b).finally(() => this.inflight.delete(b.id));
      this.inflight.set(b.id, p);
      return p;
    }));
  }

  private async pull(b: StoredBook): Promise<void> {
    let fills = b.fills;
    let changed = false;
    let error: string | undefined;
    try {
      let cursor = fills.length ? fills[fills.length - 1].timestamp : 0;
      for (let page = 0; page < MAX_PAGES; page++) {
        const raw = await this.getFills(b.network ?? 'mainnet', b.address!, cursor);
        if (raw.length === 0) break;
        raw.sort((x, y) => x.time - y.time);
        // The answer starts at the cursor again, and a page can end inside an aggregated fill: replace from there.
        const kept = fills.filter(f => f.timestamp < cursor);
        const got = liveFillsToLedger(raw);
        const before = JSON.stringify(fills.slice(kept.length));
        if (JSON.stringify(got) !== before) changed = true;
        fills = [...kept, ...got];
        const last = raw[raw.length - 1].time;
        if (last <= cursor) break;
        cursor = last;
      }
    } catch (e) {
      error = (e as Error).message;
    }
    // Pages read before a failure are complete up to their last fill, so they are kept.
    this.books.set(b.id, { ...b, fills, error, syncedAt: error ? b.syncedAt : Date.now() });
    if (changed) this.saveBooks();
  }
}
