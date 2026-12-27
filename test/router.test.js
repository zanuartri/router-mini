import { relayOpenAIStream } from "../src/stream.js";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { createConfig } from "../src/config.js";
import { startRouter } from "../src/app.js";
import { createApiKey, hashKey, revokeApiKey, listApiKeys } from "../src/auth.js";
import { openDb, setCombo, upsertProvider } from "../src/db.js";
import { cooldownLeft, markCooldown, markModelCooldown, modelCooldownLeft, resetCooldowns, withAccounts } from "../src/credentials.js";
import { UpstreamError } from "../src/errors.js";
import { clientLabel } from "../src/events.js";
import { getQuota, quotaForAccount, commandCodeCreditPercent } from "../src/usage.js";
import { MODEL_CATALOG, PROVIDERS, parseModelRef } from "../src/catalog.js";
import { addCustomModel, enabledModels, loadCustomModels } from "../src/providerAdmin.js";
import { saveTokens } from "../src/providers/chatgpt.js";

const requests = [];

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

function sse(res, chunks) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const item of chunks) res.write(`data: ${JSON.stringify(item)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function ndjson(res, events) {
  res.writeHead(200, { "Content-Type": "application/x-ndjson" });
  for (const event of events) res.write(`${JSON.stringify(event)}\n`);
  res.end();
}

function completion(text) {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1,
    model: "test-model",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  };
}

const commandCodeEvents = [
  { type: "text-delta", text: "Hi " },
  { type: "text-delta", text: "there" },
  { type: "tool-input-start", id: "call_1", toolName: "lookup" },
  { type: "tool-input-delta", id: "call_1", delta: '{"query":"x"}' },
  { type: "tool-call", toolCallId: "call_1", toolName: "lookup", input: { query: "x" } },
  { type: "finish-step", finishReason: "tool-calls", usage: { inputTokens: 5, outputTokens: 2 } },
  { type: "finish" },
];

let upstream;
let router;
let tempDir;
let apiKey;

before(async () => {
  upstream = http.createServer(async (req, res) => {
    const bodyText = await readBody(req);
    let body = {};
    try {
      body = JSON.parse(bodyText || "{}");
    } catch {
      body = {};
    }
    requests.push({ url: req.url, headers: req.headers, body });

    if (req.url === "/alpha/generate") {
      if (req.headers.authorization?.includes("limited-key")) return json(res, 429, { error: { message: "weekly limit" } });
      if (body.params.messages.some((message) => message.content?.some((part) => part.text === "bad mock tool"))) {
        return ndjson(res, [{ type: "tool-input-start", id: "call_bad", toolName: "x".repeat(792) }]);
      }
      const offersLookup = body.params.tools?.some((tool) => tool.name === "lookup");
      return ndjson(res, offersLookup ? commandCodeEvents : commandCodeEvents
        .filter((event) => !event.type.startsWith("tool-"))
        .map((event) => event.type === "finish-step" ? { ...event, finishReason: "stop" } : event));
    }
    if (req.url === "/go/openai/v1/chat/completions") {
      if (body.model === "broken") return json(res, 500, { error: { message: "boom" } });
      if (body.model === "quota") return json(res, 429, { error: { message: "quota exhausted" } });
      if (body.stream) {
        return sse(res, [
          { id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: "hel" }, finish_reason: null }] },
          { id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: { content: "lo" }, finish_reason: null }] },
          { id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
        ]);
      }
      return json(res, 200, completion("hello"));
    }
    if (req.url === "/ds/chat/completions") {
      if (req.headers.authorization?.includes("bad-key")) return json(res, 401, { error: { message: "invalid key " + req.headers.authorization } });
      if (req.headers.authorization?.includes("gone-key")) return json(res, 404, { error: { message: "model not found" } });
      return json(res, 200, completion("deepseek-ok"));
    }
    if (req.url === "/or/chat/completions") {
      return json(res, 200, completion("openrouter-ok"));
    }
    if (req.url === "/or/embeddings") {
      return json(res, 200, { object: "list", data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }], usage: { prompt_tokens: 4 } });
    }
    if (req.url === "/wham/usage") {
      if (req.headers.authorization === "Bearer quota-401") return json(res, 401, {});
      if (req.headers.authorization === "Bearer quota-500") return json(res, 500, {});
      return json(res, 200, req.headers.authorization === "Bearer quota-one" ? { plan_type: "plus", rate_limit: { primary_window: { used_percent: 27, reset_after_seconds: 120 } } } : req.headers.authorization === "Bearer quota-resets-in" ? { plan_type: "plus", rate_limit: { primary_window: { used_percent: 59, resets_in_seconds: 120 } } } : { plan_type: "plus", rate_limit: { primary_window: { used_percent: 27, reset_at: "2030-01-01T00:00:00Z" }, secondary_window: { used_percent: 83, reset_after_seconds: 3600 } } });
    }
    return json(res, 404, { error: { message: "unknown fake route" } });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const fake = `http://127.0.0.1:${upstream.address().port}`;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-test-"));
  const config = createConfig({
    ROUTER_MINI_DATA_DIR: tempDir,
    ROUTER_MINI_COMMANDCODE_BASE_URL: fake,
    ROUTER_MINI_OPENCODE_GO_ROOT: `${fake}/go`,
    ROUTER_MINI_DEEPSEEK_BASE_URL: `${fake}/ds`,
    ROUTER_MINI_OPENROUTER_BASE_URL: `${fake}/or`,
    ROUTER_MINI_CHATGPT_USAGE_URL: `${fake}/wham/usage`,
  });
  router = await startRouter({ config, port: 0 });
  apiKey = createApiKey(router.db, "test");
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "cc-key" }, "cc");
  upsertProvider(router.db, "opencode-go", "apiKey", { apiKey: "go-key" }, "go");
  upsertProvider(router.db, "deepseek", "apiKey", { apiKey: "ds-key" }, "ds");
  upsertProvider(router.db, "openrouter", "apiKey", { apiKey: "or-key" }, "or");
  setCombo(router.db, "fallback-test", ["ocg/broken", "ocg/quota", "cmc/deepseek/deepseek-v4-flash"]);
  setCombo(router.db, "quota-test", ["ocg/quota", "cmc/deepseek/deepseek-v4-flash"]);
  setCombo(router.db, "utama", ["ocg/deepseek-v4.1-flash", "cmc/deepseek/deepseek-v4-flash"]);
});

