// MFP Vouchers — photo reader for the Mac mini.
// Takes photo-reading jobs from Supabase, reads them with the local model in Ollama (mfp-gemma), and sends the answer back.
// Nothing is sent to Claude. Needs Node 18+ and nothing else.
//
//   node reader.js            run (pm2 keeps it running: see start-reader.sh)
//   node reader.js check      test the login, Supabase and Ollama, then stop
//   node reader.js migrate <old data folder>   copy the old Mac-mini app's photos and PDFs into Supabase
"use strict";
const fs = require("fs");
const path = require("path");

const CFG_PATH = path.join(__dirname, "reader-config.json");
if (!fs.existsSync(CFG_PATH)) { console.error("Missing reader-config.json (copy reader-config.example.json and fill it in)."); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(CFG_PATH, "utf8"));
const SB = cfg.supabaseUrl.replace(/\/$/, "");
const OLLAMA = (cfg.ollamaUrl || "http://127.0.0.1:11434").replace(/\/$/, "");
const MODEL = cfg.model || "mfp-gemma";
const log = (...a) => console.log(new Date().toISOString().replace("T", " ").slice(0, 19), ...a);
const wait = ms => new Promise(r => setTimeout(r, ms));

// ---------- login (the "reader" account; it can only take and answer reading jobs) ----------
let token = null, refreshToken = null, expiresAt = 0;
async function login() {
  const body = refreshToken ? { refresh_token: refreshToken } : { email: cfg.email, password: cfg.password };
  const grant = refreshToken ? "refresh_token" : "password";
  const r = await fetch(`${SB}/auth/v1/token?grant_type=${grant}`, {
    method: "POST", headers: { apikey: cfg.supabaseKey, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (refreshToken) { refreshToken = null; return login(); }
    throw new Error("Login failed: " + (j.error_description || j.msg || j.message || r.status));
  }
  token = j.access_token; refreshToken = j.refresh_token; expiresAt = Date.now() + (j.expires_in - 120) * 1000;
}
async function sb(method, p, body, extra = {}) {
  if (!token || Date.now() > expiresAt) await login();
  const r = await fetch(`${SB}${p}`, {
    method, headers: { apikey: cfg.supabaseKey, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=representation", ...extra.headers },
    body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body)),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

// ---------- the local model ----------
let thinkOff = true; // answer directly, no long "thinking"; switched off if the model refuses it
async function ollamaChat(body) {
  const r = await fetch(`${OLLAMA}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(280e3) });
  if (!r.ok) {
    const t = (await r.text()).slice(0, 300);
    if (thinkOff && /think/i.test(t)) { thinkOff = false; delete body.think; return ollamaChat(body); }
    throw Object.assign(new Error(`Ollama answered ${r.status}: ${t}`), { code: "upstream_error" });
  }
  return r.json();
}
async function askModel(prompt, images) {
  const body = {
    model: MODEL, stream: false, format: "json", keep_alive: "24h",
    options: { temperature: 0, num_ctx: cfg.numCtx || 8192 },
    messages: [{ role: "user", content: prompt, ...(images && images.length ? { images } : {}) }],
  };
  if (thinkOff) body.think = false;
  const out = await ollamaChat(body);
  const text = (out.message && out.message.content) || "";
  try { return JSON.parse(text); }
  catch (e) {
    const m = text.match(/[\[{][\s\S]*[\]}]/);
    if (m) { try { return JSON.parse(m[0]); } catch (_) {} }
    throw Object.assign(new Error("The model's answer was not JSON"), { code: "invalid_json" });
  }
}
let modelLoaded = false, lastWarm = 0;
async function warm() {
  try {
    await fetch(`${OLLAMA}/api/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: MODEL, keep_alive: "24h" }), signal: AbortSignal.timeout(180e3) }).then(r => r.text());
    modelLoaded = true; lastWarm = Date.now(); log("model loaded:", MODEL);
  } catch (e) { modelLoaded = false; log("couldn't load the model:", e.message); }
}
async function ollamaUp() {
  try { const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(5000) }); const j = await r.json(); return (j.models || []).some(m => m.name.split(":")[0] === MODEL); }
  catch (e) { return false; }
}

