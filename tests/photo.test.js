// Checks the photo-test tools themselves with made-up data and a pretend model. No real receipts, no real model.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { execFileSync } = require("node:child_process");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mfp-photo-test-"));
process.env.MFP_PRIVATE = dir;
test.after(() => fs.rmSync(dir, { recursive:true, force:true }));

const listen = handler => new Promise(r => { const s = http.createServer(handler); s.listen(0, "127.0.0.1", () => r({ url:`http://127.0.0.1:${s.address().port}`, close:() => { s.closeAllConnections(); s.close(); } })); });
const voucher = (id, o = {}) => ({ id, no:"PV2612" + id.padStart(3, "0"), type:"payment", date:"2026-12-05", payTo:"Sample Stationery", currency:"HKD", docs:[{ id:"f" + id, kind:"image" }],
  lines:[{ side:"Dr", account:"Office Expenses", amount:120, description:"paper" }, { side:"Cr", account:"SCB C/A", amount:120, description:"" }], ...o });

test("export reads only, and saves no password or token", async () => {
  const seen = [];
  const server = await listen((req, res) => {
    seen.push(req.method + " " + req.url.split("?")[0]);
    const send = x => { res.writeHead(200); res.end(JSON.stringify(x)); };
    if(req.url.startsWith("/auth/v1/token")) return send({ access_token:"secret-token", user:{ id:"u" } });
    if(req.url.startsWith("/rest/v1/profiles")) return send([{ role:"accountant" }]);
    if(req.url.startsWith("/rest/v1/docs")) return send([{ path:"approved/1", data:voucher("1") }, { path:"vouchers/2", data:voucher("2") }]);
    if(req.url.startsWith("/storage/")) { res.writeHead(200); return res.end("made-up picture"); }
    send({});
  });
  const { exportData } = require("./photo/export.js");
  const out = path.join(dir, "export");
  const r = await exportData({ url:server.url, key:"k", email:"a@example.invalid", password:"hunter2-made-up", out, log:() => {} });
  server.close();
  assert.deepEqual(r, { vouchers:1, files:1, missing:0 });
  assert.deepEqual(seen.filter(s => !s.startsWith("GET")), ["POST /auth/v1/token", "POST /auth/v1/logout"]);
  for(const f of ["vouchers.json", "settings.json"]) assert.doesNotMatch(fs.readFileSync(path.join(out, f), "utf8"), /hunter2|secret-token/);
});

// Runs the two questions in a simulated Terminal (Python can make one), with a made-up password.
test("in Terminal, both questions stay visible and the password does not", () => {
  const script = `
import os, pty, select, sys, time
def read(fd):
    out, end = b"", time.time() + 1.5
    while time.time() < end:
        if select.select([fd], [], [], 0.1)[0]:
            try: out += os.read(fd, 1000)
            except OSError: break
    return out
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], [sys.argv[1], "-e", sys.argv[2]])
for typed in (b"", b"somebody\\r", b"MADEUPPASS\\r"):
    os.write(fd, typed); sys.stdout.buffer.write(read(fd))
`;
  const child = `const { ask } = require(${JSON.stringify(path.join(__dirname, "photo", "export.js"))});
    (async () => { await ask("Name? "); await ask("Password? ", true); console.log("done"); })();`;
  const screen = execFileSync("python3", ["-c", script, process.execPath, child], { encoding:"utf8" });
  // what is still on screen: text after the last "erase" code on each line must include the question
  const erase = /\x1b\[0J/;
  for(const q of ["Name? ", "Password? "]) assert.ok(screen.split("\n").some(l => l.split(erase).at(-1).includes(q) || l.lastIndexOf(q) > l.search(erase)), q + " was wiped off the screen");
  assert.match(screen, /done/);
  assert.doesNotMatch(screen, /MADEUPPASS/);
});

test("picking takes every payment and every currency, then spreads the rest", () => {
  const { pick } = require("./photo/pick.js");
  const journals = Array.from({ length:60 }, (_, i) => voucher("j" + i, { type:"journal", payTo:"x 代付", currency:i === 7 ? "USD" : "HKD",
    lines:[{ side:"Dr", account:"Travelling", amount:1, description:"x代付 shop " + "abcdefghij"[i % 10] }] }));
  const all = [...journals, voucher("p1"), voucher("p2"), voucher("nophoto", { docs:[] })];
  const ids = pick(all);
  assert.equal(ids.length, 30);
  for(const id of ["p1", "p2", "j7"]) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes("nophoto"));
  assert.equal(new Set(ids.map(id => all.find(v => v.id === id).lines[0].description)).size, 11);
  assert.deepEqual(pick(all), ids, "the same choice every time");
});

