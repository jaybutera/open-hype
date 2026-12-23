import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { dirname, resolve } from 'node:path';
import { JournalConflict, JournalStore, type SyncInput } from './journal-store.ts';
import { JournalError, filterJournal, type NoteInput } from './src/services/journal/book.ts';
import { parseTime } from './src/services/ai/validate.ts';

/**
 * The trading journal: notes, and the trades they belong to, kept on the dev
 * server so it can be read with every tab closed. See specs/journal.md.
 *
 *   GET    /api/journal[?from=&to=&coin=&mode=&book=&limit=] -> { books, trades, general }, newest first
 *   POST   /api/journal/notes      -> { text, tradeId? | scope: "trade", book, coin | coin?, timestamp? }
 *   PATCH  /api/journal/notes?id=  -> { text?, tradeId? }; tradeId null moves it to the general journal
 *   DELETE /api/journal/notes?id=
 *   POST   /api/journal/sync       -> page only: a paper account, or a live address to follow; 409 if another browser saved the account since
 *   GET    /api/journal/accounts   -> page only: the paper accounts, to fill an empty browser
 *
 * Websocket event: server -> client hl-journal:changed {} when notes or paper fills changed.
 */
const MAX_BODY = 30_000_000;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((done, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
        done(v);
      } catch { reject(new Error('body is not a JSON object')); }
    });
    req.on('error', reject);
  });
}

export function journalPlugin(): Plugin {
  return {
    name: 'hl-journal',
    configureServer(server) {
      // A sim keeps its journal in its run dir, away from the user's.
      const dir = process.env.SIM === '1' ? resolve(dirname(process.env.SIM_LOG || '.')) : server.config.root;
      const suffix = process.env.SIM === '1' ? '.sim' : '';
      const store = new JournalStore(
        resolve(dir, `.hl-journal${suffix}.json`), resolve(dir, `.hl-journal-fills${suffix}.json`),
        msg => server.config.logger.info(`[journal] ${msg}`),
      );
      const changed = () => server.ws.send('hl-journal:changed', {});

      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://x');
        if (url.pathname !== '/api/journal' && !url.pathname.startsWith('/api/journal/')) return next();
        const q = (k: string) => url.searchParams.get(k) || undefined;
        try {
          if (url.pathname === '/api/journal' && req.method === 'GET') {
            const time = (k: string) => (q(k) === undefined ? undefined : parseTime(q(k)));
            const limit = q('limit') === undefined ? undefined : Number(q('limit'));
            if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new JournalError('limit: a positive integer');
            const filter = { from: time('from'), to: time('to'), coin: q('coin'), mode: q('mode'), book: q('book'), limit };
            await store.refreshLive();
            return sendJson(res, 200, filterJournal(store.view(), filter));
          }
          if (url.pathname === '/api/journal/notes') {
            const id = q('id') ?? '';
            const missing = () => sendJson(res, 404, { error: `no note with id ${id}` });
            if (req.method === 'POST') {
              const note = store.add(await readJson(req) as NoteInput);
              changed();
              return sendJson(res, 200, { ok: true, note });
            }
            if (req.method === 'PATCH') {
              const note = store.edit(id, await readJson(req) as NoteInput);
              if (!note) return missing();
              changed();
              return sendJson(res, 200, { ok: true, note });
            }
            if (req.method === 'DELETE') {
              if (!store.remove(id)) return missing();
              changed();
              return sendJson(res, 200, { ok: true });
            }
          }
          if (url.pathname === '/api/journal/accounts' && req.method === 'GET') {
            // Every sim starts on a fresh account.
            return sendJson(res, 200, { accounts: process.env.SIM === '1' ? [] : store.accounts() });
          }
          if (url.pathname === '/api/journal/sync' && req.method === 'POST') {
            const r = store.sync(await readJson(req) as SyncInput);
            changed();
            return sendJson(res, 200, { ok: true, ...r });
          }
          return sendJson(res, 405, { error: `${req.method} ${url.pathname} is not supported` });
        } catch (e) {
          if (e instanceof JournalConflict) return sendJson(res, 409, { error: e.message });
          // A failed disk write carries a system error code; everything else here is a bad request.
          const code = (e as NodeJS.ErrnoException).code;
          return sendJson(res, code ? 500 : 400, { error: String((e as Error)?.message ?? e) });
        }
      });
    },
  };
}
