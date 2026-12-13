import { getProvider } from "./db.js";

const QUOTA_NAMES = { rolling: "Rolling", weekly: "Weekly", monthly: "Monthly" };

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
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

// One result per provider; with several accounts the top level is the first healthy one and
// "accounts" lists every account (label + its own result) so one bad key cannot hide the others.
export async function getQuota(db, config, provider) {
  const rows = getProvider(db, provider);
  if (!rows.length) {
    return { provider, ok: false, message: "No credentials configured." };
  }
  const results = await Promise.all(rows.map((row) => quotaForAccount(config, provider, row)));
  const main = { ...(results.find((result) => result.ok) || results[0]) };
  if (rows.length > 1) {
    main.accounts = results.map((result, i) => ({ label: rows[i].name, ok: result.ok, plan: result.plan, message: result.message, quotas: result.quotas }));
  }
  return main;
}

export async function quotaForAccount(config, provider, row) {
  try {
    if (provider === "commandcode") return await commandCodeQuota(config, row);
    if (provider === "opencode-go") return await openCodeGoQuota(config, row);
    if (provider === "deepseek") return await deepseekQuota(config, row);
    if (provider === "openrouter") return await openRouterQuota(config, row);
    return { provider, ok: false, message: "Unknown provider." };
  } catch (error) {
    return { provider, ok: false, message: error.message };
  }
}

async function commandCodeQuota(config, row) {
  const base = config.upstream.commandcode.replace(/\/+$/, "");
  const headers = { ...authHeaders(row), "User-Agent": "cli", Accept: "application/json" };
  const [whoami, credits, subs] = await Promise.all([
    fetch(`${base}/alpha/whoami?limits=1`, { headers, signal: AbortSignal.timeout(20000) }),
    fetch(`${base}/alpha/billing/credits`, { headers, signal: AbortSignal.timeout(20000) }),
    fetch(`${base}/alpha/billing/subscriptions`, { headers, signal: AbortSignal.timeout(20000) }),
  ]);
  if (whoami.status === 401 || whoami.status === 403) {
    return { provider: "commandcode", ok: false, plan: "Command Code", message: "Authentication failed. Check the API key." };
  }
  if (!credits.ok) {
    return { provider: "commandcode", ok: false, plan: "Command Code", message: `Credits API error (${credits.status}).` };
  }
  const creditsBody = await credits.json();
  const subsBody = subs.ok ? await subs.json() : {};
  const planId = subsBody?.data?.planId || "Command Code";
  const c = creditsBody?.credits || {};
  const remaining = num(c.monthlyCredits) + num(c.purchasedCredits) + num(c.freeCredits);
  const quotas = [
    {
      name: "Credits",
      used: 0,
      total: remaining,
      remaining,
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

async function openCodeGoQuota(config, row) {
  const base = config.upstream["opencode-go"].replace(/\/+$/, "");
  const response = await fetch(`${base}/v1/usage`, {
    headers: { ...authHeaders(row), Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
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

async function deepseekQuota(config, row) {
  const base = config.upstream.deepseek.replace(/\/+$/, "");
  const response = await fetch(`${base}/user/balance`, {
    headers: { ...authHeaders(row), Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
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
    total: num(item.total_balance),
    remaining: num(item.total_balance),
    isBalance: true,
    currency: item.currency,
  }));
  return { provider: "deepseek", ok: json.is_available !== false, plan: json.is_available === false ? "DeepSeek (insufficient balance)" : "DeepSeek", quotas };
}

async function openRouterQuota(config, row) {
  const base = config.upstream.openrouter.replace(/\/+$/, "");
  const headers = { ...authHeaders(row), Accept: "application/json", "HTTP-Referer": "http://127.0.0.1:20129", "X-Title": "router-mini" };
  const response = await fetch(`${base}/credits`, { headers, signal: AbortSignal.timeout(20000) });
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
    quotas: [{ name: "Credits", used, total, remaining: Math.max(0, total - used), isBalance: true }],
  };
}

export async function allQuotas(db, config) {
  const providers = ["commandcode", "opencode-go", "deepseek", "openrouter"];
  return Promise.all(providers.map((provider) => getQuota(db, config, provider)));
}