test("scoring: payee spelling may differ slightly, amounts may not", () => {
  const { right, samePayee } = require("./photo/score.js");
  assert.ok(samePayee("Sample Stationery", "SAMPLE STATIONARY Ltd."));
  assert.ok(!samePayee("Sample Stationery", "Demo Courier"));
  assert.ok(!samePayee("Sample Stationery", ""));
  assert.equal(right("total", { total:120 }, { total:120.01 }), false);
  assert.equal(right("account", { account:"" }, { account:"x" }), null);
  assert.equal(right("account", { account:"A + B" }, { account:"b + a" }), true);
});

test("the review page saves only what you confirm", async () => {
  const { writeJSON, readJSON, file } = require("./photo/common.js");
  writeJSON(file("export", "vouchers.json"), [voucher("1"), voucher("2")]);
  const review = await require("./photo/review.js").start();
  assert.deepEqual(readJSON(file("answers.json"), {}), {});
  assert.match(await (await fetch(review.url)).text(), /Sample Stationery/);
  await fetch(review.url + "save?i=0", { method:"POST", redirect:"manual", body:new URLSearchParams({ do:"confirm", date:"2026-12-05", currency:"hkd", total:"120", payee:"Fixed Name", type:"payment", account:"Office Expenses" }) });
  assert.doesNotMatch(await (await fetch(review.url)).text(), /All done/);
  await fetch(review.url + "save?i=1", { method:"POST", redirect:"manual", body:new URLSearchParams({ do:"confirm", date:"2026-12-05", currency:"HKD", total:"120", payee:"x", type:"payment", account:"Office Expenses" }) });
  assert.match(await (await fetch(review.url + "?i=1")).text(), /All done: all 2 are confirmed/);
  assert.equal((await fetch(new URL("/wrong/", review.url))).status, 403);
  review.close();
  const saved = readJSON(file("answers.json"));
  assert.equal(Object.keys(saved).length, 2);
  assert.equal(Object.values(saved)[0].payee, "Fixed Name");
});

test("the photo test sends the app's own prompt and settings to the model, and scores the answer", { timeout:90000 }, async () => {
  const { writeJSON, file } = require("./photo/common.js");
  const { launch } = require("./app/browser.js");
  const b = await launch(), p = await b.newPage("desktop");
  const jpeg = Buffer.from(await p.picture("#cccccc"), "base64");
  await b.close();
  fs.mkdirSync(file("export", "files"), { recursive:true });
  fs.writeFileSync(file("export", "files", "f1"), jpeg);
  writeJSON(file("export", "vouchers.json"), [voucher("1")]);
  writeJSON(file("export", "settings.json"), {});
  writeJSON(file("picked.json"), ["1"]);
  writeJSON(file("answers.json"), { "1":{ date:"2026-12-05", currency:"HKD", total:120, payee:"Sample Stationery", type:"payment", account:"Office Expenses" } });
  const asked = [];
  const ollama = await listen((req, res) => {
    let body = ""; req.on("data", d => body += d);
    req.on("end", () => {
      if(req.url === "/api/chat") asked.push(JSON.parse(body));
      res.end(JSON.stringify({ message:{ content:JSON.stringify({ type:"payment", date:"2026-12-05", payTo:"Sample Stationary", currency:"HKD",
        lines:[{ side:"Dr", account:"Travelling", amount:120 }, { side:"Cr", account:"SCB C/A", amount:120 }] }) } }));
    });
  });
  process.env.MFP_OLLAMA = ollama.url;
  const { text } = await require("./photo/score.js").run("pretend-model", () => {});
  delete process.env.MFP_OLLAMA; ollama.close();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].model, "pretend-model");
  assert.deepEqual(asked[0].options, { temperature:0, num_ctx:8192 });
  assert.match(asked[0].messages[0].content, /You prepare accounting vouchers/);
  assert.equal(asked[0].messages[0].images.length, 1);
  assert.match(text, /Total amount +1 of 1/);
  assert.match(text, /Payee +1 of 1/);
  assert.match(text, /Expense account +0 of 1/);
  assert.match(text, /expected "Office Expenses", read "Travelling"/);
});
