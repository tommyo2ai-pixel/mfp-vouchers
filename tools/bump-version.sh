#!/bin/bash
# Give the app a new version number, so phones and computers show "A new version is ready — Update now".
# Run after changing anything in docs/, then commit and push.
cd "$(dirname "$0")/.."
V=$(TZ=Asia/Hong_Kong date +%Y.%m.%d-%H%M)
sed -i.bak -E "s/window\.MFP_VERSION=\"[^\"]*\"/window.MFP_VERSION=\"$V\"/; s/(config|shim|checks)\.js\?v=[^\"]*\"/\1.js?v=$V\"/g" docs/index.html && rm -f docs/index.html.bak
printf '{"version": "%s"}\n' "$V" > docs/version.json
echo "Version $V"
