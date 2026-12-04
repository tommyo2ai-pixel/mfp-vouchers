#!/bin/bash
# MFP Vouchers — switch the Mac mini to the cloud version.
# Starts the photo reader, copies the old app's photos/PDFs to Supabase (once), and stops the old Mac-mini app.
# Run in Terminal:  bash ~/work/mfp-vouchers/reader/setup-mac.sh
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.npm-global/bin:$PATH"
command -v node >/dev/null || { echo "Node.js is missing. Install it from https://nodejs.org (LTS)."; exit 1; }
[ -f reader/reader-config.json ] || { echo "reader/reader-config.json is missing — ask Claude to put it there."; exit 1; }

echo "== 1. Checking the reader's login, Supabase and Ollama"
node reader/reader.js check || exit 1

if [ -d data/files ] && [ ! -f data/.copied-to-supabase ]; then
  echo "== 2. Copying the old app's photos and PDFs to Supabase (one time)"
  node reader/reader.js migrate ./data && date > data/.copied-to-supabase
else
  echo "== 2. Photos already copied (or nothing to copy)"
fi

echo "== 3. Starting the photo reader (keeps running, starts again after a restart)"
if command -v pm2 >/dev/null; then
  pm2 delete mfp-reader >/dev/null 2>&1
  pm2 start reader/reader.js --name mfp-reader --time >/dev/null && echo "✓ reader started (logs: pm2 logs mfp-reader)"
  if pm2 describe mfp-vouchers >/dev/null 2>&1; then pm2 stop mfp-vouchers >/dev/null && echo "✓ old Mac-mini app stopped (its data stays in data/)"; fi
  pm2 save >/dev/null
else
  pkill -f "reader/reader.js" 2>/dev/null
  nohup node reader/reader.js >> reader/reader.log 2>&1 &
  echo "✓ reader started (log: reader/reader.log). Tip: 'npm i -g pm2' keeps it running after a restart."
fi
echo; echo "Open the app: https://tommyo2ai-pixel.github.io/mfp-vouchers/"
