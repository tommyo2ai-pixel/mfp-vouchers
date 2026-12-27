// Tests for the month-end rules (docs/checks.js). All data here is made up.
// Run: node --test tests/checks.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { check, statusOf } = require("../docs/checks.js");

let n = 0;
const L = (side, account, amount, hkd = amount, extra = {}) => ({ side, account, description:"", amount, hkd, ...extra });
function voucher(o = {}){
  n++;
  return { id:"v" + n, type:"payment", no:"PV2612001", date:"2026-12-05", payTo:"Test Shop", currency:"HKD", rate:1,
    lines:[L("Dr","Office Expenses",100), L("Cr","SCB C/A",100)], docs:[{ id:"d" + n }], updatedAt:1000, ...o };
}
const approve = (v, at = Date.parse("2026-12-06T10:00:00+08:00")) => ({ ...structuredClone(v), voucherId:v.id, voucherUpdatedAt:v.updatedAt, approvedAt:at });
const approveAll = list => Object.fromEntries(list.map(v => [v.id, approve(v)]));
const ledger = { sheetId:"made-up", lastPosted:"2026-12-31 18:00 HKT", rates:{ USD:7.84 } };
function run(list, o = {}){ return check({ month:"2026-12", vouchers:list, approvals:approveAll(list), ledger, ...o }); }
const has = (res, level, re) => res.some(r => r.level === level && re.test(r.message));
const assertHas = (res, level, re) => assert.ok(has(res, level, re), `expected ${level} ${re}, got ${JSON.stringify(res, null, 1)}`);
const assertClean = res => assert.deepEqual(res, []);

const usd = (o = {}) => voucher({ currency:"USD", rate:7.84, lines:[L("Dr","Purchase",100,784), L("Cr","SCB USD S/A",100,784)], ...o });

test("a good voucher has no problems", () => assertClean(run([voucher()])));
test("a good USD voucher has no problems", () => assertClean(run([usd()])));

test("debits and credits: 1 cent is allowed, 2 cents is not", () => {
  const off = c => run([voucher({ lines:[L("Dr","Office Expenses",100), L("Cr","SCB C/A",100 + c)] })]);
  assert.ok(!has(off(0.01), "Error", /not equal/));
  assertHas(off(0.02), "Error", /not equal/);
});

test("number used twice", () => assertHas(run([voucher(), voucher({ payTo:"Other" })]), "Error", /used 2 times/));
test("number used twice, the other one in another month", () =>
  assertHas(run([voucher(), voucher({ date:"2026-11-05" })]), "Error", /used 2 times/));
test("number used twice, the other one deleted after approval", () => {
  const a = voucher(), gone = voucher({ payTo:"Other" });
  assertHas(run([a], { approvals:approveAll([a, gone]) }), "Error", /used 2 times/);
});
test("number must fit the format, type and month", () => {
  assertHas(run([voucher({ no:"PV26121" })]), "Error", /3 digits/);
  assertHas(run([voucher({ no:"RV2612001" })]), "Error", /starts with RV/);
  assertHas(run([voucher({ no:"PV2611001" })]), "Error", /number is for 2611/);
  for(const [type, prefix] of [["payment","PV"],["receipt","RV"],["journal","JV"],["transfer","TR"]])
    assert.ok(!has(run([voucher({ type, no:prefix + "2612001" })]), "Error", /number/i));
});

test("missing number, date, account, amount, receipt", () => {
  assertHas(run([voucher({ no:"" })]), "Error", /number is missing/);
  assertHas(run([voucher({ date:"" })]), "Error", /date is missing/);
  assertHas(run([voucher({ date:"2026-12-32" })]), "Error", /not a real date/);
  assertHas(run([voucher({ lines:[L("Dr","",100), L("Cr","SCB C/A",100)] })]), "Error", /account is missing/);
  assertHas(run([voucher({ lines:[L("Dr","Office Expenses",0), L("Cr","SCB C/A",0)] })]), "Error", /amount is missing/);
  assertHas(run([voucher({ docs:[] })]), "Error", /No receipt/);
});

