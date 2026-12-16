// P2 Providers revision QA: seeded DOM comparison + real click proof.
import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb, setMeta } from "./src/db.js";
import { getSessionSecret } from "./src/auth.js";
import { MODEL_CATALOG } from "./src/catalog.js";

const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const value = server.address().port;
    server.close(() => resolve(value));
  });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-p2-"));
const shotDir = path.resolve("qa-providers");
fs.mkdirSync(shotDir, { recursive: true });
const browser = "C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe";
const session = `p2rev-${process.pid}`;
const run = (args) => execFileSync(browser, ["--session", session, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const evalJs = (js) => {
  const raw = run(["eval", "-b", Buffer.from(js).toString("base64")]);
  let value = raw;
  for (let i = 0; i < 3 && typeof value === "string"; i++) {
    try { value = JSON.parse(value); } catch { break; }
  }
  return value;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = `http://127.0.0.1:${port}`;
const specDir = "C:/Users/zen/Desktop/workspace/design/router-mini/figspec";
const spec = (name) => {
  try { return JSON.parse(fs.readFileSync(path.join(specDir, `${name}.json`), "utf8")); }
  catch (error) { throw new Error(`bad figspec ${name}: ${error.message}`); }
};

const db = openDb(path.join(dataDir, "router-mini.sqlite"));
setMeta(db, "session_secret", "p2-qa-session-secret-0000000000000000");
const tokenKey = crypto.createHash("sha256").update(getSessionSecret(db)).digest();
const sealToken = (plain) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", tokenKey, iv);
  cipher.setAAD(Buffer.from("router-mini:chatgpt:token:v1"));
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return { v: 1, iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), data: data.toString("base64url") };
};
const oauthData = (label) => ({ label, email: `${label}@qa.local`, expiresAt: Date.now() + 6 * 3_600_000, needsReconnect: false, secrets: { accessToken: sealToken(`${label}-access`), refreshToken: sealToken(`${label}-refresh`) } });
const now = new Date().toISOString();
const insert = db.prepare("INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)");
for (const [id, provider, name, auth, data] of [
  ["cg1", "chatgpt", "work", "oauth", oauthData("work")],
  ["cg2", "chatgpt", "personal", "oauth", oauthData("personal")],
  ["cc1", "commandcode", "cmc", "api_key", { apiKey: "qa-cc1" }],
  ["cc2", "commandcode", "cmc2", "api_key", { apiKey: "qa-cc2", rateLimitedUntil: Date.now() + 8 * 60_000 }],
  ["cc3", "commandcode", "cmc3", "api_key", { apiKey: "qa-cc3", rateLimitedUntil: Date.now() + 9 * 60_000 }],
  ["oc1", "opencode-go", "ocg-main", "api_key", { apiKey: "qa-oc1" }],
  ["oc2", "opencode-go", "ocg-backup", "api_key", { apiKey: "qa-oc2" }],
  ["ds1", "deepseek", "ds-key", "api_key", { apiKey: "qa-ds1" }],
]) insert.run(id, provider, name, auth, JSON.stringify(data), now, now);
setMeta(db, "quota_enabled", "1");
const designCommandModels = [["glm-5.1", "GLM 5.1"], ["deepseek-v4-flash", "DeepSeek V4 Flash"], ["qwen3-coder", "Qwen3 Coder"], ["kimi-k2", "Kimi K2"]];
setMeta(db, "custom_models", JSON.stringify({ commandcode: designCommandModels }));
const enabledCommandCode = [
  ...designCommandModels.map(([model]) => model),
  "deepseek/deepseek-v4-flash-vision-exp",
  "deepseek/deepseek-v4.1-flash-ultrafast",
  "moonshotai/Kimi-K3.1-Pro",
  "moonshotai/Kimi-K3",
  "moonshotai/Kimi-K2.7-Code",
  "moonshotai/Kimi-K2.7-Code-Highspeed",
  "moonshotai/Kimi-K2.6",
  "deepseek/deepseek-v4-pro",
  "deepseek/deepseek-v4-flash",
];
const enabledDeepSeek = MODEL_CATALOG.deepseek.filter((entry) => (entry[4] || "llm") === "llm").slice(0, 2).map((entry) => entry[0]);
setMeta(db, "enabled_models", JSON.stringify([
  "chatgpt|gpt-6-luna",
  "chatgpt|gpt-6-luna[1m]",
  ...enabledCommandCode.map((model) => `commandcode|${model}`),
  ...enabledDeepSeek.map((model) => `deepseek|${model}`),
]));
db.prepare("UPDATE providers SET active=0 WHERE id='oc2'").run();
db.close();

const future = new Date(Date.now() + 30 * 86_400_000).toISOString();
const resetIso = "2026-12-17T09:00:00.000Z";
const janIso = "2027-01-01T00:00:00.000Z";
const balance = (remaining, resetAt) => [{ name: "Credits", used: 0, total: remaining, remaining, isBalance: true, currency: "USD", resetAt }];
const percent = (used, total, resetAt) => [{ name: "Requests", used, total, remaining: total - used, isBalance: false, currency: "", resetAt }];
const quotaFixture = {
  enabled: true, intervalSeconds: 300, fetchedAt: now, cached: false,
  quotas: [
    { provider: "chatgpt", accounts: [{ label: "work", ok: true, quotas: [] }, { label: "personal", ok: true, quotas: [] }] },
    { provider: "commandcode", accounts: [
      { label: "cmc", ok: true, quotas: balance(12.4, resetIso) },
      { label: "cmc2", ok: true, quotas: balance(3.1, null) },
      { label: "cmc3", ok: true, quotas: [] },
    ] },
    { provider: "opencode-go", accounts: [
      { label: "ocg-main", ok: true, quotas: percent(68, 100, janIso) },
      { label: "ocg-backup", ok: true, quotas: percent(100, 100, new Date(Date.now() + (3 * 60 + 20) * 60_000).toISOString()) },
    ] },
    { provider: "deepseek", accounts: [{ label: "ds-key", ok: true, quotas: balance(8.7, null) }] },
    { provider: "openrouter", accounts: [] },
  ],
};
void future;

const log = fs.openSync(path.join(dataDir, "server.log"), "w");
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/server.js"], {
  cwd: process.cwd(),
  env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dataDir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: "0" },
  stdio: ["ignore", log, log],
});

