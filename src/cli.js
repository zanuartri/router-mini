import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { createConfig } from "./config.js";
import { openDb, getProvider, setCombo, upsertProvider, listCombos } from "./db.js";
import { createApiKey, hashKey, keyPrefix, listApiKeys, setDashboardPassword } from "./auth.js";
import { getQuota } from "./usage.js";
import { parseModelRef } from "./catalog.js";
import { API_KEY_PROVIDERS, readKeyFile, removeProviderApiKey, setProviderApiKey } from "./providerAdmin.js";

const IN_SCOPE = new Set(["commandcode", "opencode-go"]);
const DEFAULT_OLD_DB = path.join(process.env.APPDATA || "", "9router", "db", "data.sqlite");

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx < 0) return fallback;
  const value = process.argv[idx + 1];
  return value && !value.startsWith("--") ? value : true;
}

function oldDbPath() {
  return arg("db", process.env.NINE_ROUTER_DB || DEFAULT_OLD_DB);
}

function importNineRouter() {
  const source = oldDbPath();
  if (!source || !fs.existsSync(source)) throw new Error(`old 9router database not found: ${source}`);
  const config = createConfig();
  const dataDb = openDb(config.dbPath);
  const old = new DatabaseSync(source, { readOnly: true });
  const force = arg("force", false) === true;

  const importedProviders = [];
  const skippedProviders = [];
  for (const row of old.prepare("SELECT id, provider, authType, name, data, isActive FROM providerConnections").all()) {
    if (!IN_SCOPE.has(row.provider)) continue;
    if (!force && getProvider(dataDb, row.provider, { activeOnly: false }).length) {
      skippedProviders.push(row.provider);
      continue;
    }
    let data;
    try {
      data = JSON.parse(row.data);
    } catch {
      continue;
    }
    const keep = {
      apiKey: data.apiKey || undefined,
      accessToken: data.accessToken || undefined,
      refreshToken: data.refreshToken || undefined,
      expiresAt: data.expiresAt || undefined,
      providerSpecificData: data.providerSpecificData || undefined,
    };
    for (const key of Object.keys(keep)) if (keep[key] === undefined) delete keep[key];
    upsertProvider(dataDb, row.provider, row.authType || "apiKey", keep, row.name || row.provider);
    importedProviders.push(row.provider);
  }

  let importedKeys = 0;
  const oldKeys = old.prepare("SELECT id, key, name, isActive, createdAt FROM apiKeys").all();
  for (const row of oldKeys) {
    if (!row.key) continue;
    const exists = dataDb.prepare("SELECT id FROM api_keys WHERE key_hash = ?").get(hashKey(row.key));
    if (exists) continue;
    dataDb
      .prepare("INSERT INTO api_keys(id, key_hash, prefix, name, active, created_at) VALUES(?,?,?,?,?,?)")
      .run(row.id || crypto.randomUUID(), hashKey(row.key), keyPrefix(row.key), row.name || "9router", row.isActive ? 1 : 0, row.createdAt || new Date().toISOString());
    importedKeys++;
  }

  let importedCombos = 0;
  for (const row of old.prepare("SELECT id, name, models, createdAt, updatedAt FROM combos").all()) {
    let models;
    try {
      models = JSON.parse(row.models);
    } catch {
      continue;
    }
    const filtered = (Array.isArray(models) ? models : []).filter((model) => {
      const parsed = parseModelRef(model);
      return parsed !== null && IN_SCOPE.has(parsed.provider);
    });
    if (!filtered.length) continue;
    if (!force && listCombos(dataDb).some((combo) => combo.name === row.name)) continue;
    setCombo(dataDb, row.name, filtered);
    importedCombos++;
  }

  console.log(`import-9router: providers=${importedProviders.length} skipped=${skippedProviders.length} keys=${importedKeys} combos=${importedCombos}`);
  console.log(`data dir: ${config.dataDir}`);
  if (skippedProviders.length) console.log(`already present (use --force to replace): ${skippedProviders.join(", ")}`);
  dataDb.close();
  old.close();
}

function createKey() {
  const config = createConfig();
  const db = openDb(config.dbPath);
  const name = typeof arg("name", "cli") === "string" ? arg("name", "cli") : "cli";
  const key = createApiKey(db, name);
  console.log(key);
  db.close();
}

function showKeys() {
  const config = createConfig();
  const db = openDb(config.dbPath);
  for (const row of listApiKeys(db)) console.log(`${row.active ? "active" : "revoked"}  ${row.prefix}  ${row.name || ""}  ${row.created_at}`);
  db.close();
}

function showCombos() {
  const config = createConfig();
  const db = openDb(config.dbPath);
  for (const combo of listCombos(db)) console.log(`${combo.name}: ${combo.models.join(", ")}`);
  db.close();
}

async function showQuota() {
  const config = createConfig();
  const db = openDb(config.dbPath);
  const provider = process.argv[3];
  if (!provider) throw new Error("usage: cli.js quota <provider>");
  console.log(JSON.stringify(await getQuota(db, config, provider), null, 2));
  db.close();
}

function addProviderKey() {
  const provider = process.argv[4];
  const keyFile = arg("key-file");
  if (typeof keyFile !== "string") throw new Error("usage: cli.js providers add <provider> --key-file <path>");
  const key = readKeyFile(keyFile);
  const config = createConfig();
  const db = openDb(config.dbPath);
  const label = typeof arg("label") === "string" ? arg("label") : undefined;
  setProviderApiKey(db, provider, key, label);
  db.close();
  console.log(`saved ${provider}${label ? ` [${label}]` : ""} key from ${keyFile}`);
}

function removeProviderKey() {
  const provider = process.argv[4];
  const config = createConfig();
  const db = openDb(config.dbPath);
  const label = typeof arg("label") === "string" ? arg("label") : undefined;
  removeProviderApiKey(db, provider, label);
  db.close();
  console.log(`removed ${provider}${label ? ` [${label}]` : ""} key`);
}

// Read from stdin, never argv, so the password stays out of shell history.
async function changePassword() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: Boolean(process.stdin.isTTY) });
  process.stderr.write("New dashboard password: ");
  rl._writeToOutput = () => {}; // no echo
  const password = await new Promise((resolve) => {
    rl.once("line", resolve);
    rl.once("close", () => resolve(""));
  });
  rl.close();
  process.stderr.write("\n");
  if (!password) throw new Error("password must not be empty");
  const db = openDb(createConfig().dbPath);
  setDashboardPassword(db, password);
  db.close();
  console.log("dashboard password changed");
}

const command = process.argv[2];
try {
  if (command === "import-9router") importNineRouter();
  else if (command === "keys" && process.argv[3] === "create") createKey();
  else if (command === "keys" && (process.argv[3] === "list" || process.argv[3] === undefined)) showKeys();
  else if (command === "password") await changePassword();
  else if (command === "combos") showCombos();
  else if (command === "quota") await showQuota();
  else if (command === "providers" && process.argv[3] === "add") addProviderKey();
  else if (command === "providers" && process.argv[3] === "remove") removeProviderKey();
  else {
    console.log(`usage:
  node src/cli.js import-9router [--db <old sqlite>] [--force]
  node src/cli.js keys create [--name <label>]
  node src/cli.js keys list
  node src/cli.js password
  node src/cli.js combos
  node src/cli.js quota <provider>
  node src/cli.js providers add <provider> --key-file <path> [--label <name>]
  node src/cli.js providers remove <provider> [--label <name>]
  (--label adds/removes one extra account; accounts are tried in the order added)

API-key providers: ${API_KEY_PROVIDERS.join(", ")}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
