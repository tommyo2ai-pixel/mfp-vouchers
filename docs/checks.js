// Month-end accounting checks. Plain rules, no AI. Used by the app (window.MFPChecks) and by the tests (require).
// It only reads what it is given and returns a list of problems; it never changes anything.
(function(root){
  "use strict";
  const PREFIX = { payment:"PV", receipt:"RV", journal:"JV", transfer:"TR" };
  const cents = n => Math.round((Number(n) + Number.EPSILON) * 100);
  const money = c => (c / 100).toLocaleString("en-HK", { minimumFractionDigits:2, maximumFractionDigits:2 });
  const curOf = v => v.currency || "HKD";
  const accCur = a => /USD/i.test(a || "") ? "USD" : "HKD";
  const linesOf = v => Array.isArray(v.lines) ? v.lines : [];
  const sideSum = (v, side, key) => linesOf(v).filter(l => l.side === side).reduce((s, l) => s + (Number(l[key]) || 0), 0);
  const bankSide = v => v.type === "receipt" ? "Dr" : "Cr";
  const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || "") && !isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
  const nameKey = s => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();

  // A date far from the day the voucher was entered is often a misread: "18/12/26" taken as 26 December 2018.
  const hkDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
  function oddDate(date, entered){
    if(!validDate(date) || !(entered > 0)) return "";
    const days = (Date.parse(date) - Date.parse(hkDay(entered))) / 86400000;
    return days < -180 ? "more than 6 months before" : days > 31 ? "more than a month after" : "";
  }

  // The parts of a voucher that reach the books or the printout.
  const content = v => JSON.stringify([v.type, v.no || "", v.date || "", v.payTo || "", curOf(v), Number(v.rate) || 1, v.chequeNo || "",
    linesOf(v).map(l => [l.side, l.account || "", l.description || "", cents(l.amount || 0), cents(l.hkd || 0)]),
    (v.docs || []).map(d => typeof d === "string" ? d : d.id)]);

  // "draft" (awaiting approval), "approved" or "changed" (edited after approval)
  function statusOf(v, approval){
    if(!approval) return "draft";
    return (Number(v.updatedAt) || 0) > (Number(approval.voucherUpdatedAt) || 0) ? "changed" : "approved";
  }

  // "2026-12-05 14:30 HKT" -> time in milliseconds
  function postedTime(s){
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}) HKT$/.exec(s || "");
    return m ? Date.parse(`${m[1]}T${m[2] === "24" ? "00" : m[2]}:${m[3]}:00+08:00`) : NaN;
  }

  function checkHKD(v, error){
    const cur = curOf(v), lines = linesOf(v);
    const rate = cur === "HKD" ? 1 : Number(v.rate);
    if(!(rate > 0)) return error(`The exchange rate to HKD is missing for this ${cur} voucher.`);

    if(v.type === "transfer" && v.xfer){
      const x = v.xfer, fc = accCur(x.from), tc = accCur(x.to), book = Number(x.book);
      const out = Number(x.out), inn = fc === tc && !String(x.inn || "").trim() ? out : Number(x.inn);
      if((fc !== "HKD" || tc !== "HKD") && !(book > 0)) return error("The book rate is missing for this transfer.");
      const want = (amt, c) => cents(c === "HKD" ? amt : amt * book);
      const isDiff = l => /^exchange diff$/i.test(l.account || "");
      const net = (side, pick) => lines.filter(l => l.side === side && pick(l)).reduce((s, l) => s + cents(l.hkd || 0), 0);
      const fromHKD = net("Cr", l => !isDiff(l)), toHKD = net("Dr", l => !isDiff(l)), diff = net("Dr", isDiff) - net("Cr", isDiff);
      if(Math.abs(fromHKD - want(out, fc)) > 1) error(`Money taken out should be HKD ${money(want(out, fc))} but is HKD ${money(fromHKD)}.`);
      if(Math.abs(toHKD - want(inn, tc)) > 1) error(`Money received should be HKD ${money(want(inn, tc))} but is HKD ${money(toHKD)}.`);
      const gap = want(out, fc) - want(inn, tc);
      if(Math.abs(diff - gap) > 1) error(`Exchange diff should be HKD ${money(gap)} but is HKD ${money(diff)}.`);
      return;
    }

    const off = lines.map(l => ({ l, want: cents(Number(l.amount) * rate), got: cents(l.hkd) }))
      .filter(x => x.l.amount > 0 && !(Math.abs(x.want - x.got) <= 1));
    if(!off.length) return;
    // The app may move a few cents of rounding onto ONE line so the voucher balances:
    // the paying/receiving line, or the largest credit.
    if(off.length === 1 && cur !== "HKD" && Math.abs(off[0].want - off[0].got) <= 5){
      const l = off[0].l;
      const banks = lines.filter(x => x.side === bankSide(v) && !x.deduct);
      const largest = Math.max(...lines.filter(x => x.side === "Cr").map(x => Number(x.hkd) || 0));
      if((banks.length === 1 && banks[0] === l) || (l.side === "Cr" && Number(l.hkd) === largest)) return;
    }
    for(const x of off) error(`${x.l.account || "A line"}: ${cur} ${money(cents(x.l.amount))} at ${rate} should be HKD ${money(x.want)} but is HKD ${isFinite(x.got) ? money(x.got) : "missing"}.`);
  }

  // input: { month:"2026-12", vouchers:[...], approvals:{id: approved copy}, ledger:{rates, ratesAt, sheetId, lastPosted} }
  // returns: [{ level:"Error"|"Warning", no, id, deleted, message }]
  function check(input){
    const { month, vouchers = [], approvals = {}, ledger = null } = input;
    const live = new Set(vouchers.map(v => v.id));
    // approved vouchers that were deleted are still in the books, so they are checked too
    const all = [...vouchers.map(v => ({ v, deleted:false })),
      ...Object.entries(approvals).filter(([id]) => !live.has(id)).map(([id, a]) => ({ v:{ ...a, id }, deleted:true }))];
    // a voucher without a proper date belongs to no month, so every month reports it
    // one with an odd date is also reported in the month it was entered, or nobody would see it
    const odd = r => oddDate(r.v.date, Number(r.v.createdAt));
    const inMonth = r => !validDate(r.v.date) || r.v.date.startsWith(month) || (!!odd(r) && hkDay(Number(r.v.createdAt)).startsWith(month));
    const mine = all.filter(inMonth);
    const out = [];
    const add = (level, r, message, no) => out.push({ level, no: no || r.v.no || "No number", id: r.v.id, deleted: r.deleted, message });
    const err = (r, m) => add("Error", r, m), warn = (r, m, no) => add("Warning", r, m, no);

    for(const r of mine){
      const v = r.v, lines = linesOf(v);

      // missing things
      if(!v.no) err(r, "The voucher number is missing.");
      if(!v.date) err(r, "The date is missing."); else if(!validDate(v.date)) err(r, `The date "${v.date}" is not a real date.`);
      if(odd(r)) warn(r, `The date ${v.date} is ${odd(r)} the day it was entered (${hkDay(Number(v.createdAt))}). Check the receipt.`);
      if(!lines.length || lines.some(l => !String(l.account || "").trim())) err(r, "An account is missing.");
      if(!lines.length || lines.some(l => !(Number(l.amount) > 0))) err(r, "An amount is missing or zero.");
      if(!(v.docs || []).length) err(r, "No receipt or supporting document is attached.");

      // number matches type and month
      if(v.no){
        const p = PREFIX[v.type], m = /^(PV|RV|JV|TR)(\d{4})\d{3}$/.exec(v.no);
        if(!m) err(r, "The voucher number should be PV, RV, JV or TR, then year and month (YYMM), then 3 digits.");
        else{
          if(m[1] !== p) err(r, `The number starts with ${m[1]} but this is a ${v.type} voucher (${p}).`);
          if(validDate(v.date) && m[2] !== v.date.slice(2, 4) + v.date.slice(5, 7)) err(r, `The number is for ${m[2]} but the voucher is dated ${v.date}.`);
        }
        const same = all.filter(o => o !== r && o.v.no === v.no).length;
        if(same) err(r, `The number is used ${same + 1} times.`);
      }

      // debits = credits
      const dr = cents(sideSum(v, "Dr", "hkd")), cr = cents(sideSum(v, "Cr", "hkd"));
      if(Math.abs(dr - cr) > 1) err(r, `Debits (HKD ${money(dr)}) and credits (HKD ${money(cr)}) are not equal.`);

      checkHKD(v, m => err(r, m));

      // today's ledger rate
      const cur = v.type === "transfer" && v.xfer ? (accCur(v.xfer.from) === "USD" || accCur(v.xfer.to) === "USD" ? "USD" : "HKD") : curOf(v);
      const saved = Number(v.type === "transfer" && v.xfer ? v.xfer.book : v.rate);
      const today = Number(ledger && ledger.rates && ledger.rates[cur]);
      if(cur !== "HKD" && saved > 0 && today > 0 && saved !== today)
        warn(r, `Saved ${cur} rate is ${saved}; the ledger rate${ledger.ratesAt ? " read " + ledger.ratesAt : ""} is ${today}. This can be correct.`);

      // approval and posting
      const a = approvals[v.id];
      if(r.deleted) warn(r, "Deleted after approval, but still in the books.");
      else{
        const st = statusOf(v, a);
        if(st === "draft") warn(r, "Still awaiting approval.");
        else if(st === "changed" || content(v) !== content(a)) err(r, "Changed after it was approved. Approve it again.");
      }
      if(a && ledger && ledger.sheetId){
        const posted = postedTime(ledger.lastPosted);
        if(!ledger.lastPosted) warn(r, "Approved, but nothing has been posted to the ledger yet.");
        // the posting time is only kept to the minute, so allow that minute
        else if(Number(a.approvedAt) >= posted + 60000) warn(r, "Approved after the last ledger posting, so not posted yet.");
      }
    }

    // possible duplicates
    const groups = new Map();
    for(const r of all){
      const v = r.v; if(!validDate(v.date) || !nameKey(v.payTo)) continue;
      const amt = cents(sideSum(v, "Dr", "amount")); if(!amt) continue;
      const k = [v.date, nameKey(v.payTo), curOf(v), amt].join("|");
      if(!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    for(const g of groups.values()) if(g.length > 1) for(const r of g) if(inMonth(r))
      warn(r, `Possible duplicate of ${g.filter(o => o !== r).map(o => o.v.no || "a voucher with no number").join(", ")}: same date, payee, currency and amount.`);

    // gaps in voucher numbers
    const yymm = month.slice(2, 4) + month.slice(5, 7);
    for(const p of Object.values(PREFIX)){
      const re = new RegExp(`^${p}${yymm}(\\d{3})$`);
      const used = all.map(r => ({ r, n: +(re.exec(r.v.no || "") || [])[1] })).filter(x => x.n).sort((a, b) => a.n - b.n);
      const no = n => p + yymm + String(n).padStart(3, "0");
      let next = 1;
      for(const { r, n } of used){
        if(n > next) warn(r, n - 1 === next ? `${no(next)} is not used.` : `${no(next)} to ${no(n - 1)} are not used.`, no(next));
        next = Math.max(next, n + 1);
      }
    }

    // MFP's own cheques: payments from SCB C/A
    const books = new Map(); // one run of numbers per letter prefix and length
    for(const r of all){
      const v = r.v, m = /^([A-Z]*)(\d+)$/.exec(String(v.chequeNo || "").replace(/[\s#]/g, "").toUpperCase());
      if(v.type !== "payment" || !m) continue;
      if(!linesOf(v).some(l => l.side === "Cr" && (!l.account || l.account === "SCB C/A"))) continue;
      const k = m[1] + "|" + m[2].length;
      if(!books.has(k)) books.set(k, []);
      books.get(k).push({ r, n: +m[2], text: m[1] + m[2], letters: m[1], width: m[2].length });
    }
    for(const list of books.values()){
      list.sort((a, b) => a.n - b.n || (a.r.v.date || "").localeCompare(b.r.v.date || ""));
      const text = (x, n) => x.letters + String(n).padStart(x.width, "0");
      let latest = null; // the latest-dated cheque among the lower numbers
      for(let i = 0; i < list.length; i++){
        const c = list[i], prev = list[i - 1];
        if(prev && prev.n === c.n){
          if(inMonth(c.r) || inMonth(prev.r)) warn(inMonth(c.r) ? c.r : prev.r, `Cheque ${c.text} is on more than one voucher.`);
        }else if(prev && c.n > prev.n + 1 && inMonth(c.r)){
          warn(c.r, c.n - 2 === prev.n ? `Cheque ${text(c, c.n - 1)} is missing before ${c.text}.` : `Cheques ${text(c, prev.n + 1)} to ${text(c, c.n - 1)} are missing before ${c.text}.`);
        }
        if(latest && c.n > latest.n && validDate(c.r.v.date) && c.r.v.date < latest.r.v.date && (inMonth(c.r) || inMonth(latest.r)))
          warn(inMonth(c.r) ? c.r : latest.r, `Cheques out of order: ${c.text} is dated ${c.r.v.date}, earlier than ${latest.text} dated ${latest.r.v.date}.`);
        if(validDate(c.r.v.date) && (!latest || c.r.v.date > latest.r.v.date)) latest = c;
      }
    }

    return out.sort((a, b) => (a.level === "Error" ? 0 : 1) - (b.level === "Error" ? 0 : 1) || a.no.localeCompare(b.no));
  }

  const api = { check, statusOf, oddDate };
  if(typeof module !== "undefined" && module.exports) module.exports = api; else root.MFPChecks = api;
})(this);
