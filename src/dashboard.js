import fs from "node:fs";
import { createApiKey, getDashboardSession, isValidPassword, listApiKeys, revokeApiKey, signSession } from "./auth.js";
import { deleteCombo, deleteProvider, getCombo, getMeta, listCombos, listProviders, recentUsage, setCombo, setMeta, setProviderActive, usageSince } from "./db.js";
import { MODEL_CATALOG, PROVIDERS, parseModelRef } from "./catalog.js";
import { QUOTA_PROVIDERS, allQuotas, getQuota } from "./usage.js";
import { API_KEY_PROVIDERS, MANAGED_PROVIDERS, addCustomModel, assertManagedProvider, enabledModels, removeProviderApiKey, setProviderApiKey, setProviderEnabledModels } from "./providerAdmin.js";
import { quotaForAccount } from "./usage.js";
import { errorPayload } from "./errors.js";
import { cooldownLeft, modelCooldownLeft } from "./credentials.js";
import { sameOrigin } from "./net.js";
import { closeChatgptLogins, dashboardReturnOrigin, startChatgptLogin } from "./oauth/chatgpt.js";
import { handleChat, testModel } from "./handlers/chat.js";
import { clientSeenRecently } from "./events.js";

const esc = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const ASSETS = {
  "/dashboard/app.css": ["text/css; charset=utf-8", new URL("./ui/app.css", import.meta.url)],
  "/dashboard/app.js": ["text/javascript; charset=utf-8", new URL("./ui/app.js", import.meta.url)],
};

const LOGO_BODY = `<rect class="logo-tile" x="0" y="0" width="32" height="32" rx="8"/><path class="logo-route" d="M7 25V19a4 4 0 0 1 4-4h10a4 4 0 0 0 4-4V7"/><circle class="logo-accent" cx="7" cy="25" r="3.4"/><circle class="logo-node" cx="16" cy="15" r="2.2"/><circle class="logo-node" cx="25" cy="7" r="3.4"/>`;
const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><style>.logo-tile{fill:#191919}.logo-route{fill:none;stroke:#f2f2f2;stroke-width:2.5;stroke-linecap:round}.logo-node{fill:#f2f2f2}.logo-accent{fill:#f0a550}@media (prefers-color-scheme:dark){.logo-tile{fill:#f2f2f2}.logo-route{stroke:#191919}.logo-node{fill:#191919}.logo-accent{fill:#c9761f}}</style>${LOGO_BODY}</svg>`;

export function handleFavicon(res, pathname) {
  if (pathname === "/favicon.ico") {
    res.writeHead(301, { Location: "/favicon.svg", "Cache-Control": "no-cache" });
    return res.end();
  }
  res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-cache" });
  res.end(FAVICON_SVG);
}

const HOUR = 3_600_000;
const providerName = (id) => PROVIDERS[id]?.name || id || "—";
const clock = (ts) => new Date(ts).toLocaleTimeString("en-GB");
const day = (ts) => new Date(ts).toLocaleDateString("en-US", { dateStyle: "medium" });

const ICONS = {
  rail: "M1 1h11v9H1z M4 5.5h5 M7.5 3.5l2 2-2 2",
  dashboard: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  play: "M8 5l11 7-11 7z",
  provider: "M4 4h16v6H4z M4 14h16v6H4z M7 7h1 M7 17h1",
  usage: "M4 4v16h16 M8 15v-3 M13 15V8 M18 15V5",
  combo: "M3 7h17m-4-4 4 4-4 4 M21 17H4m4-4-4 4 4 4",
  "api-key": "M7.5 21a5.5 5.5 0 1 1 0-11 5.5 5.5 0 0 1 0 11Z M21 2l-9.6 9.6 M15.5 7.5l3 3L22 7l-3-3",
  theme: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 0v18",
  exit: "M11 4H4v16h7 M9 12h12m-5-5 5 5-5 5",
};

const icon = (name) => name === "rail"
  ? `<svg class="nav-icon icon-rail" width="13.5" height="10.5" viewBox="0 0 13 11" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${ICONS.rail}"/></svg>`
  : `<svg class="nav-icon icon-${name}" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${ICONS[name]}"/></svg>`;

const NAV = [
  ["/dashboard", "dashboard", "Dashboard"],
  ["/dashboard/playground", "play", "Playground"],
  ["/dashboard/providers", "provider", "Providers"],
  ["/dashboard/usage", "usage", "Usage"],
  ["/dashboard/combos", "combo", "Combo"],
  ["/dashboard/keys", "api-key", "API key"],
];

const BRAND = '<span class="brand"><svg class="mark" viewBox="0 0 32 32" width="24" height="24" aria-hidden="true" focusable="false">' + LOGO_BODY + '</svg><span class="brand-name">router-mini</span></span>';

function chrome(current) {
  const links = NAV.map(
    ([href, name, label]) =>
      `<a href="${href}" aria-label="${label}" title="${label}"${href === current ? ' aria-current="page"' : ""}>${icon(name)}<span class="nav-label">${label}</span></a>`,
  ).join("");
  return `<header id="chrome"><div class="bar"><div class="sidebar-top">${BRAND}<button id="sidebar-toggle" type="button" aria-controls="dashboard-nav" aria-expanded="true" aria-label="Collapse sidebar" title="Collapse sidebar">${icon("rail")}</button></div><nav id="dashboard-nav" aria-label="Dashboard">${links}</nav><div class="sidebar-divider" aria-hidden="true"></div><div class="theme-control"><button type="button" class="theme-launch" aria-pressed="false" aria-label="Theme" title="Theme">${icon("theme")}<span class="nav-label">Theme</span></button><form method="post" action="/dashboard/logout"><button class="exit" aria-label="Sign out" title="Sign out">${icon("exit")}<span class="nav-label">Sign out</span></button></form></div></div></header>`;
}

const THEME_OPTIONS = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["soft", "Soft neo-brutalism"],
]
  .map(([id, label]) => `<button type="button" class="theme-option" data-theme-choice="${id}"><span class="swatch" aria-hidden="true"></span>${label}</button>`)
  .join("");

const DIALOGS = `<dialog id="themes" aria-labelledby="theme-title"><form method="dialog"><h2 id="theme-title">Appearance</h2><div class="theme-options" role="group" aria-label="Theme options">${THEME_OPTIONS}</div><div class="actions"><button class="primary">Done</button></div></form></dialog><dialog id="confirm-dialog" class="app-dialog" aria-labelledby="confirm-title"><form method="dialog"><h2 id="confirm-title"></h2><p id="confirm-text"></p><div class="actions"><button value="cancel">Cancel</button><button class="primary" id="confirm-ok" value="ok">Confirm</button></div></form></dialog>`;

function page(title, body, { current, flash, head = "" } = {}) {
  const signedIn = Boolean(current);
  return `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · router-mini</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/dashboard/app.css"><script src="/dashboard/app.js"></script>${head}</head><body>${signedIn ? chrome(current) : ""}<main${signedIn ? "" : ' class="signed-out"'}>${body}<output id="result" aria-live="polite"${flash && !flash.ok ? ' class="error"' : ""}>${esc(flash?.message || "")}</output></main>${DIALOGS}</body></html>`;
}

const pageTop = (title, subtitle) => `<div class="top page-top"><h1>${title}</h1><p>${subtitle}</p></div>`;

const QUOTA_MIN_SECONDS = 15;
const QUOTA_MAX_SECONDS = 86_400;

