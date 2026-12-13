import fs from "node:fs";
import { getProvider, updateProviderData, upsertProvider, deleteProvider, getMeta, setMeta, listCombos } from "./db.js";
import { parseModelRef } from "./catalog.js";

export const API_KEY_PROVIDERS = ["deepseek", "openrouter", "commandcode", "opencode-go"];

export function assertApiKeyProvider(provider) {
  if (!API_KEY_PROVIDERS.includes(provider)) {
    throw new Error(`Unsupported API-key provider: ${provider || "(missing)"}`);
  }
}

// With a label: add/replace just that account, keep the others. Without: replaces the first account only.
export function setProviderApiKey(db, provider, apiKey, label) {
  assertApiKeyProvider(provider);
  const key = String(apiKey ?? "").trim();
  if (!key) throw new Error("API key is empty");
  if (/[\r\n]/.test(key)) throw new Error("API key must be a single line");

  const name = String(label ?? "").trim();
  if (name) return upsertProvider(db, provider, "apiKey", { apiKey: key }, name);
  const rows = getProvider(db, provider, { activeOnly: false });
  if (rows.length) {
    updateProviderData(db, rows[0].id, { apiKey: key });
    db.prepare("UPDATE providers SET active = 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), rows[0].id);
    return rows[0].id;
  }
  return upsertProvider(db, provider, "apiKey", { apiKey: key }, provider);
}

export function removeProviderApiKey(db, provider, label) {
  assertApiKeyProvider(provider);
  for (const row of getProvider(db, provider, { activeOnly: false })) if (!label || row.name === label) deleteProvider(db, row.id);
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
// Models shown in the Combo picker. Stored in meta as ["provider|model", ...]. New models default to off;
// the first read seeds the list from models already used by existing combos so none vanish silently.
const ENABLED_KEY = "enabled_models";

export function enabledModels(db) {
  const raw = getMeta(db, ENABLED_KEY);
  if (raw) {
    try {
      return new Set(JSON.parse(raw));
    } catch {
      /* fall through and reseed */
    }
  }
  const seeded = new Set();
  for (const combo of listCombos(db)) {
    for (const route of combo.models) {
      const parsed = parseModelRef(route);
      if (parsed) seeded.add(`${parsed.provider}|${parsed.model}`);
    }
  }
  setMeta(db, ENABLED_KEY, JSON.stringify([...seeded]));
  return seeded;
}

// Replace the enabled set of one provider with the given model ids.
export function setProviderEnabledModels(db, provider, models) {
  const keep = [...enabledModels(db)].filter((key) => !key.startsWith(`${provider}|`));
  setMeta(db, ENABLED_KEY, JSON.stringify([...keep, ...models.map((model) => `${provider}|${model}`)]));
}
