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
  const add = db.prepare("INSERT INTO usage_log(ts,provider,model,endpoint,status,http_status,prompt_tokens,completion_tokens,ms,error,account) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  for (const [i, ok, fail] of [[0, 9, 1], [1, 13, 2], [2, 11, 0], [3, 15, 3], [4, 8, 1], [5, 8, 4]]) {
    const ts = new Date(Date.now() - (5 - i) * 3600000).toISOString();
    for (let n = 0; n < ok; n++) add.run(ts, "commandcode", "glm-5.1", "/v1/chat/completions", "ok", 200, 50, 40, 200, null, i < 3 ? "cmc" : "cmc2");
    for (let n = 0; n < fail; n++) add.run(ts, "commandcode", "glm-5.1", "/v1/chat/completions", "failed", 429, 50, 0, 200, "Rate limit exceeded", "cmc");
  }
  db.close();

  const base = `http://127.0.0.1:${port}`;
  run(["set", "viewport", "1280", "1000"]);
  run(["open", `${base}/dashboard`]);
  if (run(["snapshot", "-i"]).includes("Sign in")) {
    run(["fill", 'input[type="password"]', "1234"]);
    run(["click", "button.primary"]);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  const measureMap = `(() => {
    const graph = document.querySelector('.graph'), nodes = [...(graph?.querySelectorAll('.journey-node') || [])];
    const rect = e => { const r=e.getBoundingClientRect(); return {x:r.x,y:r.y,right:r.right,bottom:r.bottom}; };
    const overlaps=[];
    for(let i=0;i<nodes.length;i++) for(let j=i+1;j<nodes.length;j++) { const a=rect(nodes[i]),b=rect(nodes[j]); if(a.x<b.right&&a.right>b.x&&a.y<b.bottom&&a.bottom>b.y) overlaps.push({nodes:[nodes[i].dataset.node,nodes[j].dataset.node],boxes:[a,b]}); }
    const clipped=[];
    for(const node of nodes) for(const el of node.querySelectorAll('*')) if(el.children.length===0&&el.scrollWidth>el.clientWidth) clipped.push({node:node.dataset.node,text:el.textContent,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth});
    return {horizontalOverflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth,overlappingNodePairs:overlaps,clippedText:clipped};
  })()`;
  const pages = [["Dashboard", "/dashboard"], ["Playground", "/dashboard/playground"], ["Providers", "/dashboard/providers"], ["Usage", "/dashboard/usage"], ["Combo", "/dashboard/combos"], ["API key", "/dashboard/keys"]];
  const widths = [[1280, 1000], [1024, 1000], [768, 1000], [600, 1000], [390, 1000], [900, 1600]];
  for (const [width, height] of widths) {
    run(["set", "viewport", String(width), String(height)]);
    run(["open", `${base}/dashboard`]);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const routeMap = JSON.parse(run(["eval", measureMap]));
    const selectCounts = {};
    for (const [name, route] of pages) {
      run(["open", `${base}${route}`]);
      await new Promise((resolve) => setTimeout(resolve, 150));
      selectCounts[name] = Number(run(["eval", "document.querySelectorAll('select').length"]));
    }
    console.log(JSON.stringify({ viewport: `${width}x${height}`, routeMap, selectCounts }));
  }
} finally {
  try { run(["close"]); } catch {}
  if (server.exitCode === null) server.kill();
  fs.closeSync(log);
}
