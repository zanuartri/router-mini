import { getProvider } from "./db.js";
import { accessToken, CHATGPT_CLI_VERSION } from "./providers/chatgpt.js";
import { clearCreditCooldowns, cooldownLeft } from "./credentials.js";
import { MAX_RESET_MS } from "./errors.js";

const QUOTA_NAMES = { rolling: "Rolling", weekly: "Weekly", monthly: "Monthly" };
export const COMMAND_CODE_CREDIT_LIMITS = { CommandCode: 10 };
export function commandCodeCreditPercent(remaining, plan = "CommandCode", apiLimit) {
  const max = Number.isFinite(Number(apiLimit)) && Number(apiLimit) > 0 ? Number(apiLimit) : COMMAND_CODE_CREDIT_LIMITS[plan] || COMMAND_CODE_CREDIT_LIMITS.CommandCode;
  const amount = Number(remaining);
  return Number.isFinite(amount) ? Math.min(100, Math.max(0, (amount / max) * 100)) : 0;
}

function authHeaders(row) {
  const secret = row?.data?.apiKey || row?.data?.accessToken;
  return secret ? { Authorization: `Bearer ${secret}` } : {};
}

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function resetTime(value) {
  if (!value) return null;
  // ChatGPT sends reset_at in epoch seconds; Date() would read that as milliseconds (January 1970).
  const epoch = Number(value);
  const time = new Date(Number.isFinite(epoch) ? (epoch < 1e12 ? epoch * 1000 : epoch) : value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

// One result per provider; with several accounts the top level is the first healthy one and
// "accounts" lists every account (label + its own result) so one bad key cannot hide the others.
export async function getQuota(db, config, provider) {
  const rows = getProvider(db, provider);
  if (!rows.length) {
    return { provider, ok: false, message: "No credentials configured." };
  }
  const results = await Promise.all(rows.map((row) => quotaForAccount(config, provider, row, db)));
  const main = { ...(results.find((result) => result.ok) || results[0]) };
  if (rows.length || provider === "chatgpt") {
    main.accounts = results.map((result, i) => ({ label: rows[i].name, ok: result.ok, plan: result.plan, message: result.message, quotas: result.quotas }));
  }
  return main;
}

export async function quotaForAccount(config, provider, row, db, timeoutMs = 20000) {
  try {
    let result;
    if (provider === "commandcode") result = await commandCodeQuota(config, row, timeoutMs);
    else if (provider === "opencode-go") result = await openCodeGoQuota(config, row, timeoutMs);
    else if (provider === "deepseek") result = await deepseekQuota(config, row, timeoutMs);
    else if (provider === "openrouter") result = await openRouterQuota(config, row, timeoutMs);
    else if (provider === "chatgpt") result = await chatgptQuota(config, row, db, timeoutMs);
    else result = { provider, ok: false, message: "Unknown provider." };
    if (db) clearCreditCooldowns(row, result, db);
    return result;
  } catch (error) {
    return { provider, ok: false, message: error.message };
  }
}

// ponytail: one short quota snapshot per failed request; a cached/stale Usage response can overestimate a cooldown.
export async function usageResetMs(config, provider, row, timeoutMs = 2500, includeBalanceReset = false) {
  if (!config || !row) return null;
  let timer;
  try {
    const result = await Promise.race([
      quotaForAccount(config, provider, row, null, timeoutMs),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("usage lookup timed out")), timeoutMs + 100);
      }),
    ]);
    const now = Date.now();
    // A credit rejection means the balance could not cover this request, even if it is positive.
    const resets = (result.quotas || [])
      .filter((q) => q.resetAt && (q.isBalance ? includeBalanceReset : Number(q.total) > 0 && Number(q.used) >= Number(q.total)))
      .map((q) => Date.parse(q.resetAt))
      .filter((ms) => Number.isFinite(ms) && ms > now && ms <= now + MAX_RESET_MS);
    return resets.length ? Math.max(...resets) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function commandCodeQuota(config, row, timeoutMs = 20000) {
  const base = config.upstream.commandcode.replace(/\/+$/, "");
  const headers = { ...authHeaders(row), "User-Agent": "cli", Accept: "application/json" };
  const [whoami, credits, subs] = await Promise.all([
    fetch(`${base}/alpha/whoami?limits=1`, { headers, signal: AbortSignal.timeout(timeoutMs) }),
    fetch(`${base}/alpha/billing/credits`, { headers, signal: AbortSignal.timeout(timeoutMs) }),
    fetch(`${base}/alpha/billing/subscriptions`, { headers, signal: AbortSignal.timeout(timeoutMs) }),
  ]);
  if (whoami.status === 401 || whoami.status === 403) {
    return { provider: "commandcode", ok: false, plan: "Command Code", message: "Authentication failed. Check the API key." };
  }
  if (!credits.ok) {
    return { provider: "commandcode", ok: false, plan: "Command Code", message: `Credits API error (${credits.status}).` };
  }
  const [whoamiBody, creditsBody, subsBody] = await Promise.all([
    whoami.ok ? whoami.json() : {},
    credits.json(),
    subs.ok ? subs.json() : {},
  ]);
  const planId = subsBody?.data?.planId || whoamiBody?.data?.planId || "Command Code";
  const planMax = Number(whoamiBody?.data?.creditLimit ?? whoamiBody?.data?.creditsLimit ?? subsBody?.data?.creditLimit ?? subsBody?.data?.creditsLimit);
  const maxCredits = Number.isFinite(planMax) && planMax > 0 ? planMax : COMMAND_CODE_CREDIT_LIMITS.CommandCode;
  const c = creditsBody?.credits || {};
  const remaining = num(c.monthlyCredits) + num(c.purchasedCredits) + num(c.freeCredits);
  const quotas = [
    {
      name: "Credits",
      used: 0,
      total: maxCredits,
      remaining,
      percent: commandCodeCreditPercent(remaining, planId, maxCredits),
      resetAt: resetTime(subsBody?.data?.currentPeriodEnd),
      isBalance: true,
    },
  ];
  const five = creditsBody?.windowLimits?.fiveHour;
  if (five) {
    quotas.push({
      name: "Session (5h)",
      used: num(five.used),
      total: num(five.cap),
      remaining: Math.max(0, num(five.cap) - num(five.used)),
      resetAt: resetTime(five.resetAt),
    });
  }
  const weekly = creditsBody?.windowLimits?.weekly;
  if (weekly) {
    quotas.push({
      name: "Weekly",
      used: num(weekly.used),
      total: num(weekly.cap),
      remaining: Math.max(0, num(weekly.cap) - num(weekly.used)),
      resetAt: resetTime(weekly.resetAt),
    });
  }
  return { provider: "commandcode", ok: true, plan: planId, quotas };
}

