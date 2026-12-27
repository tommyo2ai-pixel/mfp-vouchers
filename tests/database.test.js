// Tests the real rules in supabase/schema.sql on a throwaway database in Docker: made-up people and vouchers,
// no network, deleted afterwards. It never connects to the live Supabase project.
// Run: node --test tests/database.test.js   (Docker must be open)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const IMAGE = process.env.MFP_DB_IMAGE || "public.ecr.aws/supabase/postgres:17.11.0.006";
const NAME = "mfp-test-db-" + process.pid;
const ID = { accountant:"00000000-0000-0000-0000-00000000000a", staff:"00000000-0000-0000-0000-00000000000b",
  reader:"00000000-0000-0000-0000-00000000000c", stranger:"00000000-0000-0000-0000-00000000000d" };
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

function psql(sql, user = "supabase_admin"){
  return spawnSync("docker", ["exec", "-i", "-e", "PGPASSWORD=throwaway", NAME, "psql", "-h", "127.0.0.1", "-U", user, "-d", "postgres", "-qAt", "-v", "ON_ERROR_STOP=1"],
    { input:sql, encoding:"utf8" });
}
function must(sql, user){ const r = psql(sql, user); if(r.status) throw new Error(r.stderr); return r.stdout.trim(); }

test.before(async () => {
  // --pull never: use only what is already on this Mac. --network none: nothing can get in or out.
  execFileSync("docker", ["run", "-d", "--rm", "--pull", "never", "--network", "none", "--name", NAME, "-e", "POSTGRES_PASSWORD=throwaway", IMAGE], { stdio:"pipe" });
  for(let i = 0; psql("select 1").status; i++){
    if(i > 90) throw new Error("The test database didn't start.");
    await new Promise(r => setTimeout(r, 1000));
  }
  must(read("tests/database-stubs.sql"));
  must("set role postgres;\n" + read("supabase/schema.sql"));
  must(Object.entries(ID).map(([who, id]) => `insert into auth.users (id, email) values ('${id}', '${who}@example.invalid');`).join("") +
    `insert into public.profiles (id, username, name, role) values
      ('${ID.accountant}','a','Test Accountant','accountant'), ('${ID.staff}','s','Test Staff','staff'), ('${ID.reader}','r','Test Reader','worker');`);
}, { timeout:180000 });
test.after(() => { spawnSync("docker", ["stop", NAME]); });

// Runs the statements as one signed-in person, then throws everything away.
// "setup" runs first as the database owner.
function as(who, sql, setup = ""){
  const r = psql(`begin; ${setup};
    set local role ${who === "anon" ? "anon" : "authenticated"};
    select set_config('request.jwt.claim.sub', '${ID[who] || ""}', true) \\g /dev/null
    ${sql}; rollback;`);
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr };
}
const allowed = r => { assert.ok(r.ok, r.err); return r.out; };
const refused = (r, why = /row-level security|permission denied|Only the/) => { assert.equal(r.ok, false, "should have been refused, got: " + r.out); assert.match(r.err, why); };

