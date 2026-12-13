import { getProvider, updateProviderData } from "./db.js";
import { UpstreamError } from "./errors.js";

// Accounts that hit a limit/auth failure sit out until this time (in memory; restart clears it).
// Pick order is creation order (first added = highest priority), first non-cooled wins.
const cooldowns = new Map();
const COOLDOWN_MS = { 401: 3600e3, 403: 3600e3, 402: 600e3, 429: 600e3 };

// Limits (429/402) park one model on one account, so other models and other accounts keep serving.
// A 403 is usually "this model is not on your plan", so it parks the model too. Only a rejected key (401) parks the whole account.
const pairCooldowns = new Map();

const future = (value) => {
  const time = Number(value);
  return Number.isFinite(time) && time > Date.now() ? time : null;
};

export function markCooldown(row, status, model = null, resetsAtMs = null, db = null) {
  const ms = COOLDOWN_MS[status];
  const until = future(resetsAtMs) || (ms ? Date.now() + ms : null);
  if (!until) return false;
  if ((status === 429 || status === 402 || status === 403) && model) {
    pairCooldowns.set(row.id + "|" + model, until);
    if (db && status === 429 && row.provider === "chatgpt") {
      updateProviderData(db, row.id, {
        ...row.data,
        rateLimitedUntil: until,
        modelCooldowns: { ...(row.data?.modelCooldowns || {}), [model]: until },
      });
    }
  } else {
    cooldowns.set(row.id, until);
    if (db && status === 429 && row.provider === "chatgpt") {
      updateProviderData(db, row.id, { ...row.data, rateLimitedUntil: until });
    }
  }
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
export function markModelCooldown(provider, model, status, account = null, resetsAtMs = null) {
  const ms = MODEL_COOLDOWN_MS[status];
  const until = future(resetsAtMs) || (ms ? Date.now() + ms : null);
  if (until) modelCooldowns.set(provider + "|" + model + "|" + (account || ""), until);
}

export function modelCooldownLeft(provider, model, account = null) {
  return Math.max(0, (modelCooldowns.get(provider + "|" + model + "|" + (account || "")) || 0) - Date.now());
}

export function resetCooldowns() {
  cooldowns.clear();
  pairCooldowns.clear();
  modelCooldowns.clear();
}

export function availableAccounts(db, provider, model = null) {
  return getProvider(db, provider).filter((row) => cooldownLeft(row) <= 0 && (!model || pairCooldownLeft(row, model) <= 0));
}

// Runs fn(row) on each available account until one succeeds; only limit/auth errors move on to the next account.
// A pinned account (route suffix @label) is the only one tried; no failover to the others.
export async function withAccounts(db, provider, fn, account = null, model = null) {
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
      // A lone API-key account keeps the old behaviour; a reset-bearing ChatGPT 429 still parks the seat for the UI.
      const keepParked = all.length < 2 && !(row.provider === "chatgpt" && error.status === 429);
      if (keepParked || !markCooldown(row, error.status, model, error.resetsAtMs, db)) throw error;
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
