#!/bin/bash
# MFP Vouchers — start (or restart) the app on this Mac and share it to your iPhone through Tailscale.
# Run in Terminal:  bash ~/work/mfp-vouchers/start.sh
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.npm-global/bin:$PATH"
PORT=8780

if ! command -v node >/dev/null; then echo "Node.js is missing. Install it from https://nodejs.org (LTS), then run this again."; exit 1; fi
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 18 ]; then echo "Node.js $(node -v) is too old; install the LTS from https://nodejs.org."; exit 1; fi

if curl -s -m 3 http://127.0.0.1:11434/api/tags | grep -q mfp-gemma; then echo "✓ Local AI (Ollama, mfp-gemma) is running"
else echo "! Ollama isn't answering or mfp-gemma is missing — open the Ollama app. Reading photos needs it."; fi

if command -v pm2 >/dev/null; then
  pm2 delete mfp-vouchers >/dev/null 2>&1
  PORT=$PORT pm2 start server.js --name mfp-vouchers --time >/dev/null && pm2 save >/dev/null
  echo "✓ App started with pm2 (restarts by itself; logs: pm2 logs mfp-vouchers)"
else
  pkill -f "node .*mfp-vouchers/server.js" 2>/dev/null
  PORT=$PORT nohup node "$PWD/server.js" >> data-server.log 2>&1 &
  echo "✓ App started (log: $PWD/data-server.log). Tip: 'npm i -g pm2' keeps it running after a restart."
fi
sleep 1.5
curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/ | grep -q 200 && echo "✓ Desktop link: http://localhost:$PORT" || { echo "✗ The app didn't start. See the log."; exit 1; }

TS=$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)
if [ -x "$TS" ]; then
  "$TS" serve --bg $PORT >/dev/null 2>&1 || "$TS" serve --bg $PORT
  HOST=$("$TS" status --json 2>/dev/null | python3 -c 'import sys,json;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null)
  [ -n "$HOST" ] && echo "✓ iPhone link (Tailscale on): https://$HOST"
else
  echo "! Tailscale not found — install it on this Mac and the iPhone to open the app away from the office."
fi

echo; echo "PINs:"; node -e 'for(const u of require("./data/config.json").users) console.log("  "+u.name.padEnd(16)+" "+u.role.padEnd(11)+" "+u.pin)'