test("HKD must be amount x the saved rate", () => {
  assertHas(run([usd({ lines:[L("Dr","Purchase",100,780), L("Cr","SCB USD S/A",100,780)] })]), "Error", /should be HKD 784\.00/);
  assertHas(run([usd({ rate:0 })]), "Error", /rate to HKD is missing/);
  assertHas(run([voucher({ lines:[L("Dr","Office Expenses",100,101), L("Cr","SCB C/A",100,101)] })]), "Error", /should be HKD 100\.00/);
});
test("a few cents of rounding on the bank line is allowed", () => {
  // 6 x USD 0.33 at 7.84 = HKD 2.59 each = 15.54 on the bank line, but USD 1.98 x 7.84 = 15.52
  const lines = [...Array.from({ length:6 }, () => L("Dr","Purchase",0.33,2.59)), L("Cr","SCB USD S/A",1.98,15.54)];
  assert.ok(!has(run([usd({ lines })]), "Error", /should be/));
});
test("rounding does not excuse a cent difference on an ordinary line", () =>
  assertHas(run([usd({ lines:[L("Dr","Purchase",100,784.03), L("Cr","SCB USD S/A",100,784)] })]), "Error", /should be/));
test("rounding allowance stops at 5 cents", () =>
  assertHas(run([usd({ lines:[L("Dr","Purchase",100,784), L("Cr","SCB USD S/A",100,784.06)] })]), "Error", /should be/));

// USD 10,000 to HKD: the bank paid 78,285; MFP books 7.84
const transfer = (diffAmount = 115, toHKD = 78285) => voucher({ type:"transfer", no:"TR2612001", payTo:"USD to HKD",
  xfer:{ from:"SCB USD S/A", to:"SCB C/A", out:"10000", inn:"78285", book:"7.84" },
  lines:[L("Dr","SCB C/A",toHKD), L("Dr","Exchange diff",diffAmount), L("Cr","SCB USD S/A",78400)] });
test("transfer uses the bank's actual amounts, gap in Exchange diff", () => assertClean(run([transfer()])));
test("transfer with the wrong exchange diff", () => assertHas(run([transfer(100)]), "Error", /Exchange diff should be HKD 115\.00/));
test("transfer with the wrong amount received", () => assertHas(run([transfer(115, 78400)]), "Error", /received should be/));

test("changed after approval", () => {
  const v = voucher(), approvals = approveAll([v]);
  v.updatedAt = 2000;
  assertHas(run([v], { approvals }), "Error", /Changed after/);
});
test("changed after approval without a new edit time", () => {
  const v = voucher(), approvals = approveAll([v]);
  v.lines = [L("Dr","Office Expenses",900), L("Cr","SCB C/A",900)];
  assertHas(run([v], { approvals }), "Error", /Changed after/);
});
test("status", () => {
  const v = voucher();
  assert.equal(statusOf(v, undefined), "draft");
  assert.equal(statusOf(v, approve(v)), "approved");
  assert.equal(statusOf({ ...v, updatedAt:2000 }, approve(v)), "changed");
});

test("gap in voucher numbers", () => {
  const res = run([voucher(), voucher({ no:"PV2612004", payTo:"B" })]);
  assertHas(res, "Warning", /PV2612002 to PV2612003 are not used/);
  assert.equal(res.find(r => /not used/.test(r.message)).no, "PV2612002");
  assert.ok(!has(run([voucher(), voucher({ no:"PV2612002", payTo:"B" })]), "Warning", /not used/));
});

test("possible duplicate: same date, payee, currency and amount", () => {
  const b = o => voucher({ no:"PV2612002", ...o });
  assertHas(run([voucher(), b({ payTo:" test  SHOP " })]), "Warning", /Possible duplicate of PV2612001/);
  for(const o of [{ date:"2026-12-06" }, { payTo:"Other" }, { currency:"USD", rate:1 }, { lines:[L("Dr","Office Expenses",101), L("Cr","SCB C/A",101)] }])
    assert.ok(!has(run([voucher(), b(o)]), "Warning", /duplicate/), JSON.stringify(o));
});

