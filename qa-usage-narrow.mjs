import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const port = await new Promise((resolve, reject) => { const probe = net.createServer(); probe.once("error", reject); probe.listen(0, "127.0.0.1", () => { const p = probe.address().port; probe.close(() => resolve(p)); }); });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-usage-narrow-"));
fs.mkdirSync("qa-usage-narrow", { recursive: true });
const bin = "C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe";
const session = `usage-${process.pid}`;
const server = spawn(process.execPath, ["src/server.js"], { env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: "0" }, stdio: "ignore" });
const run = (args) => execFileSync(bin, ["--session", session, ...args], { encoding: "utf8", stdio: "pipe" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  for (let i=0;i<80;i++) { try { if ((await fetch(`http://127.0.0.1:${port}/dashboard`)).status < 500) break; } catch {} await sleep(200); }
  const db = new DatabaseSync(path.join(dir,"router-mini.sqlite"));
  db.prepare("UPDATE meta SET value='1' WHERE key='quota_enabled'").run();
  const now = new Date().toISOString();
  const add = db.prepare("INSERT INTO usage_log(ts,provider,model,endpoint,status,http_status,prompt_tokens,completion_tokens,ms,error,account) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  for (const [provider,model] of [["deepseek","deepseek/deepseek-v4-flash"],["commandcode","tencent/Hy4-Flash"],["openrouter","anthropic/claude-sonnet-4.5-20250929"]]) add.run(now,provider,model,"/v1/chat/completions","ok",200,1200,300,400,null,null);
  const stamp = new Date().toISOString();
  db.prepare("INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").run("qa-cc", "commandcode", "cc", "apiKey", JSON.stringify({apiKey:"fake"}), stamp, stamp);
  db.prepare("INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").run("qa-chatgpt", "chatgpt", "chatgpt", "oauth", JSON.stringify({accessToken:"fake",refreshToken:"fake",expiresAt:Date.now()+600000}), stamp, stamp);
  db.close();
  run(["set","viewport","1280","900"]); run(["open",`http://127.0.0.1:${port}/dashboard`]);
  if (run(["snapshot","-i"]).includes('textbox "Password"')) { run(["fill",'input[name="password"]',"1234"]); run(["click","button.primary"]); await sleep(350); }
  for (const width of [1280,1080,850,620,390]) for (const theme of ["light","dark"]) {
    run(["set","viewport",String(width),"1200"]);
    run(["eval",`localStorage.setItem('router-mini-theme','${theme}');document.documentElement.dataset.theme='${theme}'`]);
    run(["open",`http://127.0.0.1:${port}/dashboard/usage`]); await sleep(500);
    const metrics = JSON.parse(JSON.parse(run(["eval",`JSON.stringify({scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth,controls:(()=>{let r=document.querySelector('.quota-settings').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})(),note:(()=>{let r=document.querySelector('.quota-note').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()})`])));
    console.log(width,theme,JSON.stringify(metrics));
    run(["screenshot",`qa-usage-narrow/${theme}-${width}.png`]);
    await run(["eval",`window.scrollTo(0,document.querySelector('.usage-quota').offsetTop-100)`]);
    run(["screenshot",`qa-usage-narrow/${theme}-${width}-quota.png`]);
    await run(["eval",`window.scrollTo(0,document.querySelector('.usage-table').offsetTop-100)`]);
    run(["screenshot",`qa-usage-narrow/${theme}-${width}-table.png`]);
    const fixture = {enabled:true,fetchedAt:new Date().toISOString(),quotas:[
      {provider:'commandcode',name:'Command Code',ok:true,accounts:[{label:'cc',ok:true,quotas:[{name:'Credits',used:0,total:10,remaining:3.64,percent:36.4,isBalance:true,resetAt:'2030-12-31T09:25:00'}]}]},
      {provider:'chatgpt',name:'ChatGPT',ok:true,accounts:[{label:'chatgpt',ok:true,quotas:[{name:'Session (5h)',used:27,total:100,remaining:73,percent:true,resetAt:'2030-12-17T09:00:00'},{name:'Weekly',used:83,total:100,remaining:17,percent:true,resetAt:'2030-12-24T09:00:00'}]}]},
      {provider:'opencode-go',name:'OpenCode Go',ok:true,accounts:[{label:'go',ok:true,quotas:[{name:'Rolling',used:12,total:100,percent:true,resetAt:'2030-12-17T10:00:00'},{name:'Weekly',used:5,total:100,percent:true,resetAt:'2030-12-20T10:00:00'},{name:'Monthly',used:44,total:100,percent:true,resetAt:'2030-12-31T10:00:00'}]}]},
      {provider:'deepseek',name:'DeepSeek',ok:true,accounts:[{label:'ds',ok:true,quotas:[{name:'Balance',used:0,total:0,remaining:0.70,isBalance:true,currency:'USD'}]}]},
      {provider:'openrouter',name:'OpenRouter',ok:true,accounts:[{label:'or',ok:true,quotas:[{name:'Credits',used:0,total:0,remaining:1.4,isBalance:true}]}]}
    ]};
    run(["network","route","**/dashboard/quotas*","--body",JSON.stringify(fixture)]);
    run(["reload"]); await sleep(500);
    await run(["eval",`window.scrollTo(0,document.querySelector('.usage-quota').offsetTop-100)`]);
    run(["screenshot",`qa-usage-narrow/${theme}-${width}-quota-data.png`]);
    run(["network","unroute","**/dashboard/quotas*"]);
  }
  console.log("QA_PORT",port,"DATA_DIR",dir);
} finally { try { run(["close"]); } catch {} server.kill(); }