const findNodes = (node, out = []) => {
  if (!node || typeof node !== "object") return out;
  if (node.absoluteBounds) out.push(node);
  for (const value of Object.values(node)) if (value && typeof value === "object") findNodes(value, out);
  return out;
};
const specBox = (tree, type, value, y) => {
  const match = findNodes(tree).filter((n) => n.type === type && (n.name === value || n.characters === value));
  return (y == null ? match[0] : match.sort((a, b) => Math.abs(a.absoluteBounds.y - y) - Math.abs(b.absoluteBounds.y - y))[0])?.absoluteBounds ?? null;
};
const specType = (type) => ({ rect: "RECTANGLE", vector: "VECTOR" })[type] ?? type.toUpperCase();
const fmt = (b) => b ? [b.x, b.y, b.width, b.height].map((v) => +v.toFixed(1)).join(",") : "—";
const delta = (a, b) => a && b ? Math.max(...["x", "y", "width", "height"].map((k) => Math.abs(a[k] - b[k]))).toFixed(1) : "—";

const LIGHT_ROWS = [
  ["h1", "text", "Providers", 22, ".page-top h1"],
  ["subtitle", "text", "Connect accounts and choose which models are available in Combo.", 27.5, ".page-top p"],
  ["ChatGPT section", "text", "ChatGPT (OAuth)", 65, ".chatgpt-section-label"],
  ["ChatGPT card", "frame", "provider-card · ChatGPT", 98, '[data-provider-card="chatgpt"]'],
  ["card head", "frame", "card-head", 115, ".oauth-provider .pc-head"],
  ["card title", "text", "ChatGPT", 115, ".oauth-provider .pc-title-text"],
  ["card subtitle", "text", "OAuth · 2 accounts · 2 of 4 models enabled", 137, ".oauth-provider .pc-subtitle"],
  ["work row", "frame", "account-row", 164, ".oauth-provider .account-row:nth-of-type(1)"],
  ["work label", "text", "work", 182.5, ".oauth-provider .account-row:nth-of-type(1) .account-label"],
  ["work pill frame", "frame", "pill Connected", 179.5, ".oauth-provider .account-row:nth-of-type(1) .account-status"],
  ["work pill text", "text", "Active", 183.5, ".oauth-provider .account-row:nth-of-type(1) .account-status-text"],
  ["work Remove", "frame", "Remove", 175, ".oauth-provider .account-row:nth-of-type(1) .account-actions .danger"],
  ["personal row", "frame", "account-row", 217, ".oauth-provider .account-row:nth-of-type(2)"],
  ["personal label", "text", "personal", 235.5, ".oauth-provider .account-row:nth-of-type(2) .account-label"],
  ["Label input", "frame", "Label input", 282, ".oauth-provider .account-add input"],
  ["Label label", "text", "Label", 291.5, ".oauth-provider .account-add label"],
  ["Connect ChatGPT", "frame", "Connect ChatGPT", 283, ".oauth-provider .account-add button"],
  ["Models head", "frame", "models-head", 328, ".oauth-provider .models-head"],
  ["Models title", "text", "Models", 328, ".oauth-provider .models-head .models-label"],
  ["Models count", "text", "2 of 4 enabled", 329, ".oauth-provider .models-head .models-count"],
  ["model grid", "frame", "model-grid", 355, ".oauth-provider .mgrid"],
  ["model cell", "frame", "model-cell", 355, ".oauth-provider .mrow:nth-of-type(1)"],
  ["checkbox on", "frame", "checkbox on", 364, ".oauth-provider .mrow:nth-of-type(1) input"],
  ["checked model", "text", "gpt-6-luna", 364, ".oauth-provider .mrow:nth-of-type(1) .mname"],
  ["Test", "text", "Test", 364.5, ".oauth-provider .mrow:nth-of-type(1) .model-test"],
  ["risk", "text", "Uses a private ChatGPT endpoint. It may change or be blocked.", 409, ".oauth-provider .chatgpt-risk"],
  ["API section", "text", "API-key providers", 457, ".providers-heading"],
  ["Command Code card", "frame", "provider-card · Command Code", 490, '[data-provider-card="commandcode"]'],
  ["CC head", "frame", "card-head", 507, '[data-provider-card="commandcode"] .pc-head'],
  ["CC title", "text", "Command Code", 507, '[data-provider-card="commandcode"] .pc-title-text'],
  ["Add account", "frame", "Add account", 509.5, '[data-provider-card="commandcode"] .pc-add'],
  ["CC subtitle", "text", "API key · 3 accounts · 12 of 105 models enabled", 529, '[data-provider-card="commandcode"] .pc-subtitle'],
  ["account row 1", "frame", "account-row", 556, '[data-provider-card="commandcode"] .account-row:nth-of-type(1)'],
  ["account label 1", "text", "@cmc", 572, '[data-provider-card="commandcode"] .account-row:nth-of-type(1) .account-label'],
  ["pill 1", "frame", "pill Active", 569, '[data-provider-card="commandcode"] .account-row:nth-of-type(1) .account-status'],
  ["quota 1", "text", "USD 12.40 left · Resets Dec 17, 09:00", 572.5, '[data-provider-card="commandcode"] .account-row:nth-of-type(1) .quota-cell'],
  ["pill 2", "frame", "pill Active", 617, '[data-provider-card="commandcode"] .account-row:nth-of-type(2) .account-status'],
  ["quota 2", "text", "USD 3.10 left", 620.5, '[data-provider-card="commandcode"] .account-row:nth-of-type(2) .quota-cell'],
  ["pill 3", "frame", "pill Active", 665, '[data-provider-card="commandcode"] .account-row:nth-of-type(3) .account-status'],
  ["quota 3", "text", "No quota data.", 668.5, '[data-provider-card="commandcode"] .account-row:nth-of-type(3) .quota-cell'],
  ["Test key", "frame", "Test key", 567, '[data-provider-card="commandcode"] .account-row:nth-of-type(1) [data-test="key"]'],
  ["Remove key", "frame", "Remove", 567, '[data-provider-card="commandcode"] .account-row:nth-of-type(1) .account-actions .danger'],
  ["CC models head", "frame", "models-head", 712, '[data-provider-card="commandcode"] .models-head'],
  ["Filter", "frame", "Filter models", 712, '[data-provider-card="commandcode"] .model-filter'],
  ["CC model grid", "frame", "model-grid", 751, '[data-provider-card="commandcode"] .mgrid'],
  ["CC cell", "frame", "model-cell", 751, '[data-provider-card="commandcode"] .mrow:nth-of-type(1)'],
  ["Add model input", "frame", "Add model by id input", 837, '[data-provider-card="commandcode"] .model-add input[name="model"]'],
  ["Add model button", "frame", "Add model", 837.5, '[data-provider-card="commandcode"] .model-add button'],
  ["OpenCode Go card", "frame", "provider-card · OpenCode Go", 903, '[data-provider-card="opencode-go"]'],
  ["DeepSeek card", "frame", "provider-card · DeepSeek", 1268, '[data-provider-card="deepseek"]'],
  ["DeepSeek grid", "frame", "model-grid", 1433, '[data-provider-card="deepseek"] .mgrid'],
  ["DeepSeek add model", "frame", "add-model", 1485, '[data-provider-card="deepseek"] .model-add'],
  ["OpenRouter card", "frame", "provider-card · OpenRouter", 1551, '[data-provider-card="openrouter"]'],
  ["OpenRouter empty", "text", "API key · No accounts yet", 1590, '[data-provider-card="openrouter"] .empty-accounts'],
  ["OpenRouter note", "text", "No account connected. Add an API key to load this provider's models and enable them for Combo.", 1617, '[data-provider-card="openrouter"] .no-account-note'],
  ["nav active fill", "rect", "Dashboard fill", 172, "#dashboard-nav a[aria-current]"],
  ["nav Providers text", "text", "Providers", 184.58, "#dashboard-nav a[aria-current] .nav-label"],
  ["sidebar toggle icon", "vector", "nav-icon", 29.75, "#sidebar-toggle .nav-icon"],
  ["footer divider", "rect", "theme-control divider", 1625, ".sidebar-divider"],
  ["Theme text", "text", "Theme", 1647.3, ".theme-launch .nav-label"],
  ["Sign out text", "text", "Sign out", 1647.3, ".exit .nav-label"],
];

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw new Error("child server exited");
    try { if ((await fetch(`${base}/dashboard`)).status < 500) { ready = true; break; } } catch {}
    await wait(250);
  }
  if (!ready) throw new Error("child server readiness timeout");

  run(["open", `${base}/dashboard`]);
  if (run(["snapshot", "-i"]).includes("Sign in")) {
    run(["fill", 'input[type="password"]', "1234"]);
    run(["click", "button.primary"]);
    await wait(500);
  }
  run(["network", "route", "**/dashboard/quotas*", "--body", JSON.stringify(quotaFixture)]);
  run(["network", "route", "**/dashboard/providers/test*", "--body", JSON.stringify({ ok: true, message: "Key OK", ms: 12 })]);
  run(["set", "viewport", "1280", "1690"]);
  run(["goto", "--url", `${base}/dashboard/providers`]);
  await wait(1200);
  console.log("PAGE", evalJs('JSON.stringify({url:location.href,title:document.title,body:document.body.innerText.slice(0,240)})'));
  run(["eval", "-b", Buffer.from('document.documentElement.dataset.theme="light";document.querySelectorAll(".ps-toggle").forEach(x=>x.remove());"light"').toString("base64")]);

  const measure = (rows) => evalJs(`JSON.stringify(${JSON.stringify(rows.map(([k, , , , sel]) => [k, sel]))}.map(([k,s])=>{const e=document.querySelector(s);const b=e&&e.getBoundingClientRect();return [k,b?{x:b.x,y:b.y,width:b.width,height:b.height}:null]}))`);
  const lightSpec = spec("Providers-Light-1280-Expanded");
  const live = Object.fromEntries(measure(LIGHT_ROWS));
  console.log("LIGHT 1280 EXPANDED — design vs live (x,y,w,h; max |delta|)");
  const bad = [];
  for (const [label, type, value, y, sel] of LIGHT_ROWS) {
    const want = specBox(lightSpec, specType(type), value, y);
    const got = live[label];
    const d = delta(want, got);
    if (d === "—" || +d > 1) bad.push(`${label}: want ${fmt(want)} got ${fmt(got)} d=${d}`);
    console.log(`${label.padEnd(22)} ${fmt(want).padEnd(26)} ${fmt(got).padEnd(26)} d=${d} ${sel}`);
  }
  console.log("STYLES", JSON.stringify(evalJs(`JSON.stringify((()=>{const q=s=>{const e=document.querySelector(s);if(!e)return null;const c=getComputedStyle(e);return {font:c.fontSize,weight:c.fontWeight,color:c.color,decoration:c.textDecorationLine,bg:c.backgroundColor,radius:c.borderRadius,text:(e.innerText||e.value||"").slice(0,80)}};return {heading:q(".chatgpt-section-label"),h1:q(".page-top h1"),checkbox:q(".oauth-provider input[type=checkbox]"),checked:q(".oauth-provider .mname"),test:q(".oauth-provider .model-test"),toggle:q("#sidebar-toggle .nav-icon"),pill:q(".oauth-provider .account-status"),card:q("[data-provider-card=chatgpt]")}})())`), null, 0));
  console.log("ROWDBG", evalJs('JSON.stringify((()=>{const r=document.querySelector(".oauth-provider .mrow");const c=getComputedStyle(r);return {grid:c.gridTemplateColumns,padding:c.padding,kids:[...r.children].map(e=>({cls:e.className,x:e.getBoundingClientRect().x,w:e.getBoundingClientRect().width,text:e.textContent.slice(0,20)}))}})())'));
  console.log("BAD ROWS", bad.length, bad.join(" | "));
  const defects = evalJs(`JSON.stringify((()=>{
    const rows=[...document.querySelectorAll(".provider-card .mrow")].map(r=>{const n=r.querySelector(".mname");const t=r.querySelector(".model-test");const a=n.getBoundingClientRect(),b=t.getBoundingClientRect();return {model:n.textContent.trim().split(" ")[0],overlap:+Math.max(0,a.right-b.left).toFixed(1),ellipsis:n.scrollWidth>n.clientWidth+1,nameRight:+a.right.toFixed(1),testLeft:+b.left.toFixed(1)}});
    const chat=document.querySelector(".oauth-provider");const chatFilter=getComputedStyle(chat.querySelector(".models-tools")).display;const count=chat.querySelector(".models-count").getBoundingClientRect();const head=chat.querySelector(".models-head").getBoundingClientRect();
    const ds=document.querySelector('[data-provider-card=deepseek]');const dsAdd=ds.querySelector(".model-add").getBoundingClientRect();const dsCard=ds.getBoundingClientRect();
    const or=document.querySelector('[data-provider-card=openrouter]').getBoundingClientRect();
    const nav=[...document.querySelectorAll("#dashboard-nav a")].slice(0,3).map(a=>({label:a.innerText.trim(),icon:a.querySelector(".nav-icon").getBoundingClientRect().width,pitch:0,y:a.querySelector(".nav-icon").getBoundingClientRect().y+11}));
    return {rows,chatFilter,countInHead:Math.abs(count.y-head.y)<=2,deepSeekAddInside:dsAdd.bottom<=dsCard.bottom-8,openRouterBottom:or.bottom,settingsOnProviders:!!document.querySelector(".quota-settings"),nav};
  })())`);
  console.log("DEFECT CHECKS", JSON.stringify(defects));
  if (defects.rows.some((row) => row.overlap > 0)) throw new Error("model name overlaps Test");
  if (!defects.rows.some((row) => row.ellipsis)) throw new Error("long model name is not ellipsized");
  if (defects.chatFilter !== "none" || !defects.countInHead) throw new Error("ChatGPT Models row still has a filter or stacked count");
  if (!defects.deepSeekAddInside) throw new Error("DeepSeek Add model row is clipped");
  if (defects.openRouterBottom > 1651 || defects.settingsOnProviders) throw new Error("Providers card/footer overflows design frame");
  if (defects.nav.some((item) => item.icon !== 22)) throw new Error("sidebar nav icons are not 22px");
  for (let i = 1; i < defects.nav.length; i++) if (Math.abs(defects.nav[i].y - defects.nav[i - 1].y - 48) > 1) throw new Error("sidebar nav pitch is not 48px");
  if (bad.length) throw new Error(`${bad.length} geometry rows exceed 1px`);
  run(["screenshot", path.join(shotDir, "Light-1280-Expanded.png")]);

  const darkSpec = spec("Providers-Dark-1280-Expanded");
  run(["eval", "-b", Buffer.from('document.querySelector(".theme-launch").click();"ok"').toString("base64")]);
  await wait(250);
  const darkRows = LIGHT_ROWS.filter(([k]) => ["ChatGPT section", "ChatGPT card", "card head", "checkbox on", "Test", "API section", "OpenRouter card", "sidebar toggle icon", "nav active fill"].includes(k));
  const darkLive = Object.fromEntries(measure(darkRows));
  console.log("DARK 1280 DOM (design x,y,w,h | live x,y,w,h | d)");
  for (const [label, type, value, y] of darkRows) {
    const raw = specBox(darkSpec, specType(type), value, y);
    const want = raw && { ...raw, x: raw.x - 1380 };
    console.log(`${label.padEnd(22)} ${fmt(want).padEnd(26)} ${fmt(darkLive[label]).padEnd(26)} d=${delta(want, darkLive[label])}`);
  }
  console.log("DARK STYLES", JSON.stringify(evalJs(`JSON.stringify((()=>{const c=getComputedStyle(document.querySelector("[data-provider-card=chatgpt]"));const cb=getComputedStyle(document.querySelector(".oauth-provider input[type=checkbox]"));return {theme:document.documentElement.dataset.theme,cardBg:c.backgroundColor,cardBorder:c.borderColor,checkboxBg:cb.backgroundColor}})())`)));
  run(["screenshot", path.join(shotDir, "Dark-1280.png")]);

  run(["set", "viewport", "390", "2960"]);
  await wait(400);
  const m390 = spec("Providers-Dark-390-Collapsed");
  const s390 = [["ChatGPT section", "text", "ChatGPT (OAuth)", 1465, ".chatgpt-section-label"], ["ChatGPT card", "frame", "provider-card · ChatGPT", 1498, '[data-provider-card="chatgpt"]'], ["card head", "frame", "card-head", 1515, ".oauth-provider .pc-head"], ["models head", "frame", "models-head", 1770, ".oauth-provider .models-head"], ["checkbox on", "frame", "checkbox on", 1806, ".oauth-provider .mrow:nth-of-type(1) input"]];
  const l390 = Object.fromEntries(measure(s390));
  console.log("M390DBG", evalJs('JSON.stringify([...document.querySelector("[data-provider-card=chatgpt]").querySelectorAll(".pc-head,.account-list,.account-add,.models-form,.mgrid")].map(e=>({cls:e.className,y:e.getBoundingClientRect().y,h:e.getBoundingClientRect().height})))'));
  console.log("DARK 390 DOM");
  for (const [label, type, value, y, sel] of s390) {
    const raw = specBox(m390, type === "vector" ? "VECTOR" : type.toUpperCase(), value, y);
    const want = raw && { ...raw, x: raw.x - 1380, y: raw.y - 1400 };
    console.log(`${label.padEnd(22)} ${fmt(want).padEnd(26)} ${fmt(l390[label]).padEnd(26)} d=${delta(want, l390[label])} ${sel}`);
  }
  run(["screenshot", path.join(shotDir, "Dark-390.png")]);

  run(["set", "viewport", "1280", "1690"]);
  await wait(300);
  // Real-click proof, after baseline screenshots.
  run(["click", ".oauth-provider .mrow:nth-of-type(3) input[type=checkbox]"]);
  await wait(1000);
  const afterModels = evalJs('JSON.stringify(document.querySelector(".oauth-provider .models-head .models-count").textContent)');
  console.log("CLICK checkbox+autosave:", afterModels, evalJs('JSON.stringify({checked:document.querySelector(".oauth-provider .mrow:nth-of-type(3) input")?.checked,result:document.querySelector("#result")?.textContent})'), "server log:", fs.readFileSync(path.join(dataDir, "server.log"), "utf8").split("\n").filter((l) => l.includes("POST /dashboard/providers/models")).slice(-1)[0] || "no log");
  run(["click", '[data-provider-card="commandcode"] .model-filter']);
  run(["fill", '[data-provider-card="commandcode"] .model-filter', "kimi"]);
  await wait(200);
  console.log("CLICK filter:", evalJs('JSON.stringify({visible:[...document.querySelectorAll("[data-provider-card=commandcode] .mrow")].filter(x=>!x.hidden).length,first:[...document.querySelectorAll("[data-provider-card=commandcode] .mrow")].find(x=>!x.hidden)?.innerText})'));
  run(["fill", '[data-provider-card="commandcode"] .model-filter', ""]);
  await wait(150);
  run(["click", '[data-provider-card="openrouter"] [data-provider-add="openrouter"]']);
  run(["fill", '[data-provider-card="openrouter"] .account-form input[name="label"]', "qa-openrouter"]);
  run(["fill", '[data-provider-card="openrouter"] .account-form input[name="key"]', "qa-or-key"]);
  run(["click", '[data-provider-card="openrouter"] .account-form button.primary']);
  await wait(700);
  console.log("CLICK Add account:", evalJs('JSON.stringify(document.querySelector("[data-provider-card=openrouter] .account-label")?.textContent)'));
  run(["click", '[data-provider-card="openrouter"] [data-test="key"]']);
  await wait(600);
  console.log("CLICK Test key:", evalJs('JSON.stringify(document.querySelector("[data-provider-card=openrouter] .test-out")?.textContent)'));
  run(["fill", '[data-provider-card="commandcode"] .model-add input[name="model"]', "qa/vendor-model"]);
  run(["click", '[data-provider-card="commandcode"] .model-add button']);
  await wait(800);
  console.log("CLICK Add model:", evalJs('JSON.stringify({notice:document.querySelector("#result")?.textContent,has:[...document.querySelectorAll("[data-provider-card=commandcode] .mname")].some(x=>x.textContent==="qa/vendor-model")})'));
  run(["click", ".oauth-provider .account-add button"]);
  await wait(900);
  console.log("CLICK Connect:", evalJs('JSON.stringify({url:location.href,waiting:document.querySelector("#result")?.textContent?.slice(0,80)})'));
  const cancel = ".chatgpt-wait-row button";
  if (evalJs(`JSON.stringify(Boolean(document.querySelector(${JSON.stringify(cancel)})))`)) {
    run(["click", cancel]);
    await wait(700);
  }
  run(["click", ".oauth-provider .account-row:nth-of-type(1) .account-actions .danger"]);
  await wait(250);
  run(["click", '#confirm-dialog button[value="ok"]']);
  await wait(700);
  console.log("CLICK Remove:", evalJs('JSON.stringify({count:document.querySelectorAll(".oauth-provider .account-row").length,subtitle:document.querySelector(".oauth-provider .pc-subtitle")?.textContent})'));
  console.log("DATA DIR", dataDir);
} finally {
  try { run(["close"]); } catch {}
  if (server.exitCode === null) server.kill();
  fs.closeSync(log);
}
