# Rules for working on MFP Vouchers

## About the owner
Tommy is not a programmer. Explain simply, one step at a time, and give exact commands.

## Rules
- This GitHub repo is PUBLIC. Vouchers, receipt photos, answers, reports with real data, passwords and keys must never be committed. Keep them in `tests/private/`, which is in `.gitignore`.
- Never change, delete, approve or post the real data. Tests only read Supabase and never write to the Google Sheet.
- Never ask for the password in chat. A script may ask for it in Terminal, hidden, and must not save it.
- Receipts are read only by the local model in Ollama (`mfp-gemma`). Never send them to Claude or any online service, and do not open the photos.
- Accounting checks and scoring are plain code, not AI.
- Anything pushed to `main` goes live. Show the result and wait for a yes before pushing. If `docs/` changed, run `bash tools/bump-version.sh` first.
- Work in parts, in order. Stop after each one, show the result and wait for an OK.

## Good to know
- No bank account numbers in the code: the repo and the app page are public. They belong in the app's Settings.
- This computer is the Mac mini. The live photo reader runs here (`pm2`, name `mfp-reader`).
- Quick tests: `bash tools/test.sh`. Photo reading test: `bash tools/test-photos.sh`. See "Testing" in `README.md`, including what the tests do not cover.
