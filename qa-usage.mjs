#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { randomInt } from 'node:crypto';

const port = randomInt(20000, 29000);
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'router-mini-usage-'));
const base = `http://127.0.0.1:${port}`;
const bin = 'C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe';
const session = `usage-${process.pid}`;
const run = (args) => {
  const p = spawn(bin, ['--session', session, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  p.stdout.on('data', (d) => out += d);
  return new Promise((resolve, reject) => p.on('close', (code) => code ? reject(new Error(out)) : resolve(out.trim())));
};
const measure = async (expr) => {
  try {
    const outer = JSON.parse(await run(['eval', `JSON.stringify(${expr})`]));
    const value = typeof outer === 'string' ? JSON.parse(outer) : outer;
    if (!Array.isArray(value) && value === null) throw new Error('Empty browser result');
    return value;
  } catch (error) { throw new Error(`DOM measurement failed: ${error.message}`); }
};
const server = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, ROUTER_MINI_PORT: String(port), ROUTER_MINI_DATA_DIR: dataDir, ROUTER_MINI_CHATGPT_OPEN_BROWSER: '0' }, stdio: 'ignore' });
try {
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base)).ok) break; } catch {} await wait(200); }
  const db = new DatabaseSync(path.join(dataDir, 'router-mini.sqlite'));
  const now = Date.now();
  const groups = [
    ['commandcode', 'glm-5.1', 120, 64200, 2],
    ['opencode-go', 'deepseek-v4-flash', 82, 41000, 3],
    ['deepseek', 'deepseek-v4-pro', 36, 22100, 1],
    ['openrouter', 'kimi-k2.6', 8, 1100, 0],
  ];
  const insert = db.prepare('INSERT INTO usage_log (ts,provider,model,endpoint,status,http_status,prompt_tokens,completion_tokens,ms,error) VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (const [i, [provider, model, count, tokens, errors]] of groups.entries()) {
    for (let j = 0; j < count; j++) {
      const isRecent = j === count - 1;
      const err = isRecent ? [false, true, true, false][i] : j < errors - Number(i === 1 || i === 2);
      const recentCode = [200, 429, 401, 200][i];
      const remaining = isRecent ? 812 : Math.max(1, Math.floor(tokens / count / 5));
      const completion = isRecent ? 240 : Math.max(1, Math.floor(tokens / count - remaining));
      const timestamp = isRecent ? now - [3, 2, 1, 0][i] * 60000 : now - (23 - [0,1,2,3,4,5,6,5,4,3,2,1][j % 12] * 2) * 3600000 - ((j * 7 + i * 11) % 45) * 60000;
      insert.run(new Date(timestamp).toISOString(), provider, model, '/v1/chat/completions', err ? 'error' : 'ok', isRecent ? recentCode : err ? 429 : 200, remaining, completion, 120, err ? 'Rate limited' : null);
    }
  }
  db.close();
  await run(['set', 'viewport', '1280', '900']); await run(['open', base + '/dashboard']);
  if ((await run(['snapshot', '-i'])).includes('textbox "Password"')) { await run(['fill', 'input[name="password"]', '1234']); await run(['click', 'button.primary']); await wait(500); }
  const mockedQuotas = { enabled: true, intervalSeconds: 60, fetchedAt: new Date(now).toISOString(), quotas: [
    { provider: 'commandcode', name: 'Command Code', accounts: [{ label: 'QA', ok: true, quotas: [{ name: 'Credits', isBalance: true, total: 10, used: 6.29, remaining: 3.71, resetAt: new Date(now + 7 * 86400000).toISOString() }] }] },
    { provider: 'opencode-go', name: 'OpenCode Go', accounts: [{ label: 'QA', ok: true, quotas: [{ name: 'Weekly limit', total: 100, used: 43, remaining: 57 }] }] },
    { provider: 'deepseek', name: 'DeepSeek', accounts: [{ label: 'QA', ok: true, quotas: [{ name: 'Balance', isBalance: true, currency: 'USD', total: 1, used: .02, remaining: .98 }] }] },
    { provider: 'openrouter', name: 'OpenRouter', accounts: [{ label: 'QA', ok: true, quotas: [{ name: 'Credits', isBalance: true, total: 2, used: .52, remaining: 1.48 }] }] },
  ] };
  await run(['network', 'route', base + '/dashboard/quotas', '--body', JSON.stringify(mockedQuotas)]);
  await run(['goto', '--url', base + '/dashboard/usage']); await wait(500);
  const query = `Array.from(document.querySelectorAll('.usage-quota-card')).map(e=>{let r=s=>{let b=s.getBoundingClientRect();return {x:+b.x.toFixed(1),y:+b.y.toFixed(1),w:+b.width.toFixed(1),h:+b.height.toFixed(1),bottom:+b.bottom.toFixed(1)}},s=e.querySelector('strong'),m=e.querySelector('meter'),v=getComputedStyle(s),reset=e.querySelector('.quota-reset');return {title:e.querySelector('h3').textContent,status:e.querySelector('small').textContent,text:s.textContent,reset:reset&&r(reset),card:r(e),value:r(s),meter:m&&r(m),scrollHeight:e.scrollHeight,clientHeight:e.clientHeight,whiteSpace:v.whiteSpace,textOverflow:v.textOverflow,color:v.color,opacity:v.opacity,meterColor:m&&getComputedStyle(m).getPropertyValue('accent-color')}})`;
  for (const [w, h] of [[1280, 1300], [390, 844]]) {
    await run(['set', 'viewport', String(w), String(h)]); await wait(200);
    const cards = await measure(query);
    console.log('QUOTA', w, JSON.stringify(cards));
    if (cards.some(c => c.scrollHeight > c.clientHeight || (c.reset && (c.reset.bottom + 2 > c.meter.y || c.value.bottom > c.reset.y)) || c.meter?.bottom > c.card.bottom)) throw new Error('Quota card text/meter overflow');
    if (cards[3].color !== cards[0].color) throw new Error('Connected OpenRouter color differs from active card');
    const file = w === 1280 ? 'qa-usage/Light-1280-Expanded.png' : 'qa-usage/Light-390.png';
    mkdirSync('qa-usage', { recursive: true }); await run(['screenshot', file]);
    if (w === 390) {
      const longName = await measure(`(function(){let c=document.querySelector('.usage-quota-card'),h=c.querySelector('h3');h.textContent='A very long provider name that should ellipsize safely';return {card:c.getBoundingClientRect().toJSON(),scroll:c.scrollHeight,client:c.clientHeight,overflow:getComputedStyle(h).textOverflow}})()`);
      console.log('LONG_NAME', JSON.stringify(longName));
      if (longName.scroll > longName.client) throw new Error('Long provider name overflows quota card');
      await run(['eval', "document.querySelector('.usage-quota-card h3').textContent='Command Code'"]);
    }
  }
  console.log('QA_PORT', port, 'QA_DATA_DIR', dataDir);
} finally {
  try { await run(['close']); } catch {}
  server.kill();
}