export function providerAttemptScale(buckets) {
  const max = Math.max(0, ...buckets.map((bucket) => bucket.ok + bucket.failed));
  const axisMax = Math.max(18, Math.ceil(max / 3) * 3);
  const step = axisMax / 3;
  return { axis: [axisMax, step * 2, step, 0], axisMax,
    heights: buckets.map(({ ok, failed }) => ({ ok: (ok / axisMax) * 100, failed: (failed / axisMax) * 100 })) };
}
const QUOTA_FALLBACK_SECONDS = 60;

const SKELETON_CARDS = Array.from(
  { length: 4 },
  () =>
    `<div class="quota-card skeleton-card" aria-hidden="true"><span class="skeleton sk-line sk-title"></span><span class="skeleton sk-line"></span><span class="skeleton sk-meter"></span><span class="skeleton sk-line sk-short"></span></div>`,
).join("");
const QUOTA_GRID = `<div class="quota-grid" aria-busy="true">${SKELETON_CARDS}</div>`;

function quotaSettings(db) {
  const enabled = getMeta(db, "quota_enabled") !== "0";
  const raw = Number(getMeta(db, "quota_interval_seconds"));
  const seconds =
    Number.isFinite(raw) && raw >= QUOTA_MIN_SECONDS ? Math.min(QUOTA_MAX_SECONDS, Math.round(raw)) : QUOTA_FALLBACK_SECONDS;
  return { enabled, seconds };
}

function quotaGrid(db) {
  if (!quotaSettings(db).enabled) {
    return `<p class="empty quota-off">Balance checks are off. <a href="/dashboard/providers">Turn them on in Providers</a>.</p>`;
  }
  return QUOTA_GRID;
}


function quotaSettingsForm(db) {
  const { enabled, seconds } = quotaSettings(db);
  return `<div class="quota-controls"><form class="quota-settings" method="post" action="/dashboard/quotas/settings"><input type="hidden" name="back" value="/dashboard/usage"><label><input type="checkbox" name="enabled" value="1"${enabled ? " checked" : ""}> Balance and quota checks</label><label>Refresh every <input type="number" name="interval" value="${seconds}" min="${QUOTA_MIN_SECONDS}" max="${QUOTA_MAX_SECONDS}" step="15" inputmode="numeric" aria-label="Quota refresh period in seconds"> seconds</label><button>Save</button></form><p class="quota-note" id="quota-updated">Cached for ${seconds} seconds, so page loads do not call provider APIs again.</p></div>`;
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(html);
}

function sendData(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

function redirect(res, location) {
  res.writeHead(303, { Location: location });
  res.end();
}

function loginPage(db, message = "") {
  const prefill = isValidPassword(db, "1234") ? ' value="1234"' : "";
  return page(
    "Sign in",
    `<header class="login-header">${BRAND}<button type="button" class="theme-launch" aria-haspopup="dialog">${icon("theme")} Appearance</button></header>
    <div class="login"><h1>Sign in</h1><p>Enter your password to open the dashboard.</p>
    <form method="post" action="/dashboard/login"><label for="secret">Password</label><div class="key-input"><input id="secret" name="password" type="password" required placeholder="Enter your password"${prefill} autocomplete="current-password" autocapitalize="off" spellcheck="false"${message ? ' aria-invalid="true"' : ""}><button type="button" id="key-visibility" aria-controls="secret" aria-label="Show password">Show</button></div><output class="error">${esc(message)}</output><button class="primary">Sign in</button></form></div>`,
  );
}

// Quota checks call the providers; results are cached for the configured period.
const quotaCache = new WeakMap();
const testsRunning = new Set();

const quotaSnapshot = (settings, entry, cached) => ({
  enabled: true,
  intervalSeconds: settings.seconds,
  fetchedAt: entry.at,
  cached,
  quotas: entry.data,
});

async function quotas(db, config, refresh, provider = "all") {
  const settings = quotaSettings(db);
  if (!settings.enabled) {
    return { enabled: false, intervalSeconds: settings.seconds, fetchedAt: null, cached: false, quotas: [] };
  }
  const cached = quotaCache.get(db);
  if (!refresh && cached?.at && Date.now() - cached.at < settings.seconds * 1000) {
    return quotaSnapshot(settings, cached, true);
  }
  if (cached?.pending && provider === "all") return cached.pending;
  const pending = (provider === "all" ? allQuotas(db, config) : getQuota(db, config, provider).then((row) => [row])).then((rows) => {
    const chatgptAccounts = listProviders(db).filter((row) => row.provider === "chatgpt");
    const chatgptQuota = rows.find((quota) => quota.provider === "chatgpt");
    if (chatgptQuota) {
      chatgptQuota.accounts = chatgptAccounts.map((row) => {
        const result = chatgptQuota.accounts?.find((account) => account.label === row.name) || { ok: false, message: "No quota data.", quotas: [] };
        return { ...result, label: row.name };
      });
    }
    for (const quota of rows) {
      if (quota.provider === "chatgpt" || !quota.accounts) continue;
      quota.accounts = quota.accounts.map((account) => {
        const row = listProviders(db).find((item) => item.provider === quota.provider && item.name === account.label);
        if (!row || row.active) return account;
        return { ...account, ok: false, message: "Disabled" };
      });
    }
    const data = rows.map((quota) => ({ ...quota, name: providerName(quota.provider) }));
    if (provider === "all") {
      const entry = { at: Date.now(), data };
      quotaCache.set(db, entry);
      return quotaSnapshot(settings, entry, false);
    }
    // Merge into an existing full result only; a partial cache would hide the other providers.
    const latest = quotaCache.get(db);
    if (latest?.data) latest.data = latest.data.map((row) => (row.provider === provider ? data[0] : row));
    return quotaSnapshot(settings, { at: Date.now(), data }, false);
  });
  if (provider === "all") quotaCache.set(db, { at: cached?.at || 0, data: cached?.data, pending });
  return pending;
}

function streamEvents(events, res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");
  const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 25_000);
  events.on("route", send);
  res.on("close", () => {
    clearInterval(heartbeat);
    events.off("route", send);
  });
}

