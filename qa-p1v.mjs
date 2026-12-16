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
  run(["set","viewport","1280","900"]);
  run(["open", base+"/dashboard/playground"]);
  await new Promise(r=>setTimeout(r,2500));
  run(["screenshot","C:/Users/zen/Desktop/workspace/design/router-mini/impl-qa/p1-playground.png"]);
} finally {
  try { run(["close"]); } catch {}
  if (server.exitCode === null) server.kill();
  fs.closeSync(log);
}