test("saved rate differs from the ledger rate", () => {
  assertHas(run([usd()], { ledger:{ ...ledger, rates:{ USD:7.8 } } }), "Warning", /Saved USD rate is 7\.84/);
  assert.ok(!has(run([usd()]), "Warning", /rate/));
  assert.ok(!has(run([usd()], { ledger:null }), "Warning", /rate/));
});

const cheque = (num, seq, date = "2026-12-05") => voucher({ chequeNo:num, no:"PV261200" + seq, date, payTo:"Payee " + seq });
test("cheques in order", () => assertClean(run([cheque("107373",1), cheque("107374",2,"2026-12-06")])));
test("cheque number skipped", () => assertHas(run([cheque("107373",1), cheque("107376",2)]), "Warning", /107374 to 107375 are missing/));
test("cheque numbers out of date order", () =>
  assertHas(run([cheque("107373",1,"2026-12-09"), cheque("107374",2,"2026-12-02")]), "Warning", /out of order/));
test("cheque number on two vouchers", () => assertHas(run([cheque("107373",1), cheque("107373",2)]), "Warning", /more than one/));
test("a payment without a cheque number is not flagged", () => assertClean(run([voucher({ chequeNo:"" })])));

test("awaiting approval", () => assertHas(run([voucher()], { approvals:{} }), "Warning", /awaiting approval/));
test("approved after the last posting", () => {
  const v = voucher(), at = t => run([v], { approvals:{ [v.id]:approve(v, Date.parse(t)) } });
  assertHas(at("2026-12-31T18:05:00+08:00"), "Warning", /not posted yet/);
  assert.ok(!has(at("2026-12-31T18:00:30+08:00"), "Warning", /posted/)); // same minute: cannot tell
});
test("never posted, and no ledger linked", () => {
  assertHas(run([voucher()], { ledger:{ sheetId:"made-up" } }), "Warning", /nothing has been posted/);
  assert.ok(!has(run([voucher()], { ledger:null }), "Warning", /posted/));
});
test("deleted after approval is still checked", () => {
  const gone = voucher({ docs:[] });
  const res = run([], { approvals:approveAll([gone]) });
  assertHas(res, "Warning", /still in the books/);
  assertHas(res, "Error", /No receipt/);
  assert.equal(res[0].deleted, true);
});

test("only the chosen month is reported", () => assertClean(run([voucher({ date:"2026-11-05", no:"PV2611001", docs:[] })])));
test("errors are listed before warnings, each with a number and sentence", () => {
  const res = run([voucher({ docs:[] })], { approvals:{} });
  assert.equal(res[0].level, "Error");
  for(const r of res){ assert.ok(r.no); assert.match(r.message, /\.$/); }
});
test("checking changes nothing", () => {
  const list = [voucher({ docs:[] }), transfer(1)], approvals = approveAll(list);
  const before = JSON.stringify([list, approvals, ledger]);
  run(list, { approvals });
  assert.equal(JSON.stringify([list, approvals, ledger]), before);
});

test("a date far from the day it was entered is warned about, in the month it was entered", () => {
  const entered = Date.parse("2026-12-20T12:00:00+08:00");
  const swapped = voucher({ type:"journal", no:"JV1812001", date:"2018-12-26", createdAt:entered, lines:[L("Dr","Travelling",10), L("Cr","Tommy A/C",10)] });
  assertHas(run([swapped]), "Warning", /2018-12-26 is more than 6 months before the day it was entered \(2026-12-20\)/);
  assertHas(run([voucher({ date:"2027-03-01", no:"PV2703001", createdAt:entered })]), "Warning", /more than a month after/);
  assertClean(run([voucher({ createdAt:entered })]));
  assertClean(run([voucher({ date:"2026-10-05", no:"PV2610001", createdAt:entered })])); // a late receipt is normal
});
