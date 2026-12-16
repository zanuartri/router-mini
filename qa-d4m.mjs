import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const value = server.address().port;
    server.close(() => resolve(value));
  });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-d4m-"));
const browser = "C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe";
const session = `d4m-${process.pid}`;
const run = (args) => execFileSync(browser, ["--session", session, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const log = fs.openSync(path.join(dataDir, "server.log"), "w");
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/server.js"], {
  cwd: process.cwd(),
  env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dataDir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: "0" },
  stdio: ["ignore", log, log],
});

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw new Error("child server exited");
    try { if ((await fetch(`http://127.0.0.1:${port}/dashboard`)).status < 500) { ready = true; break; } } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error("child server readiness timeout");
  const db = new DatabaseSync(path.join(dataDir, "router-mini.sqlite"));
  const now = new Date().toISOString();
  const insert = db.prepare("INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)");
  for (const [id, provider, label] of [["cc1", "commandcode", "cmc"], ["cc2", "commandcode", "cmc2"], ["cc3", "commandcode", "cmc3"], ["oc1", "opencode-go", "ocg-main"], ["oc2", "opencode-go", "ocg-backup"], ["ds1", "deepseek", "ds-key"]]) insert.run(id, provider, label, "api_key", JSON.stringify({ apiKey: "qa" }), now, now);
  db.prepare("INSERT INTO meta(key,value) VALUES('quota_enabled','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  db.close();

  const base = `http://127.0.0.1:${port}`;
  run(["set", "viewport", "1280", "1000"]);
  run(["open", `${base}/dashboard`]);
  if (run(["snapshot", "-i"]).includes("Sign in")) {
    run(["fill", 'input[type="password"]', "1234"]);
    run(["click", "button.primary"]);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const measureMap = `(() => {
    const graph = document.querySelector('.graph'), nodes = [...(graph?.querySelectorAll('.journey-node') || [])];
    const rect = e => { const r=e.getBoundingClientRect(); return {x:r.x,y:r.y,right:r.right,bottom:r.bottom}; };
    const overlaps=[];
    for(let i=0;i<nodes.length;i++) for(let j=i+1;j<nodes.length;j++) { const a=rect(nodes[i]),b=rect(nodes[j]); if(a.x<b.right&&a.right>b.x&&a.y<b.bottom&&a.bottom>b.y) overlaps.push({nodes:[nodes[i].dataset.node,nodes[j].dataset.node],boxes:[a,b]}); }
    const clipped=[];
    for(const node of nodes) for(const el of node.querySelectorAll('*')) if(el.children.length===0&&el.scrollWidth>el.clientWidth) clipped.push({node:node.dataset.node,text:el.textContent,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth});
    const router=graph?.querySelector('.router-lane .journey-node')?.getBoundingClientRect();
    const client=graph?.querySelector('.client-lane > div')?.getBoundingClientRect();
    const provider=graph?.querySelector('.provider-lane > div')?.getBoundingClientRect();
    const cards=[...document.querySelectorAll('.dashboard-quota .quota-card')].map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}});
    return {horizontalOverflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth,overlappingNodePairs:overlaps,clippedText:clipped,routerCenterY:router?+(router.y+router.height/2).toFixed(2):null,clientStackCenterY:client?+(client.y+client.height/2).toFixed(2):null,providerStackCenterY:provider?+(provider.y+provider.height/2).toFixed(2):null,backgroundImage:getComputedStyle(graph).backgroundImage,quotaCards:cards,quotaCardRows:new Set(cards.map(c=>c.y)).size};
  })()`;
  const pages = [["Dashboard", "/dashboard"], ["Playground", "/dashboard/playground"], ["Providers", "/dashboard/providers"], ["Usage", "/dashboard/usage"], ["Combo", "/dashboard/combos"], ["API key", "/dashboard/keys"]];
  for (const [width, height] of [[1280,1000],[1440,1000],[1024,1000],[768,1000],[600,1000],[390,1000],[900,1600]]) {
    run(["set", "viewport", String(width), String(height)]);
    run(["open", `${base}/dashboard`]);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const routeMap = JSON.parse(run(["eval", measureMap]));
    const selectCounts = {}, dropdownChecks = {};
    for (const [name, route] of pages) {
      run(["open", `${base}${route}`]);
      await new Promise((resolve) => setTimeout(resolve, 120));
      selectCounts[name] = Number(run(["eval", "document.querySelectorAll('select').length"]));
      dropdownChecks[name] = JSON.parse(run(["eval", `(() => { const all=[...document.querySelectorAll('.custom-select')]; let opened=0,picked=0,escaped=0,keyboard=0; for(const s of all){const t=s.querySelector('.select-trigger'),m=s.querySelector('.select-menu');t.click();if(s.classList.contains('open')&&!m.hidden)opened++;if(s.id==='chart-period'){t.focus();t.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));if(s.classList.contains('open')){const active=document.activeElement;active.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));active.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));keyboard=1;}}else{t.focus();t.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));if(!s.classList.contains('open'))escaped++;}const opt=[...s.querySelectorAll('[role=option]')].find(o=>o.getAttribute('aria-disabled')!=='true'&&!o.disabled&&o.dataset.value!==s.dataset.value);if(opt){t.click();opt.click();if(!s.classList.contains('open')&&m.hidden)picked++;}}document.body.click();return {count:all.length,opened,picked,escaped,keyboard,closedOutside:!document.querySelector('.custom-select.open')};})()`]));
      if (name === "Dashboard" && width === 1280) {
        run(["click", ".traffic .select-trigger"]);
        dropdownChecks[name].realClick = JSON.parse(run(["eval", `(() => { const menu=document.querySelector('#chart-period .select-menu'), r=menu.getBoundingClientRect(); let clipped=false; for(let p=menu.parentElement;p;p=p.parentElement){const s=getComputedStyle(p);if(/hidden|clip|auto|scroll/.test(s.overflowY+s.overflowX)){const b=p.getBoundingClientRect();if(r.top<b.top||r.bottom>b.bottom||r.left<b.left||r.right>b.right)clipped=true;}} return {visible:!menu.hidden&&getComputedStyle(menu).visibility!=='hidden',rect:{x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom,right:r.right},inViewport:r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,clipped};})()`]));
      }
    }
    console.log(JSON.stringify({viewport:`${width}x${height}`,routeMap,selectCounts,dropdownChecks}));
  }
} finally {
  try { run(["close"]); } catch {}
  if (server.exitCode === null) server.kill();
  fs.closeSync(log);
}