after(async () => {
  await router?.close();
  await new Promise((resolve) => upstream.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function call(pathname, { method = "GET", key = apiKey, body, headers = {}, redirect = "follow" } = {}) {
  const isStringBody = typeof body === "string";
  const response = await fetch(router.url + pathname, {
    method,
    headers: {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...(body && !isStringBody ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body ? (isStringBody ? body : JSON.stringify(body)) : undefined,
    redirect,
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { response, text, json };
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

test("ROUTER_MINI_PORT overrides the default port and rejects bad values", async () => {
  assert.equal(createConfig({}).port, 20129);
  assert.equal(createConfig({ ROUTER_MINI_PORT: "  " }).port, 20129);
  assert.equal(createConfig({ ROUTER_MINI_PORT: "23456" }).port, 23456);
  for (const value of ["abc", "0", "-1", "70000", "12.5"]) {
    assert.throws(() => createConfig({ ROUTER_MINI_PORT: value }), /Invalid ROUTER_MINI_PORT/);
  }
  const instance = await startRouter({
    config: createConfig({ ROUTER_MINI_DATA_DIR: tempDir, ROUTER_MINI_PORT: "23457" }),
  });
  try {
    assert.equal(instance.port, 23457);
  } finally {
    await instance.close();
  }
});

test("API and dashboard require credentials", async () => {
  assert.equal((await call("/v1/models", { key: null })).response.status, 401);
  assert.equal((await call("/v1/models", { key: "sk-wrong" })).response.status, 401);
  assert.equal((await call("/v1/models")).response.status, 200);

  const login = await call("/dashboard/login", {
    method: "POST",
    key: null,
    body: "password=1234",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url },
    redirect: "manual",
  });
  assert.equal(login.response.status, 303, login.text);

  const cross = await call("/dashboard/login", {
    method: "POST",
    key: null,
    body: "password=1234",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "http://evil.example" },
  });
  assert.equal(cross.response.status, 403);

  const badHost = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: router.port, path: "/dashboard/login", headers: { Host: "evil.example" } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(badHost, 403);
});

test("sign-in takes the password only, default 1234 until changed by CLI", async () => {
  const signIn = (body) =>
    call("/dashboard/login", { method: "POST", key: null, body, headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url }, redirect: "manual" });
  const loginHtml = async () => (await call("/dashboard/login", { key: null })).text;
  assert.match(await loginHtml(), /value="1234"/);
  assert.equal((await signIn("password=1234")).response.status, 303);
  const wrong = await signIn("password=4321");
  assert.equal(wrong.response.status, 401);
  assert.equal(wrong.response.headers.get("set-cookie"), null);
  assert.equal((await signIn(`password=${apiKey}`)).response.status, 401);
  assert.equal((await call("/v1/models", { key: "1234" })).response.status, 401);
  assert.equal((await call("/dashboard", { key: null, headers: { Origin: "http://evil.example" } })).response.status, 403);

  const changed = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(process.cwd(), "src", "cli.js"), "password"], {
    env: { ...process.env, ROUTER_MINI_DATA_DIR: tempDir },
    input: "s3cret\n",
    encoding: "utf8",
  });
  assert.equal(changed.status, 0, changed.stderr);
  assert.doesNotMatch(router.db.prepare("SELECT value FROM meta WHERE key = 'dashboard_password'").get().value, /s3cret/);
  assert.equal((await signIn("password=1234")).response.status, 401);
  assert.equal((await signIn("password=s3cret")).response.status, 303);
  assert.doesNotMatch(await loginHtml(), /value="(1234|s3cret)"/);
  router.db.prepare("DELETE FROM meta WHERE key = 'dashboard_password'").run();
});

test("models lists provider models and combos", async () => {
  const { json } = await call("/v1/models");
  const ids = json.data.map((m) => m.id);
  assert.ok(ids.includes("cmc/deepseek/deepseek-v4-pro"));
  assert.ok(ids.includes("ocg/deepseek-v4.1-flash"));
  assert.ok(ids.includes("ds/deepseek-v4.1-flash"));
  assert.ok(ids.includes("openrouter/openai/text-embedding-3-small"));
  assert.ok(ids.includes("openrouter/baai/bge-m3"));
  assert.ok(ids.includes("fallback-test"));
});

test("Command Code request translation, tools and non-stream aggregation", async () => {
  const { response, json } = await call("/v1/chat/completions", {
    method: "POST",
    body: {
      model: "cmc/deepseek/deepseek-v4-flash",
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "look it up" },
      ],
      tools: [{ type: "function", function: { name: "lookup", description: "Lookup", parameters: { type: "object", properties: { query: { type: "string" } } } } }],
    },
  });
  assert.equal(response.status, 200);
  assert.equal(json.choices[0].message.content, "Hi there");
  assert.equal(json.choices[0].message.tool_calls[0].id, "call_1");
  assert.equal(json.choices[0].message.tool_calls[0].function.name, "lookup");
  assert.equal(json.choices[0].message.tool_calls[0].function.arguments, '{"query":"x"}');
  assert.equal(json.choices[0].finish_reason, "tool_calls");
  assert.deepEqual(json.usage, { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });

  const upstreamCall = requests.find((r) => r.url === "/alpha/generate");
  assert.equal(upstreamCall.body.params.system, "be brief");
  assert.equal(upstreamCall.body.params.messages[0].role, "user");
  assert.equal(upstreamCall.body.params.messages[0].content[0].text, "look it up");
  assert.equal(upstreamCall.body.params.tools[0].input_schema.type, "object");
  assert.equal(upstreamCall.body.params.stream, true);
  assert.equal(upstreamCall.headers.authorization, "Bearer cc-key");
  assert.ok(upstreamCall.headers["x-session-id"]);
});

test("Command Code streaming emits OpenAI chunks and tool calls", async () => {
  const { response, text } = await call("/v1/chat/completions", {
    method: "POST",
    body: { model: "cmc/deepseek/deepseek-v4-flash", messages: [{ role: "user", content: "hi" }], stream: true, tools: [{ type: "function", function: { name: "lookup" } }] },
  });
  assert.equal(response.status, 200);
  const lines = text.split("\n\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(lines.at(-1), "data: [DONE]");
  const chunks = lines.filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)));
  assert.equal(chunks[0].choices[0].delta.role, "assistant");
  assert.ok(chunks.some((chunk) => chunk.choices[0].delta.content === "Hi "));
  assert.ok(chunks.some((chunk) => chunk.choices[0].delta.tool_calls?.[0]?.function?.name === "lookup"));
  assert.ok(chunks.some((chunk) => chunk.choices[0].finish_reason === "tool_calls"));
});

test("invalid tool names are rejected without echoing them or sending poisoned history upstream", async () => {
  const model = "cmc/deepseek/deepseek-v4-flash";
  const name = "x".repeat(792);
  const count = requests.length;
  const history = await call("/v1/chat/completions", {
    method: "POST",
    body: { model, messages: [{ role: "assistant", tool_calls: [{ id: "bad", function: { name, arguments: "{}" } }] }] },
  });
  assert.equal(history.response.status, 400);
  assert.equal(history.json.error.type, "invalid_request_error");
  assert.match(history.json.error.message, /messages\[0\]\.tool_calls\[0\]/);
  assert.ok(!history.text.includes(name));
  assert.equal(requests.length, count);

  for (const stream of [false, true]) {
    const upstream = await call("/v1/chat/completions", {
      method: "POST",
      body: { model, stream, messages: [{ role: "user", content: "bad mock tool" }] },
    });
    assert.equal(upstream.response.status, stream ? 200 : 502);
    assert.match(upstream.text, /invalid or unoffered tool name/);
    assert.ok(!upstream.text.includes(name));
    assert.ok(!upstream.text.includes("call_bad"));
    if (stream) assert.match(upstream.text, /data: \[DONE\]/);
  }
});

test("OpenAI streaming validates assembled tool names before relaying fragments", async () => {
  for (const name of ["lookup", "unknown"]) {
    const frames = [name.slice(0, 3), name.slice(3)].map((part) => `data: ${JSON.stringify({
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: part } }] } }],
    })}\n\n`).join("");
    const output = [];
    const relay = relayOpenAIStream(new Response(frames), {
      write: (frame) => output.push(frame),
      end() {},
    }, undefined, undefined, new Set(["lookup"]), "opencode-go");
    if (name === "lookup") {
      await relay;
      assert.equal(output.join(""), frames);
    } else {
      await assert.rejects(relay, /invalid or unoffered tool name/);
      assert.deepEqual(output, []);
    }
  }
});

