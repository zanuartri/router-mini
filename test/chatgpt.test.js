import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createConfig } from "../src/config.js";
import { startRouter } from "../src/app.js";
import { createApiKey } from "../src/auth.js";
import { deleteCombo, deleteProvider, getProvider, listProviders, setCombo, upsertProvider } from "../src/db.js";
import { cooldownLeft, resetCooldowns } from "../src/credentials.js";
import { accessToken, buildAuthorizeUrl, CLIENT_ID, saveTokens, SCOPE } from "../src/providers/chatgpt.js";
import { callbackPortError, closeChatgptLogins, dashboardReturnOrigin, startChatgptLogin } from "../src/oauth/chatgpt.js";

let upstream;
let router;
let tempDir;
let apiKey;
let fake;
let resetAt;
let expectedChallenge;
let authorizationCalls;
let refreshCalls;
let responseCalls;

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(body);
}

function fakeIdToken(accountId, email) {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ chatgpt_account_id: accountId, email, chatgpt_plan_type: "plus" })).toString("base64url");
  return `${header}.${payload}.fake-signature`;
}

function responsesSse(res, id = "resp_1", tools = []) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const events = [
    { type: "response.created", response: { id } },
    { type: "response.output_item.added", item: { type: "function_call", call_id: "call_1", name: "lookup", arguments: "" } },
    { type: "response.function_call_arguments.delta", item_id: "call_1", delta: '{"q":"x"}' },
    { type: "response.output_text.delta", delta: "hel" },
    { type: "response.output_text.delta", delta: "lo" },
    { type: "response.completed", response: { id, usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } } },
  ];
  for (const event of events.filter((event) => tools.includes("lookup") || !["response.output_item.added", "response.function_call_arguments.delta"].includes(event.type))) res.write(`data: ${JSON.stringify(event)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function completion(text) {
  return {
    id: "chatcmpl-go",
    object: "chat.completion",
    created: 1,
    model: "gpt-6-luna",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
  };
}

before(async () => {
  authorizationCalls = [];
  refreshCalls = [];
  responseCalls = [];
  resetAt = Date.now() + 5 * 3600 * 1000 + 60_000;

  upstream = http.createServer(async (req, res) => {
    const text = await readBody(req);
    if (req.url === "/oauth/token") {
      const form = req.headers["content-type"]?.includes("form-urlencoded");
      let body;
      try {
        body = form ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text || "{}");
      } catch {
        return json(res, 400, { error: "invalid_request" });
      }
      if (body.grant_type === "authorization_code") {
        const challenge = crypto.createHash("sha256").update(String(body.code_verifier || "")).digest("base64url");
        authorizationCalls.push({
          clientIdOk: body.client_id === CLIENT_ID,
          pkceOk: Boolean(expectedChallenge) && challenge === expectedChallenge,
          redirectOk: String(body.redirect_uri || "").endsWith("/auth/callback"),
          hasCode: Boolean(body.code),
        });
        if (!expectedChallenge || challenge !== expectedChallenge) return json(res, 400, { error: "invalid_grant" });
        return json(res, 200, {
          access_token: "authorized-access",
          refresh_token: "authorized-refresh",
          expires_in: 3600,
          id_token: fakeIdToken("acct-one", "one@example.test"),
        });
      }
      if (body.grant_type === "refresh_token") {
        refreshCalls.push({ hasRefreshToken: Boolean(body.refresh_token), clientIdOk: body.client_id === CLIENT_ID });
        return json(res, 200, { access_token: "refreshed-access", expires_in: 3600 });
      }
      return json(res, 400, { error: "unsupported_grant_type" });
    }

    if (req.url === "/backend-api/codex/responses") {
      let body = {};
      try {
        body = JSON.parse(text || "{}");
      } catch {
        body = {};
      }
      responseCalls.push({
        accountId: req.headers["chatgpt-account-id"] || null,
        model: body.model,
        hasAuth: Boolean(req.headers.authorization),
        originator: req.headers.originator || null,
        version: req.headers.version || null,
        stream: body.stream === true,
        store: body.store,
        hasInput: Array.isArray(body.input),
        instructions: body.instructions || "",
        tools: (body.tools || []).map((tool) => tool.name),
      });
      if (req.headers["chatgpt-account-id"] === "cool-account") {
        return json(res, 429, {
          error: { type: "usage_limit_reached", message: "Five hour limit reached", resets_at: Math.floor(resetAt / 1000) },
        });
      }
      const mode = req.headers["chatgpt-account-id"];
      if (mode === "fail-early" || mode === "cut-early" || mode === "hang-early" || mode === "fail-late") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
        send({ type: "response.created", response: { id: "resp_bad" } });
        if (mode === "fail-late") send({ type: "response.output_text.delta", delta: "partial" });
        if (mode === "hang-early") return undefined;
        if (mode !== "cut-early") send({ type: "response.failed", error: { message: "boom" } });
        return res.end();
      }
      return responsesSse(res, body.model, body.tools?.map((tool) => tool.name));
    }

    if (req.url === "/go/openai/v1/chat/completions") return json(res, 200, completion("fallback-ok"));
    return json(res, 404, { error: { message: "unknown fake route" } });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  fake = `http://127.0.0.1:${upstream.address().port}`;

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-chatgpt-test-"));
  const config = createConfig({
    ROUTER_MINI_DATA_DIR: tempDir,
    ROUTER_MINI_OPENCODE_GO_ROOT: `${fake}/go`,
    ROUTER_MINI_CHATGPT_AUTHORIZE_URL: `${fake}/oauth/authorize`,
    ROUTER_MINI_CHATGPT_TOKEN_URL: `${fake}/oauth/token`,
    ROUTER_MINI_CHATGPT_RESPONSES_URL: `${fake}/backend-api/codex/responses`,
    ROUTER_MINI_CHATGPT_CALLBACK_PORT: "0",
    ROUTER_MINI_CHATGPT_OPEN_BROWSER: "0",
    ROUTER_MINI_CHATGPT_FIRST_CONTENT_TIMEOUT_MS: "500",
  });
  router = await startRouter({ config, port: 0 });
  apiKey = createApiKey(router.db, "test");
});

