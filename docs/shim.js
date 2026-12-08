// Connects the voucher page to Supabase (database, logins, files) and to the Mac mini reader (photo reading).
// It provides the same window.claude.use(...) calls the page was written for, so the page itself barely changes:
//   db        the shared voucher book          → Supabase table "docs" (checked every few seconds)
//   assets    photos and PDFs                  → Supabase Storage bucket "files"
//   sample    reading a photo                  → a job in table "ai_jobs", answered by reader.js on the Mac mini
//   user      who is signed in                 → Supabase login + table "profiles"
//   downloads saving a file                    → the browser / iPhone share sheet
//   mcp       the Google Sheet ledger          → the ledger sheet's Apps Script, called from the accountant's browser
(function(){
  "use strict";
  const CFG = window.MFP_CONFIG || {};
  const err = (code, message) => Object.assign(new Error(message || code), { code });
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "mfp-vouchers-auth" },
  });
  const emailOf = u => { u = String(u || "").trim().toLowerCase(); return u.includes("@") ? u : u + "@" + (CFG.loginDomain || "mfp-vouchers.app"); };
  function fail(e, fallback){
    if(e && e.code && typeof e.code === "string" && !/^\d|^PGRST|^4\d\d|^P0/.test(e.code)) return e;
    const msg = (e && (e.message || e.error_description)) || fallback || "Something went wrong";
    if(/Failed to fetch|NetworkError|Load failed|network/i.test(msg)) return err("offline", "Can't reach the voucher server. Check your internet connection.");
    if(/JWT|session|refresh token/i.test(msg)) { showLogin(); return err("session_expired", "Signed out"); }
    if(/row-level security|permission denied|Only the accountant/i.test(msg)) return err("permission_denied", /Only the accountant/.test(msg) ? msg : "Your role can't change this.");
    return err("error", msg);
  }

  // ---------- sign-in ----------
  let me = null, resolveReady;
  const ready = new Promise(r => resolveReady = r);
  const css = `.mfp-login{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:var(--bg,#F3F5F3);padding:16px}
  .mfp-login form{width:100%;max-width:340px;background:var(--card,#fff);border:1px solid var(--line,#D3DBD7);border-radius:10px;padding:22px;display:grid;gap:12px;font-family:var(--f-body,system-ui)}
  .mfp-login h1{margin:0;font:600 22px var(--f-display,system-ui);color:var(--ink,#18211D)} .mfp-login p{margin:0;color:var(--muted,#5B6A63);font-size:14px}
  .mfp-login label{font-size:13px;color:var(--muted,#5B6A63);display:grid;gap:4px}
  .mfp-login input{font:500 18px var(--f-body,system-ui);padding:10px;border:1px solid var(--line,#D3DBD7);border-radius:6px;background:var(--card,#fff);color:var(--ink,#18211D)}
  .mfp-login button{font:600 16px var(--f-body,system-ui);padding:12px;border:0;border-radius:6px;background:var(--accent,#1E6650);color:var(--accent-ink,#fff);cursor:pointer}
  .mfp-login button.ghost{background:none;color:var(--muted,#5B6A63);text-decoration:underline;padding:4px}
  .mfp-login .e{color:var(--bad,#B3261E);font-size:14px;min-height:1em}
  .mfp-signout{margin-left:6px;font:inherit;font-size:12px;background:none;border:0;color:var(--muted,#5B6A63);text-decoration:underline;cursor:pointer;padding:0}`;
  let styled = false;
  const style = () => { if(styled) return; styled = true; const st = document.createElement("style"); st.textContent = css; document.head.append(st); };
  const onBody = () => document.body ? Promise.resolve() : new Promise(r => addEventListener("DOMContentLoaded", r));

  async function loadMe(){
    const { data: { session } } = await sb.auth.getSession();
    if(!session) return null;
    const { data, error } = await sb.from("profiles").select("id,name,role").eq("id", session.user.id).maybeSingle();
    if(error) throw fail(error);
    if(!data || data.role === "worker"){ await sb.auth.signOut(); return null; }
    return data;
  }
  function showLogin(){
    if(document.querySelector(".mfp-login")) return;
    style();
    const box = document.createElement("div"); box.className = "mfp-login";
    box.innerHTML = `<form><h1>MFP Vouchers</h1><p>Ming Fong Paper Ltd · 憑單簿</p>
      <label>Name<input name="u" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required placeholder="e.g. staff"></label>
      <label>Password<input name="p" type="password" autocomplete="current-password" required></label>
      <div class="e" role="alert"></div><button type="submit">Sign in</button></form>`;
    const f = box.querySelector("form"), e = box.querySelector(".e");
    f.onsubmit = async ev => {
      ev.preventDefault(); e.textContent = ""; f.querySelector("button").disabled = true;
      try{
        const wasSignedIn = !!me;
        const { error } = await sb.auth.signInWithPassword({ email: emailOf(f.u.value), password: f.p.value });
        if(error) throw err("bad_login", /invalid/i.test(error.message) ? "That name or password isn't right." : error.message);
        me = await loadMe();
        if(!me) throw err("bad_login", "This login can't use the voucher app.");
        box.remove(); markUser();
        if(wasSignedIn) location.reload(); else resolveReady();
      }catch(x){ e.textContent = x.message; f.p.select(); }
      finally{ f.querySelector("button").disabled = false; }
    };
    onBody().then(()=>{ document.body.append(box); f.u.focus(); });
  }
  function showChangePassword(){
    style();
    const box = document.createElement("div"); box.className = "mfp-login";
    box.innerHTML = `<form><h1>Change password</h1><p>For ${me.name}. At least 8 characters.</p>
      <label>New password<input name="a" type="password" autocomplete="new-password" minlength="8" required></label>
      <label>New password again<input name="b" type="password" autocomplete="new-password" minlength="8" required></label>
      <div class="e" role="alert"></div><button type="submit">Save new password</button><button type="button" class="ghost">Cancel</button></form>`;
    const f = box.querySelector("form"), e = box.querySelector(".e");
    box.querySelector(".ghost").onclick = () => box.remove();
    f.onsubmit = async ev => {
      ev.preventDefault(); e.textContent = "";
      if(f.a.value !== f.b.value){ e.textContent = "The two passwords are different."; return; }
      const { error } = await sb.auth.updateUser({ password: f.a.value });
      if(error){ e.textContent = error.message; return; }
      box.querySelector("p").textContent = "Saved. Use the new password next time you sign in.";
      setTimeout(() => box.remove(), 1500);
    };
    document.body.append(box); f.a.focus();
  }
  function markUser(){
    const chip = document.getElementById("role-chip"); if(!chip || !me) return;
    if(document.querySelector(".mfp-signout")) return;
    const out = document.createElement("button"); out.className = "mfp-signout"; out.type = "button";
    out.textContent = "Sign out " + me.name;
    out.onclick = async () => { await sb.auth.signOut().catch(()=>{}); location.reload(); };
    const pw = document.createElement("button"); pw.className = "mfp-signout"; pw.type = "button";
    pw.textContent = "Change password"; pw.onclick = showChangePassword;
    const up = document.createElement("button"); up.className = "mfp-signout"; up.type = "button";
    up.textContent = "Check for updates"; up.title = "Version " + (window.MFP_VERSION || "?");
    up.onclick = () => window.mfpCheckUpdate && window.mfpCheckUpdate(true);
    chip.after(out, pw, up);
  }
  loadMe().then(u => { if(u){ me = u; resolveReady(); onBody().then(() => setTimeout(markUser, 0)); } else showLogin(); })
          .catch(() => showLogin());

  // ---------- db: the shared voucher book ----------
  let docs = {}, rev = 0, loaded = false, listeners = new Set(), pollT = null, fetching = null;
  const newId = () => { const a = "abcdefghijklmnopqrstuvwxyz0123456789"; let s = ""; for(const x of crypto.getRandomValues(new Uint8Array(20))) s += a[x % 36]; return s; };
  const clone = v => v === undefined || v === null ? v : JSON.parse(JSON.stringify(v));
  function notify(){ for(const l of listeners) try{ l(); }catch(e){ console.error(e); } }
  function take(rows){
    for(const r of rows){ if(r.deleted || r.data === null) delete docs[r.path]; else docs[r.path] = r.data; if(r.rev > rev) rev = r.rev; }
  }
  async function refresh(){
    if(fetching) return fetching;
    fetching = (async () => {
      try{
        let changed = false;
        for(;;){ // 1000 rows at a time
          const { data, error } = await sb.from("docs").select("path,data,deleted,rev").gt("rev", rev).order("rev").limit(1000);
          if(error) throw fail(error);
          if(data.length){ take(data); changed = true; }
          if(data.length < 1000) break;
        }
        if(changed || !loaded){ loaded = true; notify(); }
      }catch(e){ for(const l of listeners) l.onError && l.onError(e); }
      finally{ fetching = null; }
    })();
    return fetching;
  }
  function startPolling(){
    if(pollT) return;
    const tick = async () => { if(document.visibilityState !== "hidden") await refresh(); pollT = setTimeout(tick, 3000); };
    tick();
    document.addEventListener("visibilitychange", () => { if(document.visibilityState === "visible") refresh(); });
  }
  async function write(op, path, data){
    let row;
    if(op === "set") row = { path, data: clone(data), deleted: false };
    else if(op === "update"){ if(!(path in docs)) await refresh(); if(!(path in docs)) throw err("not_found", "No such document."); row = { path, data: { ...docs[path], ...clone(data) }, deleted: false }; }
    else row = { path, data: null, deleted: true };
    const { data: out, error } = await sb.from("docs").upsert(row, { onConflict: "path" }).select("path,data,deleted,rev");
    if(error) throw fail(error);
    take(out || []); notify(); refresh();
  }
  const snapDoc = path => ({ id: path.split("/").pop(), exists: path in docs, data: () => clone(docs[path]) });
  function docRef(path){
    return {
      id: path.split("/").pop(), path,
      get: async () => { await refresh(); return snapDoc(path); },
      set: d => write("set", path, d),
      update: d => write("update", path, d),
      delete: () => write("delete", path),
      onSnapshot(cb, onErr){
        let last;
        const l = () => { const s = JSON.stringify(docs[path] ?? null); if(s !== last){ last = s; cb(snapDoc(path)); } };
        l.onError = onErr; listeners.add(l); startPolling(); if(loaded) l();
        return () => listeners.delete(l);
      },
      collection: name => collRef(path + "/" + name)
    };
  }
  function collRef(path){
    const depth = path.split("/").length + 1;
    const list = () => Object.keys(docs).filter(k => k.startsWith(path + "/") && k.split("/").length === depth).sort()
      .map(k => ({ id: k.split("/").pop(), exists: true, data: () => clone(docs[k]), ref: docRef(k) }));
    return {
      path,
      doc: id => docRef(path + "/" + (id || newId())),
      add: async d => { const r = docRef(path + "/" + newId()); await r.set(d); return r; },
      get: async () => { await refresh(); const d = list(); return { docs: d, size: d.length, empty: !d.length }; },
      onSnapshot(cb, onErr){
        let last;
        const l = () => { const d = list(); const s = JSON.stringify(d.map(x => [x.id, docs[path + "/" + x.id]])); if(s !== last){ last = s; cb({ docs: d, size: d.length, empty: !d.length }); } };
        l.onError = onErr; listeners.add(l); startPolling(); if(loaded) l();
        return () => listeners.delete(l);
      }
    };
  }
  const db = { doc: docRef, collection: collRef };

  // ---------- assets: photos and PDFs in Supabase Storage ----------
  const blobCache = new Map();
  const hexId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("");
  const assets = {
    async upload(blob, opts){
      const id = hexId();
      const { error } = await sb.storage.from("files").upload(id, blob, { contentType: (opts && opts.type) || blob.type || "application/octet-stream", upsert: false });
      if(error) throw fail(error, "The document couldn't be saved.");
      blobCache.set(id, blob);
      return { id, url: "", sizeBytes: blob.size };
    },
    async delete(id){ const { error } = await sb.storage.from("files").remove([id]); if(error) throw fail(error); },
  };
  // The page asks for a saved document by its id.
  window.mfpBlob = async id => {
    if(blobCache.has(id)) return blobCache.get(id);
    const { data, error } = await sb.storage.from("files").download(id);
    if(error) throw fail(error, "Couldn't open the document.");
    blobCache.set(id, data); return data;
  };

  // ---------- sample: photo reading, done by the Mac mini reader ----------
  const toB64 = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(b); });
  // Phone photos are 12 MP; the model reads a 1600 px copy just as well and much faster.
  async function small(b, max = 1600){
    try{
      const bmp = await createImageBitmap(b);
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      if(k === 1 && b.size < 1.5e6) return b;
      const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return await new Promise((res, rej) => c.toBlob(x => x ? res(x) : rej(), "image/jpeg", 0.85));
    }catch(e){ return b; }
  }
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const say = msg => { try{ if(typeof window.setStatus === "function") window.setStatus("busy", msg); }catch(e){} };
  async function readerAlive(){
    const { data } = await sb.from("reader_status").select("seen_at,model_loaded").eq("id", "mac-mini").maybeSingle();
    if(!data) return { alive: false };
    return { alive: Date.now() - new Date(data.seen_at).getTime() < 120e3, loaded: data.model_loaded };
  }
  const sample = {
    limits: async () => ({ maxPromptBytes: 262144, images: { maxCount: 4, maxInputBytes: 20e6, mediaTypes: ["image/jpeg", "image/png", "image/webp"] } }),
    async json(prompt, opts = {}){
      const signal = opts.signal;
      const st = await readerAlive();
      if(!st.alive) throw err("upstream_error", "The photo reader on the Mac mini is offline (Mac mini off, asleep or not connected).");
      const images = await Promise.all((opts.images || []).map(async b => b instanceof Blob ? toB64(await small(b)) : String(b).replace(/^data:[^,]*,/, "")));
      if(signal && signal.aborted) throw err("cancelled");
      // one reading at a time per person: an older one still waiting is dropped
      await sb.from("ai_jobs").update({ status: "cancelled", images: null }).eq("created_by", me.id).eq("status", "pending");
      const { data: job, error } = await sb.from("ai_jobs").insert({ prompt, images }).select("id").single();
      if(error) throw fail(error);
      const cancel = () => sb.from("ai_jobs").update({ status: "cancelled", images: null }).eq("id", job.id).eq("status", "pending").then(()=>{}, ()=>{});
      if(signal) signal.addEventListener("abort", cancel, { once: true });
      const t0 = Date.now(); let misses = 0;
      for(;;){
        await wait(2000);
        if(signal && signal.aborted) throw err("cancelled");
        const secs = Math.round((Date.now() - t0) / 1000);
        if(secs > 300){ cancel(); throw err("upstream_error", "The Mac mini reader took longer than 5 minutes."); }
        const { data: r, error: e2 } = await sb.from("ai_jobs").select("status,result,error_code,error").eq("id", job.id).single();
        if(e2){ if(++misses > 15) throw fail(e2); say("Connection dropped for a moment, still waiting for the Mac mini…"); continue; }
        misses = 0;
        if(r.status === "done") return r.result;
        if(r.status === "failed") throw err(r.error_code || "upstream_error", r.error || "The Mac mini reader couldn't read it.");
        if(r.status === "cancelled") throw err("cancelled");
        say((r.status === "pending" ? "Waiting for the Mac mini to start reading… " : "The local AI on the Mac mini is reading the documents… ") + secs + "s");
      }
    },
  };

  // ---------- user ----------
  let usersCache = null;
  const user = {
    id: async () => me.id,
    canEdit: async () => me.role === "accountant",
    can: async () => true,
    async profiles(ids){
      if(!usersCache){ const { data } = await sb.from("profiles").select("id,name"); usersCache = data || []; }
      const out = {}; for(const id of ids){ const u = usersCache.find(x => x.id === id); if(u) out[id] = { name: u.name }; }
      return out;
    },
  };

  // ---------- downloads ----------
  const downloads = {
    async save({ filename, data, type }){
      const blob = data instanceof Blob ? data : new Blob([data], { type: type || (/\.csv$/i.test(filename) ? "text/csv;charset=utf-8" : "application/octet-stream") });
      const file = new File([blob], filename, { type: blob.type });
      // iPhone: the share sheet saves to Files / sends by WhatsApp or mail
      if(navigator.canShare && navigator.canShare({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)){
        try{ await navigator.share({ files: [file] }); return; }catch(e){ if(e.name === "AbortError") throw err("cancelled"); }
      }
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename;
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    },
  };

  // ---------- the Google Sheet ledger (accountant only), through the sheet's own Apps Script ----------
  let cfgCache = null, cfgAt = 0;
  async function appConfig(force){
    if(!force && cfgCache && Date.now() - cfgAt < 60e3) return cfgCache;
    const { data, error } = await sb.from("app_config").select("apps_script_url,apps_script_secret").eq("id", 1).maybeSingle();
    if(error) throw fail(error);
    if(!data) throw err("not_in_manifest", "Only the accountant can use the ledger.");
    cfgCache = data; cfgAt = Date.now(); return data;
  }
  async function callSheet(tool, input){
    const c = await appConfig();
    if(!c.apps_script_url) throw err("server_not_connected", "The Google Sheet link is not set up yet.");
    let r;
    try{ r = await fetch(c.apps_script_url, { method: "POST", body: JSON.stringify({ secret: c.apps_script_secret, tool, input }) }); }
    catch(e){ throw err("upstream_error", "Couldn't reach the ledger sheet's Apps Script. Check it is deployed as a Web app for Anyone."); }
    let out; try{ out = JSON.parse(await r.text()); }
    catch(e){ throw err("upstream_error", "The ledger sheet's Apps Script didn't answer properly. Check it is deployed as a Web app for Anyone."); }
    if(out.error) throw err("tool_error", out.error);
    return out;
  }
  const mcp = { async callTool(server, tool, input){ return { payload: await callSheet(tool, input) }; } };

  // ---------- the few server requests the page makes directly ----------
  async function serverApi(path, opts = {}){
    const method = (opts.method || "GET").toUpperCase();
    const body = opts.body ? JSON.parse(opts.body) : {};
    if(path === "/api/config"){
      if(method === "POST" && typeof body.appsScriptUrl === "string"){
        const u = body.appsScriptUrl.trim();
        if(u && !/^https:\/\/script\.google(usercontent)?\.com\//.test(u)) throw err("invalid_argument", "That isn't an Apps Script web app link (it starts with https://script.google.com/).");
        const { error } = await sb.from("app_config").update({ apps_script_url: u, updated_at: new Date().toISOString() }).eq("id", 1);
        if(error) throw fail(error);
        cfgCache = null;
      }
      const c = await appConfig(true);
      const code = await (await fetch("apps-script.gs", { cache: "no-store" })).text();
      return { appsScriptUrl: c.apps_script_url, model: "mfp-gemma", appsScript: code.replace("PASTE_SECRET_HERE", c.apps_script_secret) };
    }
    if(path === "/api/sheets") return { payload: await callSheet(body.tool, body.input) };
    if(path === "/api/admin/reset"){
      const { error } = await sb.rpc("reset_vouchers");
      if(error) throw fail(error);
      for(;;){ // remove the stored photos and PDFs too
        const { data: files, error: e2 } = await sb.storage.from("files").list("", { limit: 1000 });
        if(e2 || !files || !files.length) break;
        const { error: e3 } = await sb.storage.from("files").remove(files.map(f => f.name));
        if(e3 || files.length < 1000) break;
      }
      return { ok: true };
    }
    if(path === "/api/ai/warm" || path === "/api/logout") return { ok: true };
    throw err("not_found", "Unknown request " + path);
  }
  const postJSON = (path, data) => serverApi(path, { method: "POST", body: JSON.stringify(data) });

  const impl = { db, assets, sample, user, downloads, mcp };
  window.claude = { use: name => ready.then(() => { if(!impl[name]) throw err("not_declared"); return impl[name]; }) };
  window.mfpServer = { api: serverApi, postJSON, me: () => me, supabase: sb };
})();
