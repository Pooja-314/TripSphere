#!/usr/bin/env bash
# Zero-cost public demo: run the stack locally and expose ONLY the web app through a Cloudflare
# Quick Tunnel (no account, no card, temporary https://*.trycloudflare.com URL). Ctrl-C ends it.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Create .env from .env.example and set real secrets first"; exit 1; }
docker compose up -d --build
until curl -sf http://localhost:3000/ >/dev/null; do sleep 2; done
command -v cloudflared >/dev/null || { echo "Install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"; exit 1; }
cloudflared tunnel --url http://localhost:3000