test("OpenCode Go passes through streaming and sends session header", async () => {
  const streamed = await call("/v1/chat/completions", {
    method: "POST",
    body: { model: "ocg/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }], stream: true },
  });
  assert.equal(streamed.response.status, 200);
  assert.match(streamed.text, /"content":"hel"/);
  assert.match(streamed.text, /data: \[DONE\]/);
  const upstreamCall = requests.find((r) => r.url === "/go/openai/v1/chat/completions");
  assert.equal(upstreamCall.headers.authorization, "Bearer go-key");
  assert.match(upstreamCall.headers["x-opencode-session"], /^ses_[a-f0-9]{32}$/);

  const plain = await call("/v1/chat/completions", {
    method: "POST",
    body: { model: "ocg/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(plain.json.choices[0].message.content, "hello");
});

test("combo falls back on error and quota", async () => {
  const errors = await call("/v1/chat/completions", {
    method: "POST",
    body: { model: "fallback-test", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(errors.response.status, 200, errors.text);
  assert.equal(errors.json.choices[0].message.content, "Hi there");

  const quota = await call("/v1/chat/completions", {
    method: "POST",
    body: { model: "quota-test", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(quota.response.status, 200);
  assert.equal(quota.json.choices[0].message.content, "Hi there");
});

test("a limited account is cooled down and the next account of the same provider serves the request", async () => {
  // "cc" is parked; "a-limited" answers 429 in the fake upstream, "b-ok" works
  router.db.prepare("UPDATE providers SET active = 0 WHERE name = 'cc'").run();
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "limited-key" }, "a-limited");
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "b-ok-key" }, "b-ok");
  resetCooldowns();
  try {
    const before = requests.length;
    for (let n = 0; n < 2; n++) {
      const res = await call("/v1/chat/completions", {
        method: "POST",
        body: { model: "cmc/deepseek/deepseek-v4-flash", messages: [{ role: "user", content: "hi" }] },
      });
      assert.equal(res.response.status, 200, res.text);
      assert.equal(res.json.choices[0].message.content, "Hi there");
    }
    const auths = requests.slice(before).filter((r) => r.url === "/alpha/generate").map((r) => r.headers.authorization);
    // request 1: a-limited (429) then b-ok; request 2: a-limited is cooling down, goes straight to b-ok
    assert.deepEqual(auths.map((a) => a.includes("b-ok-key")), [false, true, true]);
  } finally {
    router.db.prepare("DELETE FROM providers WHERE name IN ('a-limited', 'b-ok')").run();
    router.db.prepare("UPDATE providers SET active = 1 WHERE name = 'cc'").run();
    resetCooldowns();
  }
});

test("dashboard adds, lists (no keys) and removes labelled accounts", async () => {
  const cookie = await dashboardCookie();
  const form = (body) =>
    call("/dashboard/providers/key", {
      method: "POST",
      key: null,
      body,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url, Cookie: cookie },
      redirect: "manual",
    });
  const names = () => router.db.prepare("SELECT name FROM providers WHERE provider = 'openrouter' ORDER BY created_at, rowid").all().map((r) => r.name);
  assert.equal((await form("provider=openrouter&action=add&label=&key=or-extra-secret")).response.headers.get("location").includes("error="), true);
  assert.equal((await form("provider=openrouter&action=add&label=or2&key=or-extra-secret")).response.status, 303);
  assert.deepEqual(names(), ["or", "or2"]);
  await form("provider=openrouter&key=or-replaced");
  assert.deepEqual(names(), ["or", "or2"]);
  router.db.prepare("UPDATE providers SET data = ? WHERE name = 'or' ").run(JSON.stringify({ apiKey: "or-key" }));
  const page = await call("/dashboard/providers", { key: null, headers: { Cookie: cookie } });
  assert.ok(page.text.includes("<b class=\"account-label\">@or2</b>"));
  assert.ok(!page.text.includes("or-extra-secret") && !page.text.includes("or-replaced"));
  await form("provider=openrouter&action=remove&label=or2");
  assert.deepEqual(names(), ["or"]);
  router.db.prepare("UPDATE providers SET data = ? WHERE name = 'or'").run(JSON.stringify({ apiKey: "or-key" }));
});

test("DeepSeek, OpenRouter and embeddings pass through", async () => {
  const ds = await call("/v1/chat/completions", {
    method: "POST",
    body: { model: "deepseek/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(ds.json.choices[0].message.content, "deepseek-ok");
  const dsCall = requests.find((r) => r.url === "/ds/chat/completions");
  assert.equal(dsCall.body.model, "deepseek-flash");
  assert.equal(dsCall.headers.authorization, "Bearer ds-key");

  const or = await call("/v1/chat/completions", {
    method: "POST",
    body: { model: "openrouter/openai/gpt-4o-mini", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(or.json.choices[0].message.content, "openrouter-ok");
  assert.equal(or.response.headers.get("access-control-allow-origin"), null);

  const emb = await call("/v1/embeddings", {
    method: "POST",
    body: { model: "openrouter/openai/text-embedding-3-small", input: "hello" },
  });
  assert.equal(emb.response.status, 200);
  assert.deepEqual(emb.json.data[0].embedding, [0.1, 0.2]);
  const embCall = requests.find((r) => r.url === "/or/embeddings");
  assert.equal(embCall.body.model, "openai/text-embedding-3-small");
  assert.equal(embCall.headers.authorization, "Bearer or-key");
});

test("provider API keys can be added from a file and via dashboard, replaced and removed", async () => {
  const cliPath = path.join(process.cwd(), "src", "cli.js");
  const env = { ...process.env, ROUTER_MINI_DATA_DIR: tempDir };
  const keyFile = path.join(tempDir, "deepseek-key");
  fs.writeFileSync(keyFile, "ds-key-from-file\n");

  const added = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cliPath, "providers", "add", "deepseek", "--key-file", keyFile], {
    env,
    encoding: "utf8",
  });
  assert.equal(added.status, 0, added.stderr);
  assert.ok(!added.stdout.includes("ds-key-from-file"));
  assert.equal(
    JSON.parse(router.db.prepare("SELECT data FROM providers WHERE provider = 'deepseek'").get().data).apiKey,
    "ds-key-from-file",
  );

  const argumentKey = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cliPath, "providers", "add", "deepseek", "ds-key-as-argument"], {
    env,
    encoding: "utf8",
  });
  assert.notEqual(argumentKey.status, 0);
  assert.match(argumentKey.stderr, /--key-file/);

  const cookie = await dashboardCookie();
  const removed = await call("/dashboard/providers/key", {
    method: "POST",
    key: null,
    body: "provider=deepseek&action=remove",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url, Cookie: cookie },
    redirect: "manual",
  });
  assert.equal(removed.response.status, 303);
  assert.equal(router.db.prepare("SELECT COUNT(*) AS n FROM providers WHERE provider = 'deepseek'").get().n, 0);
  const noCredential = await call("/v1/chat/completions", {
    method: "POST",
    body: { model: "ds/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(noCredential.response.status, 401);

  const saved = await call("/dashboard/providers/key", {
    method: "POST",
    key: null,
    body: "provider=deepseek&key=ds-key-dashboard",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url, Cookie: cookie },
    redirect: "manual",
  });
  assert.equal(saved.response.status, 303);
  const page = await call("/dashboard/providers", { key: null, headers: { Cookie: cookie } });
  assert.equal(page.response.status, 200);
  assert.match(page.text, /Add account/);
  assert.ok(!page.text.includes("ds-key-dashboard"));

  const chat = await call("/v1/chat/completions", {
    method: "POST",
    body: { model: "ds/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(chat.response.status, 200);
  const upstreamCall = requests.filter((r) => r.url === "/ds/chat/completions").at(-1);
  assert.equal(upstreamCall.headers.authorization, "Bearer ds-key-dashboard");

  const badProvider = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cliPath, "providers", "add", "notaprovider", "--key-file", keyFile], {
    env,
    encoding: "utf8",
  });
  assert.notEqual(badProvider.status, 0);
});

test("usage log records attempts", async () => {
  const rows = router.db.prepare("SELECT provider, status FROM usage_log ORDER BY id").all();
  assert.ok(rows.some((row) => row.provider === "commandcode" && row.status === "ok"));
  assert.ok(rows.some((row) => row.provider === "opencode-go" && row.status === "error"));
});

test("databases with removed Jev data still open and drop the leftovers", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-legacy-"));
  const dbPath = path.join(dir, "legacy.sqlite");
  const legacy = openDb(dbPath);
  legacy
    .prepare("INSERT INTO providers(id, provider, name, auth_type, data, created_at, updated_at) VALUES(?,?,?,?,?,?,?)")
    .run("jev-row", "jev", "Jev", "none", "{}", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  legacy
    .prepare("INSERT INTO combos(id, name, models, created_at, updated_at) VALUES(?,?,?,?,?)")
    .run("combo-1", "legacy", JSON.stringify(["oc/jev-1.13-free", "cmc/deepseek/deepseek-v4-flash"]), "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  legacy
    .prepare("INSERT INTO combos(id, name, models, created_at, updated_at) VALUES(?,?,?,?,?)")
    .run("combo-2", "jev-only", JSON.stringify(["jev/jev-1.13-free"]), "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  legacy.close();

  const reopened = openDb(dbPath);
  assert.equal(reopened.prepare("SELECT COUNT(*) AS n FROM providers WHERE provider = 'jev'").get().n, 0);
  const models = JSON.parse(reopened.prepare("SELECT models FROM combos WHERE name = 'legacy'").get().models);
  assert.deepEqual(models, ["cmc/deepseek/deepseek-v4-flash"]);
  assert.equal(reopened.prepare("SELECT COUNT(*) AS n FROM combos WHERE name = 'jev-only'").get().n, 0);
  reopened.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("event stream needs a session and reports fallback without any content", async () => {
  assert.equal((await call("/dashboard/events", { key: null })).response.status, 401);
  assert.equal((await call("/dashboard/events")).response.status, 401); // an API key header is not a session
  const cookie = await dashboardCookie();
  assert.equal((await call("/dashboard/events", { key: null, headers: { Cookie: cookie, Origin: "http://evil.example" } })).response.status, 403);

  const abort = new AbortController();
  const stream = await fetch(router.url + "/dashboard/events", { headers: { Cookie: cookie }, signal: abort.signal });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("content-type"), /text\/event-stream/);

  const chat = (model) =>
    call("/v1/chat/completions", {
      method: "POST",
      headers: { "User-Agent": "opencode/1.0" },
      body: { model, messages: [{ role: "user", content: "secret-prompt" }] },
    });
  await chat("quota-test");
  await chat("ocg/broken");

  let text = "";
  const decoder = new TextDecoder();
  for await (const part of stream.body) {
    text += decoder.decode(part, { stream: true });
    if (text.includes('"type":"error"')) break;
  }
  abort.abort();
  const events = text.split("\n\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
  assert.deepEqual(
    events.map((e) => [e.type, e.provider, e.status, e.model]),
    [
      ["start", null, null, null],
      ["provider", "opencode-go", null, "quota"],
      ["fallback", "opencode-go", 429, "quota"],
      ["provider", "commandcode", null, "deepseek/deepseek-v4-flash"],
      ["success", "commandcode", 200, "deepseek/deepseek-v4-flash"],
      ["start", null, null, null],
      ["provider", "opencode-go", null, "broken"],
      ["error", "opencode-go", 500, "broken"],
    ],
  );
  assert.ok(events.every((e) => e.client === "opencode" && e.key.name === "test"));
  assert.equal(new Set(events.map((e) => e.key.id)).size, 1);
  assert.ok(!text.includes(apiKey));
  assert.doesNotMatch(text, /secret-prompt|go-key|Hi there|boom/);
  assert.equal(clientLabel("OpenAI/JS 4.0"), "client");
  assert.equal(clientLabel("pi/0.70 (win32)"), "pi");
  assert.equal(clientLabel("omp/1.2"), "omp");
});

test("activity rows carry the routed model and account, not the client label", async () => {
  const cookie = await dashboardCookie();
  const dashboard = await call("/dashboard", { key: null, headers: { Cookie: cookie } });
  const list = dashboard.text.match(/<ol id="activity">(.*?)<\/ol>/s);
  assert.ok(list, "activity list");
  assert.match(list[1], /<b>Command Code <span class="mono">· 200<\/span><\/b><small>deepseek\/deepseek-v4-flash · @cc · Succeeded<\/small>/);
  assert.match(list[1], /<b>OpenCode Go <span class="mono">· 429<\/span><\/b><small>quota · @go · Failed attempt<\/small>/);
  assert.doesNotMatch(list[1], /· (pi|omp|opencode|client)<\/small>/);

  const sandbox = { document: { documentElement: { dataset: {} }, querySelectorAll: () => [], addEventListener() {} } };
  vm.runInNewContext(fs.readFileSync(new URL("../src/ui/app.js", import.meta.url), "utf8"), sandbox);
  assert.equal(sandbox.attemptText({ model: "deepseek/deepseek-v4-flash", account: "deepseek-key", type: "success" }), "deepseek/deepseek-v4-flash · @deepseek-key · Succeeded");
  assert.equal(sandbox.attemptText({ model: "quota", type: "fallback" }), "quota · Failed attempt");
});

test("dashboard pages and assets render without secrets", async () => {
  const cookie = await dashboardCookie();
  for (const pathname of ["/dashboard", "/dashboard/playground", "/dashboard/providers", "/dashboard/usage", "/dashboard/combos", "/dashboard/keys"]) {
    const result = await call(pathname, { key: null, headers: { Cookie: cookie } });
    assert.equal(result.response.status, 200, pathname);
    assert.doesNotMatch(result.text, /cc-key|go-key|or-key/);
    if (pathname === "/dashboard/combos") {
      assert.match(result.text, /class="combo-card"/);
      assert.match(result.text, /class="custom-select seat-model"/);
      assert.doesNotMatch(result.text, /<select\b/);
      assert.match(result.text, /seat-add-button/);
      assert.match(result.text, /name="models"/);
      assert.doesNotMatch(result.text, /Move .* up|Move .* down/);
    }
  }
  for (const pathname of ["/dashboard/app.js", "/dashboard/app.css"]) {
    assert.equal((await call(pathname, { key: null })).response.status, 200, pathname);
  }
  assert.equal((await call("/dashboard/quotas", { key: null })).response.status, 401);
});

test("favicon loads without a session for signed-out pages", async () => {
  const icon = await call("/favicon.svg", { key: null });
  assert.equal(icon.response.status, 200);
  assert.match(icon.response.headers.get("content-type"), /^image\/svg\+xml/);
  assert.match(icon.text, /prefers-color-scheme/);
  assert.match(icon.text, /class="logo-route" d="M7 25V19a4 4 0 0 1 4-4h10/);
  assert.match(icon.text, /class="logo-accent"/);

  const legacy = await call("/favicon.ico", { key: null, redirect: "manual" });
  assert.equal(legacy.response.status, 301);
  assert.equal(legacy.response.headers.get("location"), "/favicon.svg");

  const cookie = await dashboardCookie();
  const dashboard = await call("/dashboard", { key: null, headers: { Cookie: cookie } });
  assert.match(dashboard.text, /class="logo-route" d="M7 25V19a4 4 0 0 1 4-4h10/);
  assert.match(dashboard.text, /class="logo-accent"/);
  const login = await call("/dashboard/login", { key: null });
  assert.equal(login.response.status, 200);
  assert.match(login.text, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/);
});

test("client lane has one node per active API key, independent of the harness", async () => {
  const cookie = await dashboardCookie();
  const laneOf = async () =>
    (await call("/dashboard", { key: null, headers: { Cookie: cookie } })).text.split('<div class="lane client-lane"><div>')[1].split('<div class="lane router-lane">')[0];

  const desktopKey = createApiKey(router.db, "DESKTOP-I84LUQN");
  const desktopId = listApiKeys(router.db).find((key) => key.name === "DESKTOP-I84LUQN").id;
  try {
    assert.match(await laneOf(), /<b>DESKTOP-I84LUQN<[/]b>/);
    for (const agent of ["pi/0.70", "omp/1.2", "opencode/2.2", "curl/8.5"]) {
      await call("/v1/chat/completions", {
        key: desktopKey,
        method: "POST",
        headers: { "User-Agent": agent },
        body: { model: "quota-test", messages: [{ role: "user", content: "hi" }] },
      });
    }
    const lane = await laneOf();
    assert.equal(lane.split("key-" + desktopId).length, 2);
    assert.doesNotMatch(lane, /<b>(pi|omp|opencode|client)<[/]b>/);
    assert.ok(!lane.includes(desktopKey));
  } finally {
    revokeApiKey(router.db, desktopId);
  }
  assert.doesNotMatch(await laneOf(), /DESKTOP-I84LUQN/);

  const sandbox = {
    document: { documentElement: { dataset: {} }, querySelectorAll: () => [], addEventListener() {} },
  };
  vm.runInNewContext(fs.readFileSync(new URL("../src/ui/app.js", import.meta.url), "utf8"), sandbox);
  const state = sandbox.routeState([
    { client: "key-1", providers: new Map(), done: false },
    { client: "key-1", providers: new Map(), done: true, failed: true },
    { client: "key-2", providers: new Map(), done: false },
  ]);
  assert.deepEqual([state["key-1"].status, state["key-1"].moving], ["failed", true]);
  assert.equal(state["key-2"].status, "active");
});

test("playground streams through the dashboard session and reports routing details", async () => {
  const cookie = await dashboardCookie();
  const page = await call("/dashboard/playground", { key: null, headers: { Cookie: cookie } });
  assert.equal(page.response.status, 200);
  assert.match(page.text, /class="custom-select" id="playground-model" data-name="model" data-value="fallback-test"/);
  assert.match(page.text, /role="option" data-value="fallback-test" aria-selected="true"/);
  assert.doesNotMatch(page.text, /role="option" data-value="utama" aria-selected="true"/);
  assert.doesNotMatch(page.text, /<select\b/);
  assert.doesNotMatch(page.text, /type="password"/);

  assert.equal((await call("/dashboard/playground/chat", { method: "POST", key: null, body: { prompt: "hi" } })).response.status, 401);
  const cross = await call("/dashboard/playground/chat", {
    method: "POST",
    key: null,
    body: { prompt: "hi" },
    headers: { Origin: "http://evil.example", Cookie: cookie },
  });
  assert.equal(cross.response.status, 403);

  const streamed = await call("/dashboard/playground/chat", {
    method: "POST",
    key: null,
    body: { prompt: "secret-prompt", model: "utama" },
    headers: { Origin: router.url, Cookie: cookie },
  });
  assert.equal(streamed.response.status, 200);
  assert.match(streamed.text, /"content":"hel"/);
  assert.match(streamed.text, /"content":"lo"/);
  const meta = streamed.text
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)))
    .find((chunk) => chunk.router_mini).router_mini;
  assert.equal(meta.provider, "opencode-go");
  assert.equal(meta.providerName, "OpenCode Go");
  assert.deepEqual([meta.attempt, meta.attempts, meta.fallback], [1, 2, false]);
  assert.ok(meta.ms >= 0);
  assert.deepEqual(meta.usage, { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 });
  assert.doesNotMatch(streamed.text, /go-key/);

  const fallback = await call("/dashboard/playground/chat", {
    method: "POST",
    key: null,
    body: { prompt: "again", model: "quota-test", effort: "high" },
    headers: { Origin: router.url, Cookie: cookie },
  });
  assert.equal(fallback.response.status, 200);
  assert.match(fallback.text, /"content":"Hi "/);
  assert.match(fallback.text, /"content":"there"/);
  const fallbackMeta = fallback.text
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)))
    .find((chunk) => chunk.router_mini).router_mini;
  assert.equal(fallbackMeta.provider, "commandcode");
  assert.deepEqual([fallbackMeta.attempt, fallbackMeta.attempts, fallbackMeta.fallback], [2, 2, true]);
  assert.equal(requests.filter((r) => r.url === "/alpha/generate").at(-1).body.params.model, "deepseek/deepseek-v4-flash");
});

test("playground default uses the first combo, then an enabled model, then explains an empty setup", async () => {
  const cookie = await dashboardCookie();
  const combos = router.db.prepare("SELECT id, name, models, created_at, updated_at FROM combos").all();
  const enabled = router.db.prepare("SELECT value FROM meta WHERE key = 'enabled_models'").get()?.value;
  router.db.prepare("DELETE FROM combos").run();
  try {
    const noCombo = await call("/dashboard/playground", { key: null, headers: { Cookie: cookie } });
    assert.match(noCombo.text, /data-value="cmc\/deepseek\/deepseek-v4-flash" aria-label="Model or combo"/);
    assert.match(noCombo.text, /role="option" data-value="cmc\/deepseek\/deepseek-v4-flash" aria-selected="true"/);
    assert.doesNotMatch(noCombo.text, /<select\b/);
    router.db.prepare("DELETE FROM meta WHERE key = 'enabled_models'").run();
    const empty = await call("/dashboard/playground", { key: null, headers: { Cookie: cookie } });
    assert.match(empty.text, /No model configured/);
    const chat = await call("/dashboard/playground/chat", {
      method: "POST",
      key: null,
      body: { prompt: "hi" },
      headers: { Origin: router.url, Cookie: cookie },
    });
    assert.equal(chat.response.status, 400, chat.text);
    assert.match(chat.text, /No model configured/);
  } finally {
    const restoreCombo = router.db.prepare("INSERT INTO combos(id, name, models, created_at, updated_at) VALUES(?, ?, ?, ?, ?)");
    for (const row of combos) restoreCombo.run(row.id, row.name, row.models, row.created_at, row.updated_at);
    if (enabled !== undefined) router.db.prepare("INSERT INTO meta(key, value) VALUES('enabled_models', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(enabled);
  }
});

test("routes parse with an optional @account; old routes keep meaning any account", () => {
  const plain = parseModelRef("cmc/deepseek/deepseek-v4-flash");
  assert.deepEqual([plain.provider, plain.model, plain.account], ["commandcode", "deepseek/deepseek-v4-flash", null]);
  const pinned = parseModelRef("cmc/deepseek/deepseek-v4-flash@cmc2");
  assert.deepEqual([pinned.provider, pinned.model, pinned.account], ["commandcode", "deepseek/deepseek-v4-flash", "cmc2"]);
  assert.equal(parseModelRef("ocg/deepseek-v4.1-flash").account, null);
  assert.equal(parseModelRef("nope/x@y"), null);
});

test("combo page saves routes with accounts and a pinned route uses only that account", async () => {
  const cookie = await dashboardCookie();
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "limited-key" }, "a-limited");
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "pin-ok-key" }, "b-pin");
  try {
    const save = await call("/dashboard/combos", {
      method: "POST",
      key: null,
      body: "name=pinned&models=" + encodeURIComponent("cmc/deepseek/deepseek-v4-flash@b-pin\nocg/deepseek-v4.1-flash"),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url, Cookie: cookie },
    });
    assert.match(save.text, /Saved combo pinned with 2 models/);
    assert.deepEqual(router.db.prepare("SELECT models FROM combos WHERE name = 'pinned'").get().models, '["cmc/deepseek/deepseek-v4-flash@b-pin","ocg/deepseek-v4.1-flash"]');
    assert.ok(save.text.includes('data-route="cmc/deepseek/deepseek-v4-flash@b-pin"'));
    assert.ok(save.text.includes('data-route="cmc/deepseek/deepseek-v4-flash"'));
    assert.ok(!/(pin-ok-key|limited-key)/.test(save.text));
    const before = requests.length;
    const res = await call("/v1/chat/completions", { method: "POST", body: { model: "pinned", messages: [{ role: "user", content: "hi" }] } });
    assert.equal(res.response.status, 200, res.text);
    const auths = requests.slice(before).filter((r) => r.url === "/alpha/generate").map((r) => r.headers.authorization);
    assert.deepEqual(auths, ["Bearer pin-ok-key"]);
    const missing = await call("/v1/chat/completions", { method: "POST", body: { model: "cmc/deepseek/deepseek-v4-flash@ghost", messages: [{ role: "user", content: "hi" }] } });
    assert.equal(missing.response.status, 401);
  } finally {
    router.db.prepare("DELETE FROM combos WHERE name = 'pinned'").run();
    router.db.prepare("DELETE FROM providers WHERE name IN ('a-limited', 'b-pin')").run();
    resetCooldowns();
  }
});

test("enabled models drive the Combo picker, are seeded from existing combos, and Test reports pass / key rejected / model missing", async () => {
  const cookie = await dashboardCookie();
  const form = (url, body) =>
    call(url, { method: "POST", key: null, body, headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url, Cookie: cookie }, redirect: "manual" });
  // first read seeds from models already used in combos
  router.db.prepare("DELETE FROM meta WHERE key = 'enabled_models'").run();
  const seeded = enabledModels(router.db);
  assert.ok(seeded.has("commandcode|deepseek/deepseek-v4-flash") && seeded.has("opencode-go|deepseek-v4.1-flash"));

  const model = MODEL_CATALOG.deepseek.find((entry) => (entry[4] || "llm") === "llm")[0];
  const route = `${PROVIDERS.deepseek.aliases.at(-1)}/${model}`;
  const picker = async () => (await call("/dashboard/combos", { key: null, headers: { Cookie: cookie } })).text;
  assert.ok(!(await picker()).includes(`data-route="${route}"`));
  assert.equal((await form("/dashboard/providers/models", `provider=deepseek&model=${encodeURIComponent(model)}`)).response.status, 303);
  assert.ok((await picker()).includes(`data-route="${route}"`));
  assert.ok((await picker()).includes('data-route="cmc/deepseek/deepseek-v4-flash"'));
  const providerPage = (await call("/dashboard/providers", { key: null, headers: { Cookie: cookie } })).text;
  assert.ok(providerPage.includes('data-test="model"'));
  assert.match(providerPage, /<form class="models-form" method="post" action="\/dashboard\/providers\/models">[^]*?<button class="models-save" type="submit">Save models<\/button>/);

  const custom = "qa/custom-model";
  const customRoute = `${PROVIDERS.deepseek.aliases.at(-1)}/${custom}`;
  const added = await form("/dashboard/providers/models", `provider=deepseek&action=add&model=${encodeURIComponent(custom)}`);
  assert.match(added.response.headers.get("location"), /notice=Added/);
  assert.ok((await picker()).includes(`data-route="${customRoute}"`));
  await form("/dashboard/providers/models", `provider=deepseek&model=${encodeURIComponent(model)}`);
  assert.ok(!(await picker()).includes(`data-route="${customRoute}"`));
  assert.ok((await picker()).includes(`data-route="${route}"`));

  upsertProvider(router.db, "deepseek", "apiKey", { apiKey: "bad-key" }, "ds-bad");
  upsertProvider(router.db, "deepseek", "apiKey", { apiKey: "gone-key" }, "ds-gone");
  try {
    const test = async (extra) => (await form("/dashboard/providers/test", `provider=deepseek&kind=model&model=${encodeURIComponent(model)}&${extra}`)).json;
    const good = router.db.prepare("SELECT name FROM providers WHERE provider = 'deepseek' AND name NOT IN ('ds-bad', 'ds-gone') ORDER BY created_at").get().name;
    const pass = await test(`account=${good}`);
    assert.equal(pass.ok, true, JSON.stringify(pass));
    const rejected = await test("account=ds-bad");
    assert.equal(rejected.ok, false);
    assert.match(rejected.message, /Key rejected/);
    assert.ok(!rejected.message.includes("bad-key"));
    const gone = await test("account=ds-gone");
    assert.match(gone.message, /Model not found/);
    const unknown = await form("/dashboard/providers/test", "provider=deepseek&kind=model&model=nope&account=ds");
    assert.equal(unknown.response.status, 400);
  } finally {
    router.db.prepare("DELETE FROM providers WHERE name IN ('ds-bad', 'ds-gone')").run();
    resetCooldowns();
  }
});

test("Command Code credit meter uses the plan limit and clamps remaining balance", () => {
  assert.equal(commandCodeCreditPercent(3.64), 36.4);
  assert.equal(commandCodeCreditPercent(6.19), 61.9);
  assert.equal(commandCodeCreditPercent(12), 100);
  assert.equal(commandCodeCreditPercent(5, "CommandCode", 20), 25);
});

test("quota is checked for every account; a failing account does not hide the others", async () => {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const auth = options?.headers?.Authorization || "";
    if (!String(url).startsWith("http://127.0.0.1:") || !/billing|whoami/.test(String(url))) return original(url, options);
    seen.push(auth);
    if (auth.includes("bad-key")) return new Response("{}", { status: 401 });
    const credits = { credits: { monthlyCredits: 12, purchasedCredits: 0, freeCredits: 0 }, windowLimits: { weekly: { used: 1, cap: 6 } } };
    return new Response(JSON.stringify(String(url).includes("credits") ? credits : {}), { status: 200 });
  };
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "bad-key" }, "cmc-bad");
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "good-key" }, "cmc-good");
  try {
    const result = await getQuota(router.db, router.config ?? createConfig({ ROUTER_MINI_COMMANDCODE_BASE_URL: `http://127.0.0.1:${upstream.address().port}` }), "commandcode");
    assert.deepEqual(result.accounts.map((a) => [a.label, a.ok]), [["cc", true], ["cmc-bad", false], ["cmc-good", true]]);
    assert.match(result.accounts[1].message, /Authentication failed/);
    assert.equal(result.accounts[2].quotas[0].remaining, 12);
    assert.ok(!JSON.stringify(result).includes("good-key") && !JSON.stringify(result).includes("bad-key"));
    assert.ok(seen.some((a) => a.includes("good-key")));
  } finally {
    globalThis.fetch = original;
    router.db.prepare("DELETE FROM providers WHERE name IN ('cmc-bad', 'cmc-good')").run();
  }
});

