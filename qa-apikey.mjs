#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { randomInt } from 'node:crypto';

const port = randomInt(21000, 29000), dataDir = mkdtempSync(path.join(os.tmpdir(), 'router-mini-apikey-'));
const base = `http://127.0.0.1:${port}`, bin = 'C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe', session = `apikey-${process.pid}`;
const run = args => { const p = spawn(bin, ['--session', session, ...args], { stdio: ['ignore', 'pipe', 'inherit'] }); let out = ''; p.stdout.on('data', d => out += d); return new Promise((resolve, reject) => p.on('close', code => code ? reject(new Error(out)) : resolve(out.trim()))); };
const measure = async expr => { try { const x = JSON.parse(await run(['eval', `JSON.stringify(${expr})`])); return typeof x === 'string' ? JSON.parse(x) : x; } catch (error) { throw new Error(`Measurement failed: ${error.message}`); } };
const server = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dataDir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: '0' }, stdio: 'ignore' });
try {
  for (let i=0; i<60; i++) { try { if ((await fetch(base)).ok) break; } catch {} await wait(200); }
  const db = new DatabaseSync(path.join(dataDir, 'router-mini.sqlite'));
  const now = new Date().toISOString();
  for (const [i, name] of ['pi','omp','opencode'].entries()) db.prepare('INSERT INTO api_keys(id,key_hash,prefix,name,active,created_at) VALUES(?,?,?,?,1,?)').run(`qa-${i}`, `hash-${i}`, ['rm_live_9f2c…','rm_live_3b71…','rm_live_c0e4…'][i], name, now);
  db.close();
  await run(['set','viewport','1280','900']); await run(['open',base+'/dashboard']);
  if ((await run(['snapshot','-i'])).includes('textbox "Password"')) { await run(['fill','input[name="password"]','1234']); await run(['click','button.primary']); await wait(350); }
  await run(['goto','--url',base+'/dashboard/keys']); await wait(250);
  const rects = `(()=>{let r=s=>{let e=document.querySelector(s);if(!e)return null;let b=e.getBoundingClientRect();return{x:+b.x.toFixed(1),y:+b.y.toFixed(1),w:+b.width.toFixed(1),h:+b.height.toFixed(1)}};return {head:r('.key-page-top'),card:r('.key-panel'),rows:[...document.querySelectorAll('.key-row')].map(e=>{let b=e.getBoundingClientRect();return{x:+b.x.toFixed(1),y:+b.y.toFixed(1),w:+b.width.toFixed(1),h:+b.height.toFixed(1)}}),scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth}})()`;
  console.log('PAGE', (await run(['snapshot','-i'])).slice(0,1000));
  await run(['screenshot','qa-apikey/Light-1280-Collapsed.png']);
  await run(['click','button[data-open="new-key"]']);
  console.log('DIALOG',JSON.stringify(await measure(`(()=>{let r=s=>{let b=document.querySelector(s).getBoundingClientRect();return{x:+b.x.toFixed(1),y:+b.y.toFixed(1),w:+b.width.toFixed(1),h:+b.height.toFixed(1)}};return{dialog:r('#new-key'),title:r('#new-key h2'),text:r('#new-key p'),field:r('#new-key input'),actions:r('#new-key .actions'),open:document.querySelector('#new-key').open}})()`)));
  mkdirSync('qa-apikey',{recursive:true}); await run(['screenshot','qa-apikey/Light-Dialog.png']); await run(['click','#new-key button[formmethod="dialog"]']);
  for (const [name,w,h,theme,compact] of [['Light-1280-Expanded',1280,900,'light',false],['Dark-1280-Expanded',1280,900,'dark',false],['Light-1280-Collapsed',1280,900,'light',true],['Dark-1280-Collapsed',1280,900,'dark',true],['Light-390-Collapsed',390,844,'light',true],['Dark-390-Collapsed',390,844,'dark',true]]) {
    await run(['eval',`localStorage.setItem('router-mini-theme','${theme}');document.documentElement.dataset.theme='${theme}';document.body.classList.toggle('sidebar-compact',${compact})`]);
    await run(['set','viewport',String(w),String(h)]); await run(['goto','--url',base+'/dashboard/keys']); await wait(180); if (name.includes('Expanded') || name.includes('390')) await run(['eval',"let r=document.querySelector('.key-row');if(r){let d=r.closest('details');d.open=true;d.querySelector('.key-chevron').textContent='▾'}"]);
    const m=await measure(rects); console.log('VARIANT',name,JSON.stringify(m));
    await run(['screenshot',`qa-apikey/${name}.png`]);
  }
  await run(['set','viewport','1280','900']); await run(['eval',"localStorage.setItem('router-mini-theme','light');document.documentElement.dataset.theme='light';document.body.classList.remove('sidebar-compact')"]); await run(['goto','--url',base+'/dashboard/keys']); await run(['eval',"let r=document.querySelector('.key-row');if(r){let d=r.closest('details');d.open=true;d.querySelector('.key-chevron').textContent='▾'}"]); await run(['click','[data-open="new-key"]']); await wait(120);
  await run(['screenshot','qa-apikey/Light-Dialog-Open.png']); await run(['eval',"localStorage.setItem('router-mini-theme','dark');document.documentElement.dataset.theme='dark'"]); await run(['screenshot','qa-apikey/Dark-Dialog-Open.png']);
  await run(['eval',"localStorage.setItem('router-mini-theme','light');document.documentElement.dataset.theme='light';document.body.classList.remove('sidebar-compact')"]); await run(['goto','--url',base+'/dashboard/keys']); await run(['click','[data-open="new-key"]']); await run(['fill','#new-key input','pi']); await run(['click','#new-key button.primary']); await wait(250); await run(['screenshot','qa-apikey/Light-1280-Banner.png']); await run(['eval',"localStorage.setItem('router-mini-theme','dark');document.documentElement.dataset.theme='dark'"]); await run(['screenshot','qa-apikey/Dark-1280-Banner.png']);
  console.log('QA_PORT',port,'QA_DATA_DIR',dataDir);
} finally { try { await run(['close']); } catch {} server.kill(); }
