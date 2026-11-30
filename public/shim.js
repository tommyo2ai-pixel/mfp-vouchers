// Connects the voucher page to the MFP server on the Mac mini.
// It provides the same window.claude.use(...) calls the page was written for, so the page works unchanged:
// db (shared voucher book), assets (photos/PDFs), sample (local AI), user (who is signed in),
// downloads (save files) and mcp (Google Sheet ledger).
(function(){
  "use strict";
  const err = (code, message) => Object.assign(new Error(message || code), { code });
  async function api(path, opts = {}){
    let r;
    try{ r = await fetch(path, { credentials: "same-origin", ...opts }); }
    catch(e){ throw err("offline", "Can't reach the MFP server. Check Wi-Fi / Tailscale."); }
    const ct = r.headers.get("content-type") || "";
    const body = ct.includes("json") ? await r.json().catch(()=>({})) : await r.text();
    if(r.status === 401 && path !== "/api/login"){ showLogin(); throw err("session_expired", "Signed out"); }
    if(!r.ok){
      const code = r.status === 403 ? (body.code === "not_in_manifest" ? "not_in_manifest" : "permission_denied") : (body.code || "error");
      throw err(code, body.message || ("HTTP " + r.status));
    }
    return body;
  }
  const postJSON = (path, data, extra) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), ...extra });

  // ---------- sign-in ----------
  let me = null, resolveReady;
  const ready = new Promise(r => resolveReady = r);
  const css = `.mfp-login{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:var(--bg,#F3F5F3);padding:16px}
  .mfp-login form{width:100%;max-width:340px;background:var(--card,#fff);border:1px solid var(--line,#D3DBD7);border-radius:10px;padding:22px;display:grid;gap:12px;font-family:var(--f-body,system-ui)}
  .mfp-login h1{margin:0;font:600 22px var(--f-display,system-ui);color:var(--ink,#18211D)} .mfp-login p{margin:0;color:var(--muted,#5B6A63);font-size:14px}
  .mfp-login input{font:500 28px var(--f-mono,monospace);letter-spacing:.3em;text-align:center;padding:10px;border:1px solid var(--line,#D3DBD7);border-radius:6px;background:var(--card,#fff);color:var(--ink,#18211D)}
  .mfp-login button{font:600 16px var(--f-body,system-ui);padding:12px;border:0;border-radius:6px;background:var(--accent,#1E6650);color:var(--accent-ink,#fff)}
  .mfp-login .e{color:var(--bad,#B3261E);font-size:14px;min-height:1em}
  .mfp-signout{margin-left:6px;font:inherit;font-size:12px;background:none;border:0;color:var(--muted,#5B6A63);text-decoration:underline;cursor:pointer;padding:0}`;
  function showLogin(){
    if(document.querySelector(".mfp-login")) return;
    const st = document.createElement("style"); st.textContent = css; document.head.append(st);
    const box = document.createElement("div"); box.className = "mfp-login";
    box.innerHTML = `<form><h1>MFP Vouchers</h1><p>Ming Fong Paper Ltd · 憑單簿<br>Enter your PIN to sign in.</p>
      <input type="password" inputmode="numeric" autocomplete="current-password" maxlength="12" aria-label="PIN" required>
      <div class="e" role="alert"></div><button type="submit">Sign in</button></form>`;
    const f = box.querySelector("form"), inp = box.querySelector("input"), e = box.querySelector(".e");
    f.onsubmit = async ev => {
      ev.preventDefault(); e.textContent = "";
      try{
        const wasSignedIn = !!me;
        me = await postJSON("/api/login", { pin: inp.value });
        box.remove(); markUser();
        if(wasSignedIn) location.reload(); else resolveReady();
      }catch(x){ e.textContent = x.message; inp.select(); }
    };
    (document.body ? Promise.resolve() : new Promise(r => addEventListener("DOMContentLoaded", r))).then(()=>{ document.body.append(box); inp.focus(); });
  }
  function markUser(){
    const chip = document.getElementById("role-chip"); if(!chip || !me) return;
    if(!document.querySelector(".mfp-signout")){
      const b = document.createElement("button"); b.className = "mfp-signout"; b.type = "button";
      b.textContent = "Sign out " + me.name;
      b.onclick = async () => { await api("/api/logout", { method: "POST" }).catch(()=>{}); location.reload(); };
      chip.after(b);
    }
  }
  fetch("/api/me", { credentials: "same-origin" }).then(async r => {
    if(r.ok){ me = await r.json(); resolveReady(); setTimeout(markUser, 0); } else showLogin();
  }).catch(() => showLogin());

  // ---------- db: the shared voucher book (polls the server for changes) ----------
  let docs = {}, rev = -1, listeners = new Set(), pollT = null, fetching = null;
  const newId = () => { const a = "abcdefghijklmnopqrstuvwxyz0123456789"; let s = ""; const r = crypto.getRandomValues(new Uint8Array(20)); for(const x of r) s += a[x % 36]; return s; };
  const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  function notify(){ for(const l of listeners) try{ l(); }catch(e){ console.error(e); } }
  async function refresh(){
    if(fetching) return fetching;
    fetching = (async () => {
      try{
        const r = await api("/api/db?since=" + rev);
        if(r.docs){ docs = r.docs; rev = r.rev; notify(); }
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
    await postJSON("/api/db", { op, path, data: clone(data) });
    // show the change at once, then confirm from the server
    if(op === "set") docs[path] = clone(data);
    else if(op === "update") docs[path] = { ...(docs[path] || {}), ...clone(data) };
    else delete docs[path];
    notify(); refresh();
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
        l.onError = onErr; listeners.add(l); startPolling(); if(rev >= 0) l();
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
        l.onError = onErr; listeners.add(l); startPolling(); if(rev >= 0) l();
        return () => listeners.delete(l);
      }
    };
  }
  const db = { doc: docRef, collection: collRef };

  // ---------- assets: photos and PDFs saved on the Mac mini ----------
  const assets = {
    async upload(blob, opts){
      const r = await api("/api/assets", { method: "POST", headers: { "Content-Type": (opts && opts.type) || blob.type || "application/octet-stream" }, body: blob });
      return { id: r.id, url: r.url, sizeBytes: r.sizeBytes };
    },
    delete: id => api("/api/assets/" + encodeURIComponent(id), { method: "DELETE" }),
  };

  // ---------- sample: the local AI model (Ollama on the Mac mini) ----------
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
  const sample = {
    limits: () => api("/api/ai/limits"),
    async json(prompt, opts = {}){
      const signal = opts.signal;
      const images = await Promise.all((opts.images || []).map(async b => b instanceof Blob ? toB64(await small(b)) : String(b).replace(/^data:[^,]*,/, "")));
      if(signal && signal.aborted) throw err("cancelled");
      const { job } = await postJSON("/api/ai", { prompt, images });
      const cancel = () => api("/api/ai/job/" + job, { method: "DELETE" }).catch(()=>{});
      if(signal) signal.addEventListener("abort", cancel, { once: true });
      let misses = 0;
      for(;;){
        await wait(2000);
        if(signal && signal.aborted) throw err("cancelled");
        let r;
        try{ r = await api("/api/ai/job/" + job); misses = 0; }
        catch(e){
          if(e.code !== "offline" || ++misses > 15) throw e; // phone lost the connection for a moment: keep trying ~30 s
          say("Connection dropped for a moment, still waiting for the local AI…"); continue;
        }
        if(r.status === "done") return r.json;
        if(r.status === "failed") throw err(r.code || "upstream_error", r.message);
        say((r.loading ? "The local AI is starting up on the Mac mini (first read takes longer)… " : "The local AI on the Mac mini is reading the documents… ") + r.seconds + "s");
      }
    },
  };
  ready.then(() => fetch("/api/ai/warm", { credentials: "same-origin" }).catch(()=>{}));
  document.addEventListener("visibilitychange", () => { if(document.visibilityState === "visible" && me) fetch("/api/ai/warm", { credentials: "same-origin" }).catch(()=>{}); });

  // ---------- user ----------
  let usersCache = null;
  const user = {
    id: async () => me.id,
    canEdit: async () => me.role === "accountant",
    can: async () => true,
    async profiles(ids){
      usersCache = usersCache || await api("/api/users").catch(() => []);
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

  // ---------- mcp: the Google Sheet ledger, through the server ----------
  const mcp = {
    async callTool(server, tool, input){
      return await postJSON("/api/sheets", { tool, input });
    },
  };

  const impl = { db, assets, sample, user, downloads, mcp };
  window.claude = { use: name => ready.then(() => { if(!impl[name]) throw err("not_declared"); return impl[name]; }) };
  window.mfpServer = { api, postJSON, me: () => me };
})();
