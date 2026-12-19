#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises'; import { randomInt } from 'node:crypto';
const port=randomInt(21000,29000), dataDir=mkdtempSync(path.join(os.tmpdir(),'router-mini-combo-')), base=`http://127.0.0.1:${port}`, bin='C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe', session=`combo-${process.pid}`;
const run=args=>{const p=spawn(bin,['--session',session,...args],{stdio:['ignore','pipe','inherit']});let out='';p.stdout.on('data',d=>out+=d);return new Promise((resolve,reject)=>p.on('close',code=>code?reject(new Error(out)):resolve(out.trim())))};
const measure=async expr=>{try{const x=JSON.parse(await run(['eval',`JSON.stringify(${expr})`]));return typeof x==='string'?JSON.parse(x):x}catch(error){throw new Error(`DOM measurement failed: ${error.message}`)}};
const server=spawn(process.execPath,['src/server.js'],{env:{...process.env,ROUTER_MINI_PORT:String(port),ROUTER_MINI_DATA_DIR:dataDir,ROUTER_MINI_CHATGPT_OPEN_BROWSER:'0'},stdio:'ignore'});
try{
 for(let i=0;i<60;i++){try{if((await fetch(base)).ok)break}catch{}await wait(200)}
 const db=new DatabaseSync(path.join(dataDir,'router-mini.sqlite')); const now=new Date().toISOString();
 for(const [provider,name] of [['commandcode','main'],['commandcode','backup'],['opencode-go','ocg-main'],['deepseek','ds-key']]) db.prepare('INSERT INTO providers(id,provider,name,auth_type,data,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)').run(`${provider}-${name}`,provider,name,'api_key',JSON.stringify({apiKey:'qa'}),now,now);
 const metas=[['enabled_models',JSON.stringify(['commandcode|glm-5.1','commandcode|glm-4.7','opencode-go|deepseek-v4-flash','opencode-go|kimi-k2.6','deepseek|deepseek-v4-pro'])],['custom_models','{}']]; for(const [k,v] of metas)db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(k,v);
 const put=db.prepare('INSERT INTO combos(id,name,models,created_at,updated_at) VALUES(?,?,?,?,?)');
 put.run('combo-default','default',JSON.stringify(['commandcode/glm-5.1','opencode-go/deepseek-v4-flash@ocg-main','opencode-go/kimi-k2.6','deepseek/deepseek-v4-pro@ds-key']),now,now);
 put.run('combo-creative','creative',JSON.stringify(['deepseek/deepseek-v4-pro','commandcode/glm-5.1']),now,now);
 put.run('combo-fallback','fallback-only',JSON.stringify(['opencode-go/deepseek-v4-flash']),now,now); db.close();
 await run(['set','viewport','1280','900']); await run(['open',base+'/dashboard']);
 if((await run(['snapshot','-i'])).includes('Sign in')){await run(['fill','input[name="password"]','1234']);await run(['click','button.primary']);await wait(400)}
 await run(['goto','--url',base+'/dashboard/combos']);await wait(300);
 const selectors=['.top.page-top','.combo-cards','.combo-card','.combo-card .combo-summary','.combo-card .expand','.combo-card .expand form:first-child','.combo-card .route-picker','.combo-card .route-list','.combo-card .seat-row','.combo-card .seat-add','.combo-card .seat-note','.combo-card .route-pool','.combo-card .combo-save','.combo-card form[data-confirm]','.seat-model .select-trigger','.seat-add-button','.combo-cards>.combo-card:nth-child(2)','.combo-cards>.combo-card:nth-child(3)','.new-combo-trigger','#new-combo'];
 const get=()=>measure(`(function(){let g=s=>{let e=document.querySelector(s);if(!e)return null;let r=e.getBoundingClientRect();return {x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1),bottom:+r.bottom.toFixed(1)}};return {selectors:${JSON.stringify(selectors)}.map(s=>[s,g(s)]),rows:[...document.querySelectorAll('.combo-card[open] .seat-row')].map(e=>{let r=e.getBoundingClientRect();return {x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)}}),doc:{width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight}}})()`);
 for(const [w,h] of [[1280,900],[1024,900],[768,900],[390,844],[900,1600]]){await run(['set','viewport',String(w),String(h)]);await wait(100);if(w===390){await run(['eval','localStorage.clear(); location.reload()']);await wait(200);await run(['goto','--url',base+'/dashboard/combos']);await wait(200)}console.log('SIZE',w,h,JSON.stringify(await get()));}
 mkdirSync('qa-combo',{recursive:true});
 await run(['set','viewport','1280','900']);await run(['screenshot','qa-combo/Light-1280-Expanded.png']);
 await run(['click','.combo-card .select-trigger']);
 console.log('DROPDOWN_OPEN',await measure(`document.querySelector('.combo-card .seat-model').classList.contains('open')`));
 await run(['click','[role="option"]']);await run(['click','.seat-add-button']);
 console.log('ADDED_SEAT',await measure(`document.querySelectorAll('.combo-card .seat-row').length`));
 console.log('QA_PORT',port,'QA_DATA_DIR',dataDir);
}finally{try{await run(['close'])}catch{}server.kill()}
