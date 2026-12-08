# MFP Vouchers

Ming Fong Paper's voucher book: take a photo → the voucher fills itself in → the accountant approves → posted to the Google Sheet general ledger.

**Open the app:** https://tommyo2ai-pixel.github.io/mfp-vouchers/ (works anywhere, no Tailscale needed)

## How it fits together

| Part | Where | What it does |
|---|---|---|
| The app (one web page) | `docs/` → GitHub Pages | Everything you see. `docs/index.html` is the app, `docs/shim.js` connects it to Supabase. |
| Data, logins, photos | Supabase project `mfp-vouchers` (Singapore) | Vouchers, approvals and settings (table `docs`), photos and PDFs (storage bucket `files`), who can do what (`supabase/schema.sql`). |
| Photo reading | `reader/reader.js` on the Mac mini | Picks up each photo, reads it with the local model `mfp-gemma` in Ollama, sends the answer back. Nothing goes to Claude. |
| General ledger | The Google Sheet + its Apps Script (`docs/apps-script.gs`) | The accountant's browser posts approved vouchers to the sheet. |

If the Mac mini is off, the app still works; only photo reading falls back to the phone's own text reader.

## Monthly summary

Accountant → **Monthly summary** (next to Export CSV): choose the month, the voucher type (JV / PV / RV) and who paid. It makes one voucher page for the month (debits and credits summed by account, each receipt's amount in the description, each currency shown with its rate and HKD value), followed by every receipt numbered in the same order. It is a printout only: the individual vouchers stay in the ledger.

## Who can do what (enforced by the database, not just hidden)

- **Accountant:** everything — approve, number vouchers, choose the paying bank account, settings, post to the ledger, start over.
- **Staff:** enter and send vouchers. Can't approve, can't change settings, can't set the voucher number, the payment/receipt bank account or the payment bank-line text, can't delete approved vouchers.
- **Reader** (the Mac mini): can only take and answer photo-reading jobs.

## Changing the app

1. Edit `docs/index.html` (or `docs/shim.js`).
2. Run `bash tools/bump-version.sh` before committing, so the app knows there is a new version, then commit and push to `main`.
3. GitHub Pages updates the live app in about a minute. Open apps show **A new version is ready — Update now**; tap it (or **Check for updates** next to Sign out).

Database changes go in `supabase/schema.sql` and are applied to the Supabase project.

## Mac mini reader

- Start / restart / switch over: `bash ~/work/mfp-vouchers/reader/setup-mac.sh`
- Logs: `pm2 logs mfp-reader`
- Its login lives in `reader/reader-config.json` (not in Git; see `reader-config.example.json`).

## Supabase free plan: things to know

- A free project **pauses after 7 days without use**. The Mac mini reader checks in every few seconds, which keeps it awake. If it ever pauses, open https://supabase.com/dashboard and click *Restore*.
- Limits: 500 MB database, 1 GB photos/PDFs. Photos are shrunk before upload.
- No automatic backups on the free plan: export from Settings → *Download CSV* now and then.

## Old Mac-mini version

`legacy-mac-server/` is the previous version that ran on the Mac mini over Tailscale. It's kept for reference only; its data was copied to Supabase on 4 Dec 2026.
