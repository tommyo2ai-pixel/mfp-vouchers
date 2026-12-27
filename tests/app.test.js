// App tests at phone and desktop size, with a made-up Supabase, AI and Google Sheet (tests/app/).
// Run: node --test tests/app.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { launch, SIZES } = require("./app/browser.js");
const { start } = require("./app/standin.js");

let browser;
test.before(async () => { browser = await launch(); });
test.after(async () => { await browser.close(); });

const MONTH = "2026-12";
const LEDGER = { sheetId:"made-up-sheet-id-000000000000", rates:{ USD:7.84 }, currencies:["USD"] };
const L = (side, account, amount, hkd = amount, description = "") => ({ side, account, description, amount, hkd });
const hidden = async (page, ...ids) => { for(const id of ids) assert.equal(await page.visible("#" + id), false, `${id} should be hidden`); };

// Each scenario gets a new made-up server; every page it opens must finish without script errors
// and without scrolling sideways.
function scenario(name, run){
  for(const size of Object.keys(SIZES)) test(`${size}: ${name}`, { timeout:90000 }, async () => {
    const site = await start(), pages = [];
    site.seed("settings/ledger", LEDGER);
    try{
      await run(site, async who => { const p = await browser.newPage(size); pages.push(p); await p.signIn(site, who); await p.fill("#f-month", MONTH); return p; });
      for(const p of pages){
        assert.deepEqual(p.errors, [], "script errors on the page");
        assert.ok(await p.eval(`document.documentElement.scrollWidth <= window.innerWidth`), "the page scrolls sideways");
      }
    }finally{ for(const p of pages) await p.close(); site.close(); }
  });
}

const PAYMENT = { type:"payment", date:"2026-12-05", payTo:"Sample Stationery", currency:"HKD", chequeNo:"",
  lines:[L("Dr","Office Expenses",120,120,"Sample Stationery paper"), L("Cr","SCB C/A",120,120,"Bank transfer to Sample Stationery")] };

async function readPhoto(page, site, answer){
  site.state.aiAnswer = answer;
  await page.click("#tab-new");
  await page.addPhoto();
  await page.waitFor(`document.getElementById("ai-status").textContent.startsWith("Read by the local AI")`, "the photo to be read");
}
const onFrontPage = page => page.waitFor(`!document.getElementById("view-list").hidden && document.querySelectorAll("#list .row").length>0`, "the front page");

scenario("staff cannot approve, open Settings, or set the voucher number or Paid from", async (site, open) => {
  site.seed("vouchers/v1", { ...PAYMENT, no:"", docs:[], updatedAt:1 });
  const page = await open("staff");
  await hidden(page, "tab-settings", "btn-post", "btn-export", "btn-month", "btn-check");
  await page.click("#tab-new");
  for(const type of ["payment", "receipt"]){
    await page.click(`#typepick [data-type=${type}]`);
    assert.equal(await page.eval(`document.getElementById("v-no").readOnly`), true, "voucher number must be read only");
    assert.equal(await page.value("#v-no"), "");
    assert.equal(await page.eval(`document.getElementById("v-bank").disabled`), true, "Paid from / received into must be locked");
    await hidden(page, "toggle-adv", "bkdesc-wrap");
  }
  await page.click("#tab-list");
  await onFrontPage(page);
  await page.click("#list .row");
  await hidden(page, "view-settings");
  assert.equal(await page.visible("#detail [data-a=approve]"), false, "staff must not see Approve");
});

