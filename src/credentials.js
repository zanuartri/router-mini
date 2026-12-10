import { getProvider } from "./db.js";
import { UpstreamError } from "./errors.js";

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
