#!/bin/bash
# The photo reading test: your confirmed receipts, read by the local model and scored.
#   bash tools/test-photos.sh            the model the live reader uses
#   bash tools/test-photos.sh mfp-qwen   another Ollama model
cd "$(dirname "$0")/.." || exit 1
exec node tests/photo/score.js "$@"
