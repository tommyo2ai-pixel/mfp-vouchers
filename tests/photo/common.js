// Shared by the photo test scripts. Everything real lives in tests/private/, which Git ignores.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const PRIVATE = process.env.MFP_PRIVATE || path.join(__dirname, "..", "private");
const file = (...p) => path.join(PRIVATE, ...p);
const readJSON = (p, fallback) => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : fallback;
function writeJSON(p, data){ fs.mkdirSync(path.dirname(p), { recursive:true }); fs.writeFileSync(p, JSON.stringify(data, null, 2), { mode:0o600 }); }

// The six things that are scored, taken from a voucher.
function answerOf(v){
  const lines = v.lines || [];
  const sum = side => Math.round(lines.filter(l => l.side === side).reduce((s, l) => s + (Number(l.amount) || 0), 0) * 100) / 100;
  const main = v.type === "receipt" ? "Cr" : "Dr";
  return {
    date: v.date || "",
    currency: v.currency || "HKD",
    total: v.type === "transfer" && v.xfer ? Number(v.xfer.out) || 0 : sum("Dr"),
    payee: v.payTo || "",
    type: v.type || "",
    account: v.type === "transfer" ? "" : [...new Set(lines.filter(l => l.side === main && !l.deduct).map(l => l.account).filter(Boolean))].sort().join(" + "),
  };
}
module.exports = { PRIVATE, file, readJSON, writeJSON, answerOf };