test("quota checks can be disabled, cached and given a fetch period", async () => {
  const cookie = await dashboardCookie();
  const isQuotaRequest = (url) =>
    /^\/(alpha\/(whoami|billing)|go\/v1\/usage|ds\/user\/balance|or\/credits|wham\/usage)/.test(url);
  const providerCalls = () => requests.filter((request) => isQuotaRequest(request.url)).length;
  const save = async (body) => {
    const saved = await call("/dashboard/quotas/settings", {
      method: "POST",
      key: null,
      body,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url, Cookie: cookie },
      redirect: "manual",
    });
    assert.equal(saved.response.status, 303);
    return saved;
  };

  const enabled = await save("enabled=1&interval=300&back=/dashboard/providers");
  assert.equal(enabled.response.headers.get("location"), "/dashboard/providers");
  const before = providerCalls();
  const first = await call("/dashboard/quotas", { key: null, headers: { Cookie: cookie } });
  assert.equal(first.response.status, 200);
  assert.equal(first.json.enabled, true);
  assert.equal(first.json.intervalSeconds, 300);
  assert.equal(first.json.cached, false);
  assert.equal(first.json.quotas.length, 5);
  const afterFirst = providerCalls();
  assert.ok(afterFirst > before);

  const second = await call("/dashboard/quotas", { key: null, headers: { Cookie: cookie } });
  assert.equal(second.json.cached, true);
  assert.equal(second.json.fetchedAt, first.json.fetchedAt);
  assert.equal(providerCalls(), afterFirst);

  const manual = await call("/dashboard/quotas?refresh=1", { key: null, headers: { Cookie: cookie } });
  assert.equal(manual.json.cached, false);
  assert.ok(providerCalls() > afterFirst);
  const beforeTargeted = providerCalls();
  const targeted = await call("/dashboard/quotas?refresh=1&provider=deepseek", { key: null, headers: { Cookie: cookie } });
  assert.equal(targeted.response.status, 200);
  assert.deepEqual(targeted.json.quotas.map((quota) => quota.provider), ["deepseek"]);
  assert.ok(providerCalls() - beforeTargeted < 3);
  const afterTargeted = await call("/dashboard/quotas", { key: null, headers: { Cookie: cookie } });
  assert.equal(afterTargeted.json.quotas.length, 5);
  const unknownProvider = await call("/dashboard/quotas?refresh=1&provider=not-real", { key: null, headers: { Cookie: cookie } });
  assert.equal(unknownProvider.response.status, 400);

  const disabled = await save("interval=300&back=/dashboard");
  assert.equal(disabled.response.headers.get("location"), "/dashboard");
  const beforeOff = providerCalls();
  const off = await call("/dashboard/quotas", { key: null, headers: { Cookie: cookie } });
  assert.equal(off.json.enabled, false);
  assert.deepEqual(off.json.quotas, []);
  assert.equal(providerCalls(), beforeOff);
  const providersPage = await call("/dashboard/providers", { key: null, headers: { Cookie: cookie } });
  assert.doesNotMatch(providersPage.text, /Balance checks are off/);
  assert.doesNotMatch(providersPage.text, /Provider limits &amp; balances/);
  assert.doesNotMatch(providersPage.text, /id="check-quota"/);
  assert.doesNotMatch(providersPage.text, /class="quota-settings"|class="quota-note"/);
  const usagePage = await call("/dashboard/usage", { key: null, headers: { Cookie: cookie } });
  assert.equal(usagePage.response.status, 200);
  assert.match(usagePage.text, /name="enabled" value="1">/);
  assert.match(usagePage.text, /class="quota-settings"/);
  assert.match(usagePage.text, /class="quota-note"/);
  assert.match(providersPage.text, /data-quota="deepseek">off</);
  assert.match(providersPage.text, /class="account-row"/);
  assert.doesNotMatch(providersPage.text, /<section class="provider-card api-provider"><header class="pc-head"><div class="pc-title"><b>DeepSeek<\/b>[\s\S]*?<div class="models-form"/);
  assert.match(providersPage.text, /class="models-head"/);
  assert.match(providersPage.text, /placeholder="Filter 9 models"/);
  assert.match(providersPage.text, /value="gpt-6.1-terra"/);
  assert.match(providersPage.text, /OAuth · Not connected[\s\S]*Connect ChatGPT/);
  assert.match(providersPage.text, /placeholder="Filter 105 models"/);
  assert.match(providersPage.text, /placeholder="Filter 42 models"/);
  assert.match(providersPage.text, /class="models-tools"/);
  assert.match(providersPage.text, /class="model-test" title="Test sends one short real request, a few tokens of credit\." data-test="model"/);
  assert.match(providersPage.text, /title="Tick to show in Combo"/);
  assert.match(providersPage.text, /class="models-form"[^>]*><input type="hidden" name="provider"/);
  assert.match(providersPage.text, /Add model by id \(not in the catalog yet\)/);
  assert.match(providersPage.text, /class="account-form" hidden/);
  assert.match(providersPage.text, /data-provider-add="deepseek" aria-expanded="false"/);
  assert.match(providersPage.text, /API key · 1 account ·/);
  assert.doesNotMatch(providersPage.text, /API key · 1 accounts ·/);
  assert.doesNotMatch(providersPage.text, /<table class="accounts"|Accounts, tried in this order/);

  await save("enabled=1&interval=5&back=/dashboard/providers");
  const clamped = await call("/dashboard/quotas", { key: null, headers: { Cookie: cookie } });
  assert.equal(clamped.json.intervalSeconds, 15);
  await save("enabled=1&interval=60&back=/dashboard/providers");
});

