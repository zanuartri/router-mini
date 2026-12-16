import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const port = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => { const value = probe.address().port; probe.close(() => resolve(value)); });
});
const session = `t7-${process.pid}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-t7-"));
const out = "C:/Users/zen/Desktop/workspace/design/router-mini/impl-qa/final";
fs.mkdirSync(out, { recursive: true });
const log = path.join(dataDir, "server.log");
const output = fs.openSync(log, "w");
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/server.js"], {
  cwd: process.cwd(),
  env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dataDir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: "0" },
  stdio: ["ignore", output, output],
});
const browserExe = "C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe";
const run = (args) => execFileSync(browserExe, ["--session", session, ...args], { encoding: "utf8", stdio: "pipe" });
try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw new Error(`server exited ${server.exitCode}: ${fs.readFileSync(log, "utf8")}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/dashboard/providers`)).status < 500) { ready = true; break; } } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error(`server readiness timeout on ${port}: ${fs.readFileSync(log, "utf8")}`);
  const db = new DatabaseSync(path.join(dataDir, "router-mini.sqlite"));
  const now = Date.now();
  const insert = db.prepare("INSERT INTO usage_log(ts, provider, model, endpoint, status, http_status, prompt_tokens, completion_tokens, ms, error, account) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  for (let hours = 5; hours >= 0; hours--) {
    const ts = new Date(now - hours * 60 * 60 * 1000 - 12 * 60 * 1000).toISOString();
    const okCount = [2, 4, 6, 8, 10, 12][5 - hours];
    const failedCount = [1, 2, 3, 4, 5, 6][5 - hours];
    for (const [status, httpStatus, error, count] of [["ok", 200, null, okCount], ["failed", 429, "Rate limit exceeded", failedCount]]) {
      for (let n = 0; n < count; n++) insert.run(ts, "deepseek", "deepseek-chat", "/v1/chat/completions", status, httpStatus, 120 + hours * 10, 80, 350 + hours * 20, error, null);
    }
  }
  db.prepare("INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").run("qa-provider", "deepseek", "QA account", "api_key", JSON.stringify({ apiKey: "qa-key" }), new Date().toISOString(), new Date().toISOString());
  db.prepare("INSERT INTO combos(id,name,models,created_at,updated_at) VALUES(?,?,?,?,?)").run("qa-combo", "QA Combo", JSON.stringify(["deepseek/deepseek-chat"]), new Date().toISOString(), new Date().toISOString());
  db.prepare("INSERT INTO api_keys(id,key_hash,prefix,name,active,created_at) VALUES(?,?,?,?,1,?)").run("qa-key-id", "qa-hash", "sk-rm-qa…", "QA client", new Date().toISOString());
  db.close();
  const seed = new DatabaseSync(path.join(dataDir, "router-mini.sqlite"));
  const add = seed.prepare("INSERT INTO usage_log(ts, provider, model, endpoint, status, http_status, prompt_tokens, completion_tokens, ms, error, account) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  const seededAt = Date.now();
  for (let hours = 5; hours >= 0; hours--) for (const [status, code, error] of [["ok", 200, null], ["failed", 429, "Rate limit exceeded"]]) add.run(new Date(seededAt - hours * 3600000 - 60000).toISOString(), "deepseek", "deepseek-chat", "/v1/chat/completions", status, code, 50, 40, 200, error, null);
  seed.close();
  run(["set", "viewport", "1280", "1000"]);
  run(["open", `http://127.0.0.1:${port}/dashboard`]);
  const snapshot = run(["snapshot", "-i"]);
  if (snapshot.includes("Sign in")) {
    run(["fill", 'input[type="password"]', "1234"]);
    run(["click", "button.primary"]);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    run(["open", `http://127.0.0.1:${port}/dashboard`]);
  }
  const pages = [["Dashboard", "/dashboard"], ["Playground", "/dashboard/playground"], ["Providers", "/dashboard/providers"], ["Usage", "/dashboard/usage"], ["Combo", "/dashboard/combos"], ["API-key", "/dashboard/keys"]];
  const captures = [];
  for (const [page, route] of pages) {
    for (const [suffix, width, height, theme, collapsed] of [["Dark-1280",1280,1000,"dark",false],["Light-1280-Collapsed",1280,1000,"light",true],["Light-390",390,1000,"light",false]]) {
      run(["set", "viewport", String(width), String(height)]);
      run(["set", "media", theme]);
      run(["open", `http://127.0.0.1:${port}${route}`]);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const themeNow = JSON.parse(JSON.parse(run(["eval", 'JSON.stringify(document.documentElement.dataset.theme)'])));
      if (themeNow !== theme) run(["click", ".theme-launch"]);
      const compactNow = JSON.parse(JSON.parse(run(["eval", 'JSON.stringify(document.body.classList.contains("sidebar-compact"))'])));
      if (compactNow !== collapsed) run(["click", "#sidebar-toggle"]);
      await new Promise((resolve) => setTimeout(resolve, 250));
      run(["screenshot", path.join(out, `${page}-${suffix}.png`)]);
      captures.push(`${page}-${suffix}.png`);
    }
  }
  console.log(JSON.stringify({ port, dataDir, screenshots: captures }, null, 2));
} finally {
  try { run(["close"]); } catch {}
  if (server.exitCode === null) server.kill();
  fs.closeSync(output);
}
