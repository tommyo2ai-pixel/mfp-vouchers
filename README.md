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

## Testing

Run these on the Mac mini, in Terminal. First go to the project folder:

```
cd ~/work/mfp-vouchers
```

### Quick tests

```
bash tools/test.sh
```

Open Docker first. This uses only made-up data: it never touches your real vouchers or your Google Sheet. The last line says `ALL GOOD` or `SOMETHING FAILED`. Just above it, one `✖` note marked `KNOWN GAP` is expected (`todo 1`): a staff login that bypasses the app could set *Paid from* on a payment.

It checks:

- **Accounting checks** (the rules behind the Month-end check button).
- **The app**, in a hidden Chrome at phone and computer size: what staff may do, approving, posting, the monthly summary, updating.
- **Database rules** in `supabase/schema.sql`, on a temporary practice database.
- **The photo test's own tools.**

### Photo reading test

```
bash tools/test-photos.sh
```

Open Ollama first. It reads your confirmed receipts one at a time and scores date, currency, total amount, payee, voucher type and expense account. Receipts stay on this Mac. To try another model, add its name: `bash tools/test-photos.sh mfp-qwen`.

Only needed to build the answers again, for example after you have more payments:

1. `node tests/photo/export.js` asks for the accountant login and saves approved vouchers and receipts.
2. `node tests/photo/review.js` opens a page to confirm up to 30 of them. Press Control-C when finished. Answers you already confirmed are kept.

Everything real is kept in `tests/private/`, which is never uploaded to GitHub. Past scores are in `tests/private/results/`.

### What the tests do not cover

- **Real devices:** no real iPhone or Android, no camera, and no Safari.
- **The live services:** Supabase, the Google Sheet, its script (`docs/apps-script.gs`) and the logins are replaced by stand-ins. A change made only on the live database or the sheet will not be noticed.
- **The live reader program:** whether it is running, and how it picks up jobs.
- **The phone's backup text reader**, used when the Mac mini is off.
- **Your real books:** nothing compares them with receipts, bank statements or the Google Sheet. The Month-end check looks only for problems it has rules for, so a wrong amount that still balances gets through.
- **Photo reading of payments, receipts and transfers:** too few were tested to judge.
- **Fields not scored:** voucher number, *Paid from*, bank-line description, line descriptions, and how an amount is split between lines.
- **Unfamiliar receipts:** the app's instructions to the AI contain examples that look like real vouchers, so the score may be higher than on new kinds of receipts.
- **Your answers:** the photo score is only as right as what you confirmed.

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
