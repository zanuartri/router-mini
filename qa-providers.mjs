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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-providers-"));
const log = fs.openSync(path.join(dataDir, "server.log"), "w");
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/server.js"], {
  cwd: process.cwd(),
  env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dataDir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: "0" },
  stdio: ["ignore", log, log],
});
const base = `http://127.0.0.1:${port}`;
const browser = "C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe";
const session = `providers-${process.pid}`;
const run = (args) => execFileSync(browser, ["--session", session, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const measure = (expression) => {
  try { return JSON.parse(run(["eval", expression])); }
  catch (error) { throw new Error(`Browser evaluation failed: ${error.message}`); }
};
const wait = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw new Error("QA server exited");
    try { if ((await fetch(`${base}/dashboard`)).status < 500) { ready = true; break; } } catch { /* wait for startup */ }
    await wait(200);
  }
  if (!ready) throw new Error("QA server did not start");
  const db = new DatabaseSync(path.join(dataDir, "router-mini.sqlite"));
  const now = new Date().toISOString();
  const insert = db.prepare("INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)");
  for (const [id, provider, label, active, data] of [
    ["cg-work", "chatgpt", "work", 1, { email: "work@example.com" }],
    ["cg-personal", "chatgpt", "personal", 1, { email: "personal@example.com" }],
    ["cc-work", "commandcode", "cmc", 1, { apiKey: "qa" }],
    ["cc-backup", "commandcode", "cmc2", 1, { apiKey: "qa" }],
    ["cc-third", "commandcode", "cmc3", 1, { apiKey: "qa" }],
    ["ocg-main", "opencode-go", "ocg-main", 1, { apiKey: "qa" }],
    ["ocg-backup", "opencode-go", "ocg-backup", 1, { apiKey: "qa" }],
    ["ds-key", "deepseek", "ds-key", 1, { apiKey: "qa" }],
  ]) insert.run(id, provider, label, provider === "chatgpt" ? "oauth" : "api_key", JSON.stringify(data), active, now, now);
  db.prepare("INSERT INTO meta(key,value) VALUES('enabled_models',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify(["chatgpt|gpt-6-luna", "chatgpt|gpt-5.5", "commandcode|command-r-plus", "opencode-go|deepseek-v4.1-flash", "deepseek|deepseek-chat"]));
  db.close();

  run(["set", "viewport", "1280", "900"]);
  run(["open", `${base}/dashboard`]);
  if (run(["snapshot", "-i"]).includes('textbox "Password"')) {
    run(["fill", 'input[name="password"]', "1234"]);
    run(["click", "button.primary"]);
    await wait();
  }
  run(["goto", "--url", `${base}/dashboard/providers`]);
  const selectors = ["main", ".page-top", ".providers-oauth", ".chatgpt-section-label", ".oauth-provider", ".providers-heading", ".api-provider", ".account-row", ".models-head", ".mgrid", ".quota-settings", "#sidebar-toggle", "nav a[aria-current]"];
  for (const [width, height] of [[1280, 900], [1024, 900], [768, 900], [390, 844], [900, 1600]]) {
    run(["set", "viewport", String(width), String(height)]);
    await wait();
    const result = measure(`JSON.stringify((()=>{const selectors=${JSON.stringify(selectors)};return {elements:selectors.map(sel=>{const el=document.querySelector(sel);if(!el)return {sel,missing:true};const r=el.getBoundingClientRect();return {sel,x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1),overflow:el.scrollWidth>el.clientWidth}}),document:{clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight}}})())`);
    console.log(`VIEWPORT ${width}x${height}`, JSON.stringify(result));
  }

  run(["set", "viewport", "1280", "900"]);
  run(["click", '[data-provider-add="openrouter"]']);
  await wait();
  console.log("ADD_FORM", measure(`JSON.stringify({expanded:document.querySelector('[data-provider-add="openrouter"]').getAttribute('aria-expanded'),visible:!document.querySelector('[data-provider-add="openrouter"]').closest('.provider-card').querySelector('.account-form').hidden})`));
  run(["click", '[data-provider-add="openrouter"]']);
  await wait();
  console.log("ADD_FORM_TOGGLE_BACK", measure(`JSON.stringify({expanded:document.querySelector('[data-provider-add="openrouter"]').getAttribute('aria-expanded')})`));

  run(["click", '.oauth-provider .select-trigger']);
  await wait(150);
  console.log("DROPDOWN_OPEN", measure(`JSON.stringify({open:document.querySelector('.oauth-provider .custom-select').classList.contains('open')})`));
  run(["click", '.oauth-provider [role="option"][data-value="work"]']);
  await wait(150);
  console.log("DROPDOWN_SELECTION", measure(`JSON.stringify({value:document.querySelector('.oauth-provider [data-test-account]').dataset.value})`));

  run(["click", '.oauth-provider [data-confirm] button.danger']);
  await wait();
  console.log("DELETE_CONFIRM", measure(`JSON.stringify({open:document.querySelector('#confirm-dialog').open,title:document.querySelector('#confirm-title').textContent})`));
  run(["click", '#confirm-dialog button[value="cancel"]']);
  await wait();
  console.log("DELETE_CANCEL", measure(`JSON.stringify({open:document.querySelector('#confirm-dialog').open,accounts:document.querySelectorAll('.oauth-provider .account-row').length})`));
  for (const [name,width,height] of [["Dark-1280",1280,900],["Dark-390",390,844]]) {
    run(["set","viewport",String(width),String(height)]);
    if (width===390) await wait();
    run(["click",'.theme-launch:not([aria-haspopup])']);
    const dark=measure(`JSON.stringify({theme:document.documentElement.dataset.theme,card:(()=>{const r=document.querySelector('.provider-card').getBoundingClientRect();const s=getComputedStyle(document.querySelector('.provider-card'));return{x:r.x,y:r.y,w:r.width,h:r.height,bg:s.backgroundColor,border:s.borderColor,radius:s.borderRadius}})(),doc:{width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}})`);
    console.log(name,JSON.stringify(dark));
    run(["screenshot",`C:/Users/zen/Desktop/workspace/design/router-mini/impl-qa/Providers-${name}.png`]);
  }
  console.log("QA_DATA_DIR", dataDir, "QA_PORT", port);
} finally {
  try { run(["close"]); } catch { /* browser may not have opened */ }
  if (server.exitCode === null) server.kill();
  fs.closeSync(log);
}