async function openCodeGoQuota(config, row, timeoutMs = 20000) {
  const base = config.upstream["opencode-go"].replace(/\/+$/, "");
  const response = await fetch(`${base}/v1/usage`, {
    headers: { ...authHeaders(row), Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 401) {
    return { provider: "opencode-go", ok: false, plan: "OpenCode Go", message: "Authentication failed. Check the API key." };
  }
  if (response.status === 403) {
    return { provider: "opencode-go", ok: false, plan: "OpenCode Go", message: "Subscription required for this API key." };
  }
  if (!response.ok) {
    return { provider: "opencode-go", ok: false, plan: "OpenCode Go", message: `Usage API error (${response.status}).` };
  }
  const json = await response.json();
  const quotas = [];
  for (const [key, name] of Object.entries(QUOTA_NAMES)) {
    const value = json?.usage?.[key];
    if (!value) continue;
    const used = Math.max(0, Math.min(100, num(value.percent)));
    quotas.push({ name, used, total: 100, remaining: 100 - used, percent: true, resetAt: resetTime(value.resetsAt) });
  }
  return { provider: "opencode-go", ok: true, plan: "OpenCode Go", quotas };
}

async function deepseekQuota(config, row, timeoutMs = 20000) {
  const base = config.upstream.deepseek.replace(/\/+$/, "");
  const response = await fetch(`${base}/user/balance`, {
    headers: { ...authHeaders(row), Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 401 || response.status === 403) {
    return { provider: "deepseek", ok: false, plan: "DeepSeek", message: "Authentication failed. Check the API key." };
  }
  if (!response.ok) {
    return { provider: "deepseek", ok: false, plan: "DeepSeek", message: `Balance API error (${response.status}).` };
  }
  const json = await response.json();
  const quotas = (json.balance_infos || []).map((item) => ({
    name: `Balance (${item.currency})`,
    used: 0,
    total: null, // a balance has no limit, so no meter
    remaining: num(item.total_balance),
    isBalance: true,
    currency: item.currency,
  }));
  return { provider: "deepseek", ok: json.is_available !== false, plan: json.is_available === false ? "DeepSeek (insufficient balance)" : "DeepSeek", quotas };
}

async function chatgptQuota(config, row, db, timeoutMs = 20000) {
  const token = await accessToken(db, row, config);
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    originator: "codex_cli_rs",
    "User-Agent": `codex_cli_rs/${CHATGPT_CLI_VERSION}`,
  };
  if (row.data?.accountId) headers["ChatGPT-Account-ID"] = row.data.accountId;
  const response = await fetch(config.chatgpt.usageUrl, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (response.status === 401 || response.status === 403) {
    return { provider: "chatgpt", ok: false, plan: row.data?.plan || "ChatGPT", message: "Authentication failed. Reconnect this ChatGPT account." };
  }
  if (!response.ok) {
    return { provider: "chatgpt", ok: false, plan: row.data?.plan || "ChatGPT", message: response.status >= 500 ? `ChatGPT usage service error (${response.status}).` : `ChatGPT usage endpoint error (${response.status}); endpoint may have changed.` };
  }
  const json = await response.json();
  const rateLimit = json?.rate_limit || json?.rate_limits || {};
  const quotas = [];
  for (const [key, name] of [["primary_window", "Session (5h)"], ["secondary_window", "Weekly"]]) {
    const window = rateLimit[key];
    const rawPercent = window?.used_percent ?? window?.percent_used;
    if (!window || rawPercent == null) continue;
    const used = Math.max(0, Math.min(100, num(rawPercent)));
    let resetAt = resetTime(window.reset_at);
    const resetSeconds = window.reset_after_seconds ?? window.resets_in_seconds;
    if (!resetAt && resetSeconds != null && Number.isFinite(Number(resetSeconds))) resetAt = new Date(Date.now() + Number(resetSeconds) * 1000).toISOString();
    quotas.push({ name, used, total: 100, remaining: 100 - used, percent: true, resetAt });
  }
  if (!quotas.length) return { provider: "chatgpt", ok: false, plan: json.plan_type || row.data?.plan || "ChatGPT", message: "ChatGPT usage response contains no quota data; endpoint may have changed." };
  return { provider: "chatgpt", ok: true, plan: json.plan_type || row.data?.plan || "ChatGPT", quotas, status: cooldownLeft(row) > 0 ? `Cooldown · ${Math.ceil(cooldownLeft(row) / 60000)} min` : "Active" };
}

async function openRouterQuota(config, row, timeoutMs = 20000) {
  const base = config.upstream.openrouter.replace(/\/+$/, "");
  const headers = { ...authHeaders(row), Accept: "application/json", "HTTP-Referer": "http://127.0.0.1:20129", "X-Title": "router-mini" };
  const response = await fetch(`${base}/credits`, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (response.status === 401 || response.status === 403) {
    return { provider: "openrouter", ok: false, plan: "OpenRouter", message: "Authentication failed. Check the API key." };
  }
  if (!response.ok) {
    return { provider: "openrouter", ok: false, plan: "OpenRouter", message: `Credits API error (${response.status}).` };
  }
  const json = await response.json();
  const data = json?.data || json;
  const total = num(data.total_credits);
  const used = num(data.total_usage);
  return {
    provider: "openrouter",
    ok: true,
    plan: "OpenRouter",
    // total_credits is the sum of top-ups, not a limit, so no meter (like DeepSeek).
    quotas: [{ name: "Credits", used, total: null, remaining: Math.max(0, total - used), isBalance: true }],
  };
}

export const QUOTA_PROVIDERS = ["commandcode", "opencode-go", "deepseek", "openrouter", "chatgpt"];

export async function allQuotas(db, config) {
  return Promise.all(QUOTA_PROVIDERS.map((provider) => getQuota(db, config, provider)));
}