scenario("staff preview, send and return to the front page; no PDF until approved", async (site, open) => {
  const page = await open("staff");
  await readPhoto(page, site, PAYMENT);
  assert.equal(site.state.jobs.length, 1);
  assert.equal(await page.text("#btn-save"), "Preview & send");
  await page.click("#btn-save");
  await page.waitFor(`!document.getElementById("preview").hidden && !!document.querySelector("#pv-body img")`, "the preview");
  assert.equal(site.list("vouchers").length, 0, "previewing must not send anything");
  await page.click("#pv-back");
  assert.equal(site.list("vouchers").length, 0);
  await page.click("#btn-save");
  await page.click("#pv-send");
  await onFrontPage(page);
  const [v] = site.list("vouchers");
  assert.equal(v.no, "");
  assert.equal(v.lines.find(l => l.side === "Cr").account, "", "staff must not set Paid from");
  assert.match(await page.text("#list .row"), /awaiting approval/i);
  await page.click("#list .row");
  assert.equal(await page.visible("#detail [data-a=pdf]"), false, "no PDF before approval");

  site.seed("approved/" + v.id, { ...v, voucherId:v.id, voucherUpdatedAt:v.updatedAt, approvedAt:Date.now() });
  await page.waitFor(`document.querySelector("#detail [data-a=pdf]")?.hidden===false`, "the PDF button after approval");
  await page.click("#detail [data-a=pdf]");
  await page.waitFor(`window.__downloads.length===1`, "the PDF");
});

scenario("the accountant numbers, chooses the bank, approves and posts; the right rows reach the ledger", async (site, open) => {
  // as staff would have sent it: no number, no bank account
  site.seed("vouchers/v1", { ...PAYMENT, no:"", total:120, rate:1, docs:[], department:"Sales", updatedAt:1,
    lines:[PAYMENT.lines[0], L("Cr","",120)] });
  const page = await open("accountant");
  await onFrontPage(page);
  await page.click("#list .row");
  await page.click("#detail [data-a=approve]");
  await page.waitFor(`/voucher number.*Paid from/.test(document.getElementById("d-err").textContent)`, "approval to be refused");
  assert.equal(site.list("approved").length, 0);

  await page.click("#detail [data-a=edit]");
  assert.equal(await page.value("#v-no"), "PV2612001", "the next number is filled in");
  await page.fill("#v-bank", "Company cheque / transfer (HKD)");
  await page.fill("#v-cheque", "107373");
  assert.equal(await page.value("#v-bkdesc"), "SCB#107373");
  await page.click("#btn-save");
  await page.waitFor(`!document.getElementById("view-detail").hidden && document.querySelector("#detail .no")?.textContent==="PV2612001"`, "the saved voucher");
  await page.click("#detail [data-a=approve]");
  await page.waitFor(`document.querySelector("#detail .pill")?.textContent==="Approved"`, "approval");
  assert.equal(site.state.sheet.journal.length, 0, "approving alone writes nothing to the sheet");

  await page.click("#btn-back");
  await page.click("#btn-post");
  assert.match(await page.text("#ledger-confirm-text"), /Post 1 approved voucher \(2 lines\)/);
  await page.click("#btn-post-go");
  await page.waitFor(`document.getElementById("ledger-confirm").hidden`, "posting");
  // date, number, type, payee, account, description, debit, credit, currency, foreign, rate, cheque, department, status, line, id
  assert.deepEqual(site.state.sheet.journal.map(r => r.slice(0, 16)), [
    ["2026-12-05","PV2612001","PV","Sample Stationery","Office Expenses","Sample Stationery paper",120,"","HKD","","","'107373","Sales","Approved",1,"v1"],
    ["2026-12-05","PV2612001","PV","Sample Stationery","SCB C/A","SCB#107373","",120,"HKD","","","'107373","Sales","Approved",2,"v1"],
  ]);
  assert.match(site.state.sheet.status, /1 vouchers, 2 lines/);
});

const withBankLine = (chequeNo, description) => ({ ...PAYMENT, chequeNo, lines:[PAYMENT.lines[0], L("Cr","SCB C/A",120,120,description)] });
for(const [label, chequeNo, fromAI, expected] of [
  ["no cheque: anything the AI wrote is removed", "", "Bank transfer to Sample Stationery", ""],
  ["cheque and AI text: only SCB# and the number", "107373", "Cheque to Sample Stationery", "SCB#107373"],
  ["cheque and no AI text", "107374", "", "SCB#107374"],
]) scenario(`bank-line description after a photo is read, ${label}`, async (site, open) => {
  const page = await open("accountant");
  await readPhoto(page, site, withBankLine(chequeNo, fromAI));
  assert.equal(await page.value("#v-bkdesc"), expected);
});