const j = o => "'" + JSON.stringify(o).replace(/'/g, "''") + "'::jsonb";
// the app saves with an "upsert", so the tests do too
const save = (p, data, deleted = false) => `insert into public.docs (path, data, deleted) values ('${p}', ${data === null ? "null" : j(data)}, ${deleted})
  on conflict (path) do update set data = excluded.data, deleted = excluded.deleted returning coalesce(data::text, 'deleted')`;
const saved = r => JSON.parse(allowed(r));
const seed = (p, data) => `insert into public.docs (path, data) values ('${p}', ${j(data)})`;
const line = (side, account, o = {}) => ({ side, account, category:"", description:"", amount:100, hkd:100, ...o });
const voucher = (type, lines, o = {}) => ({ type, no:"", date:"2026-12-05", lines, ...o });

test("staff can send a voucher, but its number and Paid from stay empty", () => {
  const v = saved(as("staff", save("vouchers/v1", voucher("payment",
    [line("Dr","Office Expenses"), line("Cr","SCB C/A", { category:"x", description:"mine" })], { no:"PV2612009" }))));
  assert.equal(v.no, "");
  assert.deepEqual([v.lines[1].account, v.lines[1].category, v.lines[1].description], ["", "", ""]);
  assert.equal(v.lines[0].account, "Office Expenses");
});

test("staff editing cannot change the accountant's number, bank account or bank-line text", () => {
  const before = seed("vouchers/v1", voucher("payment", [line("Dr","Office Expenses"), line("Cr","SCB C/A", { description:"SCB#107373" })], { no:"PV2612001" }));
  const v = saved(as("staff", save("vouchers/v1", voucher("payment",
    [line("Dr","Travelling"), line("Cr","Petty Cash", { description:"changed" })], { no:"PV2612999" })), before));
  assert.equal(v.no, "PV2612001");
  assert.deepEqual([v.lines[1].account, v.lines[1].description], ["SCB C/A", "SCB#107373"]);
});

test("staff cannot set where a receipt was received into", () => {
  const v = saved(as("staff", save("vouchers/v1", voucher("receipt", [line("Dr","SCB C/A"), line("Cr","Sale")]))));
  assert.equal(v.lines[0].account, "");
});

test("the accountant can set the number and Paid from", () => {
  const v = saved(as("accountant", save("vouchers/v1", voucher("payment", [line("Dr","Office Expenses"), line("Cr","SCB C/A")], { no:"PV2612001" }))));
  assert.deepEqual([v.no, v.lines[1].account], ["PV2612001", "SCB C/A"]);
});

test("staff cannot approve, undo an approval, or change settings", () => {
  refused(as("staff", save("approved/v1", {})));
  refused(as("staff", save("settings/config", {})));
  for(const p of ["approved/v1", "settings/config"]){
    refused(as("staff", save(p, null, true), seed(p, { a:1 })));
    // a plain update silently changes nothing
    assert.equal(allowed(as("staff", `update public.docs set data = '{}' where path = '${p}' returning 1`, seed(p, { a:1 }))), "");
  }
  allowed(as("accountant", save("approved/v1", {})));
  allowed(as("accountant", save("settings/config", {})));
});

test("staff cannot delete an approved voucher, but can delete their draft", () => {
  const v = voucher("payment", []);
  refused(as("staff", save("vouchers/v1", null, true), seed("vouchers/v1", v) + ";" + seed("approved/v1", v)));
  assert.equal(allowed(as("staff", save("vouchers/v1", null, true), seed("vouchers/v1", v))), "deleted");
});

test("nobody can erase rows outright", () => {
  for(const who of ["staff", "accountant"])
    assert.equal(allowed(as(who, "delete from public.docs returning 1", seed("vouchers/v1", {}))), "");
});

test("only the accountant can start over, and settings survive it", () => {
  const data = seed("vouchers/v1", {}) + ";" + seed("settings/config", {});
  refused(as("staff", "select public.reset_vouchers()", data));
  assert.equal(allowed(as("accountant", "select public.reset_vouchers()", data)), "1");
});

test("only the accountant sees or changes the Google Sheet link and secret", () => {
  assert.equal(allowed(as("staff", "select * from public.app_config")), "");
  assert.equal(allowed(as("staff", "update public.app_config set apps_script_url = 'x' returning 1")), "");
  assert.notEqual(allowed(as("accountant", "select apps_script_secret from public.app_config")), "");
});

test("staff cannot make themselves accountant or add people", () => {
  assert.equal(allowed(as("staff", "update public.profiles set role = 'accountant' returning 1")), "");
  refused(as("staff", "select public.admin_create_user('x','password123','X','accountant')"));
});

test("someone not signed in, or signed in without a role, sees no books", () => {
  const data = seed("vouchers/v1", {});
  for(const who of ["anon", "stranger"]){
    const r = as(who, "select * from public.docs", data);
    assert.equal(r.out, "");
    refused(as(who, save("vouchers/v2", {})));
  }
  refused(as("stranger", "select public.reset_vouchers()", data));
  refused(as("anon", "select public.reset_vouchers()", data));
});

test("the photo reader can take jobs but cannot see the books", () => {
  const job = `insert into public.ai_jobs (created_by, prompt) values ('${ID.staff}', 'made up')`;
  assert.equal(allowed(as("reader", "select status from public.claim_ai_job()", job)), "running");
  refused(as("staff", "select * from public.claim_ai_job()", job));
  assert.equal(allowed(as("reader", "select * from public.docs", seed("vouchers/v1", {}))), "");
  assert.equal(allowed(as("accountant", "select * from public.ai_jobs", job)), "", "other people's photos stay private");
});

test("staff cannot delete someone else's receipt", () => {
  const file = `insert into storage.objects (bucket_id, name, owner_id) values ('files', 'f1', '${ID.accountant}')`;
  assert.equal(allowed(as("staff", "delete from storage.objects returning 1", file)), "");
  assert.equal(allowed(as("accountant", "delete from storage.objects returning 1", file)), "1");
});

// The app never sends this, but someone who knows how could send it straight to the database with a staff login.
test("staff cannot set Paid from by marking the bank line as a bank charge", { todo:"KNOWN GAP in supabase/schema.sql, not fixed yet" }, () => {
  const v = saved(as("staff", save("vouchers/v1", voucher("payment", [line("Dr","Office Expenses"), line("Cr","SCB C/A", { deduct:true })]))));
  assert.equal(v.lines[1].account, "", "staff's Paid from was accepted");
});
