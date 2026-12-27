// A made-up Supabase, photo-reading AI and Google Sheet, served from this computer with the real app in docs/.
// Nothing here talks to the internet, and all names and amounts are invented.
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

// MFP_DOCS lets a deliberately broken copy of the app be tested, to prove the tests notice.
const DOCS = process.env.MFP_DOCS || path.join(__dirname, "..", "..", "docs");
const PASSWORD = "stand-in-only";
const PEOPLE = { accountant:{ id:"u-acc", name:"Test Accountant", role:"accountant" }, staff:{ id:"u-staff", name:"Test Staff", role:"staff" } };
const TYPES = { ".js":"text/javascript", ".mjs":"text/javascript", ".html":"text/html; charset=utf-8", ".json":"application/json", ".png":"image/png" };

async function start(){
  const state = { docs:new Map(), rev:0, files:new Map(), jobs:[], sheet:{ journal:[], status:"", calls:[] }, aiAnswer:{}, release:null };
  const put = (p, data, deleted = false) => { const row = { path:p, data: deleted ? null : data, deleted, rev:++state.rev }; state.docs.set(p, row); return row; };

  function sheet({ secret, tool, input }){
    const s = state.sheet;
    if(secret !== "stand-in-secret") return { error:"wrong secret" };
    s.calls.push(tool);
    const range = input.range || "";
    if(tool === "get_values" && range.startsWith("Settings!A12")) return { payload:{ values: state.sheetRates || [["USD", 7.84], ["RMB", 1.08]] } };
    if(tool === "get_values" && range === "Journal!B:B") return { payload:{ values:[["Voucher"], ...s.journal.map(r => [r[1]])] } };
    if(tool === "update_values" && range.startsWith("Journal!A2")){ input.values.forEach((r, i) => s.journal[i] = r); return { payload:{} }; }
    if(tool === "update_values" && range === "Settings!B8"){ s.status = input.values[0][0]; return { payload:{} }; }
    if(tool === "batch_clear_values"){ s.journal.length = +/A(\d+):/.exec(input.ranges[0])[1] - 2; return { payload:{} }; }
    return { error:"unexpected request " + tool + " " + range };
  }

  function database(q, origin){
    if(q.op === "login"){
      const p = PEOPLE[q.email.split("@")[0]];
      return p && q.password === PASSWORD ? { data:{ user:{ id:p.id } } } : { error:{ message:"Invalid login credentials" } };
    }
    if(q.op === "upload"){ state.files.set(q.id, { type:q.type, b64:q.b64 }); return { data:{} }; }
    if(q.op === "download") return state.files.has(q.id) ? { data:state.files.get(q.id) } : { error:{ message:"not found" } };
    if(q.op === "remove"){ q.ids.forEach(i => state.files.delete(i)); return { data:{} }; }
    const want = col => (q.filters.find(f => f[1] === col) || [])[2];
    const answer = rows => ({ data: q.one ? rows[0] || null : rows });
    if(q.table === "profiles") return answer(Object.values(PEOPLE).filter(p => !want("id") || p.id === want("id")));
    if(q.table === "reader_status") return answer([{ seen_at:new Date().toISOString(), model_loaded:true }]);
    if(q.table === "app_config") return answer([{ apps_script_url: origin + "/fake-sheet", apps_script_secret:"stand-in-secret" }]);
    if(q.table === "docs"){
      if(q.op === "upsert") return answer([put(q.values.path, q.values.data, q.values.deleted)]);
      return answer([...state.docs.values()].filter(r => r.rev > (want("rev") || 0)).sort((a, b) => a.rev - b.rev));
    }
    if(q.table === "ai_jobs"){
      if(q.op === "insert"){
        const job = { id:"job" + (state.jobs.length + 1), prompt:q.values.prompt, images:q.values.images.length, status:"done", result:state.aiAnswer };
        // the photo test plugs in the real local model here
        if(state.ai){
          Object.assign(job, { status:"pending", result:null });
          Promise.resolve().then(() => state.ai(q.values.prompt, q.values.images)).then(
            result => Object.assign(job, { status:"done", result }),
            e => Object.assign(job, { status:"failed", error_code:e.code || "upstream_error", error:e.message }));
        }
        state.jobs.push(job); return answer([{ id:job.id }]);
      }
      if(q.op === "update") return answer([]);
      return answer(state.jobs.filter(j => j.id === want("id")));
    }
    return { error:{ message:"the stand-in has no table " + q.table } };
  }

  const server = http.createServer((req, res) => {
    let body = ""; req.on("data", d => body += d);
    req.on("end", () => {
      const origin = "http://" + req.headers.host;
      const send = (content, type = "application/json", code = 200) => { res.writeHead(code, { "Content-Type":type, "Cache-Control":"no-store" }); res.end(content); };
      let p = decodeURIComponent(new URL(req.url, origin).pathname);
      if(p === "/standin") return send(JSON.stringify(database(JSON.parse(body), origin)));
      if(p === "/fake-sheet") return send(JSON.stringify(sheet(JSON.parse(body))));
      if(p === "/") p = "/index.html";
      if(p === "/config.js") return send('window.MFP_CONFIG={supabaseUrl:"stand-in",supabaseKey:"stand-in"};', TYPES[".js"]);
      if(p === "/lib/supabase.js") return send(fs.readFileSync(path.join(__dirname, "fake-supabase.js")), TYPES[".js"]);
      if(p === "/version.json" && state.release) return send(JSON.stringify({ version:state.release }));
      const file = path.join(DOCS, p);
      if(!file.startsWith(DOCS) || !fs.existsSync(file)) return send("not found", "text/plain", 404);
      let content = fs.readFileSync(file);
      if(p === "/index.html" && state.release) content = content.toString().replace(/window\.MFP_VERSION="[^"]*"/, `window.MFP_VERSION="${state.release}"`);
      send(content, TYPES[path.extname(p)] || "application/octet-stream");
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));

  return {
    state, PASSWORD,
    url: `http://127.0.0.1:${server.address().port}/`,
    seed: put,
    get: p => state.docs.get(p)?.data ?? null,
    list: collection => [...state.docs.values()].filter(r => !r.deleted && r.path.startsWith(collection + "/")).map(r => ({ id:r.path.split("/")[1], ...r.data })),
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
module.exports = { start };
