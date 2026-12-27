# Always-on server

The AI link and price alerts are Vite plugins, so the always-on instance runs the dev server, not a production build. `hl-frontend.service` is a systemd user unit that serves it on port 3000. It expects the repo at `~/src/hl-frontend`.

```bash
cp deploy/hl-frontend.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now hl-frontend
```

The unit pulls the current branch and installs dependencies on each start. It listens on all interfaces and has no login, so keep it on a private network such as Tailscale. Export `HL_FRONTEND_URL` with the server's address before starting Claude Code. To open the app by host name, set `ALLOWED_HOSTS` in the unit's environment.

| File | Purpose |
|---|---|
| `hl-frontend.service` | The app and its APIs |
| `hl-signals.service` | Strategy signal runner, controlled with `scripts/signals.sh` |
| `gex-eod-fetch.service`, `.timer` | Nightly download of GEXBot end-of-day reports |

`scripts/deploy-box.sh` restarts the unit over SSH, which rolls out the latest `master`.
