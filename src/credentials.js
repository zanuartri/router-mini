import { getProvider } from "./db.js";
import { UpstreamError } from "./errors.js";

// Accounts that hit a limit/auth failure sit out until this time (in memory; restart clears it).
// Pick order is creation order (first added = highest priority), first non-cooled wins.
const cooldowns = new Map();
const COOLDOWN_MS = { 401: 3600e3, 403: 3600e3, 402: 600e3, 429: 600e3 };

export function markCooldown(row, status) {
  const ms = COOLDOWN_MS[status];
  if (ms) cooldowns.set(row.id, Date.now() + ms);
  return Boolean(ms);
}

export function cooldownLeft(row) {
  return Math.max(0, (cooldowns.get(row.id) || 0) - Date.now());
}

export function resetCooldowns() {
  cooldowns.clear();
}

export function availableAccounts(db, provider) {
  return getProvider(db, provider).filter((row) => (cooldowns.get(row.id) || 0) <= Date.now());
}

// Runs fn(row) on each available account until one succeeds; only limit/auth errors move on to the next account.
// A pinned account (route suffix @label) is the only one tried; no failover to the others.
export async function withAccounts(db, provider, fn, account = null) {
  const all = getProvider(db, provider);
  const rows = availableAccounts(db, provider).filter((row) => !account || row.name === account);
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
      // a lone account keeps the old behaviour: no cooldown, error goes straight to the fallback logic
      if (all.length < 2 || !markCooldown(row, error.status)) throw error;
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
