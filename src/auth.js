import crypto from "node:crypto";
import { getMeta, setMeta } from "./db.js";

const KEY_PREFIX = "sk-rm-";

export function hashKey(key) {
  return crypto.createHash("sha256").update(String(key), "utf8").digest("hex");
}

export function newApiKey() {
  return KEY_PREFIX + crypto.randomBytes(24).toString("base64url");
}

export function keyPrefix(key) {
  const value = String(key);
  return value.length <= 12 ? value : `${value.slice(0, 11)}…`;
}

const DEFAULT_PASSWORD = "1234";
const scrypt = (password, salt) => crypto.scryptSync(String(password), salt, 32);

export function setDashboardPassword(db, password) {
  const salt = crypto.randomBytes(16).toString("hex");
  setMeta(db, "dashboard_password", `${salt}:${scrypt(password, salt).toString("hex")}`);
}

export function isValidPassword(db, password) {
  const stored = getMeta(db, "dashboard_password");
  if (!stored) return password === DEFAULT_PASSWORD;
  const [salt, hash] = stored.split(":");
  return crypto.timingSafeEqual(scrypt(password, salt), Buffer.from(hash, "hex"));
}

export function createApiKey(db, name = "key") {
  const key = newApiKey();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO api_keys(id, key_hash, prefix, name, active, created_at) VALUES(?,?,?,?,1,?)").run(
    crypto.randomUUID(),
    hashKey(key),
    keyPrefix(key),
    name,
    now,
  );
  return key;
}

export function isValidApiKey(db, key) {
  if (!key || typeof key !== "string") return false;
  const row = db.prepare("SELECT id FROM api_keys WHERE key_hash = ? AND active = 1").get(hashKey(key));
  return Boolean(row);
}

export function listApiKeys(db) {
  return db.prepare("SELECT id, prefix, name, active, created_at FROM api_keys ORDER BY created_at DESC").all();
}

export function revokeApiKey(db, id) {
  db.prepare("UPDATE api_keys SET active = 0 WHERE id = ?").run(id);
}

export function extractApiKey(req) {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  const header = req.headers["x-api-key"];
  if (typeof header === "string" && header.trim()) return header.trim();
  const url = new URL(req.url, "http://127.0.0.1");
  return url.searchParams.get("key")?.trim() || null;
}

export function getSessionSecret(db) {
  let secret = getMeta(db, "session_secret");
  if (!secret) {
    secret = crypto.randomBytes(32).toString("hex");
    setMeta(db, "session_secret", secret);
  }
  return secret;
}

export function signSession(db, seconds = 7 * 24 * 3600) {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + seconds * 1000 })).toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSecret(db)).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySession(db, token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return false;
  const [payload, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", getSessionSecret(db)).update(payload).digest("base64url");
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof data.exp === "number" && data.exp > Date.now();
  } catch {
    return false;
  }
}

export function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function getDashboardSession(db, req) {
  return verifySession(db, readCookie(req, "rm_session"));
}