scenario("an odd date needs a second tap to save and to approve", async (site, open) => {
  site.seed("vouchers/v1", { ...PAYMENT, no:"PV1812001", date:"2018-12-26", total:120, rate:1, docs:[], updatedAt:1 });
  const page = await open("accountant");
  await page.fill("#f-month", "2018-12");
  await onFrontPage(page);
  await page.click("#list .row");
  await page.click("#detail [data-a=approve]");
  await page.waitFor(`/Check the date: 26 December 2018/.test(document.getElementById("d-err").textContent)`, "the date warning");
  assert.equal(site.list("approved").length, 0);
  await page.click("#detail [data-a=edit]");
  await page.click("#btn-save");
  await page.waitFor(`/Check the date/.test(document.getElementById("form-err").textContent)`, "the date warning on saving");
  assert.equal(await page.visible("#view-detail"), false, "not saved yet");
  await page.click("#btn-save");
  await page.waitFor(`!document.getElementById("view-detail").hidden`, "saved on the second tap");
});

scenario("a journal gets its paid-by credit when the AI leaves it out", async (site, open) => {
  site.seed("vouchers/old", { type:"journal", no:"JV2611001", date:"2026-11-02", payTo:"Ferda 代付", currency:"HKD", rate:1, docs:[], createdAt:5, updatedAt:5,
    lines:[L("Dr","Travelling",10), L("Cr","Ferda A/C",10)] });
  const page = await open("accountant");
  await page.waitFor(`document.getElementById("s-count").textContent==="0"`);
  await readPhoto(page, site, { type:"journal", date:"2026-12-07", payTo:"", currency:"HKD", lines:[L("Dr","Travelling",88,88,"taxi")] });
  assert.equal(await page.value("#v-bank"), "Ferda Marketing Ltd", "the payer of the latest journal");
  await page.click("#btn-save");
  await page.waitFor(`!document.getElementById("view-detail").hidden`, "the saved journal");
  const v = site.list("vouchers").find(x => x.no === "JV2612001");
  assert.deepEqual(v.lines.map(l => [l.side, l.account, l.hkd, l.description]),
    [["Dr","Travelling",88,"Ferda代付 taxi"], ["Cr","Ferda A/C",88,""]]);
});

scenario("the monthly summary balances, shows each currency and has every receipt in order", async (site, open) => {
  const page = await open("accountant");
  const receipts = [ // saved out of date order on purpose; colours tell the receipts apart
    ["c", "JV2612003", "2026-12-20", "HKD", 1, 30, ["#0000ff"]],
    ["a", "JV2612001", "2026-12-02", "HKD", 1, 100, ["#ff0000", "#ffff00"]],
    ["b", "JV2612002", "2026-12-11", "USD", 7.84, 10, ["#00ff00"]],
  ];
  for(const [id, no, date, currency, rate, amount, colours] of receipts){
    const docs = [];
    for(const [i, colour] of colours.entries()){ site.state.files.set(id + i, { type:"image/jpeg", b64: await page.picture(colour) }); docs.push({ id:id + i, kind:"image" }); }
    const hkd = Math.round(amount * rate * 100) / 100;
    const v = { type:"journal", no, date, payTo:"Tommy 代付", currency, rate, docs, total:hkd, updatedAt:1,
      lines:[L("Dr","Travelling",amount,hkd), L("Cr","Tommy A/C",amount,hkd)] };
    site.seed("vouchers/" + id, v);
    site.seed("approved/" + id, { ...v, voucherId:id, voucherUpdatedAt:1, approvedAt:1 });
  }
  await page.waitFor(`document.getElementById("s-count").textContent==="3" && document.getElementById("s-draft").textContent==="0"`);
  await page.click("#btn-month");
  const sv = await page.eval(`summaryVoucher(monthChosen())`);
  const total = side => Math.round(sv.lines.filter(l => l.side === side).reduce((s, l) => s + l.hkd, 0) * 100) / 100;
  assert.equal(total("Dr"), 208.4);
  assert.equal(total("Cr"), 208.4);
  const [dr, cr] = ["Dr", "Cr"].map(s => sv.lines.find(l => l.side === s).description);
  assert.match(dr, /\(1\) HKD 100\.00\s+\(2\) USD 10\.00\s+\(3\) HKD 30\.00|\(1\) HKD 100\.00\n\(2\) USD 10\.00\n\(3\) HKD 30\.00/);
  assert.match(cr, /HKD 130\.00/);
  assert.match(cr, /USD 10\.00 @7\.84 = HKD 78\.40/);

  await page.click("#btn-month-pdf");
  await page.waitFor(`window.__downloads.length===1`, "the summary PDF", 30000);
  // open the finished PDF and look at each page: its label and the colour of the receipt on it
  const pdf = await page.eval(`(async()=>{
    const lib=await pdfjs(), data=new Uint8Array(await (await fetch(window.__downloads[0].href)).arrayBuffer());
    const doc=await lib.getDocument({data}).promise, out=[];
    for(let n=1;n<=doc.numPages;n++){
      const p=await doc.getPage(n), vp=p.getViewport({scale:0.5}), c=document.createElement("canvas"); c.width=vp.width; c.height=vp.height;
      const x=c.getContext("2d"); await p.render({canvasContext:x,viewport:vp}).promise;
      const [r,g,b]=x.getImageData(c.width>>1,c.height>>1,1,1).data;
      out.push({ text:(await p.getTextContent()).items.map(i=>i.str).join(" ").replace(/\\s+/g," "), colour:"#"+[r,g,b].map(v=>v>127?"ff":"00").join("") });
    }
    return out; })()`);
  assert.equal(pdf.length, 5, "one voucher page and four receipt pages");
  assert.deepEqual(pdf.slice(1).map(p => p.colour), ["#ff0000", "#ffff00", "#00ff00", "#0000ff"]);
  [/^\(1\) JV2612001 .*HKD 100\.00/, /^\(1\) JV2612001/, /^\(2\) JV2612002 .*USD 10\.00/, /^\(3\) JV2612003 .*HKD 30\.00/]
    .forEach((re, i) => assert.match(pdf[i + 1].text, re));
});