test("custom model ids are added, enabled and survive a reload", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rm-custom-"));
  const db = openDb(path.join(dir, "x.sqlite"));
  addCustomModel(db, "commandcode", "tencent/Hy4-Flash", "Hy4 Flash");
  assert.ok(MODEL_CATALOG.commandcode.some((entry) => entry[0] === "tencent/Hy4-Flash"));
  assert.ok(enabledModels(db).has("commandcode|tencent/Hy4-Flash"));
  assert.throws(() => addCustomModel(db, "commandcode", "tencent/Hy4-Flash"), /already listed/);
  assert.throws(() => addCustomModel(db, "commandcode", "bad id!"), /invalid/);
  MODEL_CATALOG.commandcode = MODEL_CATALOG.commandcode.filter((entry) => entry[0] !== "tencent/Hy4-Flash");
  loadCustomModels(db);
  assert.ok(MODEL_CATALOG.commandcode.some((entry) => entry[0] === "tencent/Hy4-Flash"));
  MODEL_CATALOG.commandcode = MODEL_CATALOG.commandcode.filter((entry) => entry[0] !== "tencent/Hy4-Flash");
});

test("a combo skips a model that just hit a limit, and activity names the account", async () => {
  resetCooldowns();
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "second-key" }, "second");
  const hits = () => requests.filter((r) => r.body?.model === "quota").length;
  try {
    const before = hits();
    for (let n = 0; n < 2; n++) {
      const res = await call("/v1/chat/completions", { method: "POST", body: { model: "quota-test", messages: [{ role: "user", content: "hi" }] } });
      assert.equal(res.response.status, 200, res.text);
    }
    // the 429 seat is tried once; the second request goes straight to the next seat
    assert.equal(hits() - before, 1);
    const row = router.db.prepare("SELECT account FROM usage_log WHERE provider = 'commandcode' AND status = 'ok' ORDER BY id DESC LIMIT 1").get();
    assert.ok(row.account, "successful attempt records the account label");
  } finally {
    router.db.prepare("DELETE FROM providers WHERE name = 'second'").run();
    resetCooldowns();
  }
});

