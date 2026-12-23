# Journal

Notes the user writes while trading, tied to trades or to none, kept on the dev server so the page and an AI read the same thing with or without a tab open.

## Where a note goes

- The pencil button on the trading view saves to the open trade on the charted asset, in the mode the app is in. With no position on that asset it saves to the general journal. The buttons above the text show the choice, and any other open trade can be picked. The choice is made when the popover opens, so a trade that stops out while its note is being typed keeps the note.
- The journal page adds notes to any trade, open or closed, and to the general journal. `move to` on a note puts it on another trade or in the general journal.
- Notes are never matched to a trade by time alone, except the ones imported from the old browser-only journal (`scope: "auto"`), which kept no link. Those go to a live trade open on their asset at their time, then a paper one, then the general journal.

## Trades

A trade is one round trip per asset, flat to flat (`src/services/journal/tradeWindows.ts`). A fill that flips the position ends one trade and starts the next.

- Live fills come from Hyperliquid (`userFillsByTime`, by public address). The page reports the address once; from then on the server reads the fills on each request, at most every 5 seconds. Spot fills are left out. `startPosition` on each fill corrects the size when the first known fill is in the middle of a position; such a trade is `partial`.
- Paper fills come from the page running the engine and are as of its last report. Option fills are left out.
- `realizedPnl` is before fees. Funding is not included.

Trade ids are `<book>/<coin>@<entry ms>`; books are `paper:<account id>` and `live:<address>`.

## Files

`.hl-journal.json` holds the notes and `.hl-journal-fills.json` the fills, in the repo root of the dev server, both ignored by git. The notes exist nowhere else. A file that cannot be parsed is renamed to `*.corrupt-<ms>` and not overwritten. Sims (`SIM=1`) keep their own in the run dir.

## API

| Route | |
|---|---|
| `GET /api/journal` | `{ books, trades, general }`, newest first. Filters: `from`, `to` (UTC ms, ISO-8601, or `YYYY-MM-DD HH:MM ET`), `coin`, `mode`, `book`, `limit` |
| `POST /api/journal/notes` | `{ text, tradeId }`, `{ text, scope: "trade", book, coin }`, or `{ text, coin? }` for the general journal; `timestamp` defaults to now |
| `PATCH /api/journal/notes?id=` | `{ text?, tradeId? }`; `tradeId: null` moves the note to the general journal |
| `DELETE /api/journal/notes?id=` | |
| `POST /api/journal/sync` | page only |

A trade is inside `from`/`to` when it was open during it or has a note written in it. A book whose live fills could not be read carries `error`; its trades are as of `syncedAt`. The MCP tool `get_journal` returns the same data with ET times.
