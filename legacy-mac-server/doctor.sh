#!/bin/bash
# MFP Vouchers — check everything the iPhone needs, fix what can be fixed, and print the iPhone link.
# Run in Terminal:  bash ~/work/mfp-vouchers/doctor.sh
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.npm-global/bin:$PATH"
PORT=8780; OK="✓"; BAD="✗"
echo "=== MFP Vouchers check ($(date '+%Y-%m-%d %H:%M')) ==="

# 1. the app itself
if curl -s -m 5 -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/ | grep -q 200; then
  echo "$OK 1. App is running on this Mac"
else
  echo "$BAD 1. App was not running — starting it…"
  if command -v pm2 >/dev/null; then pm2 delete mfp-vouchers >/dev/null 2>&1; PORT=$PORT pm2 start server.js --name mfp-vouchers --time >/dev/null && pm2 save >/dev/null
  else nohup node "$PWD/server.js" >> data-server.log 2>&1 & fi
  sleep 3
  curl -s -m 5 -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/ | grep -q 200 && echo "  $OK started" || { echo "  $BAD still not running. Last log lines:"; (pm2 logs mfp-vouchers --lines 15 --nostream 2>/dev/null || tail -15 data-server.log); }
fi

# 2. local AI
curl -s -m 5 http://127.0.0.1:11434/api/tags | grep -q mfp-gemma && echo "$OK 2. Local AI (Ollama, mfp-gemma) is running" \
  || echo "$BAD 2. Ollama isn't running — open the Ollama app (photos won't be read until then; the app still opens)"

# 3. Tailscale on this Mac
TS=$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)
if [ ! -x "$TS" ]; then echo "$BAD 3. Tailscale is not installed on this Mac"; exit 1; fi
STATE=$("$TS" status --json 2>/dev/null | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d.get("BackendState",""))' 2>/dev/null)
if [ "$STATE" != "Running" ]; then
  echo "$BAD 3. Tailscale on this Mac is '$STATE' — click the Tailscale icon in the menu bar and choose Connect / Log in, then run this again"; exit 1
fi
HOST=$("$TS" status --json | python3 -c 'import sys,json;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
echo "$OK 3. Tailscale is connected on this Mac ($HOST)"

# 4. share the app over Tailscale (HTTPS)
"$TS" serve --bg $PORT >/dev/null 2>&1 || "$TS" serve --bg $PORT
if "$TS" serve status 2>/dev/null | grep -q "$PORT"; then echo "$OK 4. App is shared on Tailscale"; else echo "$BAD 4. Sharing failed — see the message above (HTTPS may need turning on in the Tailscale admin page)"; "$TS" serve status; fi

# 5. test the iPhone link from this Mac
CODE=$(curl -s -m 15 -o /dev/null -w "%{http_code}" "https://$HOST/")
[ "$CODE" = "200" ] && echo "$OK 5. The iPhone link works from this Mac" || echo "$BAD 5. The iPhone link answered '$CODE' from this Mac"

echo; echo "iPhone link:  https://$HOST"
echo "On the iPhone: open the Tailscale app → make sure it says Connected, then open the link above in Safari."
echo; echo "PINs:"; node -e 'for(const u of require("./data/config.json").users) console.log("  "+u.name.padEnd(16)+" "+u.role.padEnd(11)+" "+u.pin)'
