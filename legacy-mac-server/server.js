// MFP Vouchers — self-hosted on the Mac mini. No outside packages: Node 18+ only.
// Data stays in ./data. Photos are read by the local Ollama model; nothing is sent to Claude.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = __dirname;
const PUB = path.join(ROOT, "..", "docs"); // legacy: the old Mac-mini app, kept for reference
const DATA = process.env.MFP_DATA || path.join(ROOT, "data");
const FILES = path.join(DATA, "files");
fs.mkdirSync(FILES, { recursive: true });

// ---------- config (created on first start) ----------
const CFG_PATH = path.join(DATA, "config.json");
const pin = () => String(crypto.randomInt(100000, 1000000));
let cfg = fs.existsSync(CFG_PATH) ? JSON.parse(fs.readFileSync(CFG_PATH, "utf8")) : null;
if (!cfg) {
  cfg = {
    port: 8780,
    ollamaUrl: "http://127.0.0.1:11434",
    model: "mfp-gemma",
    appsScriptUrl: "",
    appsScriptSecret: crypto.randomBytes(18).toString("base64url"),
    users: [
      { id: "u_tommy", name: "Tommy", role: "accountant", pin: pin() },
      { id: "u_staff", name: "Staff (iPhone)", role: "staff", pin: pin() },
    ],
  };
  fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2));
}
const saveCfg = () => fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2));
const PORT = Number(process.env.PORT || cfg.port || 8780);

// ---------- data store: one JSON file, written atomically ----------
const DB_PATH = path.join(DATA, "db.json");
let db = fs.existsSync(DB_PATH) ? JSON.parse(fs.readFileSync(DB_PATH, "utf8")) : { rev: 0, docs: {} };
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_PATH + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_PATH);
  }, 150);
}
// a daily copy of the data, kept for 30 days
function backup() {
  try {
    const dir = path.join(DATA, "backups"); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `db-${new Date().toISOString().slice(0, 10)}.json`);
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(db));
    for (const old of fs.readdirSync(dir).sort().slice(0, -30)) fs.unlinkSync(path.join(dir, old));
  } catch (e) { console.error("backup failed", e.message); }
}
setInterval(backup, 6 * 3600e3); backup();

// ---------- sessions ----------
const SESS_PATH = path.join(DATA, "sessions.json");
let sessions = fs.existsSync(SESS_PATH) ? JSON.parse(fs.readFileSync(SESS_PATH, "utf8")) : {};
const saveSessions = () => fs.writeFileSync(SESS_PATH, JSON.stringify(sessions));
function currentUser(req) {
  const m = /(?:^|;\s*)mfp_s=([A-Za-z0-9_-]+)/.exec(req.headers.cookie || "");
  const uid = m && sessions[m[1]];
  return uid ? cfg.users.find(u => u.id === uid) || null : null;
}
const failed = new Map(); // ip -> {n, until}

// ---------- helpers ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css",
  ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8", ".wasm": "application/wasm", ".ico": "image/x-icon", ".gs": "text/plain; charset=utf-8" };