test("a 429 parks only that model on that account, whatever its message", async () => {
  resetCooldowns();
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "k-a" }, "acc-a");
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "k-b" }, "acc-b");
  const only = (names) => router.db.prepare("UPDATE providers SET active = CASE WHEN name IN (" + names.map(() => "?").join(",") + ") THEN 1 ELSE 0 END WHERE provider = 'commandcode'").run(...names);
  try {
    only(["acc-a", "acc-b"]);
    const seen = [];
    const run = (model, msg) =>
      withAccounts(router.db, "commandcode", async (row) => {
        seen.push(model + ":" + row.name);
        if (row.name === "acc-a") throw new UpstreamError(429, msg, "commandcode", true);
        return row.name;
      }, null, model);
    await run("m1", "slow down");
    await run("m2", "slow down");
    // m1: a (429) then b; m2: a is still free for m2, 429s again, then b
    assert.deepEqual(seen, ["m1:acc-a", "m1:acc-b", "m2:acc-a", "m2:acc-b"]);
    await run("m1", "slow down");
    assert.deepEqual(seen.slice(4), ["m1:acc-b"]);
    resetCooldowns();
    seen.length = 0;
    await run("m1", "You've reached your weekly usage limit for your plan");
    await run("m2", "slow down");
    // even a plan-limit message parks just that model on that account; m2 still tries acc-a
    assert.deepEqual(seen, ["m1:acc-a", "m1:acc-b", "m2:acc-a", "m2:acc-b"]);
  } finally {
    router.db.prepare("DELETE FROM providers WHERE name IN ('acc-a', 'acc-b')").run();
    router.db.prepare("UPDATE providers SET active = 1 WHERE name = 'cc'").run();
    resetCooldowns();
  }
});

