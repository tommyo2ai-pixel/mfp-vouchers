// Chooses the test vouchers: every payment, every currency, then a spread of shops, months and types.
"use strict";
const crypto = require("node:crypto");

const month = v => (v.date || "").slice(0, 7);
// journals are all "... 代付", so the shop is better taken from the first line's description
const shop = v => ((v.type === "journal" && (v.lines || []).find(l => l.side === "Dr")?.description) || v.payTo || "")
  .replace(/^.*代付[-\s]*/, "").toLowerCase().replace(/[^\p{L}]+/gu, " ").trim().split(" ").slice(0, 2).join(" ");
const shuffle = id => crypto.createHash("sha1").update(id).digest("hex"); // same choice every run

function pick(vouchers, size = 30, already = []){
  const all = vouchers.filter(v => (v.docs || []).length).sort((a, b) => shuffle(a.id).localeCompare(shuffle(b.id)));
  const chosen = all.filter(v => already.includes(v.id) || v.type === "payment");
  const rest = () => all.filter(v => !chosen.includes(v));
  const count = (f, v) => chosen.filter(c => f(c) === f(v)).length;
  for(const cur of new Set(all.map(v => v.currency || "HKD")))
    if(!chosen.some(v => (v.currency || "HKD") === cur)) chosen.push(rest().find(v => (v.currency || "HKD") === cur));
  while(chosen.length < size && rest().length){
    const score = v => [count(shop, v), count(x => x.type, v), count(month, v)];
    chosen.push(rest().sort((a, b) => { const x = score(a), y = score(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; })[0]);
  }
  return chosen.sort((a, b) => (a.date || "").localeCompare(b.date || "")).map(v => v.id);
}
module.exports = { pick };
