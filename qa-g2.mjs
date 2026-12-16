import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const port = await new Promise((resolve, reject) => { const s=net.createServer(); s.once("error",reject); s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p));}); });
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"router-mini-g2-"));
const log=fs.openSync(path.join(dir,"server.log"),"w");
const server=spawn(process.execPath,["--disable-warning=ExperimentalWarning","src/server.js"],{cwd:process.cwd(),env:{...process.env,ROUTER_MINI_PORT:String(port),ROUTER_MINI_DATA_DIR:dir,ROUTER_MINI_CHATGPT_OPEN_BROWSER:"0"},stdio:["ignore",log,log]});
const exe="C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe", session=`g2-${process.pid}`;
const run=(a)=>execFileSync(exe,["--session",session,...a],{encoding:"utf8",stdio:"pipe"});
try {
 let ready=false; for(let i=0;i<80;i++){if(server.exitCode!==null)throw new Error("child server exited");try{if((await fetch(`http://127.0.0.1:${port}/dashboard`)).status<500){ready=true;break}}catch{} await new Promise(r=>setTimeout(r,250));} if(!ready)throw new Error("child server readiness timeout");
 run(["set","viewport","1280","1000"]); run(["open",`http://127.0.0.1:${port}/dashboard`]);
 if(run(["snapshot","-i"]).includes("Sign in")){run(["fill",'input[type="password"]',"1234"]);run(["click","button.primary"]);await new Promise(r=>setTimeout(r,1800));run(["open",`http://127.0.0.1:${port}/dashboard`]);await new Promise(r=>setTimeout(r,500));}
 const out="C:/Users/zen/Desktop/workspace/design/router-mini/impl-qa/g2";fs.mkdirSync(out,{recursive:true});
 for(const [name,route] of [["Dashboard","/dashboard"],["Playground","/dashboard/playground"]]){run(["open",`http://127.0.0.1:${port}${route}`]);await new Promise(r=>setTimeout(r,1800));if(name==="Playground"){console.log(run(["eval",'document.querySelector(\'input[name="effort-choice"]\')?.outerHTML']));const active=run(["eval",'JSON.stringify(document.querySelector(\'input[name="effort-choice"]:checked\')?.value)']).trim();if(active!=="\"\"")throw new Error(`Default effort not active: ${active}`);console.log(`Effort assertion: ${active}`);}run(["screenshot",`${out}/${name}-Light-1280.png`]);}
 console.log(JSON.stringify({port,dir}));
} finally {try{run(["close"])}catch{}if(server.exitCode===null)server.kill();fs.closeSync(log);}
