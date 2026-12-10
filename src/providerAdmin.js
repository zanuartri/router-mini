import fs from "node:fs";
import { getProvider, updateProviderData, upsertProvider, deleteProvider } from "./db.js";

export const API_KEY_PROVIDERS = ["deepseek", "openrouter", "commandcode", "opencode-go"];

export function assertApiKeyProvider(provider) {
  if (!API_KEY_PROVIDERS.includes(provider)) {
    throw new Error(`Unsupported API-key provider: ${provider || "(missing)"}`);
  }
}

export function setProviderApiKey(db, provider, apiKey) {
  assertApiKeyProvider(provider);
  const key = String(apiKey ?? "").trim();
  if (!key) throw new Error("API key is empty");
  if (/[\r\n]/.test(key)) throw new Error("API key must be a single line");

  const rows = getProvider(db, provider, { activeOnly: false });
  if (rows.length) {
    updateProviderData(db, rows[0].id, { apiKey: key });
    db.prepare("UPDATE providers SET active = 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), rows[0].id);
    for (const extra of rows.slice(1)) deleteProvider(db, extra.id);
    return rows[0].id;
  }
  return upsertProvider(db, provider, "apiKey", { apiKey: key }, provider);
}

export function removeProviderApiKey(db, provider) {
  assertApiKeyProvider(provider);
  for (const row of getProvider(db, provider, { activeOnly: false })) deleteProvider(db, row.id);
}

export function readKeyFile(file) {
  if (!file || typeof file !== "string") throw new Error("--key-file <path> is required");
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new Error("Key file does not exist");
  }
  if (!stat.isFile()) throw new Error("Key file is not a regular file");
  if (stat.size > 64 * 1024) throw new Error("Key file is too large");
  const key = fs.readFileSync(file, "utf8").trim();
  if (!key) throw new Error("Key file is empty");
  if (/[\r\n]/.test(key)) throw new Error("Key file must contain a single line");
  return key;
}