// ---------- "I'm alive" for the app, every 30 seconds ----------
async function heartbeat(note) {
  try {
    await sb("POST", "/rest/v1/reader_status?on_conflict=id", { id: "mac-mini", seen_at: new Date().toISOString(), model: MODEL, model_loaded: modelLoaded, note: note || "" },
      { headers: { Prefer: "resolution=merge-duplicates,return=minimal" } });
  } catch (e) { log("heartbeat failed:", e.message); }
}

// ---------- the job loop ----------
async function runJob(job) {
  const t0 = Date.now();
  let patch;
  try {
    const result = await askModel(job.prompt, Array.isArray(job.images) ? job.images.slice(0, 4) : []);
    patch = { status: "done", result, images: null, finished_at: new Date().toISOString() };
    modelLoaded = true; lastWarm = Date.now();
  } catch (e) {
    const down = /ECONNREFUSED|fetch failed/i.test(String((e.cause && e.cause.code) || e.cause || e.message));
    const code = e.code === "invalid_json" ? "invalid_json" : "upstream_error";
    const msg = e.name === "TimeoutError" ? "The local AI took longer than 4½ minutes." : down ? "Ollama isn't running on the Mac mini." : e.message;
    patch = { status: "failed", error_code: code, error: msg, images: null, finished_at: new Date().toISOString() };
  }
  await sb("PATCH", `/rest/v1/ai_jobs?id=eq.${job.id}`, patch, { headers: { Prefer: "return=minimal" } });
  log(`job ${patch.status} in ${((Date.now() - t0) / 1000).toFixed(1)}s (${(job.images || []).length} image(s))${patch.error ? ": " + patch.error : ""}`);
}
async function loop() {
  log(`MFP Vouchers reader started (model ${MODEL})`);
  await login(); await heartbeat("starting"); warm();
  let lastBeat = 0, quiet = 0;
  for (;;) {
    try {
      if (Date.now() - lastBeat > 30e3) { lastBeat = Date.now(); await heartbeat(); }
      if (Date.now() - lastWarm > 6 * 3600e3) warm();
      const jobs = await sb("POST", "/rest/v1/rpc/claim_ai_job", {});
      if (jobs && jobs.length) { quiet = 0; await runJob(jobs[0]); continue; }
      quiet++;
    } catch (e) { log("error:", e.message); await wait(10e3); }
    await wait(quiet > 300 ? 4000 : 2000); // a little slower after ~10 quiet minutes
  }
}

// ---------- one-off: move the old Mac-mini app's photos and PDFs into Supabase ----------
async function migrate(dataDir) {
  const filesDir = path.join(dataDir, "files");
  const ids = fs.readdirSync(filesDir).filter(f => /^[a-f0-9]{32}$/.test(f));
  log(`copying ${ids.length} file(s) from ${filesDir}`);
  for (const id of ids) {
    let type = "application/octet-stream";
    try { type = JSON.parse(fs.readFileSync(path.join(filesDir, id + ".json"), "utf8")).type || type; } catch (e) {}
    try {
      await sb("POST", `/storage/v1/object/files/${id}`, fs.readFileSync(path.join(filesDir, id)), { headers: { "Content-Type": type } });
      log("  copied", id, type);
    } catch (e) { if (/409|Duplicate|already exists/i.test(e.message)) log("  already there", id); else log("  FAILED", id, e.message); }
  }
  log("done");
}

async function check() {
  try { await login(); console.log("✓ Supabase login works (" + cfg.email + ")"); } catch (e) { console.log("✗ " + e.message); process.exit(1); }
  try { await heartbeat("check"); console.log("✓ Supabase answers"); } catch (e) { console.log("✗ Supabase: " + e.message); }
  console.log((await ollamaUp()) ? `✓ Ollama is running with ${MODEL}` : `✗ Ollama isn't running, or ${MODEL} is missing — open the Ollama app`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "check") check();
else if (cmd === "migrate") migrate(arg || path.join(__dirname, "..", "data")).catch(e => { console.error(e.message); process.exit(1); });
else loop().catch(e => { console.error(e.message); process.exit(1); });