export async function handleDashboard({ db, config, events }, req, res, url, method, rawBody) {
  const pathname = url.pathname.replace(/(.)\/$/, "$1");
  const host = req.headers.host;

  const asset = ASSETS[pathname];
  if (asset && method === "GET") {
    res.writeHead(200, { "Content-Type": asset[0], "Cache-Control": "no-cache" });
    return res.end(fs.readFileSync(asset[1]));
  }

  const session = getDashboardSession(db, req);

  if (pathname === "/dashboard/login") {
    if (method === "POST") {
      const password = new URLSearchParams(rawBody || "").get("password") || "";
      if (!isValidPassword(db, password)) return sendHtml(res, 401, loginPage(db, "Wrong password."));
      res.setHeader("Set-Cookie", `rm_session=${encodeURIComponent(signSession(db))}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`);
      return redirect(res, "/dashboard");
    }
    if (session) return redirect(res, "/dashboard");
    return sendHtml(res, 200, loginPage(db));
  }

  if (!session) return sendHtml(res, 401, loginPage(db, "Sign in required."));

  if (pathname === "/dashboard/events" && method === "GET") {
    if (!sameOrigin(req, req.socket.localPort)) return sendData(res, 403, errorPayload(403, "Cross-origin requests are not allowed"));
    return streamEvents(events, res);
  }
  if (pathname === "/dashboard/quotas" && method === "GET") {
    const provider = url.searchParams.get("provider") || "all";
    if (provider !== "all" && !QUOTA_PROVIDERS.includes(provider)) return sendData(res, 400, errorPayload(400, "Unknown quota provider"));
    return sendData(res, 200, await quotas(db, config, url.searchParams.get("refresh") === "1" || provider !== "all", provider));
  }
  if (pathname === "/dashboard/quotas/settings" && method === "POST") {
    const params = new URLSearchParams(rawBody || "");
    const interval = Number(params.get("interval"));
    setMeta(db, "quota_enabled", params.get("enabled") === "1" ? "1" : "0");
    setMeta(
      db,
      "quota_interval_seconds",
      String(
        Number.isFinite(interval)
          ? Math.min(QUOTA_MAX_SECONDS, Math.max(QUOTA_MIN_SECONDS, Math.round(interval)))
          : QUOTA_FALLBACK_SECONDS,
      ),
    );
    quotaCache.delete(db);
    const back = ["/dashboard", "/dashboard/providers", "/dashboard/usage"].includes(params.get("back"))
      ? params.get("back")
      : "/dashboard";
    return redirect(res, back);
  }

  if (pathname === "/dashboard/logout" && method === "POST") {
    res.setHeader("Set-Cookie", "rm_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return redirect(res, "/dashboard/login");
  }

  if (pathname === "/dashboard") return dashboardPage(db, events, res, host);
  if (pathname === "/dashboard/playground" && method === "GET") return playgroundPage(db, res, host);
  if (pathname === "/dashboard/playground/chat" && method === "POST") return playgroundChat({ db, config, events }, req, res, rawBody);
  if (pathname === "/dashboard/providers") return providersPage(db, config, res, url, host);
  if (pathname === "/dashboard/providers/chatgpt/connect" && method === "GET") {
    try {
      const authorizeUrl = await startChatgptLogin(db, config, {
        label: url.searchParams.get("label"),
        appPort: req.socket.localPort,
        dashboardOrigin: dashboardReturnOrigin(req, req.socket.localPort),
        launchBrowser: url.searchParams.get("popup") !== "1",
      });
      if (url.searchParams.get("popup") === "1") return sendData(res, 200, { authorizeUrl });
      return redirect(res, `/dashboard/providers?chatgpt_login=${encodeURIComponent(authorizeUrl)}`);
    } catch (error) {
      if (url.searchParams.get("popup") === "1") return sendData(res, 502, { error: error.message });
      return redirect(res, `/dashboard/providers?error=${encodeURIComponent(error.message)}`);
    }
  }
  if (pathname === "/dashboard/providers/chatgpt/cancel" && method === "POST") {
    closeChatgptLogins();
    return redirect(res, "/dashboard/providers?notice=ChatGPT%20login%20cancelled.");
  }
  if (pathname === "/dashboard/providers/chatgpt/remove" && method === "POST") {
    const params = new URLSearchParams(rawBody || "");
    const label = (params.get("label") || "").trim();
    for (const row of listProviders(db).filter((item) => item.provider === "chatgpt" && (!label || item.name === label))) {
      deleteProvider(db, row.id);
    }
    quotaCache.delete(db);
    return redirect(res, `/dashboard/providers?notice=${encodeURIComponent(`Removed ChatGPT${label ? ` account ${label}` : " accounts"}.`)}`);
  }
  if (pathname === "/dashboard/providers/key" && method === "POST") {
    const params = new URLSearchParams(rawBody || "");
    const provider = params.get("provider") || "";
    const label = (params.get("label") || "").trim();
    quotaCache.delete(db);
    try {
      if (params.get("action") === "remove") {
        removeProviderApiKey(db, provider, label);
        return redirect(res, `/dashboard/providers?notice=${encodeURIComponent(`Removed ${provider}${label ? ` account ${label}` : " key"}.`)}`);
      }
      if (params.get("action") === "add" && !label) throw new Error("Account label is required");
      setProviderApiKey(db, provider, params.get("key"), label);
      return redirect(res, `/dashboard/providers?notice=${encodeURIComponent(`Saved ${provider}${label ? ` account ${label}` : " key"}.`)}`);
    } catch (error) {
      return redirect(res, `/dashboard/providers?error=${encodeURIComponent(error.message)}`);
    }
  }
  if (pathname === "/dashboard/providers/models" && method === "POST") {
    const params = new URLSearchParams(rawBody || "");
    const provider = params.get("provider") || "";
    try {
      assertManagedProvider(provider);
      if (params.get("action") === "add") {
        addCustomModel(db, provider, params.get("model"), params.get("label"));
        return redirect(res, `/dashboard/providers?notice=${encodeURIComponent(`Added ${params.get("model")} to ${provider}.`)}`);
      }
      const known = new Set((MODEL_CATALOG[provider] || []).map((entry) => entry[0]));
      setProviderEnabledModels(db, provider, params.getAll("model").filter((model) => known.has(model)));
      return redirect(res, `/dashboard/providers?notice=${encodeURIComponent(`Saved enabled ${provider} models.`)}`);
    } catch (error) {
      return redirect(res, `/dashboard/providers?error=${encodeURIComponent(error.message)}`);
    }
  }
  if (pathname === "/dashboard/providers/test" && method === "POST") {
    if (!sameOrigin(req, req.socket.localPort)) return sendData(res, 403, errorPayload(403, "Cross-origin requests are not allowed"));
    const params = new URLSearchParams(rawBody || "");
    const provider = params.get("provider") || "";
    if (!MANAGED_PROVIDERS.includes(provider)) return sendData(res, 400, { ok: false, message: "Unknown provider." });
    // One test per provider at a time: tests spend real (small) credit.
    if (testsRunning.has(provider)) return sendData(res, 429, { ok: false, message: "A test is already running for this provider." });
    testsRunning.add(provider);
    try {
      const account = params.get("account") || null;
      if (params.get("kind") === "key") {
        if (!API_KEY_PROVIDERS.includes(provider)) return sendData(res, 400, { ok: false, message: "OAuth accounts have no key to test." });
        const row = listProviders(db).find((item) => item.provider === provider && item.name === account);
        if (!row) return sendData(res, 404, { ok: false, message: "Account not found." });
        const started = Date.now();
        const result = await quotaForAccount(config, provider, row, db);
        const message = result.ok ? "Key OK" : /authentication|subscription/i.test(result.message || "") ? "Key rejected" : result.message || "Check failed";
        return sendData(res, 200, { ok: Boolean(result.ok), ms: Date.now() - started, message: message.replace(row.data?.apiKey || "\0", "***") });
      }
      const model = params.get("model") || "";
      if (!(MODEL_CATALOG[provider] || []).some((entry) => entry[0] === model)) return sendData(res, 400, { ok: false, message: "Unknown model." });
      return sendData(res, 200, await testModel({ db, config, provider, model, account }));
    } finally {
      testsRunning.delete(provider);
    }
  }
  if (pathname === "/dashboard/providers/toggle" && method === "POST") {
    const params = new URLSearchParams(rawBody || "");
    const id = params.get("id");
    const provider = params.get("provider");
    quotaCache.delete(db);
    if (id) setProviderActive(db, id, params.get("active") === "1");
    if (provider) for (const row of listProviders(db).filter((row) => row.provider === provider)) setProviderActive(db, row.id, params.get("active") === "1");
    return redirect(res, "/dashboard/providers");
  }
  if (pathname === "/dashboard/usage") return usagePage(db, res, host);
  if (pathname === "/dashboard/combos") return combosPage(db, res, method, rawBody, host);
  if (pathname === "/dashboard/keys") return keysPage(db, res, method, rawBody, host);

  return sendHtml(res, 404, page("Not found", `<h1>Not found</h1><p><a href="/dashboard">Back to the dashboard</a></p>`, { current: pathname, host }));
}

function providerState(rows, id) {
  const matching = rows.filter((row) => row.provider === id);
  if (!matching.length) return id === "chatgpt" ? "Not connected" : "Key required";
  return matching.some((row) => row.active) ? "Connected" : "Disabled";
}

const CLIENT_NODES = ["pi", "omp", "opencode", "other"];
const utcTime = (ts) => new Date(ts).toLocaleTimeString("en-GB", { timeZone: "UTC" });
const GRAPH_HOURS = 24;

const journeyNode = (id, name, sub, extra = "") =>
  `<div class="journey-node${extra}" data-node="${id}"><b>${name}</b><small>${sub}</small></div>`;

// Hourly provider attempts (UTC); the browser shows the last 3, 6 or 24 of them.
function hourlyAttempts(db) {
  const start = Math.floor(Date.now() / HOUR) * HOUR - (GRAPH_HOURS - 1) * HOUR;
  const buckets = Array.from({ length: GRAPH_HOURS }, (_, i) => ({
    hour: new Date(start + i * HOUR).toISOString().slice(11, 13) + ":00",
    ok: 0,
    failed: 0,
  }));
  for (const row of usageSince(db, new Date(start).toISOString())) {
    const bucket = buckets[Math.min(GRAPH_HOURS - 1, Math.floor((Date.parse(row.ts) - start) / HOUR))];
    if (bucket) bucket[row.status === "ok" ? "ok" : "failed"] += 1;
  }
  return buckets;
}

function dashboardPage(db, events, res, host) {
  const rows = listProviders(db);
  // The fallback node is only drawn once an unknown client has actually sent traffic.
  const unknownClient = clientSeenRecently(events, "client");
  const clients = CLIENT_NODES.filter((id) => id !== "other" || unknownClient)
    .map((id) => journeyNode(id, id === "other" ? "client" : id, "Idle", " client-node"))
    .join("");
  const providers = Object.keys(PROVIDERS)
    .map((id) => journeyNode(id, esc(providerName(id)), providerState(rows, id), providerState(rows, id) === "Connected" ? " conn" : ""))
    .join("");
  const activity = recentUsage(db, 7)
    .map((row) => {
      const ok = row.status === "ok";
      return `<li><span class="${ok ? "good" : "error"}" aria-hidden="true">${ok ? "✓" : "×"}</span><div><b>${esc(providerName(row.provider))} <span class="mono">· ${esc(row.http_status)}</span></b><small>${esc(row.model)}${row.account ? ` · @${esc(row.account)}` : ""} · ${ok ? "Succeeded" : "Failed attempt"}</small></div><time datetime="${esc(row.ts)}">${esc(utcTime(row.ts))}</time></li>`;
    })
    .join("");
  const buckets = esc(JSON.stringify(hourlyAttempts(db)));
  const body = `<div class="dashboard-grid">
  <section class="mapbox" aria-labelledby="route-title"><div class="map-head"><h2 id="route-title">Route map</h2><small>API key → Router → Provider</small></div>
  <div class="graph" id="graph" role="group" aria-label="Live routes from clients through router-mini to providers">
  <div class="lane client-lane"><div>${clients}</div></div>
  <div class="lane router-lane">${journeyNode("router", "router-mini", "", " hub")}</div>
  <div class="lane provider-lane"><div>${providers}</div></div>
  </div>
  <div class="map-foot"><p class="route-summary"><output id="route-state" aria-live="polite">Waiting for requests</output> <span id="route-detail"></span></p><small class="mono" id="route-id"></small></div></section>
  <section class="activity" aria-labelledby="activity-title"><div class="section-head"><h2 id="activity-title">Recent activity</h2><a href="/dashboard/usage">Usage <span aria-hidden="true">↗</span></a></div><ol id="activity">${activity}</ol>${activity ? "" : `<p id="activity-empty" class="empty-copy">No requests yet.</p>`}</section>
  </div>
  <section class="quota-section dashboard-quota" aria-labelledby="dashboard-quotas"><div class="section-head"><h2 id="dashboard-quotas">Provider limits &amp; balances</h2><a href="/dashboard/providers">Providers <span aria-hidden="true">↗</span></a></div>${quotaGrid(db)}</section>
  <section class="traffic" aria-labelledby="traffic-title"><div class="section-head"><div><h2 id="traffic-title">Provider attempts</h2><p id="traffic-summary"></p></div><label>Period <div class="custom-select" id="chart-period" data-value="6" aria-label="Period"><input type="hidden" value="6"><button type="button" class="select-trigger" aria-haspopup="listbox" aria-expanded="false">Last 6 hours</button><div class="select-menu" role="listbox" hidden><button type="button" role="option" data-value="6" aria-selected="true">Last 6 hours</button><button type="button" role="option" data-value="3" aria-selected="false">Last 3 hours</button><button type="button" role="option" data-value="24" aria-selected="false">Last 24 hours</button></div></div></label></div><div id="traffic-bars" data-buckets="${buckets}"></div></section>`;
  return sendHtml(res, 200, page("Dashboard", body, { current: "/dashboard", host }));
}

// One provider as the legacy <details> block. Kept as a function so the page can place ChatGPT and the API-key providers separately.
function renderProviderDetails(id, rows, quotaOn, db) {
    const matching = rows.filter((row) => row.provider === id);
    const oauth = id === "chatgpt";
    const name = esc(providerName(id));
    const keyed = API_KEY_PROVIDERS.includes(id) || oauth;
    const untilLeft = (value) => Math.max(0, Number(value) - Date.now());
    const limitLeft = (row) => Math.max(cooldownLeft(row), ...Object.values(row.data?.modelCooldowns || {}).map(untilLeft));
    const cooldownText = (ms) => {
      const min = Math.ceil(ms / 60000);
      return min > 0 && min <= 1440 ? `Cooldown ${min}m` : "Active";
    };
    const modelCool = (model) => {
      const ms = Math.max(
        modelCooldownLeft(id, model),
        ...matching.flatMap((row) =>
          Object.entries(row.data?.modelCooldowns || {})
            .filter(([name]) => name === model)
            .map(([, until]) => untilLeft(until)),
        ),
      );
      const text = cooldownText(ms);
      return text === "Active" ? "" : ` <small class="cool">${text.toLowerCase()}</small>`;
    };
    const wait = (row) => {
      if (!row.active) return row.data?.needsReconnect ? "Reconnect" : "Disabled";
      return cooldownText(limitLeft(row));
    };
    const llmModels = (MODEL_CATALOG[id] || []).filter((entry) => (entry[4] || "llm") === "llm");
    const visibleLimit = oauth || id === "deepseek" ? 4 : Infinity;
    const shownModels = llmModels.slice(0, visibleLimit);
    const modelCount = llmModels.length;
    const accountRows = matching
      .map(
        (row) =>
          `<div class="account-row" data-test-account="${esc(row.name)}" tabindex="0" title="Use this account for model tests" aria-pressed="false"><b class="account-label">${oauth ? "" : "@"}${esc(row.name)}</b><span class="account-status ${wait(row) === "Active" ? "active" : wait(row).startsWith("Cooldown") ? "cooldown" : wait(row) === "Disabled" ? "disabled" : "reconnect"}"><span class="account-status-text">${wait(row)}</span></span>${oauth ? `<span class="account-email">${esc(row.data?.email || "OAuth")}</span>` : ""}<span data-account-quota="${id}|${esc(row.name)}" class="quota-cell"${oauth && row.data?.email ? ` title="${esc(row.data.email)}"` : ""}>${quotaOn ? "…" : ""}</span><div class="account-actions">${oauth ? "" : `<button type="button" class="mini" data-test="key" data-provider="${id}" data-account="${esc(row.name)}">Test key</button>`}<form method="post" action="${oauth ? "/dashboard/providers/chatgpt/remove" : "/dashboard/providers/key"}" data-confirm="Remove account “${oauth ? "" : "@"}${esc(row.name)}”?" data-confirm-text="This removes the saved ${oauth ? "sign-in" : "key"} for this account." data-confirm-button="Remove"><input type="hidden" name="provider" value="${id}"><input type="hidden" name="action" value="remove"><input type="hidden" name="label" value="${esc(row.name)}"><button class="danger mini">Remove</button></form></div>${oauth ? "" : '<span class="test-out" role="status"></span>'}</div>`,
      )
      .join("");
    const accounts = keyed
      ? `<div class="account-list">${accountRows || '<p class="accounts-empty">No accounts yet.</p>'}</div>${oauth ? `<form class="account-add" data-chatgpt-connect method="get" action="/dashboard/providers/chatgpt/connect"><label>Label</label><input name="label" required maxlength="40" placeholder="e.g. luna-main"><button class="primary">Connect ChatGPT</button>${matching.some((row) => !row.active && row.data?.needsReconnect) ? '<small class="reconnect-hint">Connect again with the same label to replace this account.</small>' : ""}</form>` : ""}`
      : "";
    const enabledSet = enabledModels(db);
    const modelRows = shownModels
      .map(
        ([model, label]) =>
          `<div class="mrow" data-model-search="${esc(`${model} ${label}`.toLowerCase())}" title="${esc(model)}"><input type="checkbox" name="model" value="${esc(model)}" aria-label="Enable ${esc(label)}" title="Tick to show in Combo"${enabledSet.has(`${id}|${model}`) ? " checked" : ""}><span class="mname">${esc(model)}${modelCool(model)}</span><span class="test-cell"><button type="button" class="model-test" title="Test sends one short real request, a few tokens of credit." data-test="model" data-provider="${id}" data-model="${esc(model)}"${matching.length ? "" : " disabled"}>Test</button></span><span class="test-out" role="status"></span></div>`,
      )
      .join("");
    const enabledCount = shownModels.filter(([model]) => enabledModels(db).has(`${id}|${model}`)).length;
    const totalModels = shownModels.length;
    const hiddenModelInputs = visibleLimit === Infinity ? "" : llmModels.slice(visibleLimit).map(([model]) => `<input type="checkbox" name="model" value="${esc(model)}" hidden${enabledModels(db).has(`${id}|${model}`) ? " checked" : ""}>`).join("");
    const subtitle = oauth && !matching.length ? "OAuth · Not connected" : oauth ? `OAuth · ${matching.length} ${matching.length === 1 ? "account" : "accounts"} · ${enabledCount} of ${totalModels} models enabled` : matching.length ? `API key · ${matching.length} ${matching.length === 1 ? "account" : "accounts"} · ${enabledCount} of ${totalModels} models enabled` : "API key · No accounts yet";
    const risk = oauth ? '<p class="chatgpt-risk">Uses a private ChatGPT endpoint. It may change or be blocked.</p>' : "";
    const modelsSection = keyed && (oauth || matching.length)
      ? `<form class="models-form" method="post" action="/dashboard/providers/models"><input type="hidden" name="provider" value="${id}"><div class="models-head"><b class="models-label">Models</b><b class="models-count">${enabledCount} of ${totalModels} enabled</b><div class="models-tools"><input class="model-filter" type="search" placeholder="Filter ${modelCount} models" aria-label="Filter ${modelCount} models"></div></div>${hiddenModelInputs}<div class="mgrid">${modelRows}</div></form>${risk}${!oauth ? `<form class="model-add" method="post" action="/dashboard/providers/models"><input type="hidden" name="provider" value="${id}"><input type="hidden" name="action" value="add"><input name="model" required maxlength="100" placeholder="Add model by id (not in the catalog yet), e.g. vendor/model-name"><button class="primary">Add model</button></form>` : ""}`
      : "";
    const anyActive = matching.some((row) => row.active);
    const toggle = matching.length
      ? `<form method="post" action="/dashboard/providers/toggle"><input type="hidden" name="provider" value="${id}"><input type="hidden" name="active" value="${anyActive ? "0" : "1"}"><button>${anyActive ? "Disable provider" : "Enable provider"}</button></form>`
      : "";
    const accountsContent = matching.length || oauth ? accounts : `<p class="empty-accounts">API key · No accounts yet</p><p class="no-account-note">No account connected. Add an API key to load this provider's models and enable them for Combo.</p>`;
    const addForm = oauth ? "" : `<div class="account-form" hidden><form class="account-add" method="post" action="/dashboard/providers/key"><input type="hidden" name="provider" value="${id}"><input type="hidden" name="action" value="add"><label>Label<input name="label" required maxlength="40" placeholder="e.g. cmc2"></label><label>API key<input type="password" name="key" required placeholder="Paste key" autocomplete="new-password"></label><button type="reset" data-provider-cancel>Cancel</button><button class="primary">Add account</button></form></div>`;
    const bodyQuota = `${quotaOn ? `<span data-quota="${id}" class="skeleton sk-inline" aria-label="Loading quota"></span>` : `<span data-quota="${id}">off</span>`}`;
    const headerAdd = oauth ? "" : `<button class="pc-add" type="button" data-provider-add="${id}" aria-expanded="false">Add account</button>`;
    const header = `<header class="pc-head"><div class="pc-title"><b class="pc-title-text">${oauth ? "ChatGPT" : name}</b><small class="pc-subtitle">${subtitle}</small></div>${headerAdd}${bodyQuota}</header>`;
    return `<section data-provider-card="${id}" class="provider-card${oauth ? " oauth-provider" : " api-provider"}">${header}<div class="pc-body"><div class="expand-head"><small>Aliases: ${esc(PROVIDERS[id].aliases.join(", "))}</small>${toggle}</div>${accountsContent}${addForm}${modelsSection}</div></section>`;
}

export function providersPage(db, _config, res, url, host) {
  const chatgptLogin = url.searchParams.get("chatgpt_login");
  if (chatgptLogin) {
    let callback = "http://localhost:1455/auth/callback";
    try {
      callback = new URL(chatgptLogin).searchParams.get("redirect_uri") || callback;
    } catch { /* use the registered default */ }
    const waiting = `<div class="top"><div><h1>Providers</h1><p>Model connections and quotas.</p></div></div>
  <section class="panel chatgpt-wait" aria-label="ChatGPT login in progress"><div class="chatgpt-card-head"><div><h2>ChatGPT</h2><p>OAuth · Waiting for sign-in</p></div></div>
  <div class="chatgpt-wait-row"><span class="badge waiting">Waiting</span><div><b>Finish signing in to OpenAI in the browser tab that just opened.</b><small>This page updates automatically. Local callback ${esc(callback)}.</small></div><form method="post" action="/dashboard/providers/chatgpt/cancel"><button class="mini">Cancel</button></form></div>
  <p><a class="chatgpt-open-link" href="${esc(chatgptLogin)}" target="_blank" rel="noopener">Open login page</a></p>
  <p class="chatgpt-risk">Uses a private ChatGPT endpoint. It may change or be blocked.</p></section>`;
    return sendHtml(res, 200, page("Providers", waiting, { current: "/dashboard/providers", host, head: '<meta http-equiv="refresh" content="10">' }));
  }
  const rows = listProviders(db);
  const quotaOn = quotaSettings(db).enabled;
  const ids = Object.keys(PROVIDERS);
  const oauthHtml = ids.includes("chatgpt") ? renderProviderDetails("chatgpt", rows, quotaOn, db) : "";
  const chatgpt = oauthHtml;
  const apiProviders = ids.filter((id) => id !== "chatgpt").map((id) => renderProviderDetails(id, rows, quotaOn, db)).join("");
  const notice = url.searchParams.get("notice");
  const error = url.searchParams.get("error");
  const banner = notice || error ? `<p class="flash-banner ${notice ? "ok" : "error"}" role="status">${esc(notice || error)}</p>` : "";
  const body = `${pageTop("Providers", "Connect accounts and choose which models are available in Combo.")}
  ${banner}

  ${chatgpt ? `<section class="providers-oauth"><h2 class="chatgpt-section-label">ChatGPT (OAuth)</h2><div class="provider-cards">${chatgpt}</div></section>` : ""}
  <h2 class="subhead providers-heading">API-key providers</h2><div class="provider-cards">${apiProviders}</div>`;
  return sendHtml(res, 200, page("Providers", body, { current: "/dashboard/providers", host }));
}

const PLAYGROUND_EFFORT = [
  ["", "Default"],
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
];

function defaultPlaygroundModel(db) {
  const combo = listCombos(db).find((item) => item.models.length);
  if (combo) return combo.name;
  const enabled = enabledModels(db);
  for (const [id, provider] of Object.entries(PROVIDERS)) {
    const alias = provider.aliases.at(-1) || id;
    const model = (MODEL_CATALOG[id] || []).find(
      (entry) => (entry[4] || "llm") === "llm" && enabled.has(`${id}|${entry[0]}`),
    );
    if (model) return `${alias}/${model[0]}`;
  }
  return "";
}

function playgroundModelOptions(db) {
  const combos = listCombos(db).filter((combo) => combo.models.length).map((combo) => combo.name);
  const models = Object.entries(PROVIDERS)
    .flatMap(([id, provider]) => {
      const alias = provider.aliases.at(-1) || id;
      return (MODEL_CATALOG[id] || [])
        .filter((entry) => (entry[4] || "llm") === "llm")
        .map(([model, name]) => ({ value: `${alias}/${model}`, label: `${name} · ${model}`, group: provider.name }));
    });
  const preferred = defaultPlaygroundModel(db);
  const option = (value, label) =>
    `<button type="button" role="option" data-value="${esc(value)}" aria-selected="${value === preferred}">${esc(label)}</button>`;
  const groups = preferred
    ? []
    : [`<button type="button" role="option" data-value="" aria-selected="true" disabled>No model configured — add a key and enable a model in Providers</button>`];
  if (combos.length) groups.push(`<div role="group" aria-label="Combos">${combos.map((name) => option(name, `Combo · ${name}`)).join("")}</div>`);
  for (const [group, list] of Map.groupBy(models, (model) => model.group)) {
    groups.push(`<div role="group" aria-label="${esc(group)}">${list.map((model) => option(model.value, model.label)).join("")}</div>`);
  }
  return groups.join("");
}

function playgroundPage(db, res, host) {
  const effortControls = PLAYGROUND_EFFORT.map(([value, label]) => `<label class="effort-option"><input type="radio" name="effort-choice" aria-pressed="${value === "default"}" value="${value}"${value === "default" ? " checked" : ""}><span>${label}</span></label>`).join("");
  const body = `<div class="top page-top playground-page-top"><h1>Playground</h1><p>Send one prompt through the router and watch the streamed answer.</p></div>
  <div class="playground-layout"><section class="panel playground"><h2>Prompt</h2><form id="playground-form">
  <div class="playground-controls"><label>Model or combo<div class="custom-select" id="playground-model" data-name="model" data-value="${esc(defaultPlaygroundModel(db))}" aria-label="Model or combo"><button type="button" class="select-trigger" aria-haspopup="listbox" aria-expanded="false">${esc(defaultPlaygroundModel(db) ? `Combo · ${defaultPlaygroundModel(db)}` : "No model configured — add a key and enable a model in Providers")}</button><div class="select-menu" role="listbox" hidden>${playgroundModelOptions(db)}</div><input type="hidden" name="model" value="${esc(defaultPlaygroundModel(db))}"></div></label><fieldset class="effort-field"><legend>Effort</legend><div class="effort-segments">${effortControls}</div><input type="hidden" id="playground-effort" name="effort" value=""></fieldset></div>
  <label class="prompt-field" for="playground-prompt">Prompt</label><textarea id="playground-prompt" name="prompt" rows="5" required placeholder="Ask anything…">Compare two model routes and explain the fallback order.</textarea>
  <div class="actions"><button class="primary" type="submit">Send</button><button type="button" id="playground-stop" hidden>Stop</button></div>
  </form></section>
  <section class="answer-panel" id="playground-result" hidden aria-live="polite"><div class="answer-head"><h2>Answer</h2><span class="pill mono" id="playground-status" hidden></span></div>
  <div class="skeleton-lines" id="playground-skeleton" hidden aria-hidden="true"><span class="skeleton sk-line"></span><span class="skeleton sk-line"></span><span class="skeleton sk-line sk-short"></span></div>
  <pre class="answer-text" id="playground-answer"></pre>
  <dl class="playground-meta"><div><dt>Provider</dt><dd id="meta-provider">—</dd></div><div><dt>Fallback</dt><dd id="meta-fallback">—</dd></div><div><dt>Latency</dt><dd id="meta-latency">—</dd></div><div><dt>Tokens</dt><dd id="meta-tokens">—</dd></div></dl></section></div>`;
  return sendHtml(res, 200, page("Playground", body, { current: "/dashboard/playground", host }));
}

async function playgroundChat(ctx, req, res, rawBody) {
  let input;
  try {
    input = JSON.parse(rawBody || "{}");
  } catch {
    return sendData(res, 400, errorPayload(400, "Invalid JSON body"));
  }
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) return sendData(res, 400, errorPayload(400, "Prompt is required"));
  if (prompt.length > 20_000) return sendData(res, 400, errorPayload(400, "Prompt is too long (20000 characters max)"));
  const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : defaultPlaygroundModel(ctx.db);
  if (!model) return sendData(res, 400, errorPayload(400, "No model configured: add a key and enable a model in Providers"));
  const effort = ["low", "medium", "high"].includes(input.effort) ? input.effort : "";
  const body = {
    model,
    stream: true,
    messages: [{ role: "user", content: prompt }],
    ...(effort ? { reasoning_effort: effort } : {}),
  };
  return handleChat(ctx, req, res, JSON.stringify(body), {
    onMeta: (info) => {
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify({ router_mini: { ...info, providerName: providerName(info.provider) } })}\n\n`);
    },
  });
}

const compact = (n) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);

// Every hour is a focusable column, so hover, keyboard focus and tap all open the same CSS tooltip.
function lineChart(title, values, labels, unit) {
  const max = Math.max(...values) || 1;
  const x = (i) => (i / (values.length - 1)) * 100;
  const y = (v) => 5 + (1 - v / max) * 90;
  const ticks = [max, max / 2, 0];
  const guides = ticks.map((t) => `<i class="guide" style="top:${y(t)}%"></i><span class="y-tick" style="top:${y(t)}%">${compact(t)}${unit === "%" ? "%" : ""}</span>`).join("");
  const line = values.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  const dots = values.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="0.65"/>`).join("");
  const points = values
    .map((v, i) => {
      const next = `${String((Number(labels[i].slice(0, 2)) + 1) % 24).padStart(2, "0")}${labels[i].slice(2)}`;
      const tip = `${labels[i]}–${next} · ${unit === "%" ? `${v}%` : `${v.toLocaleString("en-US")} ${unit}`}`;
      return `<span class="point${i < 6 ? " start" : i > 17 ? " end" : ""}" style="left:${x(i)}%" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}"><i style="top:${y(v)}%"></i></span>`;
    })
    .join("");
  const hours = [0, 6, 12, 18, 23].map((i) => `<span style="left:${x(i)}%">${labels[i]}</span>`).join("");
  return `<figure class="chart line-chart"><figcaption><h2>${title}</h2></figcaption><div class="plot" role="group" aria-label="${title} by hour"><div class="plot-area">${guides}<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${line}"/>${dots}</svg>${points}</div><div class="x-axis" aria-hidden="true">${hours}</div></div></figure>`;
}

function usagePage(db, res, host) {
  // Last 24 clock hours, including the running one.
  const start = Math.floor(Date.now() / HOUR) * HOUR - 23 * HOUR;
  const buckets = Array.from({ length: 24 }, () => ({ tokens: 0, requests: 0, failed: 0 }));
  const groups = new Map();
  const byProvider = new Map();
  for (const row of usageSince(db, new Date(start).toISOString())) {
    const tokens = (row.prompt_tokens || 0) + (row.completion_tokens || 0);
    const failed = row.status === "ok" ? 0 : 1;
    const bucket = buckets[Math.min(23, Math.floor((Date.parse(row.ts) - start) / HOUR))];
    const key = `${row.provider} ${row.model}`;
    const group = groups.get(key) || { provider: row.provider, model: row.model, requests: 0, tokens: 0, failed: 0 };
    groups.set(key, group);
    for (const target of [bucket, group]) {
      target.tokens += tokens;
      target.requests += 1;
      target.failed += failed;
    }
    byProvider.set(row.provider, (byProvider.get(row.provider) || 0) + 1);
  }
  const total = (key) => buckets.reduce((sum, bucket) => sum + bucket[key], 0);
  const requests = total("requests");
  const failed = total("failed");
  const labels = buckets.map((_, i) => clock(start + i * HOUR).slice(0, 5));
  const percent = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
  const bars = Object.keys(PROVIDERS)
    .map((id) => {
      const count = byProvider.get(id) || 0;
      return count ? `<li><span>${esc(providerName(id))}</span><div class="bar-track" aria-hidden="true"><i style="width:${percent(count, Math.max(...byProvider.values()))}%"></i></div><b>${count}</b></li>` : "";
    })
    .join("");
  const groupRows = [...groups.values()]
    .sort((a, b) => b.requests - a.requests)
    .map(
      (g) =>
        `<div class="row usage-group-row" role="row"><span role="cell"><b>${esc(providerName(g.provider))} · <wbr>${esc(g.model)}</b></span><span role="cell">${g.requests}</span><span role="cell">${compact(g.tokens)}</span><span role="cell">${g.failed}</span></div>`,
    )
    .join("");
  const recent = recentUsage(db, 50)
    .slice(0, 4)
    .map((row) => {
      const ok = row.status === "ok";
      const tokens = `${Number(row.prompt_tokens || 0).toLocaleString("en-US")} in · ${Number(row.completion_tokens || 0).toLocaleString("en-US")} out`;
      return `<details class="usage-request"><summary class="row"><span><b>${esc(providerName(row.provider))} · ${esc(row.model)}</b><small>${esc(clock(row.ts))}</small></span><span class="usage-tokens">${tokens}</span><span class="usage-result ${ok ? "ok" : "failed"}">${esc(row.http_status)} ${ok ? "OK" : "Error"}</span><span class="chev" aria-hidden="true">▸</span></summary><div class="expand"><p>${esc(row.endpoint)} · ${esc(row.ms)} ms · ${esc(day(row.ts))}</p>${row.error ? `<p>${esc(row.error)}</p>` : ""}</div></details>`;
    })
    .join("");
  const errorRates = buckets.map((b) => percent(b.failed, b.requests));
  const body = `<div class="usage-page"><div class="top page-top usage-page-top"><h1>Usage</h1><p>Last 24 hours, hourly, local time</p></div>
  <div class="metrics usage-metrics" aria-label="Usage totals"><div class="metric"><small>Tokens</small><b>${compact(total("tokens"))}</b><small>input and output</small></div><div class="metric"><small>Requests</small><b>${requests}</b><small>every fallback attempt counts</small></div><div class="metric"><small>Error rate</small><b>${percent(failed, requests)}%</b><small>${failed} failed requests</small></div></div>
  <div class="charts usage-charts">${lineChart("Tokens over time", buckets.map((b) => b.tokens), labels, "tokens")}${lineChart("Requests over time", buckets.map((b) => b.requests), labels, "requests")}<figure class="chart"><figcaption><h2>Requests by provider</h2></figcaption><ol class="provider-bars">${bars}</ol></figure>${lineChart("Error rate over time (%)", errorRates, labels, "%")}</div>
  <section class="quota-section dashboard-quota usage-quota"><h2 class="usage-section-title">Provider limits &amp; balances</h2>${quotaSettingsForm(db)}${quotaGrid(db)}</section>
  <section class="usage-section"><div class="usage-table" role="table" aria-label="Usage by provider and model"><h2 class="usage-section-title">Provider and model</h2><div class="row labels" role="row"><span role="columnheader">Provider / model</span><span role="columnheader">Requests</span><span role="columnheader">Tokens</span><span role="columnheader">Errors</span></div>${groupRows || `<p class="empty">No requests in the last 24 hours.</p>`}</div></section>
  <section class="usage-section"><div class="panel usage-recent"><h2 class="usage-section-title">Recent requests</h2><p class="usage-recent-note">Last 50. Select a row for endpoint, duration, date and error message.</p>${recent || `<p class="empty">No requests yet.</p>`}</div></section>
  </div>`;
  return sendHtml(res, 200, page("Usage", body, { current: "/dashboard/usage", host }));
}

const seatInfo = (seat) => {
  const ref = parseModelRef(seat);
  return { model: ref?.model || seat, provider: providerName(ref?.provider) };
};
// Route picker: the ordered list is built by app.js from the hidden "models" field (one route per line);
// the pool lists every catalog model per provider, and per account for providers with several accounts.
function modelOrder(db, models) {
  const rows = listProviders(db).filter((row) => row.active);
  const enabled = enabledModels(db);
  const groups = Object.entries(PROVIDERS).flatMap(([id, provider]) => {
    const alias = provider.aliases.at(-1) || id;
    const llm = (MODEL_CATALOG[id] || []).filter((entry) => (entry[4] || "llm") === "llm" && enabled.has(`${id}|${entry[0]}`));
    const accounts = rows.filter((row) => row.provider === id);
    const variants = [{ title: provider.name, suffix: "" }, ...(accounts.length > 1 ? accounts.map((row) => ({ title: `${provider.name} · ${row.name}`, suffix: `@${row.name}` })) : [])];
    return variants.map(({ title, suffix }) => {
      const items = llm
        .map(([model, label]) => `<label class="route-option"><input type="checkbox" data-route="${esc(`${alias}/${model}${suffix}`)}" data-label="${esc(label)}" data-provider="${esc(provider.name)}"><span>${esc(label)}</span><small>${esc(model)}</small></label>`)
        .join("");
      return `<details class="route-group"><summary>${esc(title)} <small>${llm.length} models${suffix ? " · this account only" : " · accounts in order"}</small></summary><div>${items}</div></details>`;
    });
  });
  return `<div class="route-picker"><input type="hidden" name="models" value="${esc(models.join("\n"))}"><ol class="route-list" aria-label="Model seats"></ol><div class="seat-add"><div class="custom-select seat-model" data-value="" aria-label="Choose an enabled model"><button type="button" class="select-trigger" aria-haspopup="listbox" aria-expanded="false">Choose an enabled model</button><div class="select-menu" role="listbox" hidden></div><input type="hidden" value=""></div><button type="button" class="primary seat-add-button">Add seat</button></div><p class="seat-note">A seat in cooldown is skipped unless it is the last one. Pin a seat to an account with model@label.</p><div class="route-pool">${groups.join("")}</div></div>`;
}

function combosPage(db, res, method, rawBody, host) {
  let flash = null;
  let editedCombo;
  if (method === "POST") {
    const params = new URLSearchParams(rawBody || "");
    const name = (params.get("name") || "").trim();
    try {
      if (params.get("action") === "rename") {
        const newName = (params.get("newName") || "").trim();
        if (!name || !newName) throw new Error("Combo name is required.");
        if (listCombos(db).some((combo) => combo.name === newName && combo.name !== name)) throw new Error(`A combo named ${newName} already exists.`);
        const combo = getCombo(db, name);
        if (!combo) throw new Error(`Combo ${name} was not found.`);
        db.prepare("UPDATE combos SET name = ?, updated_at = ? WHERE id = ?").run(newName, new Date().toISOString(), combo.id);
        flash = { ok: true, message: `Renamed combo ${name} to ${newName}.` };
      } else if (params.get("action") === "delete") {
        if (name) deleteCombo(db, name);
        flash = { ok: true, message: `Deleted combo ${name}.` };
      } else if (params.get("action") === "create") {
        // never overwrite: an existing combo keeps its seats
        if (!name) throw new Error("Combo name is required.");
        if (getCombo(db, name)) throw new Error(`A combo named ${name} already exists.`);
        setCombo(db, name, []);
        flash = { ok: true, message: `Created combo ${name}.` };
      } else {
        editedCombo = name;
        const models = (params.get("models") || "")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
        if (!name || (models.length === 0 && !getCombo(db, name))) throw new Error("Combo name and at least one model are required.");
        for (const model of models) {
          if (!parseModelRef(model)) throw new Error(`Invalid model seat: ${model}`);
        }
        setCombo(db, name, models);
        flash = { ok: true, message: `Saved combo ${name} with ${models.length} models.` };
      }
    } catch (error) {
      flash = { ok: false, message: error.message };
    }
  }

  const combos = listCombos(db)
    .sort((a, b) => Number(b.name === "default") - Number(a.name === "default") || a.name.localeCompare(b.name))
    .map((combo, index) => {
      const name = esc(combo.name);
      return `<details class="combo-card" name="combo-list"${(editedCombo ? combo.name === editedCombo : index === 0) ? " open" : ""}><summary class="combo-summary"><span class="combo-chevron" aria-hidden="true">▸</span><span class="combo-title"><b>${name}</b><small>${combo.models.length} ${combo.models.length === 1 ? "seat" : "seats"} · ${esc(combo.models.map((seat) => { const info = seatInfo(seat); return `${info.model}${seat.includes("@") ? `@${seat.split("@").at(-1)}` : ""}`; }).join(" → "))}</small></span><span class="combo-actions"><button type="button" class="combo-rename" data-combo-rename="${name}">Rename</button><button type="button" class="combo-remove" data-combo-delete="${name}">Delete</button></span></summary><div class="expand"><form method="post" action="/dashboard/combos"><input type="hidden" name="name" value="${name}">${modelOrder(db, combo.models)}<div class="actions"><button type="submit" class="primary">Save seats</button></div></form><form method="post" action="/dashboard/combos" data-confirm="Delete combo “${name}”?" data-confirm-text="This removes the combo and its seat order. Providers and accounts are not changed." data-confirm-button="Delete combo"><input type="hidden" name="name" value="${name}"><input type="hidden" name="action" value="delete"></form></div></details>`;
    })
    .join("");
  const body = `${pageTop("Combo", "Each combo is an ordered list of model seats.")}
  <div class="combo-cards">${combos || `<p class="empty">No combos yet.</p>`}</div>
  <button type="button" class="new-combo-trigger" data-open="new-combo">+ New combo</button>
  <dialog id="rename-combo" class="app-dialog" aria-labelledby="rename-combo-title"><form method="post" action="/dashboard/combos"><h2 id="rename-combo-title">Rename combo</h2><p>Enter a new name for this combo.</p><input type="hidden" name="action" value="rename"><input type="hidden" name="name"><label>Combo name <input name="newName" required></label><div class="actions"><button formmethod="dialog" formnovalidate>Cancel</button><button class="primary">Save</button></div></form></dialog>
  <dialog id="new-combo" class="app-dialog" aria-labelledby="new-combo-title"><form method="post" action="/dashboard/combos"><h2 id="new-combo-title">New combo</h2><p>Add model seats after you create it.</p><input type="hidden" name="action" value="create"><label>Combo name <input name="name" required placeholder="e.g. creative"></label><div class="actions"><button formmethod="dialog" formnovalidate>Cancel</button><button class="primary">Create</button></div></form></dialog>`;
  return sendHtml(res, 200, page("Combo", body, { current: "/dashboard/combos", host, flash }));
}

function keysPage(db, res, method, rawBody, host) {
  let newKey = null;
  let flash = null;
  if (method === "POST") {
    const params = new URLSearchParams(rawBody || "");
    if (params.get("action") === "revoke") {
      revokeApiKey(db, params.get("id") || "");
      flash = { ok: true, message: "Key revoked." };
    } else {
      newKey = createApiKey(db, (params.get("name") || "dashboard").trim() || "dashboard");
    }
  }
  const rows = listApiKeys(db)
    .map((row) => {
      const action = row.active
        ? `<p>Revoking stops this client immediately.</p><form method="post" action="/dashboard/keys" data-confirm="Revoke key" data-confirm-text="Clients using this key will lose access."><input type="hidden" name="action" value="revoke"><input type="hidden" name="id" value="${esc(row.id)}"><button class="danger">Revoke key</button></form>`
        : "<p>This key has been revoked.</p>";
      return `<details><summary class="row key-row"><span class="key-chevron" aria-hidden="true">▸</span><span class="key-name"><b>${esc(row.name)}</b><small>${esc(row.prefix)}</small></span><span class="key-status ${row.active ? "active" : "revoked"}">${row.active ? "Active" : "Revoked"}</span><span class="key-date">Created ${esc(new Date(row.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }))}</span></summary><div class="expand">${action}</div></details>`;
    })
    .join("");
  const body = `<div class="top page-top key-page-top"><h1>API key</h1><button type="button" class="primary" data-open="new-key">Create key</button></div>
  ${newKey ? `<div class="new-key"><p class="ok">New key (shown once)</p><div class="key-value"><code>${esc(newKey)}</code><button type="button" class="key-copy" data-copy-key="${esc(newKey)}">Copy</button></div><small>Copy it now. It cannot be shown again.</small></div>` : ""}
  <section class="panel key-panel"><div class="section-head"><h2>Client keys</h2></div>${rows || `<p class="empty">No keys.</p>`}</section>
  <dialog id="new-key" class="key-dialog" aria-labelledby="new-key-title"><form method="post" action="/dashboard/keys"><h2 id="new-key-title">Create key</h2><p>The full key is shown once after you create it.</p><label>Client name <input name="name" required placeholder="e.g. pi"></label><div class="actions"><button formmethod="dialog" formnovalidate>Cancel</button><button class="primary">Create</button></div></form></dialog>`;
  return sendHtml(res, 200, page("API key", body, { current: "/dashboard/keys", host, flash }));
}

export { esc };