test("a seat pinned to one account does not park the same model pinned to another account", async () => {
  resetCooldowns();
  markModelCooldown("commandcode", "m", 429, "acc-a");
  assert.ok(modelCooldownLeft("commandcode", "m", "acc-a") > 0);
  assert.equal(modelCooldownLeft("commandcode", "m", "acc-b"), 0);
  assert.equal(modelCooldownLeft("commandcode", "m"), 0);
  resetCooldowns();
});

test("ChatGPT usage parses both windows, a single window, null percent, and HTTP failures with mock upstream", async () => {
  const config = createConfig({ ROUTER_MINI_DATA_DIR: tempDir, ROUTER_MINI_CHATGPT_USAGE_URL: `http://127.0.0.1:${upstream.address().port}/wham/usage` });
  const run = async (name, token) => {
    const id = saveTokens(router.db, null, { access_token: token, refresh_token: "fake-refresh", expires_in: 3600 }, name);
    const row = router.db.prepare("SELECT * FROM providers WHERE id = ?").get(id);
    row.data = JSON.parse(row.data);
    try { return await quotaForAccount(config, "chatgpt", row, router.db); }
    finally { router.db.prepare("DELETE FROM providers WHERE id = ?").run(id); }
  };
  const both = await run("quota-both", "quota-ok");
  assert.equal(both.ok, true);
  assert.deepEqual(both.quotas.map(({ name, used, total }) => [name, used, total]), [["Session (5h)", 27, 100], ["Weekly", 83, 100]]);
  assert.equal(both.plan, "plus");
  assert.equal(both.quotas[1].remaining, 17);
  const one = await run("quota-one", "quota-one");
  assert.deepEqual(one.quotas.map((q) => q.name), ["Session (5h)"]);
  assert.ok(one.quotas[0].resetAt);
  const resetsIn = await run("quota-resets-in", "quota-resets-in");
  assert.equal(resetsIn.quotas[0].used, 59);
  assert.ok(resetsIn.quotas[0].resetAt);
  const unauthorized = await run("quota-401", "quota-401");
  assert.match(unauthorized.message, /Reconnect/);
  const failed = await run("quota-500", "quota-500");
  assert.match(failed.message, /500/);
});

