import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  name TEXT,
  auth_type TEXT NOT NULL,
  data TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  name TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS combos (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  models TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  endpoint TEXT,
  status TEXT,
  http_status INTEGER,
  prompt_tokens INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  cached_tokens INTEGER DEFAULT 0,
  ms INTEGER DEFAULT 0,
  error TEXT
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

// Jev (OpenCode Zen) was removed with its System One route; old databases keep opening cleanly.
const JEV_REF = /^(?:oc|jev|opencode)\//;
function pruneRemovedProviders(db) {
  db.prepare("DELETE FROM providers WHERE provider = 'jev'").run();
  const update = db.prepare("UPDATE combos SET models = ?, updated_at = ? WHERE name = ?");
  const remove = db.prepare("DELETE FROM combos WHERE name = ?");
  for (const combo of db.prepare("SELECT name, models FROM combos").all()) {
    let models;
    try {
      models = JSON.parse(combo.models);
    } catch {
      continue;
    }
    if (!Array.isArray(models)) continue;
    const kept = models.filter((model) => typeof model !== "string" || (model !== "jev-1.13-free" && !JEV_REF.test(model)));
    if (kept.length === models.length) continue;
    if (kept.length) update.run(JSON.stringify(kept), new Date().toISOString(), combo.name);
    else remove.run(combo.name);
  }
}

function restrictFileAccess(file) {
  if (!fs.existsSync(file)) return;
  try {
    if (process.platform === "win32") {
      const who = spawnSync("whoami", [], { encoding: "utf8" });
      const user = who.status === 0 ? who.stdout.trim() : null;
      if (user) spawnSync("icacls", [file, "/inheritance:r", "/grant:r", `${user}:(F)`], { stdio: "ignore" });
    } else {
      fs.chmodSync(file, 0o600);
    }
  } catch {
    // The directory is still 0700; note the platform limitation in the README.
  }
}

export function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec(SCHEMA);
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) restrictFileAccess(file);
  for (const column of ["account TEXT", "cached_tokens INTEGER DEFAULT 0"]) {
    try {
      db.exec(`ALTER TABLE usage_log ADD COLUMN ${column}`);
    } catch {
      /* column already there */
    }
  }
  pruneRemovedProviders(db);
  return db;
}

export function getMeta(db, key) {
  return db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
}

export function setMeta(db, key, value) {
  db.prepare("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    String(value),
  );
}

export function listProviders(db) {
  return db
    .prepare("SELECT id, provider, name, auth_type, data, active, created_at, updated_at FROM providers ORDER BY provider, created_at")
    .all()
    .map(hydrateProvider);
}

function hydrateProvider(row) {
  let data = {};
  try {
    data = JSON.parse(row.data);
  } catch {
    data = {};
  }
  return { ...row, active: row.active === 1, data };
}

export function getProvider(db, provider, { activeOnly = true } = {}) {
  const rows = db
    .prepare(`SELECT id, provider, name, auth_type, data, active, created_at, updated_at FROM providers WHERE provider = ?${activeOnly ? " AND active = 1" : ""} ORDER BY created_at, rowid`)
    .all(provider);
  return rows.map(hydrateProvider);
}

export function upsertProvider(db, provider, authType, data, name = provider) {
  const now = new Date().toISOString();
  const existing = db.prepare("SELECT id FROM providers WHERE provider = ? AND name = ?").get(provider, name);
  if (existing) {
    db.prepare("UPDATE providers SET auth_type = ?, data = ?, updated_at = ?, active = 1 WHERE id = ?").run(
      authType,
      JSON.stringify(data),
      now,
      existing.id,
    );
    return existing.id;
  }
  const id = cryptoRandomId();
  db.prepare(
    "INSERT INTO providers(id, provider, name, auth_type, data, active, created_at, updated_at) VALUES(?,?,?,?,?,1,?,?)",
  ).run(id, provider, name, authType, JSON.stringify(data), now, now);
  return id;
}

export function updateProviderData(db, id, data) {
  db.prepare("UPDATE providers SET data = ?, updated_at = ? WHERE id = ?").run(
    JSON.stringify(data),
    new Date().toISOString(),
    id,
  );
}

export function setProviderActive(db, id, active) {
  db.prepare("UPDATE providers SET active = ?, updated_at = ? WHERE id = ?").run(
    active ? 1 : 0,
    new Date().toISOString(),
    id,
  );
}

export function deleteProvider(db, id) {
  db.prepare("DELETE FROM providers WHERE id = ?").run(id);
}

export function listCombos(db) {
  return db.prepare("SELECT id, name, models, created_at, updated_at FROM combos ORDER BY name").all().map((row) => ({
    ...row,
    models: parseModels(row.models),
  }));
}

export function getCombo(db, name) {
  const row = db.prepare("SELECT id, name, models FROM combos WHERE name = ?").get(name);
  return row ? { ...row, models: parseModels(row.models) } : null;
}

export function setCombo(db, name, models) {
  const now = new Date().toISOString();
  const clean = [...new Set(models.map((m) => String(m).trim()).filter(Boolean))];
  const existing = db.prepare("SELECT id FROM combos WHERE name = ?").get(name);
  if (existing) {
    db.prepare("UPDATE combos SET models = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(clean), now, existing.id);
    return existing.id;
  }
  const id = cryptoRandomId();
  db.prepare("INSERT INTO combos(id, name, models, created_at, updated_at) VALUES(?,?,?,?,?)").run(
    id,
    name,
    JSON.stringify(clean),
    now,
    now,
  );
  return id;
}

export function deleteCombo(db, name) {
  db.prepare("DELETE FROM combos WHERE name = ?").run(name);
}

function parseModels(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((m) => typeof m === "string") : [];
  } catch {
    return [];
  }
}

export function recordUsage(db, row) {
  db.prepare(
    `INSERT INTO usage_log(ts, provider, model, endpoint, status, http_status, prompt_tokens, completion_tokens, cached_tokens, ms, error, account)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    new Date().toISOString(),
    row.provider || null,
    row.model || null,
    row.endpoint || null,
    row.status || null,
    row.httpStatus ?? null,
    row.promptTokens ?? 0,
    row.completionTokens ?? 0,
    row.cachedTokens ?? 0,
    row.ms ?? 0,
    row.error ? String(row.error).slice(0, 500) : null,
    row.account || null,
  );
}

export function recentUsage(db, limit = 100) {
  return db.prepare("SELECT * FROM usage_log ORDER BY id DESC LIMIT ?").all(limit);
}

export function usageSince(db, since) {
  return db.prepare("SELECT * FROM usage_log WHERE ts >= ?").all(since);
}

export function usageSummary(db) {
  return db
    .prepare(
      `SELECT provider, COUNT(*) AS requests,
              SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
              SUM(prompt_tokens) AS prompt_tokens,
              SUM(completion_tokens) AS completion_tokens
       FROM usage_log GROUP BY provider ORDER BY provider`,
    )
    .all();
}

export function cryptoRandomId() {
  return crypto.randomUUID();
}
