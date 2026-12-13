import http from "node:http";
import { spawn } from "node:child_process";
import { listProviders } from "../db.js";
import { CALLBACK_PATH, buildAuthorizeUrl, challengeFor, createPkce, exchangeCode, saveTokens } from "../providers/chatgpt.js";

const sessions = new Map();
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

function openBrowser(url) {
  try {
    const command = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.unref?.();
  } catch {
    // The redirect is the fallback: the owner can copy the URL into a browser.
  }
}

export function callbackPortError(error, port) {
  if (error?.code === "EADDRINUSE") {
    return new Error(`Callback port ${port} is busy with another login (for example Codex CLI). Close it or set ROUTER_MINI_CHATGPT_CALLBACK_PORT.`);
  }
  return new Error(`Callback port ${port} is unavailable.`);
}

function closeServer(server) {
  try {
    server.close();
    server.closeAllConnections?.();
  } catch {
    /* already closed */
  }
}

function callbackHost(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return ["localhost", "127.0.0.1", "::1"].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
}

export function dashboardReturnOrigin(req, port) {
  const host = String(req.headers.host || "");
  if (!isAllowedLocalHost(host, port)) return `http://127.0.0.1:${port}`;
  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === "http:" && isAllowedLocalHost(parsed.host, port) && parsed.host.toLowerCase() === host.toLowerCase()) return parsed.origin;
    } catch { /* use validated Host below */ }
  }
  return `http://${host}`;
}

function isAllowedLocalHost(hostHeader, port) {
  const raw = String(hostHeader).trim().toLowerCase();
  let hostname;
  let hostPort;
  try {
    const parsed = new URL(`http://${raw}`);
    hostname = parsed.hostname.replace(/^\\[|\\]$/g, "");
    hostPort = parsed.port || String(port);
  } catch { return false; }
  return hostPort === String(port) && ["localhost", "127.0.0.1", "::1"].includes(hostname);
}

function dashboardRedirect(res, session, kind, message) {
  const location = new URL("/dashboard/providers", session.dashboardOrigin);
  location.searchParams.set(kind, message);
  res.writeHead(302, { Location: location.toString(), "Cache-Control": "no-store" });
  res.end();
}

async function handleCallback(req, res, db, config, state) {
  const session = sessions.get(state);
  if (!session) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Unknown or expired ChatGPT login.");
  }
  clearTimeout(session.timer);
  sessions.delete(state);
  try {
    if (!callbackHost(req)) {
      dashboardRedirect(res, session, "error", "Cross-origin callback rejected.");
      return;
    }
    const url = new URL(req.url, `http://127.0.0.1:${session.port}`);
    if (url.pathname !== CALLBACK_PATH || url.searchParams.get("state") !== state) {
      dashboardRedirect(res, session, "error", "Invalid ChatGPT callback.");
      return;
    }
    if (url.searchParams.has("error")) {
      dashboardRedirect(res, session, "error", "ChatGPT login was cancelled.");
      return;
    }
    const code = url.searchParams.get("code") || "";
    if (!code) {
      dashboardRedirect(res, session, "error", "ChatGPT callback had no code.");
      return;
    }
    const tokens = await exchangeCode(config, {
      code,
      verifier: session.verifier,
      redirectUri: session.redirectUri,
    });
    const existing = listProviders(db).find((row) => row.provider === "chatgpt" && row.name === session.label);
    saveTokens(db, existing || null, tokens, session.label);
    dashboardRedirect(res, session, "notice", `Connected ChatGPT account ${session.label}.`);
  } catch {
    dashboardRedirect(res, session, "error", "ChatGPT login failed. Try Connect again.");
  } finally {
    closeServer(session.server);
  }
}

export async function startChatgptLogin(db, config, { label, appPort, dashboardOrigin, launchBrowser = config.chatgpt.openBrowser } = {}) {
  const name = String(label || "chatgpt").trim();
  if (!LABEL.test(name)) throw new Error("Account label must use letters, digits, dot, dash or underscore (max 40).");
  // One flow at a time: a second Connect supersedes the previous callback listener.
  closeChatgptLogins();

  const { verifier, state } = createPkce();
  const server = http.createServer((req, res) => {
    handleCallback(req, res, db, config, state).catch(() => {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("ChatGPT login failed.");
      closeServer(server);
    });
  });

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      // Bind without a host so both ::1 and 127.0.0.1 satisfy the registered
      // http://localhost:<port>/auth/callback redirect on Windows and Linux.
      server.listen(config.chatgpt.callbackPort, resolve);
    });
  } catch (error) {
    closeServer(server);
    throw callbackPortError(error, config.chatgpt.callbackPort);
  }

  const port = server.address().port;
  const redirectUri = `http://localhost:${port}${CALLBACK_PATH}`;
  const timer = setTimeout(() => {
    sessions.delete(state);
    closeServer(server);
  }, LOGIN_TIMEOUT_MS);
  timer.unref?.();
  sessions.set(state, { server, timer, verifier, state, redirectUri, port, label: name, appPort, dashboardOrigin: dashboardOrigin || `http://127.0.0.1:${appPort || 20129}` });
  const authorizeUrl = buildAuthorizeUrl(config, { state, challenge: challengeFor(verifier), redirectUri });
  // Only the real OpenAI login page ever opens a browser; mock/QA upstreams (127.0.0.1:port) must not spam the owner's tabs.
  if (launchBrowser && new URL(authorizeUrl).origin === "https://auth.openai.com") openBrowser(authorizeUrl);
  return authorizeUrl;
}

export function closeChatgptLogins() {
  for (const session of sessions.values()) {
    clearTimeout(session.timer);
    closeServer(session.server);
  }
  sessions.clear();
}
