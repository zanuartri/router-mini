import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const port = await new Promise((resolve, reject) => { const s = net.createServer(); s.once("error", reject); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-p1-revision-"));
const upstream = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  if (req.url === "/alpha/generate") {
    const events = [{ type: "text-delta", text: "Hello " }, { type: "text-delta", text: "from mock." }, { type: "finish-step", finishReason: "stop", usage: { inputTokens: 4, outputTokens: 3 } }, { type: "finish" }];
    res.writeHead(200, { "Content-Type": "application/x-ndjson" }); for (const e of events) res.write(`${JSON.stringify(e)}\n`); return res.end();
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { body = {}; }
  if (req.url === "/go/openai/v1/chat/completions" && body.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [content, usage] of [["hel", null], ["lo", null], ["", { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 }]]) res.write(`data: ${JSON.stringify({ id:"fake", object:"chat.completion.chunk", created:1, model:body.model, choices:[{index:0,delta:{content},finish_reason:usage?"stop":null}], ...(usage?{usage}:{}) })}\n\n`);
    return res.end("data: [DONE]\n\n");
  }
  res.writeHead(404, { "Content-Type":"application/json" }); res.end(JSON.stringify({error:{message:"not found"}}));
});
await new Promise(r => upstream.listen(0, "127.0.0.1", r));
const up = `http://127.0.0.1:${upstream.address().port}`;
const log = fs.openSync(path.join(dataDir,"server.log"),"w");
const server = spawn(process.execPath,["--disable-warning=ExperimentalWarning","src/server.js"],{cwd:process.cwd(),env:{...process.env,ROUTER_MINI_PORT:String(port),ROUTER_MINI_DATA_DIR:dataDir,ROUTER_MINI_CHATGPT_OPEN_BROWSER:"0",ROUTER_MINI_COMMANDCODE_BASE_URL:up,ROUTER_MINI_OPENCODE_GO_ROOT:`${up}/go`},stdio:["ignore",log,log]});
const browserExe="C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe", session=`p1rev-${process.pid}`;
const run=args=>execFileSync(browserExe,["--session",session,...args],{encoding:"utf8",stdio:"pipe"}).trim();
const evalPage = (script) => { try { return JSON.parse(run(["eval", script])); } catch (error) { throw new Error(`Browser eval returned invalid JSON: ${error.message}`); } };
try {
  let ready=false; for(let i=0;i<80;i++){if(server.exitCode!==null)throw new Error("child server exited");try{if((await fetch(`http://127.0.0.1:${port}/dashboard`)).status<500){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,250));} if(!ready)throw new Error("server readiness timeout");
  const db=new DatabaseSync(path.join(dataDir,"router-mini.sqlite")), now=new Date().toISOString();
  const add=db.prepare("INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)"); add.run("mock-go","opencode-go","mock","api_key",JSON.stringify({apiKey:"mock"}),now,now);
  db.prepare("INSERT INTO combos(id,name,models,created_at,updated_at) VALUES(?,?,?,?,?)").run("qa-default","default",JSON.stringify(["ocg/deepseek-v4.1-flash"]),now,now);
  db.prepare("INSERT INTO meta(key,value) VALUES('enabled_models',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(["opencode-go|deepseek-v4.1-flash"])); db.close();
  run(["set","viewport","1280","900"]); run(["open",`http://127.0.0.1:${port}/dashboard`]); if(run(["snapshot","-i"]).includes("Sign in")){run(["fill",'input[type="password"]',"1234"]);run(["click","button.primary"]);await new Promise(r=>setTimeout(r,500));}
  run(["goto","--url",`http://127.0.0.1:${port}/dashboard/playground`]);
  const selectors=[".playground-page-top h1",".playground-page-top",".playground-layout",".playground","#playground-form h2","#playground-model .select-trigger",".effort-option span","#playground-prompt",".actions .primary","#playground-stop",".answer-panel"];
  const geometryExpression = `JSON.stringify(${JSON.stringify(selectors)}.map(sel=>{const e=document.querySelector(sel);if(!e)return {sel,missing:true};const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {sel,x:r.x,y:r.y,w:r.width,h:r.height,fs:s.fontSize,fw:s.fontWeight,bg:s.backgroundColor,stroke:s.borderColor,radius:s.borderRadius,display:s.display,hidden:e.hidden,disabled:e.disabled}}))`;
  const geometry=()=>evalPage(geometryExpression);
  console.log("idle",JSON.stringify(geometry()));
  run(["click","#playground-model .select-trigger"]); await new Promise(r=>setTimeout(r,100)); run(["click",'.select-menu [role="option"][data-value="ocg/deepseek-v4.1-flash"]']);
  console.log("picked",JSON.stringify(evalPage("JSON.stringify({model:document.querySelector('[name=model]').value,trigger:document.querySelector('.select-trigger').textContent})")));
  run(["click",".actions .primary"]); await new Promise(r=>setTimeout(r,100));
  console.log("streaming",JSON.stringify(evalPage("JSON.stringify({status:document.querySelector('#playground-status').textContent,answerHidden:document.querySelector('#playground-result').hidden,sendDisabled:document.querySelector('.actions .primary').disabled,stopHidden:document.querySelector('#playground-stop').hidden,answer:document.querySelector('#playground-answer').textContent})")));
  for(let i=0;i<40;i++){if(evalPage("JSON.stringify({done:document.querySelector('#playground-status').textContent==='Done'})").done)break;await new Promise(r=>setTimeout(r,100));}
  console.log("done",JSON.stringify(evalPage("JSON.stringify({status:document.querySelector('#playground-status').textContent,answer:document.querySelector('#playground-answer').textContent,provider:document.querySelector('#meta-provider').textContent,fallback:document.querySelector('#meta-fallback').textContent,latency:document.querySelector('#meta-latency').textContent,tokens:document.querySelector('#meta-tokens').textContent,sendDisabled:document.querySelector('.actions .primary').disabled,stopHidden:document.querySelector('#playground-stop').hidden})")));
  console.log(JSON.stringify({port,dataDir}));
} finally {try{run(["close"])}catch{} if(server.exitCode===null)server.kill(); await new Promise(r=>upstream.close(r));fs.closeSync(log);}
