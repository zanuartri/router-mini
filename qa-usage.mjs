import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const browser = "C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe";
const session = `usage-${process.pid}`;
const run = (args) => execFileSync(browser, ["--session", session, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const wait = (ms = 350) => new Promise((resolve) => setTimeout(resolve, ms));
const port = await new Promise((resolve, reject) => {
  const listener = net.createServer();
  listener.once("error", reject);
  listener.listen(0, "127.0.0.1", () => { const value = listener.address().port; listener.close(() => resolve(value)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-usage-"));
const log = fs.openSync(path.join(dataDir, "server.log"), "w");
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/server.js"], {
  cwd: process.cwd(), env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dataDir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: "0" }, stdio: ["ignore", log, log],
});
const base = `http://127.0.0.1:${port}`;
function measure(expression) { try { return JSON.parse(run(["eval", `JSON.stringify(${expression})`])); } catch (error) { throw new Error(`DOM measurement failed: ${error.message}`); } }
try {
  let ready = false;
  for (let i=0; i<80; i++) { try { if ((await fetch(`${base}/dashboard`)).status < 500) { ready=true; break; } } catch {} await wait(200); }
  if (!ready) throw new Error("QA server startup timed out");
  const db = new DatabaseSync(path.join(dataDir, "router-mini.sqlite"));
  const now = Date.now();
  db.prepare("INSERT INTO meta(key,value) VALUES('quota_enabled','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  db.prepare("INSERT INTO meta(key,value) VALUES('quota_interval_seconds','60') ON CONFLICT(key) DO UPDATE SET value='60'").run();
  const providerInsert = db.prepare("INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)");
  for (const [id, provider, name] of [["cc","commandcode","QA"],["ocg","opencode-go","QA"],["ds","deepseek","QA"],["or","openrouter","QA"]]) providerInsert.run(id,provider,name,"api_key",JSON.stringify({apiKey:"qa"}),1,new Date(now).toISOString(),new Date(now).toISOString());
  const seeds = [["commandcode","glm-5.1",120,2,64200],["opencode-go","deepseek-v4-flash",82,3,41000],["deepseek","deepseek-v4-pro",36,1,22100],["openrouter","kimi-k2.6",8,0,1100]];
  const insert = db.prepare("INSERT INTO usage_log(ts,provider,model,endpoint,status,http_status,prompt_tokens,completion_tokens,ms,error) VALUES(?,?,?,?,?,?,?,?,?,?)");
  for (const [i,[provider,model,count,failed,tokens]] of seeds.entries()) for(let j=0;j<count;j++) {
    const isRecent = j===count-1;
    const recentStatus = ["ok","error","error","ok"][i];
    const recentCode = [200,429,401,200][i];
    const recentFailed = recentStatus === "error" ? 1 : 0;
    const err = isRecent ? recentFailed === 1 : j < failed - recentFailed;
    const aggregateTokenTotal = tokens - (812 + 240);
    const rowsWithSameData = count - 1;
    const totalRowTokens = Math.floor(aggregateTokenTotal / rowsWithSameData);
    const rowTokens = totalRowTokens + (j === count - 2 ? aggregateTokenTotal % rowsWithSameData : 0);
    const promptTokens = isRecent ? 812 : Math.floor(rowTokens * 0.75);
    const completionTokens = isRecent ? 240 : rowTokens - promptTokens;
    const recentOffset = [3,2,1,0][i];
    const trend = [0,1,2,3,4,5,6,5,4,3,2,1][j%12];
    const timestamp = isRecent ? now - recentOffset*60000 : now - (23-trend*2)*3600000 - ((j*7+i*11)%45)*60000;
    insert.run(new Date(timestamp).toISOString(),provider,model,"/v1/chat/completions",err?"error":"ok",isRecent?recentCode:(err?429:200),promptTokens,completionTokens,120,err?"Rate limited":null);
  }
  db.close();
  run(["set","viewport","1280","900"]); run(["open",base+"/dashboard"]);
  if (run(["snapshot","-i"]).includes('textbox "Password"')) { run(["fill",'input[name="password"]',"1234"]); run(["click","button.primary"]); await wait(); }
  const mockedQuotas = {enabled:true,intervalSeconds:60,fetchedAt:new Date(now).toISOString(),quotas:[
    {provider:"commandcode",name:"Command Code",accounts:[{label:"QA",ok:true,quotas:[{name:"Credits",isBalance:true,total:10,used:2.39,remaining:7.61}]}]},
    {provider:"opencode-go",name:"OpenCode Go",accounts:[{label:"QA",ok:true,quotas:[{name:"Weekly limit",total:100,used:43,remaining:57}]}]},
    {provider:"deepseek",name:"DeepSeek",accounts:[{label:"QA",ok:true,quotas:[{name:"Balance",isBalance:true,currency:"USD",total:1,used:.02,remaining:.98}]}]},
    {provider:"openrouter",name:"OpenRouter",accounts:[{label:"QA",ok:false,message:"Key required"}]},
  ]};
  run(["network","route",base+"/dashboard/quotas","--body",JSON.stringify(mockedQuotas)]);
  run(["goto","--url",base+"/dashboard/usage"]); await wait(800);
  const selectors=[".usage-page-top",".usage-metrics",".usage-charts",".usage-charts .chart",".usage-charts .chart:nth-child(3)",".usage-charts .chart:nth-child(3) li",".usage-charts .chart:first-child .x-axis",".usage-charts .chart:first-child .plot-area",".usage-quota>.usage-section-title",".quota-controls",".quota-settings",".usage-quota .quota-grid",".usage-quota .quota-card",".usage-table",".usage-table .usage-group-row",".usage-recent","#chrome",".sidebar-top","nav a","#sidebar-toggle",".sidebar-divider",".theme-control",".theme-control .theme-launch",".theme-control .exit"];
  for(const [w,h] of [[1280,1300],[1024,900],[768,900],[390,844],[900,1600]]) {
    run(["set","viewport",String(w),String(h)]); await wait(250);
    const selectorJson=JSON.stringify(selectors);
    const probe=function(list){return list.map(function(sel){var e=document.querySelector(sel);if(!e)return {sel:sel,missing:true};var r=e.getBoundingClientRect();return {sel:sel,x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1),overflow:e.scrollWidth>e.clientWidth}})};
    const result=measure("(function(){var r=function(s){var e=document.querySelector(s);if(!e)return null;var b=e.getBoundingClientRect();return {x:+b.x.toFixed(1),y:+b.y.toFixed(1),w:+b.width.toFixed(1),h:+b.height.toFixed(1),bottom:+b.bottom.toFixed(1)}};return {elements:("+probe.toString()+")("+selectorJson+"),tableRows:Array.from(document.querySelectorAll('.usage-table .usage-group-row')).map(function(e){var b=e.getBoundingClientRect();return {y:+b.y.toFixed(1),bottom:+b.bottom.toFixed(1),h:+b.height.toFixed(1)}}),bars:Array.from(document.querySelectorAll('.provider-bars li')).map(function(e){var b=e.getBoundingClientRect();return {y:+b.y.toFixed(1),bottom:+b.bottom.toFixed(1),h:+b.height.toFixed(1)}}),sidebar:Array.from(document.querySelectorAll('nav a')).map(function(e){var b=e.getBoundingClientRect();return {y:+b.y.toFixed(1),h:+b.height.toFixed(1)}}),toggle:r('#sidebar-toggle'),footer:[r('.theme-launch'),r('.theme-launch .nav-label'),r('.exit'),r('.exit .nav-label')],plot:r('.usage-charts .chart:first-child .plot-area'),labels:r('.usage-charts .chart:first-child .x-axis'),table:r('.usage-table'),recent:r('.usage-recent'),doc:{clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight},bodyClasses:document.body.className}})()");
    console.log("VIEWPORT", w, "x", h, JSON.stringify(result));
    if(w===1280) { fs.mkdirSync("qa-usage",{recursive:true}); run(["screenshot","qa-usage/Light-1280-Expanded.png"]); }
    if(w===1280 && h===1300) { run(["goto","--url",base+"/dashboard/providers"]); await wait(300); console.log("PROVIDERS_NAV",JSON.stringify(measure("Array.from(document.querySelectorAll('nav a')).map(function(e){var r=e.getBoundingClientRect();return {y:+r.y.toFixed(1),h:+r.height.toFixed(1)}})"))); run(["goto","--url",base+"/dashboard/usage"]); await wait(300); }
  }
  run(["set","viewport","1280","1300"]);
  run(["click","#sidebar-toggle"]); run(["click","#sidebar-toggle"]);
  run(["click",'.quota-settings input[name="enabled"]']);
  console.log("CHECKBOX_TOGGLE",JSON.stringify(measure("document.querySelector('.quota-settings input[name=enabled]').checked")));
  run(["click",'.quota-settings input[name="enabled"]']);
  run(["fill",'.quota-settings input[name="interval"]',"75"]);
  console.log("CUSTOM_INTERVAL",JSON.stringify(measure("document.querySelector('.quota-settings input[name=interval]').value")));
  run(["scrollintoview",".usage-request summary"]); run(["click",".usage-request summary"]);
  console.log("RECENT_EXPANDED",JSON.stringify(measure("({open:document.querySelector('.usage-request').open,visible:!!document.querySelector('.usage-request .expand')})")));
  run(["click",".quota-settings button"]); await wait(350); console.log("SETTINGS",run(["get","url"]));
  for(const [name,w,h] of [["Dark-1280",1280,1300],["Collapsed-1280",1280,1300],["Light-390",390,844],["Dark-390",390,844]]) {
    run(["set","viewport",String(w),String(h)]);
    run(["eval","localStorage.setItem('theme','light');document.documentElement.dataset.theme='light';document.body.classList.remove('sidebar-compact')"]);
    if(name.startsWith("Dark")) { run(["click",".theme-launch:not([aria-haspopup])"]); await wait(300); }
    if(name.startsWith("Collapsed")) { run(["click","#sidebar-toggle"]); await wait(300); }
    fs.mkdirSync("qa-usage",{recursive:true}); run(["screenshot","qa-usage/"+name+".png"]);
    console.log(name,JSON.stringify(measure("({theme:document.documentElement.dataset.theme,sidebar:document.body.className,quota:(function(){var r=document.querySelector('.usage-quota .quota-grid').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})(),cards:document.querySelectorAll('.usage-quota .quota-card').length,scrollWidth:document.documentElement.scrollWidth})")));
  }
  const longName=measure("(function(){var e=document.querySelector('.usage-quota .quota-card h3');e.textContent='A provider name long enough to test truncation and overflow';return {client:e.parentElement.clientWidth,scroll:e.parentElement.scrollWidth,text:e.getBoundingClientRect().width,card:e.parentElement.getBoundingClientRect().width}})()");
  console.log("LONG_NAME",JSON.stringify(longName));
  run(["eval","document.querySelector('.usage-quota .quota-card h3').textContent='Command Code'"]);
  console.log("QA_DATA_DIR",dataDir,"QA_PORT",port);
} finally { try{run(["close"])}catch{} if(server.exitCode===null)server.kill(); fs.closeSync(log); }
