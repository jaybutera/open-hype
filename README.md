<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo-light.svg" alt="Open Hype" height="84">
</picture>

**A chart-first trading front end for [Hyperliquid](https://hyperliquid.xyz), with an AI agent that can see your chart.**

![Hyperliquid mainnet](https://img.shields.io/badge/Hyperliquid-mainnet-3861fb?style=flat-square) ![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square&logo=typescript&logoColor=white) ![React](https://img.shields.io/badge/React-18-149eca?style=flat-square&logo=react&logoColor=white) ![Vite](https://img.shields.io/badge/Vite-6-646cff?style=flat-square&logo=vite&logoColor=white)

[Watch the demo](https://youtu.be/MSLXmAfCTLE) · [Quick start](#quick-start) · [Features](#features) · [AI agent](#ai-agent) · [Live trading](#live-trading) · [Docs](#documentation)

<a href="https://youtu.be/MSLXmAfCTLE"><img src="docs/images/setup.gif" alt="Setting up a long: risk, entry, stop and target on the chart, then Execute" width="900"></a>

<sub>Click to watch the full demo on YouTube</sub>

</div>

Set your risk in dollars, click an entry, a stop and a target, and the position is sized for you. Open Hype runs on your machine and starts in paper mode, so you can try all of it without a wallet.

## Quick start

You need Node.js 22.19 or newer.

```bash
git clone https://github.com/jaybutera/open-hype.git
cd open-hype
npm install
npm run dev
```

Open [localhost:3000](http://localhost:3000). A new browser starts with a $10,000 paper account and live Hyperliquid prices.

## Features

| Feature | What it does |
|---|---|
| **Chart setups** | Long and short boxes with size, dollar P&L and R:R. Drag any level to change it. Up to five take-profits split the exit. |
| **Chase close** | Closes a position with a post-only limit that follows the best price. It market closes the rest after 20 seconds or a 0.03% adverse move; both limits are adjustable. |
| **Paper trading** | Simulated fills, margin, fees and P&L on live prices, with multiple accounts. |
| **AI agent** | Claude Code reads the open chart, draws on it, sets alerts and can place trades. |
| **Price alerts** | Cross or bar-close alerts that keep running on the dev server with the tab closed. |
| **Strategy signals** | Any process can post setups to a local API. They appear as cards, ready to execute. |
| **Journal** | Notes matched to trades by time, beside a P&L calendar after fees. |
| **Chart tools** | Split view, session killzones, fibs, trend lines, volume and 30-second candles. |
| **Dealer gamma** | GEXBot levels and per-strike profile on the chart. Needs your own GEXBot API key. |

<table>
  <tr>
    <td width="50%"><img src="docs/images/journal.png" alt="Trade journal with notes beside trades"></td>
    <td width="50%"><img src="docs/images/pnl.png" alt="Monthly P&L calendar"></td>
  </tr>
  <tr>
    <td align="center"><sub>Journal (sample data)</sub></td>
    <td align="center"><sub>P&L calendar (sample data)</sub></td>
  </tr>
</table>

### Chart shortcuts

| Action | Input |
|---|---|
| Start a long at the clicked price | <kbd>Shift</kbd> + click |
| Start a short at the clicked price | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + click |
| Add another take-profit | <kbd>Ctrl</kbd> + click during a setup |
| Alert when price crosses a level | <kbd>Alt</kbd> + click |
| Alert on a bar close past a level | <kbd>Alt</kbd> + <kbd>Ctrl</kbd> + click |
| Draw a horizontal line | <kbd>Ctrl</kbd> + click |
| Write a journal note | <kbd>N</kbd> |

## AI agent

<img src="docs/images/ai-agent.png" alt="An agent's answer beside the chart it is reading, with its levels drawn on the chart">

The `hl-chart` MCP server connects [Claude Code](https://code.claude.com) to the chart open in your browser. The agent gets exact candles, your position, open orders and the setups you drew. Its drawings arrive as buttons, and nothing appears on the chart until you click one.

1. Run `npm run dev` and open the app.
2. Start Claude Code in this folder and approve the `hl-chart` server.
3. Ask about your chart: *"What do you think of this long? Mark what matters."*

> [!WARNING]
> The agent can also place, change and close orders. By default the app sends these **without a confirm click, on paper and live**. To approve each one yourself, turn that off in the "Claude trades" panel.

The agent link and alerts run inside the dev server, so they are not part of a production build.

## Live trading

1. Switch the header to **Live** and connect a browser wallet such as MetaMask or Rabby.
2. Choose **Enable trading** and sign one `ApproveAgent` message. This approves a trading key made in your browser.
3. Pick a sub-account if you have any. Orders follow the selected account.

You can also connect with an API wallet key from [app.hyperliquid.xyz/API](https://app.hyperliquid.xyz/API). That key is kept in memory only.

**Before you trade real money**

- **Execute on a chart setup sends immediately.** Orders from the order panel show a review card first.
- The approved key can place and cancel orders. It cannot withdraw or transfer funds.
- The key is stored in your browser's `localStorage`. **Disconnect** deletes it.
- Hyperliquid's minimum order is $10. Market orders are capped at 5% through the mid price.
- The dev server has no login. Do not expose it to the internet.
- Never paste a seed phrase into this or any other site.

## Configuration

| Variable | Purpose |
|---|---|
| `HL_FRONTEND_URL` | Address the MCP server uses to reach the app. Defaults to `http://localhost:3000`. |
| `ALLOWED_HOSTS` | Comma-separated host names the dev server may be opened by, besides localhost and IP addresses. |
| `GEXBOT_API_KEY` | Turns on the gamma levels. Put it in `.env`. |
| `REPLAY_DATA_DIR` | Folder of recorded 1-minute parquet files for replay mode. |

## Documentation

- [AI overlays](specs/ai-overlays.md): how the chart link and drawings work
- [Strategy signals](specs/signals.md): post setups from your own strategy
- [Journal](specs/journal.md): data model and HTTP API
- [Options paper trading](specs/options-paper.md)
- [Always-on server](deploy/README.md): run it under systemd

## Development

```bash
npm test        # run the test suite
npm run build   # type-check and build
```

On Node.js 25 or newer, run the tests with `NODE_OPTIONS=--no-experimental-webstorage npm test`. Node's built-in `localStorage` otherwise replaces the one the tests use.

Built with React, TypeScript, Vite, Zustand and TradingView's [Lightweight Charts](https://github.com/tradingview/lightweight-charts). Issues and pull requests are welcome.

Released under the [MIT license](LICENSE).

---

<sub>Open Hype is an independent project and is not affiliated with Hyperliquid. Trading perpetual futures can lose you your entire deposit. Nothing here is financial advice.</sub>
