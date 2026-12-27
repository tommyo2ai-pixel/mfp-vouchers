// A page on this Mac showing each receipt beside its voucher, so you can confirm or correct the answers.
// Run:  node tests/photo/review.js      (press Control-C in Terminal when you have finished)
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { file, readJSON, writeJSON, answerOf } = require("./common.js");
const { pick } = require("./pick.js");

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));

async function start(){
  const vouchers = readJSON(file("export", "vouchers.json"));
  if(!vouchers) throw new Error("Nothing to review yet. First run: node tests/photo/export.js");
  const answers = readJSON(file("answers.json"), {});
  const picked = pick(vouchers, 30, (readJSON(file("picked.json"), [])).filter(id => vouchers.some(v => v.id === id)));
  writeJSON(file("picked.json"), picked);
  const byId = Object.fromEntries(vouchers.map(v => [v.id, v]));
  const settings = readJSON(file("export", "settings.json"), {});
  const accounts = settings.accounts?.list || [...new Set(vouchers.flatMap(v => (v.lines || []).map(l => l.account)))].filter(Boolean);
  const secret = crypto.randomBytes(16).toString("hex"); // so that no other web page can use this one

  function page(i){
    const v = byId[picked[i]], a = answers[v.id] || answerOf(v), done = picked.filter(id => answers[id]).length;
    const input = (name, label, type = "text") => `<label>${label}<input name="${name}" type="${type}" step="0.01" value="${esc(a[name])}"></label>`;
    const docs = v.docs.map((d, n) => d.kind === "pdf" ? `<iframe src="/${secret}/file/${esc(d.id)}?pdf" title="receipt ${n + 1}"></iframe>`
      : `<a href="/${secret}/file/${esc(d.id)}" target="_blank"><img src="/${secret}/file/${esc(d.id)}" alt="receipt ${n + 1}"></a>`).join("");
    const lines = (v.lines || []).map(l => `<li>${esc(l.side)} ${esc(l.account)} ${esc(l.amount)} <small>${esc(l.description)}</small></li>`).join("");
    return `<!doctype html><meta charset="utf-8"><title>Check answers ${i + 1}/${picked.length}</title><style>
      body{font:15px system-ui;margin:0;display:grid;grid-template-columns:1fr 380px;height:100vh}
      .p{overflow:auto;background:#ddd;padding:10px}.p img{max-width:100%;display:block;margin-bottom:10px}iframe{width:100%;height:95vh;border:0}
      form{overflow:auto;padding:16px}label{display:block;margin:8px 0}input,select{display:block;width:100%;font:inherit;padding:6px;box-sizing:border-box}
      button{font:600 16px system-ui;padding:10px 16px;margin:8px 8px 0 0}small{color:#666}.done{background:#d9f2df;padding:10px;border-radius:6px}a.n{margin-right:14px}</style>
      <div class="p">${docs}</div>
      <form method="post" action="/${secret}/save?i=${i}">
        <p><b>${esc(v.no)}</b> · ${i + 1} of ${picked.length} · ${done} confirmed ${answers[v.id] ? "· <b>this one is confirmed</b>" : ""}</p>
        ${done === picked.length ? `<p class="done"><b>All done: all ${picked.length} are confirmed.</b> Press Control-C in Terminal, then run: node tests/photo/score.js</p>` : "<p>Compare with the receipt. Fix anything that is wrong, then confirm.</p>"}
        <label>Voucher type<select name="type">${["payment","receipt","journal","transfer"].map(t => `<option${t === a.type ? " selected" : ""}>${t}</option>`).join("")}</select></label>
        ${input("date", "Date", "date")}${input("currency", "Currency")}${input("total", "Total amount", "number")}${input("payee", "Payee / received from")}
        <label>Expense account (for two, write: A + B)<input name="account" list="acc" value="${esc(a.account)}"></label><datalist id="acc">${accounts.map(x => `<option value="${esc(x)}">`).join("")}</datalist>
        <button name="do" value="confirm">These are right: confirm</button><button name="do" value="drop">Leave this one out</button>
        <p><a class="n" href="/${secret}/?i=${Math.max(0, i - 1)}">← Previous</a><a href="/${secret}/?i=${Math.min(picked.length - 1, i + 1)}">Next →</a></p>
        <p><small>The voucher as approved:</small></p><ul>${lines}</ul>
      </form>`;
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1"), [, key, what, id] = url.pathname.split("/");
    if(key !== secret || !/^127\.0\.0\.1:/.test(req.headers.host)){ res.writeHead(403); return res.end(); }
    const i = Math.min(picked.length - 1, Math.max(0, Number(url.searchParams.get("i")) || 0));
    if(what === "file"){
      const known = vouchers.some(v => v.docs.some(d => d.id === id)) && fs.existsSync(file("export", "files", id));
      if(!known){ res.writeHead(404); return res.end("This receipt wasn't exported."); }
      res.writeHead(200, { "Content-Type": url.search === "?pdf" ? "application/pdf" : "image/jpeg" });
      return res.end(fs.readFileSync(file("export", "files", id)));
    }
    if(what === "save" && req.method === "POST"){
      let body = ""; req.on("data", d => body += d);
      return req.on("end", () => {
        const f = new URLSearchParams(body), vid = picked[i];
        if(f.get("do") === "drop") delete answers[vid];
        else answers[vid] = { date:f.get("date"), currency:f.get("currency").trim().toUpperCase(), total:Number(f.get("total")) || 0, payee:f.get("payee").trim(), type:f.get("type"), account:f.get("account").trim() };
        writeJSON(file("answers.json"), answers);
        res.writeHead(303, { Location:`/${secret}/?i=${Math.min(picked.length - 1, i + 1)}` }); res.end();
      });
    }
    res.writeHead(200, { "Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store" });
    res.end(page(i));
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { url:`http://127.0.0.1:${server.address().port}/${secret}/`, picked, answers, close:() => { server.closeAllConnections(); server.close(); } };
}

if(require.main === module) start().then(s => {
  console.log(`${s.picked.length} vouchers to check. Open this on this Mac:\n${s.url}\nPress Control-C when you have finished; your answers are saved as you go.`);
  spawn("open", [s.url]);
}).catch(e => { console.error(e.message); process.exit(1); });
module.exports = { start };
