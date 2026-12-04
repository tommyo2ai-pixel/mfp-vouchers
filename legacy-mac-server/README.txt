MFP Vouchers (runs on this Mac mini, reads photos with the local AI "mfp-gemma")

Start / restart:   bash ~/work/mfp-vouchers/start.sh
  - prints the desktop link, the iPhone link and the PINs (Tommy = accountant, Staff = staff)
Stop:              pm2 stop mfp-vouchers      (or: pkill -f mfp-vouchers/server.js)

iPhone: Tailscale on → open the iPhone link in Safari → Share → Add to Home Screen → sign in with the Staff PIN.
Desktop: open the link, sign in with Tommy's PIN → approve vouchers → Post to ledger.

Your data: data/db.json (vouchers), data/files (photos/PDFs), data/backups (daily copies, 30 days),
           data/config.json (PINs, ledger link — change a PIN here, then restart).
Start over: Settings → Delete all vouchers… (accountant only). Settings and the ledger link are kept.
Google Sheet ledger: Settings → "Ledger connection" has the one-time Apps Script steps.
