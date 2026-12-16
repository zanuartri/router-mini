import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-f2-"));
const out = "C:/Users/zen/Desktop/workspace/design/router-mini/impl-qa/final";
fs.mkdirSync(out, { recursive: true });
const log = fs.openSync(path.join(dir, "server.log"), "w");
const server = spawn(process.execPath, ["src/server.js"], { cwd: process.cwd(), env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: "0" }, stdio: ["ignore", log, log] });
const browser = "C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe";
const session = `f2-${process.pid}`;
const run = (args) => execFileSync(browser, ["--session", session, ...args], { encoding: "utf8", stdio: "pipe" });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  let ready = false;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/dashboard/usage`)).status < 500) { ready = true; break; } } catch {} await wait(250); }
  if (!ready) throw new Error("isolated server did not start");
  const db = new DatabaseSync(path.join(dir, "router-mini.sqlite"));
  const add = db.prepare("INSERT INTO usage_log(ts,provider,model,endpoint,status,http_status,prompt_tokens,completion_tokens,ms,error,account) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  for (let i = 0; i < 8; i++) add.run(new Date(Date.now() - i * 3600000).toISOString(), "deepseek", "deepseek-chat", "/v1/chat/completions", i % 3 ? "ok" : "failed", i % 3 ? 200 : 429, 120, 80, 350, i % 3 ? null : "Rate limit exceeded", null);
  db.close();
  run(["set", "viewport", "1280", "1000"]);
  run(["open", `http://127.0.0.1:${port}/dashboard/usage`]);
  if (run(["snapshot", "-i"]).includes("Sign in")) { run(["fill", 'input[type="password"]', "1234"]); run(["click", "button.primary"]); await wait(1500); }
  for (const [width, collapsed, file] of [[1280, true, "Usage-Light-1280-Collapsed.png"], [1280, false, null], [390, true, "Usage-Light-390.png"]]) {
    run(["set", "viewport", String(width), "1000"]);
    run(["open", `http://127.0.0.1:${port}/dashboard/usage`]);
    await wait(2500);
    const theme = JSON.parse(JSON.parse(run(["eval", 'JSON.stringify(document.documentElement.dataset.theme)'])));
    if (theme !== "light") run(["click", ".theme-launch"]);
    const compact = JSON.parse(JSON.parse(run(["eval", 'JSON.stringify(document.body.classList.contains("sidebar-compact"))'])));
    if (compact !== collapsed) run(["click", "#sidebar-toggle"]);
    await wait(150);
    const metric = JSON.parse(JSON.parse(run(["eval", 'JSON.stringify((()=>{const a=document.querySelector(".usage-page .quota-grid");const b=document.querySelector(".usage-page .usage-table");const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return {gap:y.top-x.bottom,quota:a.getBoundingClientRect().height,section:b.getBoundingClientRect().top}})())'])));
    if (Math.round(metric.gap) < 16) throw new Error(`Usage card gap too small: ${JSON.stringify(metric)}`);
    if (file) run(["screenshot", path.join(out, file)]);
    console.log(JSON.stringify({ width, collapsed, ...metric }));
  }
  console.log(JSON.stringify({ port, dataDir: dir, screenshots: [path.join(out, "Usage-Light-1280-Collapsed.png"), path.join(out, "Usage-Light-390.png")] }));
} finally { try { run(["close"]); } catch {} if (server.exitCode === null) server.kill(); fs.closeSync(log); }
