import { getProvider, updateProviderData } from "./db.js";
import { MAX_RESET_MS, UpstreamError } from "./errors.js";

// Accounts that hit a limit/auth failure sit out until this time (in memory; restart clears it).
// Pick order is creation order (first added = highest priority), first non-cooled wins.
const cooldowns = new Map();
const COOLDOWN_MS = { 401: 3600e3, 403: 3600e3, 402: 600e3, 429: 600e3 };

// Limits (429/402) park one model on one account, so other models and other accounts keep serving.
// A 403 is usually "this model is not on your plan", so it parks the model too. Only a rejected key (401) parks the whole account.
const pairCooldowns = new Map();

const future = (value) => {
  const time = Number(value);
  const now = Date.now();
  return Number.isFinite(time) && time > now && time <= now + MAX_RESET_MS ? time : null;
};

// Long cooldowns survive restart in providers.data (the same fields ChatGPT already used); no schema migration.
function persistCooldown(db, row, status, model, until) {
  const long = until > Date.now() + COOLDOWN_MS[429];
  if (!db || status === 401 || (!long && !(row.provider === "chatgpt" && status === 429))) return;
  const data = { ...row.data };
  if (model && (status === 429 || status === 402 || status === 403)) {
    if (row.provider === "chatgpt") data.rateLimitedUntil = until;
    data.modelCooldowns = { ...(data.modelCooldowns || {}), [model]: until };
  } else {
    data.rateLimitedUntil = until;
  }
  updateProviderData(db, row.id, data);
}

export function markCooldown(row, status, model = null, resetsAtMs = null, db = null) {
  const ms = COOLDOWN_MS[status];
  const reset = status === 429 || status === 402 ? future(resetsAtMs) : null;
  const until = reset || (ms ? Date.now() + ms : null);
  if (!until) return false;
  if ((status === 429 || status === 402 || status === 403) && model) pairCooldowns.set(row.id + "|" + model, until);
  else cooldowns.set(row.id, until);
  persistCooldown(db, row, status, model, until);
  return true;
}

export function cooldownLeft(row) {
  return Math.max(0, Math.max(cooldowns.get(row.id) || 0, row.data?.rateLimitedUntil || 0) - Date.now());
}

function pairCooldownLeft(row, model) {
  return Math.max(
    0,
    Math.max(pairCooldowns.get(row.id + "|" + model) || 0, row.data?.modelCooldowns?.[model] || 0) - Date.now(),
  );
}

// A model that failed with a limit or server error is skipped by combos for a while, so one dead seat is not retried on every request.
// The last seat of a combo is never skipped. In memory; restart clears it.
const modelCooldowns = new Map();
const MODEL_COOLDOWN_MS = { 429: 600e3, 402: 600e3, 500: 120e3, 502: 120e3, 503: 120e3, 504: 120e3 };

// A seat pinned to an account (@label) is parked on its own, so the same model on another account stays usable.
export function markModelCooldown(provider, model, status, account = null, resetsAtMs = null, db = null, row = null) {
  const ms = MODEL_COOLDOWN_MS[status];
  const reset = status === 429 || status === 402 ? future(resetsAtMs) : null;
  const until = reset || (ms ? Date.now() + ms : null);
  if (!until) return;
  modelCooldowns.set(provider + "|" + model + "|" + (account || ""), until);
  if (row) persistCooldown(db, row, status, model, until);
}

export function modelCooldownLeft(provider, model, account = null) {
  return Math.max(0, (modelCooldowns.get(provider + "|" + model + "|" + (account || "")) || 0) - Date.now());
}

export function resetCooldowns() {
  cooldowns.clear();
  pairCooldowns.clear();
  modelCooldowns.clear();
}

// A fresh quota snapshot with credits left and no exhausted window invalidates cooldowns
// parked until that balance reset (credits were refilled before the old period end).
export function clearCreditCooldowns(row, quota, db = null) {
  const balance = (quota?.quotas || []).find((q) => q.isBalance && Number(q.remaining) > 0 && q.resetAt);
  if (!row || !balance) return;
  const resetMs = Date.parse(balance.resetAt);
  if (!Number.isFinite(resetMs) || resetMs <= Date.now()) return;
  if ((quota.quotas || []).some((q) => !q.isBalance && Number(q.total) > 0 && Number(q.used) >= Number(q.total))) return;
  const matches = (until) => Number(until) > Date.now() && Math.abs(Number(until) - resetMs) < 1000;
  const data = { ...row.data };
  let changed = false;
  if (matches(data.rateLimitedUntil)) {
    delete data.rateLimitedUntil;
    cooldowns.delete(row.id);
    changed = true;
  }
  const cleared = Object.entries(data.modelCooldowns || {}).filter(([, until]) => matches(until)).map(([model]) => model);
  if (cleared.length) {
    for (const model of cleared) {
      delete data.modelCooldowns[model];
      pairCooldowns.delete(row.id + "|" + model);
      for (const key of modelCooldowns.keys()) {
        if (key.startsWith(row.provider + "|" + model + "|" + row.name)) modelCooldowns.delete(key);
      }
    }
    if (!Object.keys(data.modelCooldowns).length) delete data.modelCooldowns;
    changed = true;
  }
  if (changed) {
    row.data = data;
    if (db) updateProviderData(db, row.id, data);
  }
}

export function availableAccounts(db, provider, model = null) {
  return getProvider(db, provider).filter((row) => cooldownLeft(row) <= 0 && (!model || pairCooldownLeft(row, model) <= 0));
}

// Runs fn(row) on each available account until one succeeds; only limit/auth errors move on to the next account.
// A pinned account (route suffix @label) is the only one tried; no failover to the others.
export async function withAccounts(db, provider, fn, account = null, model = null, resolveUsageReset = null) {
  const all = getProvider(db, provider);
  const rows = availableAccounts(db, provider, model).filter((row) => !account || row.name === account);
  if (account && !all.some((row) => row.name === account)) {
    throw new UpstreamError(401, `No account "${account}" for provider: ${provider}`, provider, true);
  }
  if (!rows.length) {
    const any = all.length;
    throw new UpstreamError(any ? 429 : 401, any ? `All ${provider} accounts are cooling down` : `No active credentials for provider: ${provider}`, provider, true);
  }
  let last;
  for (const row of rows) {
    try {
      return await fn(row);
    } catch (error) {
      if (error && typeof error === "object") error.account = row.name;
      let resetsAtMs = error?.resetsAtMs;
      if (!resetsAtMs && resolveUsageReset && (error?.status === 429 || error?.status === 402)) {
        resetsAtMs = await resolveUsageReset(provider, row, error.insufficientCredits);
      }
      // A lone API-key account keeps the old behaviour; a reset-bearing ChatGPT 429 still parks the seat for the UI.
      const keepParked = all.length < 2 && !error.insufficientCredits && !(row.provider === "chatgpt" && error.status === 429);
      if (keepParked || !markCooldown(row, error.status, model, resetsAtMs, db)) throw error;
      last = error;
    }
  }
  throw last;
}

export function getCredential(db, provider) {
  const rows = getProvider(db, provider);
  return rows[0] || null;
}

export function requireCredential(db, provider) {
  const row = getCredential(db, provider);
  if (!row) {
    throw new UpstreamError(401, `No active credentials for provider: ${provider}`, provider, true);
  }
  return row;
}

export function ensureCredential(db, provider) {
  return requireCredential(db, provider);
}

export function credentialSecret(row) {
  if (!row?.data) return null;
  return row.data.apiKey || row.data.accessToken || null;
}
