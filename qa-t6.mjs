import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const port = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => { const selected = probe.address().port; probe.close(() => resolve(selected)); });
});
const session = "t6-c58c92165c92";
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-t6-"));
const out = "C:/Users/zen/Desktop/workspace/design/router-mini/impl-qa";
fs.mkdirSync(out, { recursive: true });
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/server.js"], {
  cwd: process.cwd(),
  env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dataDir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: "0" },
  stdio: "ignore",
  shell: false,
});
const run = (args) => execFileSync("agent-browser", ["--session", session, ...args], { encoding: "utf8", stdio: "pipe" });
try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { const response = await fetch(`http://127.0.0.1:${port}`); if (response.ok) { ready = true; break; } } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error(`Isolated server did not start on ${port}`);
  run(["set", "viewport", "1280", "900"]);
  run(["open", `http://127.0.0.1:${port}/dashboard/providers`]);
  const snap = run(["snapshot", "-i"]);
  if (snap.includes("Password") || snap.includes("Sign in")) {
    run(["fill", 'input[type="password"]', "1234"]);
    run(["click", 'button[type="submit"]']);
    run(["open", `http://127.0.0.1:${port}/dashboard/providers`]);
  }
  const measurements = [];
  for (const [label, width, height] of [["T6-Light-1280", 1280, 900], ["T6-Light-390", 390, 844]]) {
    run(["set", "viewport", String(width), String(height)]);
    run(["set", "media", "light"]);
    const metrics = run(["eval", `(() => {const rect=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};const g=document.querySelector('.provider-card .mgrid');return JSON.stringify({accountRow:rect('.provider-card .account-row'),accountPill:rect('.provider-card .account-status'),connectForm:rect('.provider-card.oauth-provider .account-add'),firstGridCell:rect('.provider-card .mrow'),gridColumns:g?getComputedStyle(g).gridTemplateColumns.split(' ').length:null,saveButton:rect('.provider-card .models-save')})})()`]);
    run(["screenshot", `${out}/${label}.png`]);
    measurements.push({ label, viewport: { width, height }, result: JSON.parse(metrics) });
  }
  console.log(JSON.stringify({ port, dataDir, screenshots: measurements.map(({ label }) => `${out}/${label}.png`), measurements }, null, 2));
} finally {
  try { run(["close"]); } catch {}
  server.kill();
}
