# Configuration and data (not in Git)

Everything private lives in `data/`, which is git-ignored:

| Path | Holds |
|---|---|
| `data/config.json` | Port, Ollama URL, model, Google Sheet (Apps Script) link and secret, users and their PINs |
| `data/db.json` | Vouchers |
| `data/sessions.json` | Signed-in sessions |
| `data/files/` | Receipt photos and PDFs |
| `data/backups/` | Daily copies of `db.json` (30 days) |

On a new machine, start the app once: it creates `data/config.json` with random PINs and a random Apps Script secret (see `server.js`). Then paste the Apps Script code from Settings into the ledger sheet.

Back up `data/` separately (it is the only copy of the vouchers). Never commit it.