after(async () => {
  closeChatgptLogins();
  await router?.close();
  await new Promise((resolve) => upstream.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function call(pathname, { method = "GET", key = null, body, headers = {}, redirect = "manual", url = router.url } = {}) {
  const isString = typeof body === "string";
  const response = await fetch(url + pathname, {
    method,
    headers: {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...(body && !isString ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body ? (isString ? body : JSON.stringify(body)) : undefined,
    redirect,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    /* plain HTML or SSE */
  }
  return { response, text, json: payload };
}

async function dashboardCookie() {
  const response = await fetch(router.url + "/dashboard/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url },
    body: "password=1234",
    redirect: "manual",
  });
  assert.equal(response.status, 303);
  return (response.headers.get("set-cookie") || "").split(";")[0];
}

function clearChatgptAccounts() {
  for (const row of listProviders(router.db)) if (row.provider === "chatgpt") deleteProvider(router.db, row.id);
}

function addAccount(label, accountId) {
  return saveTokens(
    router.db,
    null,
    { access_token: `access-${label}`, refresh_token: `refresh-${label}`, expires_in: 3600, id_token: fakeIdToken(accountId, `${label}@example.test`) },
    label,
  );
}

async function startLogin(label, hostname = "127.0.0.1") {
  const cookie = await dashboardCookie();
  const origin = `http://${hostname}:${new URL(router.url).port}`;
  const response = await call(`/dashboard/providers/chatgpt/connect?label=${encodeURIComponent(label)}`, {
    url: origin,
    headers: { Cookie: cookie, Origin: origin },
  });
  assert.equal(response.response.status, 303, response.text.slice(0, 200));
  const waiting = new URL(response.response.headers.get("location"), origin);
  assert.equal(waiting.pathname, "/dashboard/providers");
  const url = new URL(waiting.searchParams.get("chatgpt_login") || "about:blank");
  return {
    url,
    waiting,
    state: url.searchParams.get("state"),
    redirectUri: url.searchParams.get("redirect_uri"),
  };
}

async function finishLogin(login, code, state = login.state) {
  const callback = new URL(login.redirectUri.replace("localhost", "127.0.0.1"));
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", state);
  const response = await fetch(callback, { redirect: "manual" });
  await response.text();
  return response;
}

test("authorize URL has every required Codex parameter and percent-encoded scope", () => {
  const config = createConfig({});
  const state = "state-123";
  const challenge = "challenge-abc";
  const redirectUri = "http://localhost:1455/auth/callback";
  const url = buildAuthorizeUrl(config, { state, challenge, redirectUri });

  assert.doesNotMatch(url, /scope=[^&]*\+/);
  assert.match(url, /scope=openid%20profile%20email%20offline_access%20api\.connectors\.read%20api\.connectors\.invoke/);
  const parsed = new URL(url);
  assert.equal(`${parsed.origin}${parsed.pathname}`, "https://auth.openai.com/oauth/authorize");
  assert.deepEqual(Object.fromEntries(parsed.searchParams), {
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    scope: SCOPE,
    code_challenge: challenge,
    code_challenge_method: "S256",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true",
    state,
    originator: "codex_cli_rs",
  });
});

test("Connect uses PKCE and state, stores no plaintext token, and renders the compact account list", async () => {
  resetCooldowns();
  authorizationCalls.length = 0;
  clearChatgptAccounts();
  expectedChallenge = null;

  const login = await startLogin("cg-one");
  assert.equal(login.waiting.origin, router.url);
  assert.equal(login.url.searchParams.get("response_type"), "code");
  assert.equal(login.url.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(login.url.searchParams.get("code_challenge_method"), "S256");
  assert.match(login.url.searchParams.get("scope") || "", /offline_access/);
  assert.ok(login.url.searchParams.get("code_challenge"));
  assert.ok(login.url.searchParams.get("state"));
  assert.match(login.redirectUri || "", /\/auth\/callback$/);
  expectedChallenge = login.url.searchParams.get("code_challenge");

  const callback = await finishLogin(login, "test-code");
  assert.equal(callback.status, 302);
  assert.ok(authorizationCalls.length === 1);
  assert.deepEqual(
    authorizationCalls[0],
    { clientIdOk: true, pkceOk: true, redirectOk: true, hasCode: true },
  );

  const row = listProviders(router.db).find((item) => item.provider === "chatgpt" && item.name === "cg-one");
  assert.ok(row);
  assert.equal(row.auth_type, "oauth");
  assert.equal(row.data.accountId, "acct-one");
  assert.equal(row.active, true);
  const stored = JSON.stringify(row.data);
  assert.equal(stored.includes("authorized-access"), false);
  assert.equal(stored.includes("authorized-refresh"), false);

  const bad = await startLogin("cg-bad");
  const rejected = await finishLogin(bad, "test-code", "wrong-state");
  assert.equal(rejected.status, 302);
  assert.match(rejected.headers.get("location") || "", /error=/);
  assert.equal(listProviders(router.db).some((item) => item.name === "cg-bad"), false);

  const cookie = await dashboardCookie();
  const page = await call("/dashboard/providers", { headers: { Cookie: cookie } });
  assert.match(page.text, /Connect ChatGPT/);
  assert.match(page.text, /cg-one/);
  assert.match(page.text, /class="chatgpt-section-label">ChatGPT \(OAuth\)<\/h2>/);
  assert.match(page.text, /class="chatgpt-risk">Uses a private ChatGPT endpoint\. It may change or be blocked\./);
  assert.match(page.text, /name="label" required maxlength="40" placeholder="e.g. luna-main"><button class="primary">Connect ChatGPT/);
  assert.doesNotMatch(page.text, /class="quota-cell">OAuth/);
  assert.match(page.text, /one@example\.test/);
  assert.doesNotMatch(page.text, /authorized-access/);
  closeChatgptLogins();
  clearChatgptAccounts();
});

test("refresh is single-flight and rotated tokens are stored atomically", async () => {
  resetCooldowns();
  refreshCalls.length = 0;
  clearChatgptAccounts();
  const id = addAccount("cg-refresh", "refresh-account");
  router.db.prepare("UPDATE providers SET data = JSON_SET(data, '$.expiresAt', ?) WHERE id = ?").run(Date.now() + 1000, id);
  const stale = getProvider(router.db, "chatgpt").find((item) => item.id === id);

  const [first, second] = await Promise.all([
    accessToken(router.db, stale, router.ctx.config),
    accessToken(router.db, stale, router.ctx.config),
  ]);
  assert.equal(refreshCalls.length, 1);
  assert.deepEqual(refreshCalls[0], { hasRefreshToken: true, clientIdOk: true });
  assert.ok(first);
  assert.ok(second);

  const after = getProvider(router.db, "chatgpt").find((item) => item.id === id);
  const stored = JSON.stringify(after.data);
  assert.equal(stored.includes("refreshed-access"), false);
  assert.equal(stored.includes("access-cg-refresh"), false);
  assert.ok(after.data.lastRefreshAt > 0);
  clearChatgptAccounts();
});

test("a 429 with a ~5 hour reset parks the seat and the combo falls straight through", async () => {
  resetCooldowns();
  responseCalls.length = 0;
  clearChatgptAccounts();
  addAccount("cg-cool", "cool-account");
  upsertProvider(router.db, "opencode-go", "apiKey", { apiKey: "go-key" }, "go");
  setCombo(router.db, "cg-429-combo", ["cg/gpt-6-luna", "ocg/deepseek-v4.1-flash"]);
  try {
    const result = await call("/v1/chat/completions", {
      method: "POST",
      key: apiKey,
      body: { model: "cg-429-combo", messages: [{ role: "user", content: "hi" }], stream: false },
    });
    assert.equal(result.response.status, 200, result.text.slice(0, 300));
    assert.equal(result.json.choices[0].message.content, "fallback-ok");
    assert.equal(responseCalls.filter((entry) => entry.accountId === "cool-account").length, 1);

    const left = router.db.prepare("SELECT COUNT(*) AS n FROM usage_log WHERE provider = 'chatgpt' AND status = 'error'").get().n;
    assert.ok(left >= 1);
    const row = getProvider(router.db, "chatgpt").find((item) => item.name === "cg-cool");
    assert.ok(row.data.rateLimitedUntil >= resetAt - 2000);
    assert.ok(row.data.rateLimitedUntil <= resetAt + 2000);
    const { modelCooldownLeft } = await import("../src/credentials.js");
    const parked = modelCooldownLeft("chatgpt", "gpt-6-luna");
    assert.ok(parked > 4 * 3600 * 1000);
    assert.ok(parked <= 5 * 3600 * 1000 + 61_000);
  } finally {
    deleteCombo(router.db, "cg-429-combo");
    clearChatgptAccounts();
    resetCooldowns();
  }
});

test("two ChatGPT accounts fail over by ChatGPT-Account-ID and cool only the limited model", async () => {
  resetCooldowns();
  responseCalls.length = 0;
  clearChatgptAccounts();
  addAccount("cg-cool", "cool-account");
  addAccount("cg-ok", "ok-account");
  const body = { model: "cg/gpt-6-luna", messages: [{ role: "user", content: "hi" }], stream: false };
  try {
    const first = await call("/v1/chat/completions", { method: "POST", key: apiKey, body });
    assert.equal(first.response.status, 200, first.text.slice(0, 300));
    assert.equal(first.json.choices[0].message.content, "hello");
    assert.deepEqual(
      responseCalls.map((entry) => entry.accountId),
      ["cool-account", "ok-account"],
    );

    const second = await call("/v1/chat/completions", { method: "POST", key: apiKey, body });
    assert.equal(second.response.status, 200, second.text.slice(0, 300));
    assert.equal(responseCalls.filter((entry) => entry.accountId === "cool-account").length, 1);

    const limited = getProvider(router.db, "chatgpt").find((item) => item.name === "cg-cool");
    assert.ok(limited.data.modelCooldowns["gpt-6-luna"] >= resetAt - 2000);
    assert.ok(limited.data.modelCooldowns["gpt-6-luna"] <= resetAt + 2000);
    const healthy = getProvider(router.db, "chatgpt").find((item) => item.name === "cg-ok");
    assert.equal(cooldownLeft(healthy), 0);
  } finally {
    clearChatgptAccounts();
    resetCooldowns();
  }
});

test("a stream that fails before the first content falls back; after content it does not", async () => {
  for (const [mode, stream] of [["fail-early", true], ["cut-early", true], ["hang-early", true], ["fail-early", false], ["fail-late", true]]) {
    clearChatgptAccounts();
    resetCooldowns();
    addAccount(`cg-${mode}`, mode);
    setCombo(router.db, "cg-mid-combo", ["cg/gpt-6-luna", "opencode-go/gpt-6-luna"]);
    upsertProvider(router.db, "opencode-go", "apiKey", { apiKey: "go-key" }, "go");
    const result = await call("/v1/chat/completions", {
      method: "POST",
      key: apiKey,
      body: { model: "cg-mid-combo", messages: [{ role: "user", content: "hi" }], stream },
    });
    assert.equal(result.response.status, 200, `${mode}: ${result.text.slice(0, 300)}`);
    if (mode === "fail-late") {
      assert.match(result.text, /partial/);
      assert.match(result.text, /boom/);
      assert.doesNotMatch(result.text, /fallback-ok/);
    } else {
      assert.match(result.text, /fallback-ok/, mode);
      assert.doesNotMatch(result.text, /resp_bad|boom/, mode);
    }
  }
  deleteCombo(router.db, "cg-mid-combo");
  clearChatgptAccounts();
  resetCooldowns();
});

test("Responses stream and nonstream convert text, tool calls and usage to chat.completions", async () => {
  resetCooldowns();
  responseCalls.length = 0;
  clearChatgptAccounts();
  addAccount("cg-stream", "stream-account");
  const body = {
    model: "cg/gpt-6-luna",
    messages: [
      { role: "system", content: "Be brief" },
      { role: "user", content: "lookup x" },
    ],
    tools: [{ type: "function", function: { name: "lookup", description: "find", parameters: { type: "object" } } }],
    stream: true,
  };
  try {
    const streamed = await call("/v1/chat/completions", { method: "POST", key: apiKey, body });
    assert.equal(streamed.response.status, 200, streamed.text.slice(0, 300));
    const chunks = streamed.text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => line.slice(6).trim())
      .filter((value) => value !== "[DONE]")
      .map((value) => JSON.parse(value));
    const content = chunks.map((entry) => entry.choices[0].delta.content || "").join("");
    assert.equal(content, "hello");
    const toolInit = chunks.find((entry) => entry.choices[0].delta.tool_calls?.[0]?.id);
    assert.equal(toolInit.choices[0].delta.tool_calls[0].function.name, "lookup");
    const args = chunks
      .map((entry) => entry.choices[0].delta.tool_calls?.[0]?.function?.arguments || "")
      .join("");
    assert.equal(args, '{"q":"x"}');
    assert.equal(chunks.at(-1).choices[0].finish_reason, "tool_calls");
    assert.equal(chunks.at(-1).usage.total_tokens, 10);
    assert.match(streamed.text, /data: \[DONE\]/);

    const request = responseCalls[0];
    assert.equal(request.hasAuth, true);
    assert.equal(request.originator, "codex_cli_rs");
    assert.equal(request.version, "0.167.1");
    assert.equal(request.accountId, "stream-account");
    assert.equal(request.stream, true);
    assert.equal(request.store, false);
    assert.equal(request.hasInput, true);
    assert.match(request.instructions, /Be brief/);
    assert.deepEqual(request.tools, ["lookup"]);

    const once = await call("/v1/chat/completions", {
      method: "POST",
      key: apiKey,
      body: { ...body, stream: false, tools: undefined },
    });
    assert.equal(once.response.status, 200, once.text.slice(0, 300));
    assert.equal(once.json.choices[0].message.content, "hello");
    assert.equal(once.json.usage.total_tokens, 10);
  } finally {
    clearChatgptAccounts();
    resetCooldowns();
  }
});

test("waiting page has a visible browser fallback and a working Cancel", async () => {
  closeChatgptLogins();
  const cookie = await dashboardCookie();
  const login = await startLogin("cg-wait");
  const waiting = await call(`/dashboard/providers?chatgpt_login=${encodeURIComponent(login.url.toString())}`, { headers: { Cookie: cookie } });
  assert.equal(waiting.response.status, 200);
  assert.match(waiting.text, /Open login page/);
  assert.match(waiting.text, /http-equiv="refresh"/);
  assert.match(waiting.text, /action="\/dashboard\/providers\/chatgpt\/cancel"/);
  assert.match(waiting.text, /Uses a private ChatGPT endpoint/);

  const cancelled = await call("/dashboard/providers/chatgpt/cancel", { method: "POST", headers: { Cookie: cookie, Origin: router.url } });
  assert.equal(cancelled.response.status, 303);
  assert.match(cancelled.response.headers.get("location") || "", /notice=ChatGPT/);
  closeChatgptLogins();
});

test("a second Connect closes the previous callback listener", async () => {
  resetCooldowns();
  clearChatgptAccounts();
  closeChatgptLogins();
  const config = router.ctx.config;
  const appPort = new URL(router.url).port;
  const first = await startChatgptLogin(router.db, config, { label: "cg-first", appPort });
  const firstPort = new URL(new URL(first).searchParams.get("redirect_uri")).port;
  const second = await startChatgptLogin(router.db, config, { label: "cg-second", appPort });
  const firstState = new URL(first).searchParams.get("state");
  const secondUrl = new URL(second);
  const secondState = secondUrl.searchParams.get("state");
  expectedChallenge = secondUrl.searchParams.get("code_challenge");

  try {
    const stale = await fetch(`http://127.0.0.1:${firstPort}/auth/callback?code=stale&state=${encodeURIComponent(firstState)}`, { redirect: "manual" });
    await stale.text();
    assert.equal(stale.status, 302);
    assert.match(stale.headers.get("location") || "", /error=/);
  } catch {
    // ECONNREFUSED is the expected result when the old listener was closed.
  }
  assert.equal(getProvider(router.db, "chatgpt").some((row) => row.name === "cg-first"), false);

  const current = new URL(secondUrl.searchParams.get("redirect_uri"));
  current.searchParams.set("code", "current-code");
  current.searchParams.set("state", secondState);
  const done = await fetch(current.toString().replace("localhost", "127.0.0.1"), { redirect: "manual" });
  await done.text();
  assert.equal(done.status, 302);
  assert.equal(getProvider(router.db, "chatgpt").some((row) => row.name === "cg-second"), true);
  closeChatgptLogins();
  clearChatgptAccounts();
});

test("callback returns to the validated dashboard origin and cookie is Lax", async () => {
  const port = Number(new URL(router.url).port);
  for (const hostname of ["localhost", "127.0.0.1"]) {
    const origin = `http://${hostname}:${port}`;
    const login = await startLogin(`cg-${hostname === "localhost" ? "local" : "ipv4"}`, hostname);
    assert.equal(login.waiting.origin, origin);
    const callback = new URL(login.redirectUri.replace("localhost", "127.0.0.1"));
    callback.searchParams.set("error", "access_denied");
    callback.searchParams.set("state", login.state);
    const response = await fetch(callback, { redirect: "manual" });
    assert.equal(response.status, 302);
    assert.equal(new URL(response.headers.get("location")).origin, origin);
  }

  const setCookie = (await fetch(router.url + "/dashboard/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url },
    body: "password=1234",
    redirect: "manual",
  })).headers.get("set-cookie");
  assert.match(setCookie || "", /SameSite=Lax/i);
  assert.doesNotMatch(setCookie || "", /SameSite=Strict/i);

  const cookie = await dashboardCookie();
  const after = await fetch(router.url + "/dashboard/providers", { headers: { Cookie: cookie } });
  assert.equal(after.status, 200);
  assert.match(await after.text(), /Providers/);
});

test("EADDRINUSE on the callback port names Codex CLI explicitly", () => {
  const busy = Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });
  assert.match(callbackPortError(busy, 1455).message, /another login.*Codex CLI/);
  assert.match(callbackPortError(new Error("boom"), 1455).message, /unavailable/);
});
