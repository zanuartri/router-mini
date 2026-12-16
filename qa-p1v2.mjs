import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
const port = await new Promise((resolve,reject)=>{const s=net.createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),"router-mini-p1v2-")),log=fs.openSync(path.join(os.tmpdir(),`p1v2-${process.pid}.log`),"w");
const server=spawn(process.execPath,["--disable-warning=ExperimentalWarning","src/server.js"],{cwd:process.cwd(),env:{...process.env,ROUTER_MINI_PORT:String(port),ROUTER_MINI_DATA_DIR:dataDir,ROUTER_MINI_CHATGPT_OPEN_BROWSER:"0"},stdio:["ignore",log,log]});
const exe="C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe",session=`p1v2-${process.pid}`,run=a=>execFileSync(exe,["--session",session,...a],{encoding:"utf8",stdio:"pipe"}).trim(),ev=s=>{try{return JSON.parse(run(["eval",s]));}catch(e){throw new Error(`eval JSON: ${e.message}`)}};
try{let ready=false;for(let i=0;i<80;i++){if(server.exitCode!==null)throw new Error("server exited");try{if((await fetch(`http://127.0.0.1:${port}/dashboard`)).status<500){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,200));}if(!ready)throw new Error("not ready");
 const db=new DatabaseSync(path.join(dataDir,"router-mini.sqlite")),now=new Date().toISOString();db.prepare("INSERT INTO combos(id,name,models,created_at,updated_at) VALUES(?,?,?,?,?)").run("combo-default","default",JSON.stringify(["ocg/deepseek-v4.1-flash"]),now,now);db.prepare("INSERT INTO meta(key,value) VALUES('enabled_models',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(["opencode-go|deepseek-v4.1-flash"]));db.close();
 run(["set","viewport","1280","900"]);run(["open",`http://127.0.0.1:${port}/dashboard`]);if(run(["snapshot","-i"]).includes("Sign in")){run(["fill",'input[type="password"]',"1234"]);run(["click","button.primary"]);await new Promise(r=>setTimeout(r,250));}run(["goto","--url",`http://127.0.0.1:${port}/dashboard/playground`]);
 const sels=[".playground-page-top h1",".playground-page-top",".playground-layout",".playground",".playground>h2",".playground-controls label:first-child","#playground-model .select-trigger",".effort-field legend",".effort-option span",".prompt-field","#playground-prompt",".actions",".actions .primary","#playground-stop",".answer-panel",".answer-head",".answer-text",".playground-meta"];
 for(const width of [1280,1024,768,390]){run(["set","viewport",String(width),"900"]);console.log(width,JSON.stringify(ev(`JSON.stringify(${JSON.stringify(sels)}.map(sel=>{const e=document.querySelector(sel);if(!e)return {sel,missing:true};const r=e.getBoundingClientRect();return {sel,x:+r.x.toFixed(2),y:+r.y.toFixed(2),w:+r.width.toFixed(2),h:+r.height.toFixed(2),hidden:e.hidden}}).concat([{sel:'document',clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}]))`)));}
 console.log("sendHTML",run(["eval","document.querySelector('.playground-layout').outerHTML.slice(0,80)"]));
}finally{try{run(["close"])}catch{}if(server.exitCode===null)server.kill();fs.closeSync(log);}