test("a 403 parks only that model on the account, a 401 parks the whole account", async () => {
  resetCooldowns();
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "k-x" }, "acc-x");
  try {
    const row = router.db.prepare("SELECT * FROM providers WHERE name = 'acc-x'").get();
    markCooldown(row, 403, "m1");
    assert.equal(cooldownLeft(row), 0);
    markCooldown(row, 401, "m1");
    assert.ok(cooldownLeft(row) > 0);
  } finally {
    router.db.prepare("DELETE FROM providers WHERE name = 'acc-x'").run();
    resetCooldowns();
  }
});

test("quota reset in epoch seconds is not read as January 1970; a plain balance has no total", async () => {
  const original = globalThis.fetch;
  const reset = Math.floor(Date.now() / 1000) + 3600;
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes("balance")
    ? { balance_infos: [{ currency: "USD", total_balance: "5" }] }
    : { usage: { weekly: { percent: 1, resetsAt: reset } } }));
  try {
    upsertProvider(router.db, "deepseek", "apiKey", { apiKey: "k" }, "epoch-ds");
    upsertProvider(router.db, "opencode-go", "apiKey", { apiKey: "k" }, "epoch-go");
    const go = await getQuota(router.db, createConfig({}), "opencode-go");
    assert.equal(go.accounts.at(-1).quotas[0].resetAt, new Date(reset * 1000).toISOString());
    const ds = await getQuota(router.db, createConfig({}), "deepseek");
    assert.equal(ds.accounts.at(-1).quotas[0].total, null);
  } finally {
    globalThis.fetch = original;
    router.db.prepare("DELETE FROM providers WHERE name IN ('epoch-ds', 'epoch-go')").run();
  }
});

test("OpenRouter top-ups are a balance without a total", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: { total_credits: 10, total_usage: 3 } }));
  try {
    const result = await getQuota(router.db, createConfig({}), "openrouter");
    assert.equal(result.quotas[0].total, null);
    assert.equal(result.quotas[0].remaining, 7);
  } finally {
    globalThis.fetch = original;
  }
});

test("renaming a combo from the dashboard works", async () => {
  const cookie = await dashboardCookie();
  const post = (body) => call("/dashboard/combos", { method: "POST", key: null, body, headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url, Cookie: cookie } });
  await post("name=rename-me&models=cmc%2Fdeepseek%2Fdeepseek-v4-pro");
  const page = await post("action=rename&name=rename-me&newName=renamed-ok");
  assert.match(page.text, /<b>renamed-ok<\/b>/);
  await post("action=delete&name=renamed-ok");
});

test("combos are created empty without overwriting, and can be deleted", async () => {
  const cookie = await dashboardCookie();
  const post = (body) => call("/dashboard/combos", { method: "POST", key: null, body, headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: router.url, Cookie: cookie } });
  const stored = () => router.db.prepare("SELECT models FROM combos WHERE name = 'fresh'").get()?.models;
  await post("action=create&name=fresh");
  assert.equal(stored(), "[]");
  const listed = await call("/v1/models");
  assert.doesNotMatch(listed.text, /"fresh"/);
  const chat = await call("/v1/chat/completions", { method: "POST", body: { model: "fresh", messages: [{ role: "user", content: "hi" }] } });
  assert.equal(chat.response.status, 400);
  await post("name=fresh&models=cmc%2Fdeepseek%2Fdeepseek-v4-flash");
  await post("action=create&name=fresh");
  assert.equal(stored(), '["cmc/deepseek/deepseek-v4-flash"]');
  await post("action=delete&name=fresh");
  assert.equal(stored(), undefined);
});
