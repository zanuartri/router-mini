import { getProvider } from "./db.js";
import { UpstreamError } from "./errors.js";

// Accounts that hit a limit/auth failure sit out until this time (in memory; restart clears it).
// Pick order is creation order (first added = highest priority), first non-cooled wins.
const cooldowns = new Map();
const COOLDOWN_MS = { 401: 3600e3, 403: 3600e3, 402: 600e3, 429: 600e3 };

// A 429 on one model is usually that model's own rate limit: only that model is parked on the account.
// Plan, quota or balance messages (and 401/402/403) park the whole account.
const pairCooldowns = new Map();
const ACCOUNT_WIDE = /usage limit|weekly|monthly|credit|quota|balance|plan/i;

export function markCooldown(row, status, model = null, message = "") {
  const ms = COOLDOWN_MS[status];
  if (!ms) return false;
  if (status === 429 && model && !ACCOUNT_WIDE.test(String(message))) pairCooldowns.set(row.id + "|" + model, Date.now() + ms);
  else cooldowns.set(row.id, Date.now() + ms);
  return true;
}

export function cooldownLeft(row) {
  return Math.max(0, (cooldowns.get(row.id) || 0) - Date.now());
}

// A model that failed with a limit or server error is skipped by combos for a while, so one dead seat is not retried on every request.
// The last seat of a combo is never skipped. In memory; restart clears it.
const modelCooldowns = new Map();
const MODEL_COOLDOWN_MS = { 429: 600e3, 402: 600e3, 500: 120e3, 502: 120e3, 503: 120e3, 504: 120e3 };

// A seat pinned to an account (@label) is parked on its own, so the same model on another account stays usable.
export function markModelCooldown(provider, model, status, account = null) {
  const ms = MODEL_COOLDOWN_MS[status];
  if (ms) modelCooldowns.set(provider + "|" + model + "|" + (account || ""), Date.now() + ms);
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
  const now = Date.now();
  return getProvider(db, provider).filter((row) => (cooldowns.get(row.id) || 0) <= now && (!model || (pairCooldowns.get(row.id + "|" + model) || 0) <= now));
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
      // a lone account keeps the old behaviour: no cooldown, error goes straight to the fallback logic
      if (all.length < 2 || !markCooldown(row, error.status, model, error.message)) throw error;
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
