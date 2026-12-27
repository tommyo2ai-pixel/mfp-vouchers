// Saves your APPROVED vouchers and their receipts to tests/private/export/, for the photo test.
// Run it yourself in Terminal:   node tests/photo/export.js
// It only reads. Your password is typed hidden and is never saved.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { Writable } = require("node:stream");
const { file, writeJSON } = require("./common.js");

async function exportData({ url, key, email, password, out, log = console.log }){
  const login = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method:"POST", headers:{ apikey:key, "Content-Type":"application/json" }, body:JSON.stringify({ email, password }) });
  const who = await login.json().catch(() => ({}));
  if(!login.ok) throw new Error("Sign-in failed: " + (who.error_description || who.msg || login.status));
  const headers = { apikey:key, Authorization:"Bearer " + who.access_token };
  // after signing in, this function is the only way it talks to Supabase, and it can only read
  const get = async p => { const r = await fetch(url + p, { method:"GET", headers }); if(!r.ok) throw new Error(`Reading ${p.split("?")[0]} failed (${r.status})`); return r; };
  try{
    const me = await (await get(`/rest/v1/profiles?select=role&id=eq.${who.user.id}`)).json();
    if(!me[0] || me[0].role !== "accountant") throw new Error("Please sign in with the accountant login.");
    const rows = [];
    for(let from = 0; ; from += 1000){
      const page = await (await get(`/rest/v1/docs?select=path,data&deleted=eq.false&order=path&limit=1000&offset=${from}`)).json();
      rows.push(...page);
      if(page.length < 1000) break;
    }
    const docs = Object.fromEntries(rows.map(r => [r.path, r.data]));
    const vouchers = rows.filter(r => /^approved\/[^/]+$/.test(r.path)).map(r => ({ ...r.data, id:r.path.split("/")[1] }));
    fs.mkdirSync(path.join(out, "files"), { recursive:true, mode:0o700 });
    let missing = 0, saved = 0;
    for(const v of vouchers){
      v.docs = (v.docs || []).map(d => typeof d === "string" ? { id:d, kind:"image" } : d);
      for(const d of v.docs){
        if(!/^[A-Za-z0-9_-]+$/.test(d.id)){ missing++; continue; }
        const target = path.join(out, "files", d.id);
        try{
          if(!fs.existsSync(target)){
            let bytes;
            if(d.store === "db"){ // very old receipts kept in pieces inside the database
              const meta = docs["files/" + d.id]; let b64 = "";
              for(let i = 0; i < meta.chunks; i++) b64 += docs[`files/${d.id}/chunks/${i}`].b64;
              bytes = Buffer.from(b64, "base64");
            } else bytes = Buffer.from(await (await get(`/storage/v1/object/files/${d.id}`)).arrayBuffer());
            fs.writeFileSync(target, bytes, { mode:0o600 });
          }
          saved++;
        }catch(e){ missing++; }
      }
    }
    writeJSON(path.join(out, "vouchers.json"), vouchers);
    writeJSON(path.join(out, "settings.json"), { config:docs["settings/config"] || null, accounts:docs["settings/accounts"] || null, ledger:docs["settings/ledger"] || null });
    log(`Saved ${vouchers.length} approved vouchers and ${saved} receipt files${missing ? `; ${missing} receipt(s) could not be read` : ""}.`);
    return { vouchers:vouchers.length, files:saved, missing };
  }finally{
    await fetch(`${url}/auth/v1/logout?scope=local`, { method:"POST", headers }).catch(() => {});
  }
}

// What you type goes through "screen", which stays silent for a password.
function ask(question, hidden){
  return new Promise(resolve => {
    let silent = false;
    const screen = new Writable({ write(chunk, _, done){ if(!silent) process.stdout.write(chunk); done(); } });
    const rl = readline.createInterface({ input:process.stdin, output:screen, terminal:true });
    rl.question(question, answer => { rl.close(); if(hidden) process.stdout.write("\n"); resolve(answer); });
    silent = !!hidden; // after the question itself has been shown
  });
}

async function main(){
  if(!process.stdin.isTTY) throw new Error("Run this yourself in the Terminal app.");
  const config = fs.readFileSync(path.join(__dirname, "..", "..", "docs", "config.js"), "utf8");
  const setting = name => new RegExp(name + ':\\s*"([^"]+)"').exec(config)[1];
  const name = (process.argv[2] || await ask("Accountant login name: ")).trim().toLowerCase(); // the name may follow the command
  const password = await ask("Password (nothing will show as you type): ", true);
  await exportData({ url:setting("supabaseUrl"), key:setting("supabaseKey"), password,
    email: name.includes("@") ? name : name + "@" + setting("loginDomain"), out:file("export") });
  console.log("Next: node tests/photo/review.js");
}
if(require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { exportData, ask };