scenario("the Update button works and I stay signed in", async (site, open) => {
  const page = await open("accountant");
  assert.equal(await page.visible("#update-bar"), false);
  site.state.release = "9999.01.01-0000";
  await page.click(".mfp-signout[title^=Version]"); // "Check for updates"
  await page.waitFor(`!document.getElementById("update-bar").hidden`, "the update bar");
  await page.click("#btn-update");
  await page.waitFor(`window.MFP_VERSION==="9999.01.01-0000" && document.getElementById("role-chip")?.textContent==="Accountant"`, "the new version, still signed in");
  assert.equal(await page.visible(".mfp-login"), false);
  assert.equal(await page.visible("#update-bar"), false);
});

// The repository and the web page are public, so no account number may be written in them.
test("no bank account number is written in the public app", () => {
  for(const file of ["index.html", "shim.js", "checks.js", "config.js", "apps-script.gs"])
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "..", "docs", file), "utf8"), /\d{3}-\d{2}-\d{5}-\d|(?<![\d.])\d{11,}(?![\d.])/, file);
});

scenario("bank account numbers saved in Settings are used to read photos, for staff too", async (site, open) => {
  const boss = await open("accountant");
  await boss.click("#tab-settings");
  await boss.fill("#s-bank", "SCB C/A = 000-00-MADEUP");
  await boss.click("#settings-form button[type=submit]");
  await boss.waitFor(`!document.getElementById("view-list").hidden`, "settings to save");
  assert.equal(site.get("settings/config").bankNotes, "SCB C/A = 000-00-MADEUP");
  const staff = await open("staff");
  await readPhoto(staff, site, PAYMENT);
  assert.match(site.state.jobs.at(-1).prompt, /000-00-MADEUP/);
});

scenario("the month-end check lists problems and opens the voucher", async (site, open) => {
  site.seed("vouchers/v1", { ...PAYMENT, no:"PV2612001", rate:1, docs:[], updatedAt:1 });
  const page = await open("accountant");
  await onFrontPage(page);
  await page.click("#btn-check");
  assert.match(await page.text("#c-list"), /No receipt/);
  await page.click("#c-list button");
  assert.equal(await page.text("#detail .no"), "PV2612001");
  assert.equal(site.get("vouchers/v1").updatedAt, 1, "checking changes nothing");
});
