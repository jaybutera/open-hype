#!/usr/bin/env bash
# Update the always-on dev server to origin/master and restart it.
# The unit's ExecStartPre does the pull and npm install; this just restarts it and shows the result.
# DEPLOY_HOST (SSH host) and DEPLOY_URL come from the environment or a git-ignored .env.deploy.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -f .env.deploy ]] && source .env.deploy
HOST="${1:-${DEPLOY_HOST:?set DEPLOY_HOST in .env.deploy}}"
ssh ${DEPLOY_KEY:+-i "$DEPLOY_KEY"} "$HOST" 'systemctl --user restart hl-frontend && sleep 4 && systemctl --user is-active hl-frontend && cd ~/src/hl-frontend && git log --oneline -1'
[[ -z "${DEPLOY_URL:-}" ]] || curl -s -m 10 -o /dev/null -w "dev server: HTTP %{http_code}\n" "$DEPLOY_URL/api/ai/alerts"
