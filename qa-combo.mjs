#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises'; import { randomInt } from 'node:crypto';
const port=randomInt(21000,29000), dataDir=mkdtempSync(path.join(os.tmpdir(),'router-mini-combo-')), base=`http://127.0.0.1:${port}`, bin='C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe', session=`combo-${process.pid}`;
const run=args=>{const p=spawn(bin,['--session',session,'--init-script',initScript,...args],{stdio:['ignore','pipe','inherit']});let out='';p.stdout.on('data',d=>out+=d);return new Promise((resolve,reject)=>p.on('close',code=>code?reject(new Error(out)):resolve(out.trim())))};
const measure=async expr=>{try{const x=JSON.parse(await run(['eval',`JSON.stringify(${expr})`]));return typeof x==='string'?JSON.parse(x):x}catch(error){throw new Error(`DOM measurement failed: ${error.message}`)}};
const initScript=path.join(dataDir,'init.js'); await import('node:fs').then(({writeFileSync})=>writeFileSync(initScript,'window.prompt=function(){return "renamed-combo"};'));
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
 const selectors=['.top.page-top','.combo-cards','.combo-card','.combo-card .combo-summary','.combo-card .combo-title','.combo-card .combo-rename','.combo-card .expand','.combo-card .route-picker','.combo-card .route-list','.combo-card .seat-row','.combo-card .seat-add','.combo-card .seat-note','.seat-model .select-trigger','.seat-model .select-menu','.seat-add-button','.combo-cards>.combo-card:nth-child(2)','.combo-cards>.combo-card:nth-child(3)','.new-combo-trigger','#new-combo'];
 const get=()=>measure(`(function(){let g=s=>{let e=document.querySelector(s);if(!e)return null;let r=e.getBoundingClientRect();return {x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1),bottom:+r.bottom.toFixed(1)}};return {selectors:${JSON.stringify(selectors)}.map(s=>[s,g(s)]),rows:[...document.querySelectorAll('.combo-card[open] .seat-row')].map(e=>{let r=e.getBoundingClientRect();return {x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)}}),doc:{width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight}}})()`);
 for(const [w,h] of [[1280,900],[1024,900],[768,900],[390,844],[900,1600]]){await run(['set','viewport',String(w),String(h)]);await wait(100);if(w===390){await run(['eval','localStorage.clear(); location.reload()']);await wait(200);await run(['goto','--url',base+'/dashboard/combos']);await wait(200)}console.log('SIZE',w,h,JSON.stringify(await get()));}
 mkdirSync('qa-combo',{recursive:true});
 await run(['set','viewport','1280','900']);
 await run(['screenshot','qa-combo/Light-1280-Expanded.png']);
 await run(['click','.combo-card .seat-model .select-trigger']);
 console.log('DROPDOWN_STATE',JSON.stringify(await measure(`({open:document.querySelector('.seat-model').className,expanded:document.querySelector('.seat-model .select-trigger').getAttribute('aria-expanded'),hidden:document.querySelector('.seat-model .select-menu').hidden,options:document.querySelectorAll('.seat-model [role=option]').length,box:document.querySelector('.seat-model [role=option]').getBoundingClientRect().toJSON()})`)));
 console.log('DROPDOWN_OPEN',JSON.stringify(await get()));
 await run(['screenshot','qa-combo/Light-1280-Dropdown-Open.png']);
 await run(['click','.combo-card .seat-model [role="option"]:not(:disabled)']);
 await run(['click','.combo-card .seat-add-button']);
 console.log('ADDED_SEAT',await measure(`document.querySelector('.combo-card .seat-row').parentElement.children.length`));
 const before=await measure(`[...document.querySelectorAll('.combo-card[open] .seat-row .seat-name b')].map(e=>e.textContent)`);
 await run(['drag','.combo-card[open] .seat-row:nth-child(1) .grip','.combo-card[open] .seat-row:nth-child(2)']);
 console.log('REORDER',JSON.stringify({before,after:await measure(`[...document.querySelectorAll('.combo-card[open] .seat-row .seat-name b')].map(e=>e.textContent)`)}));
 await run(['click','.combo-card[open] .seat-row:first-child button']);
 console.log('REMOVE',await measure(`document.querySelector('.combo-card[open] .route-list').children.length`));
 await run(['eval','window.prompt=function(){return "renamed-combo"}']); await run(['click','.combo-card .combo-rename']); await wait(350); await run(['goto','--url',base+'/dashboard/combos']);
 console.log('RENAME',await measure(`document.querySelector('.combo-title b').textContent`));
 await run(['eval','location.reload()']); await wait(250);
 await run(['click','.new-combo-trigger']);
 console.log('NEW_COMBO_OPEN',await measure(`document.querySelector('#new-combo').open`));
 await run(['click','#new-combo button[formmethod="dialog"]']);
 console.log('NEW_COMBO_DIALOG_CLOSED',await measure(`!document.querySelector('#new-combo').open`));
 for(const [name,w,h,theme,collapsed] of [['Dark-1280-Expanded',1280,900,'dark',false],['Collapsed-1280',1280,900,'light',true],['Light-390',390,844,'light',false],['Dark-390',390,844,'dark',false]]){
   await run(['eval',`localStorage.setItem('router-mini-theme','${theme}');document.documentElement.dataset.theme='${theme}';document.body.classList.toggle('sidebar-compact',${collapsed})`]);
   await run(['set','viewport',String(w),String(h)]);await run(['goto','--url',base+'/dashboard/combos']);await wait(180);
   console.log('VARIANT',name,JSON.stringify(await get()));await run(['screenshot',`qa-combo/${name}.png`]);
 }
 console.log('QA_PORT',port,'QA_DATA_DIR',dataDir);
}finally{try{await run(['close'])}catch{}server.kill()}
