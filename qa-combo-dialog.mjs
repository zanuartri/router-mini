import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const port = await new Promise((resolve, reject) => { const probe=net.createServer(); probe.once("error",reject); probe.listen(0,"127.0.0.1",()=>{const p=probe.address().port;probe.close(()=>resolve(p));}); });
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"router-mini-combo-menu-"));
fs.mkdirSync("qa-combo-dialog",{recursive:true});
const bin="C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe", session=`combo-${process.pid}`;
const server=spawn(process.execPath,["src/server.js"],{env:{...process.env,ROUTER_MINI_PORT:String(port),ROUTER_MINI_DATA_DIR:dir,ROUTER_MINI_CHATGPT_OPEN_BROWSER:"0"},stdio:"ignore"});
const run=(args)=>execFileSync(bin,["--session",session,...args],{encoding:"utf8",stdio:"pipe"});
const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
try {
  for(let i=0;i<80;i++){try{if((await fetch(`http://127.0.0.1:${port}/dashboard`)).status<500)break;}catch{} await wait(200);}
  const db=new DatabaseSync(path.join(dir,"router-mini.sqlite"));
  const stamp=new Date().toISOString(), insert=db.prepare("INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)");
  insert.run("cc-a","commandcode","primary","apiKey",JSON.stringify({apiKey:"fake"}),stamp,stamp);
  insert.run("cc-b","commandcode","secondary","apiKey",JSON.stringify({apiKey:"fake"}),stamp,stamp);
  insert.run("ds-a","deepseek","deepseek","apiKey",JSON.stringify({apiKey:"fake"}),stamp,stamp);
  const enabled=["commandcode|deepseek/deepseek-v4-pro","commandcode|deepseek/deepseek-v4-flash","deepseek|deepseek-chat"];
  db.prepare("INSERT INTO meta(key,value) VALUES('enabled_models',?)").run(JSON.stringify(enabled));
  db.prepare("INSERT INTO combos(id,name,models,created_at,updated_at) VALUES(?,?,?,?,?)").run("combo-a","default",JSON.stringify(["cmc/deepseek/deepseek-v4-pro@primary"]),stamp,stamp);
  db.close();
  run(["set","viewport","1280","900"]); run(["open",`http://127.0.0.1:${port}/dashboard`]);
  if(run(["snapshot","-i"]).includes('textbox "Password"')){run(["fill",'input[name="password"]',"1234"]);run(["click","button.primary"]);await wait(350);}
  for(const width of [1280,390])for(const theme of ["light","dark"]){
    run(["set","viewport",String(width),"844"]);run(["eval",`localStorage.setItem('router-mini-theme','${theme}');document.documentElement.dataset.theme='${theme}'`]);
    run(["open",`http://127.0.0.1:${port}/dashboard/combos`]);await wait(300);
    if(width===1280){run(["click",".combo-card .seat-add .select-trigger"]);await wait(100);run(["screenshot",`qa-combo-dialog/${theme}-${width}-card-menu.png`]);run(["click",".combo-card .seat-add .select-trigger"]);}
    run(["click",".new-combo-trigger"]);await wait(100);run(["click","#new-combo .seat-model .select-trigger"]);await wait(100);
    const box=JSON.parse(run(["eval",`(()=>{let d=document.querySelector('#new-combo'),m=d.querySelector('.select-menu'),b=m.getBoundingClientRect(),r=d.getBoundingClientRect();return JSON.stringify({dialog:{y:r.y,h:r.height,bottom:r.bottom,scrollHeight:d.scrollHeight},menu:{y:b.y,h:b.height,bottom:b.bottom,position:getComputedStyle(m).position,scrollHeight:m.scrollHeight,clientHeight:m.clientHeight},options:m.querySelectorAll('[role=option]').length,disabled:m.querySelectorAll('[aria-disabled=true],:disabled').length})})()`]));
    console.log(theme,width,box);run(["screenshot",`qa-combo-dialog/${theme}-${width}-create-open.png`]);
  }
  console.log("QA_PORT",port,"DATA_DIR",dir);
} finally {try{run(["close"])}catch{}server.kill();}