function send(res, code, body, type = "application/json", extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  res.writeHead(code, { "Content-Type": type, "Content-Length": buf.length, "Cache-Control": "no-store", ...extra });
  res.end(buf);
}
const fail = (res, code, errCode, message) => send(res, code, { code: errCode, message });
function readBody(req, limit = 30 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on("data", c => { n += c.length; if (n > limit) { reject(Object.assign(new Error("too large"), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
const json = async req => JSON.parse((await readBody(req)).toString("utf8") || "{}");
const DOC_PATH = /^[A-Za-z0-9_\-.~:@+]{1,200}(\/[A-Za-z0-9_\-.~:@+]{1,200})*$/;

// Access rules, as on claude.ai: staff create and edit vouchers; only the accountant approves, changes settings,
// and deletes approved vouchers.
function canWrite(user, p, op) {
  if (!user) return false;
  if (user.role === "accountant") return true;
  if (user.role !== "staff") return false;
  if (/^(approved|settings)(\/|$)/.test(p)) return false;
  if (op === "delete" && /^vouchers\/[^/]+$/.test(p) && db.docs["approved/" + p.split("/")[1]]) return false;
  return true;
}

// Staff can't number vouchers or choose the bank account of a payment/receipt: the accountant's values are kept.
function staffGuard(prev, data) {
  data.no = (prev && prev.no) || "";
  const type = data.type || (prev && prev.type);
  if ((type === "payment" || type === "receipt") && Array.isArray(data.lines)) {
    const side = type === "receipt" ? "Dr" : "Cr";
    const isBank = l => l && l.side === side && !l.deduct;
    const before = prev && Array.isArray(prev.lines) && prev.type === type ? prev.lines.find(isBank) : null;
    for (const l of data.lines) if (isBank(l)) { l.account = before ? before.account || "" : ""; l.category = before ? before.category || "" : ""; if (type === "payment") l.description = before ? before.description || "" : ""; }
  }
}

// ---------- local AI (Ollama) ----------
// Reading runs as a background job: the phone starts it, then checks every 2 seconds.
// No connection is held open for minutes, so phones and Tailscale don't cut it off.
let thinkOff = true; // ask the model to answer directly (no long "thinking"); turned off if the model refuses it
async function ollama(body, signal) {
  const r = await fetch(cfg.ollamaUrl.replace(/\/$/, "") + "/api/chat", {
    method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!r.ok) {
    const t = (await r.text()).slice(0, 300);
    if (thinkOff && /think/i.test(t)) { thinkOff = false; delete body.think; return ollama(body, signal); }
    throw Object.assign(new Error("Ollama answered " + r.status + ": " + t), { code: "upstream_error" });
  }
  return r.json();
}
async function askModel(prompt, images, signal) {
  const body = {
    model: cfg.model, stream: false, format: "json", keep_alive: cfg.keepAlive || "24h",
    options: { temperature: 0, num_ctx: cfg.numCtx || 8192 },
    messages: [{ role: "user", content: prompt, ...(images && images.length ? { images } : {}) }],
  };
  if (thinkOff) body.think = false;
  const out = await ollama(body, signal);
  const text = (out.message && out.message.content) || "";
  try { return JSON.parse(text); }
  catch (e) {
    const m = text.match(/[\[{][\s\S]*[\]}]/);
    if (m) { try { return JSON.parse(m[0]); } catch (_) {} }
    throw Object.assign(new Error("The model's answer was not JSON"), { code: "invalid_json", text });
  }
}
// load the model into memory ahead of time so the first photo isn't slow
let warming = null, lastWarm = 0;
function warmModel() {
  if (warming || Date.now() - lastWarm < 10 * 60e3) return;
  warming = fetch(cfg.ollamaUrl.replace(/\/$/, "") + "/api/generate", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: cfg.model, keep_alive: cfg.keepAlive || "24h" }),
  }).then(r => r.text()).then(() => { lastWarm = Date.now(); console.log("model loaded"); })
    .catch(e => console.log("couldn't load model:", e.message)).finally(() => { warming = null; });
}
const jobs = new Map(); // id -> {status, started, result?, error?, ac, by}
function startJob(user, prompt, images) {
  const id = crypto.randomBytes(9).toString("base64url");
  // one reading at a time per person: a new Read replaces the old one (the Mac mini runs one model at a time)
  for (const j of jobs.values()) if (j.by === user.id && j.status === "running") { j.cancelled = true; j.ac.abort(); }
  const ac = new AbortController();
  const job = { status: "running", started: Date.now(), ac, by: user.id };
  jobs.set(id, job);
  const timer = setTimeout(() => ac.abort(), (cfg.aiTimeoutSec || 300) * 1000);
  askModel(prompt, images, ac.signal)
    .then(r => { job.status = "done"; job.result = r; lastWarm = Date.now(); })
    .catch(e => {
      job.status = "failed";
      const down = /ECONNREFUSED|fetch failed/i.test(String((e.cause && e.cause.code) || e.cause || e.message));
      job.error = e.code === "invalid_json" ? { code: "invalid_json", message: e.message }
        : e.name === "AbortError" ? (job.cancelled ? { code: "cancelled", message: "Replaced by a newer reading." } : { code: "upstream_error", message: "The local AI took longer than " + (cfg.aiTimeoutSec || 300) + " seconds." })
        : { code: "upstream_error", message: down ? "The local AI (Ollama) isn't running on the Mac mini." : e.message };
      console.log("AI job failed:", job.error.message);
    })
    .finally(() => { clearTimeout(timer); job.ms = Date.now() - job.started; console.log(`AI job ${job.status} in ${(job.ms / 1000).toFixed(1)}s (${images.length} image(s))`); setTimeout(() => jobs.delete(id), 10 * 60e3); });
  return id;
}
setTimeout(warmModel, 2000);

// ---------- Google Sheet (through the sheet's own Apps Script) ----------
async function callSheet(tool, input) {
  if (!cfg.appsScriptUrl) throw Object.assign(new Error("The Google Sheet link is not set up yet."), { code: "server_not_connected" });
  const r = await fetch(cfg.appsScriptUrl, {
    method: "POST", redirect: "follow", headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ secret: cfg.appsScriptSecret, tool, input }),
  });
  const text = await r.text();
  let out; try { out = JSON.parse(text); } catch (e) { throw Object.assign(new Error("The Google Sheet script did not answer properly. Check it is deployed as a web app for Anyone."), { code: "upstream_error" }); }
  if (out.error) throw Object.assign(new Error(out.error), { code: "tool_error" });
  return out;
}
function appsScriptCode() {
  return fs.readFileSync(path.join(ROOT, "apps-script.gs"), "utf8").replace("PASTE_SECRET_HERE", cfg.appsScriptSecret);
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p.startsWith("/api/") || p.startsWith("/_blob/")) {
      if (p === "/api/login" && req.method === "POST") {
        const ip = req.socket.remoteAddress || "?"; const f = failed.get(ip);
        if (f && f.until > Date.now()) return fail(res, 429, "rate_limited", "Too many wrong PINs. Wait a minute.");
        const { pin: given } = await json(req);
        const u = cfg.users.find(x => x.pin && String(x.pin) === String(given || "").trim());
        if (!u) { const n = ((f && f.n) || 0) + 1; failed.set(ip, { n, until: n >= 5 ? Date.now() + 60e3 : 0 }); return fail(res, 401, "bad_pin", "That PIN isn't right."); }
        failed.delete(ip);
        const tok = crypto.randomBytes(24).toString("base64url"); sessions[tok] = u.id; saveSessions();
        return send(res, 200, { id: u.id, name: u.name, role: u.role }, "application/json",
          { "Set-Cookie": `mfp_s=${tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000` });
      }
      const user = currentUser(req);
      if (!user) return fail(res, 401, "signed_out", "Sign in with your PIN.");

      if (p === "/api/me") return send(res, 200, { id: user.id, name: user.name, role: user.role });
      if (p === "/api/logout" && req.method === "POST") {
        const m = /(?:^|;\s*)mfp_s=([A-Za-z0-9_-]+)/.exec(req.headers.cookie || ""); if (m) { delete sessions[m[1]]; saveSessions(); }
        return send(res, 200, { ok: true }, "application/json", { "Set-Cookie": "mfp_s=; Path=/; Max-Age=0" });
      }
      if (p === "/api/users") return send(res, 200, cfg.users.map(u => ({ id: u.id, name: u.name, role: u.role })));

      // data
      if (p === "/api/db" && req.method === "GET") {
        const since = Number(url.searchParams.get("since") || -1);
        return send(res, 200, since === db.rev ? { rev: db.rev } : { rev: db.rev, docs: db.docs });
      }
      if (p === "/api/db" && req.method === "POST") {
        const { op, path: dp, data } = await json(req);
        if (!DOC_PATH.test(dp || "") || dp.split("/").length % 2) return fail(res, 400, "invalid_argument", "Bad document path.");
        if (!canWrite(user, dp, op)) return fail(res, 403, "invalid_argument", "Your role can't change this.");
        if (user.role === "staff" && /^vouchers\/[^/]+$/.test(dp) && data && (op === "set" || op === "update")) staffGuard(db.docs[dp], data);
        if (op === "set") db.docs[dp] = data;
        else if (op === "update") { if (!db.docs[dp]) return fail(res, 404, "not_found", "No such document."); db.docs[dp] = { ...db.docs[dp], ...data }; }
        else if (op === "delete") delete db.docs[dp];
        else return fail(res, 400, "invalid_argument", "Unknown operation.");
        db.rev++; persist();
        return send(res, 200, { ok: true, rev: db.rev });
      }

      // files
      if (p === "/api/assets" && req.method === "POST") {
        const body = await readBody(req);
        const id = crypto.randomBytes(16).toString("hex");
        fs.writeFileSync(path.join(FILES, id), body);
        fs.writeFileSync(path.join(FILES, id + ".json"), JSON.stringify({ type: req.headers["content-type"] || "application/octet-stream", by: user.id, at: Date.now(), size: body.length }));
        return send(res, 200, { id, url: "/_blob/" + id, sizeBytes: body.length });
      }
      if (p.startsWith("/api/assets/") && req.method === "DELETE") {
        const id = p.split("/").pop().replace(/[^a-f0-9]/g, "");
        const metaPath = path.join(FILES, id + ".json");
        if (fs.existsSync(metaPath)) {
          const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
          if (user.role !== "accountant" && meta.by !== user.id) return fail(res, 403, "not_granted", "Only the accountant can delete this file.");
          fs.rmSync(path.join(FILES, id), { force: true }); fs.rmSync(metaPath, { force: true });
        }
        return send(res, 200, { ok: true });
      }
      if (p.startsWith("/_blob/")) {
        const id = p.slice(7).replace(/[^a-f0-9]/g, "");
        const f = path.join(FILES, id);
        if (!id || !fs.existsSync(f)) return fail(res, 404, "not_found", "No such file.");
        const meta = JSON.parse(fs.readFileSync(f + ".json", "utf8"));
        return send(res, 200, fs.readFileSync(f), meta.type, { "Cache-Control": "private, max-age=86400" });
      }

      // local AI
      if (p === "/api/ai/limits") return send(res, 200, { maxPromptBytes: 262144, model: cfg.model, images: { maxCount: 4, maxInputBytes: 20e6, mediaTypes: ["image/jpeg", "image/png", "image/webp"] } });
      if (p === "/api/ai/warm") { warmModel(); return send(res, 200, { ok: true }); }
      if (p === "/api/ai" && req.method === "POST") {
        const { prompt, images } = await json(req);
        return send(res, 200, { job: startJob(user, String(prompt || ""), Array.isArray(images) ? images.slice(0, 4) : []) });
      }
      if (p.startsWith("/api/ai/job/")) {
        const job = jobs.get(p.slice(12));
        if (!job) return fail(res, 404, "upstream_error", "The reading job was lost (the app restarted). Tap Read again.");
        if (req.method === "DELETE") { job.cancelled = true; job.ac.abort(); return send(res, 200, { ok: true }); }
        const secs = Math.round((Date.now() - job.started) / 1000);
        if (job.status === "running") return send(res, 200, { status: "running", seconds: secs, loading: !!warming });
        if (job.status === "done") return send(res, 200, { status: "done", json: job.result, seconds: secs });
        return send(res, 200, { status: "failed", ...job.error, seconds: secs });
      }

      // Google Sheet ledger (accountant only)
      if (p === "/api/sheets" && req.method === "POST") {
        const { tool, input } = await json(req);
        if (user.role !== "accountant" && !(tool === "get_values" && /^Settings!/.test((input && input.range) || ""))) return fail(res, 403, "not_in_manifest", "Only the accountant posts to the ledger.");
        if (!["get_values", "update_values", "batch_clear_values"].includes(tool)) return fail(res, 400, "bad_request", "Unknown sheet action.");
        try { return send(res, 200, { payload: await callSheet(tool, input) }); }
        catch (e) { return fail(res, e.code === "server_not_connected" ? 409 : 502, e.code || "upstream_error", e.message); }
      }

      // settings only the accountant sees
      if (p === "/api/config" && user.role === "accountant") {
        if (req.method === "POST") {
          const b = await json(req);
          if (typeof b.appsScriptUrl === "string") {
            const u = b.appsScriptUrl.trim();
            if (u && !/^https:\/\/script\.google(usercontent)?\.com\//.test(u)) return fail(res, 400, "invalid_argument", "That isn't an Apps Script web app link (it starts with https://script.google.com/).");
            cfg.appsScriptUrl = u; saveCfg();
          }
        }
        return send(res, 200, { appsScriptUrl: cfg.appsScriptUrl, model: cfg.model, appsScript: appsScriptCode() });
      }
      if (p === "/api/admin/reset" && req.method === "POST" && user.role === "accountant") {
        backup();
        const keep = {}; for (const [k, v] of Object.entries(db.docs)) if (k.startsWith("settings/")) keep[k] = v;
        db = { rev: db.rev + 1, docs: keep }; persist();
        for (const f of fs.readdirSync(FILES)) fs.rmSync(path.join(FILES, f), { force: true });
        return send(res, 200, { ok: true });
      }
      return fail(res, 404, "not_found", "Unknown request.");
    }

    if (p === "/apps-script") {
      const u = currentUser(req);
      if (!u || u.role !== "accountant") return send(res, 403, "Sign in to the app as the accountant first.", "text/plain; charset=utf-8");
      return send(res, 200, appsScriptCode(), "text/plain; charset=utf-8");
    }
    // static files
    let fp = path.normalize(path.join(PUB, p === "/" ? "index.html" : decodeURIComponent(p)));
    if (!fp.startsWith(PUB) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) fp = path.join(PUB, "index.html");
    const ext = path.extname(fp);
    return send(res, 200, fs.readFileSync(fp), MIME[ext] || "application/octet-stream",
      { "Cache-Control": /^\/(lib|ocr)\//.test(p) || ext === ".png" ? "public, max-age=86400" : "no-cache" });
  } catch (e) {
    console.error(e);
    return fail(res, e.status || 500, "server_error", e.message);
  }
});
server.listen(PORT, process.env.HOST || "127.0.0.1", () => {
  console.log(`MFP Vouchers running on http://localhost:${PORT}  (model: ${cfg.model})`);
});
