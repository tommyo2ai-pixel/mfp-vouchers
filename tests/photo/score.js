// The photo test: reads each confirmed receipt with the local model, exactly as the app does, and scores it.
// Run:  node tests/photo/score.js                 (the model the live reader uses)
//       node tests/photo/score.js mfp-qwen        (try another Ollama model)
// Photos stay on this Mac: the browser has no internet, and the model must be a local one.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { file, readJSON, writeJSON, answerOf } = require("./common.js");
const { launch } = require("../app/browser.js");
const standin = require("../app/standin.js");

const FIELDS = { date:"Date", currency:"Currency", total:"Total amount", payee:"Payee", type:"Voucher type", account:"Expense account" };
const ROOT = path.join(__dirname, "..", "..");

// ---------- scoring: plain code ----------
const plainName = s => String(s || "").toLowerCase().replace(/\b(limited|ltd|company|co|joint stock|jsc|inc)\b/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
function distance(a, b){
  let row = Array.from({ length:b.length + 1 }, (_, j) => j);
  for(let i = 1; i <= a.length; i++){
    const next = [i];
    for(let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
function samePayee(want, got){
  const a = plainName(want), b = plainName(got);
  if(!a || !b) return a === b;
  return distance(a, b) <= Math.floor(Math.max(a.length, b.length) * 0.15); // about one letter in seven
}
const accounts = s => String(s || "").toLowerCase().split("+").map(x => x.trim()).filter(Boolean).sort().join("+");
// returns true / false, or null when the field does not apply
function right(field, want, got){
  if(field === "account" && !accounts(want.account)) return null;
  if(!got) return false;
  if(field === "payee") return samePayee(want.payee, got.payee);
  if(field === "total") return Math.abs(want.total - got.total) < 0.005;
  if(field === "account") return accounts(want.account) === accounts(got.account);
  return String(want[field]).toUpperCase() === String(got[field]).toUpperCase();
}

function report(run, past){
  const scored = run.results, out = [`Photo reading test · model ${run.model} · ${run.when}`, `${scored.length} confirmed vouchers`, ""];
  const tally = (list, f) => { const marks = list.map(r => right(f, r.want, r.got)).filter(m => m !== null); return { good:marks.filter(Boolean).length, of:marks.length }; };
  const pct = t => t.of ? `${t.good} of ${t.of} (${Math.round(100 * t.good / t.of)}%)` : "none to score";
  const types = ["journal","payment","receipt","transfer"].map(t => [t, scored.filter(r => r.want.type === t)]);
  const n = Object.fromEntries(types.map(([t, l]) => [t, l.length]));
  out.push(`Vouchers tested: ${n.journal} journal, ${n.payment} payment, ${n.receipt} receipt, ${n.transfer} transfer.`);
  if(n.journal > scored.length / 2)
    out.push("IMPORTANT: most of these are journals. This score proves LITTLE about payments, receipts and transfers.");
  out.push("", "SCORE BY FIELD");
  for(const [f, label] of Object.entries(FIELDS)) out.push(`  ${label.padEnd(16)} ${pct(tally(scored, f))}`);
  out.push("", "BY VOUCHER TYPE (all fields together)");
  for(const [t, list] of types) if(list.length){
    const all = Object.keys(FIELDS).map(f => tally(list, f)).reduce((a, b) => ({ good:a.good + b.good, of:a.of + b.of }), { good:0, of:0 });
    out.push(`  ${t.padEnd(10)} ${pct(all)} from ${list.length} voucher(s)${list.length < 10 ? "  - too few to judge" : ""}`);
  }
  const secs = scored.filter(r => r.seconds != null).map(r => r.seconds).sort((a, b) => a - b);
  if(secs.length) out.push("", `SECONDS PER VOUCHER: average ${(secs.reduce((a, b) => a + b, 0) / secs.length).toFixed(1)}, middle ${secs[Math.floor(secs.length / 2)].toFixed(1)}, slowest ${secs.at(-1).toFixed(1)}`);
  out.push("", "EVERY VOUCHER (seconds, pictures)");
  for(const r of scored) out.push(`  ${r.no}  ${r.seconds == null ? "-" : r.seconds.toFixed(1)}s, ${r.pictures}`);
  out.push("", "MISTAKES");
  let mistakes = 0;
  for(const r of scored){
    if(!r.got){ out.push(`  ${r.no}: NOT READ (${r.problem})`); mistakes++; continue; }
    for(const [f, label] of Object.entries(FIELDS)) if(right(f, r.want, r.got) === false){
      out.push(`  ${r.no}  ${label}: expected "${r.want[f]}", read "${r.got[f]}"`); mistakes++; }
  }
  if(!mistakes) out.push("  none");
  out.push("", "PAST RUNS (compare only runs with the same number of vouchers)");
  for(const p of [...past, run]){
    const cells = Object.keys(FIELDS).map(f => { const t = tally(p.results, f); return `${f} ${t.of ? Math.round(100 * t.good / t.of) + "%" : "-"}`; });
    out.push(`  ${p.when}  ${p.model}  (${p.results.length})  ${cells.join("  ")}`);
  }
  return out.join("\n") + "\n";
}

// ---------- reading ----------
// The live reader's own code (reader/reader.js) without its job loop, so the model settings are the same.
// Its login is left out; only the model settings are passed in.
function loadReader(model){
  const source = fs.readFileSync(path.join(ROOT, "reader", "reader.js"), "utf8");
  const end = source.indexOf("const [cmd, arg] = process.argv");
  if(end < 0) throw new Error("reader.js has changed: update loadReader in tests/photo/score.js.");
  const saved = readJSON(path.join(ROOT, "reader", "reader-config.json"), {});
  const cfg = { supabaseUrl:"http://unused.invalid", model: model || saved.model, numCtx:saved.numCtx, ollamaUrl:process.env.MFP_OLLAMA || saved.ollamaUrl };
  const fakeFs = { existsSync:() => true, readFileSync:() => JSON.stringify(cfg) };
  return new Function("require", "__dirname", source.slice(0, end).replace(/^#!.*/, "") + "\nreturn { askModel, MODEL, OLLAMA };")(
    name => name === "fs" ? fakeFs : require(name), path.join(ROOT, "reader"));
}

async function checkLocal({ MODEL, OLLAMA }){
  if(!["127.0.0.1", "localhost", "[::1]"].includes(new URL(OLLAMA).hostname)) throw new Error("Ollama must be on this Mac, not " + OLLAMA);
  const r = await fetch(`${OLLAMA}/api/show`, { method:"POST", body:JSON.stringify({ model:MODEL }) }).catch(() => null);
  if(!r) throw new Error("Ollama isn't running. Open the Ollama app.");
  if(!r.ok) throw new Error(`There is no model called "${MODEL}". Type "ollama list" to see the names.`);
  const info = await r.json();
  if(/cloud/i.test(MODEL) || info.remote_host || info.remote_model) throw new Error(`"${MODEL}" is an online model. Receipts may only be read on this Mac.`);
}

async function run(model, log = console.log){
  const vouchers = readJSON(file("export", "vouchers.json"), []), answers = readJSON(file("answers.json"), {});
  const list = readJSON(file("picked.json"), []).filter(id => answers[id]).map(id => vouchers.find(v => v.id === id)).filter(Boolean);
  if(!list.length) throw new Error("No confirmed answers yet. Run export.js, then review.js.");
  const reader = loadReader(model);
  await checkLocal(reader);
  const settings = readJSON(file("export", "settings.json"), {});
  const site = await standin.start(), browser = await launch();
  const results = [];
  let seconds = null, sent = 0;
  site.state.ai = async (prompt, images) => {
    if(!images.length) throw new Error("no pictures");
    const t0 = Date.now();
    try{ return await reader.askModel(prompt, images.slice(0, 4)); } // one at a time: we wait for each
    finally{ seconds = (Date.now() - t0) / 1000; sent = images.length; }
  };
  if(settings.config) site.seed("settings/config", settings.config);
  if(settings.accounts) site.seed("settings/accounts", settings.accounts);
  if(settings.ledger){
    site.seed("settings/ledger", { ...settings.ledger, sheetId:"photo-test-stand-in-sheet-000" });
    site.state.sheetRates = (settings.ledger.currencies || Object.keys(settings.ledger.rates || {})).map(c => [c, settings.ledger.rates?.[c] || ""]);
  }
  try{
    const page = await browser.newPage("desktop");
    await page.signIn(site, "accountant");
    for(const [i, v] of list.entries()){
      const result = { id:v.id, no:v.no, want:answers[v.id], got:null, seconds:null, pictures:"0 picture(s)", problem:"" };
      results.push(result);
      try{
        const docs = v.docs.map(d => ({ kind:d.kind, b64:fs.readFileSync(file("export", "files", d.id)).toString("base64") }));
        seconds = null; sent = 0;
        // a new voucher holding the stored receipts, then the app's own "Read again"
        await page.eval(`(async()=>{ window.ocrBlobs = async () => ""; openForm(null); await loadRates();
          for(const d of ${JSON.stringify(docs)}){
            const type = d.kind==="pdf" ? "application/pdf" : "image/jpeg";
            form.docs.push({ kind:d.kind, name:"receipt", url:"", blob: await (await fetch("data:"+type+";base64,"+d.b64)).blob() });
          }
          await readDocs(); })()`);
        const status = await page.text("#ai-status");
        result.seconds = seconds; result.pictures = `${sent} picture(s)`;
        if(!status.startsWith("Read by the local AI")) throw new Error(status.slice(0, 160));
        const read = await page.eval(`({ type:form.type, date:$("v-date").value, payTo:$("v-payto").value, currency:$("v-cur").value,
          lines:form.lines.map(l=>({side:l.side, account:l.account, amount:num(l.amount)||0, deduct:!!l.deduct})), xfer: form.type==="transfer" ? form.xfer : null })`);
        result.got = answerOf(read);
      }catch(e){ result.problem = e.message.split("\n")[0]; }
      log(`${i + 1}/${list.length}  ${v.no}  ${result.got ? "read" : "NOT READ"}${result.seconds == null ? "" : ` in ${result.seconds.toFixed(1)}s`}`);
    }
  }finally{
    await browser.close(); site.close();
    // a model you were only trying out is taken out of memory again, to leave room for the live reader
    const live = loadReader().MODEL;
    if(reader.MODEL !== live) await fetch(`${reader.OLLAMA}/api/generate`, { method:"POST", body:JSON.stringify({ model:reader.MODEL, keep_alive:0 }) }).catch(() => {});
  }
  const past = fs.existsSync(file("results")) ? fs.readdirSync(file("results")).filter(f => f.endsWith(".json")).sort().map(f => readJSON(file("results", f))) : [];
  const when = new Date().toLocaleString("sv-SE"), now = { when, model:reader.MODEL, results };
  const name = `${when.replace(/[: ]/g, "-")}-${reader.MODEL.replace(/[^\w.-]+/g, "_")}`;
  const text = report(now, past);
  writeJSON(file("results", name + ".json"), now);
  fs.writeFileSync(file("results", name + ".txt"), text, { mode:0o600 });
  return { text, saved:file("results", name + ".txt"), results };
}

if(require.main === module) run(process.argv[2]).then(r => console.log("\n" + r.text + "\nSaved to " + r.saved)).catch(e => { console.error(e.message); process.exit(1); });
module.exports = { run, right, samePayee, report, loadReader };
