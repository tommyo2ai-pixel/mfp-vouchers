// Drives the Google Chrome already on this Mac, hidden, with a fresh empty profile. No extra software.
// Chrome is told that no internet address exists, so the tests cannot reach the real app, Supabase or Google.
"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SIZES = { phone:{ width:390, height:844, mobile:true }, desktop:{ width:1280, height:900, mobile:false } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launch(){
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mfp-test-chrome-"));
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "about:blank"]);
  const address = await new Promise((res, rej) => {
    chrome.on("error", rej);
    chrome.stderr.on("data", d => { const m = /(ws:\/\/\S+)/.exec(d); if(m) res(m[1]); });
  });
  const ws = new WebSocket(address);
  await new Promise(r => ws.onopen = r);
  let id = 0; const waiting = new Map(), pages = new Map();
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if(d.id){ const w = waiting.get(d.id); waiting.delete(d.id); return d.error ? w.rej(new Error(d.error.message)) : w.res(d.result); }
    if(d.method === "Runtime.exceptionThrown") pages.get(d.sessionId)?.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { waiting.set(++id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

  // a new page has its own logins and storage, like a different person's phone
  async function newPage(size){
    const { browserContextId } = await send("Target.createBrowserContext");
    const { targetId } = await send("Target.createTarget", { url:"about:blank", browserContextId });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten:true });
    const errors = []; pages.set(sessionId, errors);
    const cmd = (method, params) => send(method, params, sessionId);
    await cmd("Runtime.enable"); await cmd("Page.enable");
    const s = SIZES[size];
    await cmd("Emulation.setDeviceMetricsOverride", { width:s.width, height:s.height, mobile:s.mobile, deviceScaleFactor:1 });
    // keep downloaded files in the page, so a test can look inside them
    await cmd("Page.addScriptToEvaluateOnNewDocument", { source:`window.MFP_TODAY="2026-12-27"; window.__downloads=[]; const click=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){ if(this.download) window.__downloads.push({name:this.download, href:this.href}); else click.call(this); };` });

    const page = {
      errors,
      close: () => send("Target.disposeBrowserContext", { browserContextId }),
      async eval(code){
        const r = await cmd("Runtime.evaluate", { expression:code, returnByValue:true, awaitPromise:true });
        if(r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
      },
      async waitFor(code, what = code, ms = 15000){
        const end = Date.now() + ms;
        for(;;){
          let v; try{ v = await page.eval(code); }catch(e){ v = false; } // the page may be reloading
          if(v) return v;
          if(Date.now() > end) throw new Error("Timed out waiting for: " + what + (errors.length ? "\nPage errors: " + errors.join("; ") : ""));
          await sleep(100);
        }
      },
      goto: url => cmd("Page.navigate", { url }),
      visible: sel => page.eval(`(()=>{ const e=document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length>0; })()`),
      text: sel => page.eval(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`),
      value: sel => page.eval(`document.querySelector(${JSON.stringify(sel)}).value`),
      // a real tap or click in the middle of the control; fails if something else is covering it
      async click(sel){
        const at = await page.waitFor(`(()=>{ const e=document.querySelector(${JSON.stringify(sel)}); if(!e || !e.getClientRects().length || e.disabled) return null;
          e.scrollIntoView({block:"center"}); const r=e.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2, top=document.elementFromPoint(x,y);
          return e===top || e.contains(top) ? {x,y} : null; })()`, "a button that can be tapped: " + sel);
        for(const type of ["mousePressed", "mouseReleased"]) await cmd("Input.dispatchMouseEvent", { type, x:at.x, y:at.y, button:"left", clickCount:1 });
      },
      fill: (sel, value) => page.eval(`(()=>{ const e=document.querySelector(${JSON.stringify(sel)}); e.value=${JSON.stringify(value)};
        e.dispatchEvent(new Event("input",{bubbles:true})); e.dispatchEvent(new Event("change",{bubbles:true})); })()`),
      // a made-up "photo" in one colour, as a JPEG in base64
      picture: colour => page.eval(`(()=>{ const c=document.createElement("canvas"); c.width=600; c.height=800; const x=c.getContext("2d");
        x.fillStyle=${JSON.stringify(colour)}; x.fillRect(0,0,600,800); return c.toDataURL("image/jpeg",0.9).split(",")[1]; })()`),
      async addPhoto(colour = "#888888"){
        const b64 = await page.picture(colour);
        await page.eval(`(async()=>{ const blob=await (await fetch("data:image/jpeg;base64,${b64}")).blob(), t=new DataTransfer();
          t.items.add(new File([blob],"made-up.jpg",{type:"image/jpeg"})); const i=document.getElementById("photo-input"); i.files=t.files; i.dispatchEvent(new Event("change")); })()`);
      },
      async signIn(site, who){
        await page.goto(site.url);
        await page.waitFor(`!!document.querySelector(".mfp-login input")`, "the sign-in screen");
        await page.fill(".mfp-login [name=u]", who);
        await page.fill(".mfp-login [name=p]", site.PASSWORD);
        await page.click(".mfp-login button[type=submit]");
        await page.waitFor(`document.getElementById("role-chip").textContent===${JSON.stringify(who === "staff" ? "Staff" : "Accountant")} && !document.querySelector(".mfp-login")`, "signed in as " + who);
      },
    };
    return page;
  }

  async function close(){
    const gone = new Promise(r => chrome.once("exit", r));
    chrome.kill(); await gone;
    fs.rmSync(profile, { recursive:true, force:true, maxRetries:5 });
  }
  return { newPage, close };
}
module.exports = { launch, SIZES };
