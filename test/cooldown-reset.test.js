import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createConfig } from "../src/config.js";
import { startRouter } from "../src/app.js";
import { createApiKey } from "../src/auth.js";
import { getProvider, setCombo, upsertProvider } from "../src/db.js";
import { availableAccounts, cooldownLeft, modelCooldownLeft, resetCooldowns } from "../src/credentials.js";
import { getQuota, usageResetMs } from "../src/usage.js";
import { MAX_RESET_MS, parseResetMs, readUpstreamError } from "../src/errors.js";
import { streamCommandCode } from "../src/providers/commandcode.js";
import { chatCompletionFromResponses } from "../src/providers/chatgpt.js";

const hour = 3600e3;
const future = (hours) => Date.now() + hours * hour;
const iso = (hours) => new Date(future(hours)).toISOString();
const sec = (hours) => Math.floor(future(hours) / 1000);

let upstream;
let router;
let tempDir;
let apiKey;
let fake;
const creditError = "You have insufficient credits to make this request. Please purchase more credits to continue using the service.";
const commandCodeAttempts = [];

let creditsRefilled = false;

function json(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(body);
}

before(async () => {
  upstream = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const key = req.headers.authorization || "";

    if (req.url === "/alpha/generate") {
      commandCodeAttempts.push(key);
      if (key.includes("cc-credit")) {
        if (creditsRefilled) {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.end('data: {"type":"text-delta","text":"ok"}\n\n');
          return;
        }
        return json(res, 400, { error: { message: creditError } });
      }
      if (key.includes("cc-invalid")) return json(res, 400, { error: { message: "Invalid request payload" } });
      if (key.includes("cc-healthy")) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end('data: {"type":"text-delta","text":"ok"}\n\n');
        return;
      }
      if (key.includes("cc-stream-429")) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(`data: ${JSON.stringify({ type: "error", statusCode: 429, error: { message: "limit", resets_at: sec(20) } })}\n\n`);
        return;
      }
      if (key.includes("cc-weekly")) {
        return json(res, 429, {
          error: { message: `You've reached your weekly usage limit for your plan. Your limit resets at ${iso(20)}. Please wait.` },
        });
      }
      if (key.includes("cc-plain")) return json(res, 429, { error: { message: "slow down" } });
      if (key.includes("cc-403")) return json(res, 403, { error: { message: "blocked", resets_at: sec(20) } });
      return json(res, 500, { error: { message: "unexpected" } });
    }
    if (req.url.startsWith("/alpha/whoami")) return json(res, 200, { data: {} });
    if (req.url === "/alpha/billing/subscriptions") {
      return json(res, 200, { data: key.includes("cc-credit-no-reset") ? {} : { currentPeriodEnd: iso(720) } });
    }
    if (req.url === "/alpha/billing/credits") {
      if (key.includes("cc-credit") && creditsRefilled) {
        return json(res, 200, { credits: { monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 }, windowLimits: {} });
      }
      if (key.includes("cc-full")) {
        return json(res, 200, {
          credits: { monthlyCredits: 0, purchasedCredits: 0, freeCredits: 0 },
          windowLimits: {
            fiveHour: { used: 10, cap: 10, resetAt: iso(5) },
            weekly: { used: 50, cap: 50, resetAt: iso(20) },
          },
        });
      }
      return json(res, 200, {
        credits: { monthlyCredits: 5, purchasedCredits: 0, freeCredits: 0 },
        windowLimits: { fiveHour: { used: 2, cap: 10, resetAt: iso(5) } },
      });
    }

    if (req.url === "/go/openai/v1/chat/completions") {
      if (key.includes("go-plain")) return json(res, 402, { error: { message: "limit used up" } });
      if (key.includes("go-403")) return json(res, 403, { error: { message: "blocked", resets_at: sec(20) } });
      return json(res, 200, {
        id: "chatcmpl-ok", object: "chat.completion", created: 1, model: "ok",
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }
    if (req.url === "/go/v1/usage") {
      if (key.includes("go-full") || key.includes("go-plain")) {
        return json(res, 200, {
          usage: {
            rolling: { percent: 100, resetsAt: iso(5) },
            weekly: { percent: 100, resetsAt: iso(20) },
            monthly: { percent: 40, resetsAt: iso(720) },
          },
        });
      }
      return json(res, 200, { usage: { rolling: { percent: 30, resetsAt: iso(5) } } });
    }
    if (req.url === "/go/v1/usage-hang") return undefined;
    return json(res, 404, { error: { message: "unknown fake route" } });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  fake = `http://127.0.0.1:${upstream.address().port}`;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-cooldown-reset-"));
  const config = createConfig({
    ROUTER_MINI_DATA_DIR: tempDir,
    ROUTER_MINI_COMMANDCODE_BASE_URL: fake,
    ROUTER_MINI_OPENCODE_GO_ROOT: `${fake}/go`,
  });
  router = await startRouter({ config, port: 0 });
  apiKey = createApiKey(router.db, "test");
});

after(async () => {
  await router?.close();
  await new Promise((resolve) => upstream.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function call(body) {
  const response = await fetch(router.url + "/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], ...body }),
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* sse */ }
  return { response, text, data };
}

function addProvider(provider, name, api) {
  upsertProvider(router.db, provider, "apiKey", { apiKey: api }, name);
  return getProvider(router.db, provider).find((item) => item.name === name);
}

function cleanup(names) {
  for (const [provider, name] of names) router.db.prepare("DELETE FROM providers WHERE provider = ? AND name = ?").run(provider, name);
  resetCooldowns();
}

test("parseResetMs covers headers, payload fields, text ISO, and bounds", () => {
  const now = Date.now();
  const target = sec(3);
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 2000, `${actual} != ${expected}`);
  near(parseResetMs({}, new Headers({ "Retry-After": "180" })), now + 180e3);
  near(parseResetMs({}, new Headers({ "Retry-After": iso(2) })), now + 2 * hour);
  near(parseResetMs({}, new Headers({ "x-ratelimit-reset": String(target) })), target * 1000);
  near(parseResetMs({}, new Headers({ "x-reset-at": String(target * 1000) })), target * 1000);
  near(parseResetMs({ resets_at: target }), target * 1000);
  near(parseResetMs({ error: { resets_at_ms: target * 1000 } }), target * 1000);
  near(parseResetMs({ reset_at: iso(4) }), now + 4 * hour);
  near(parseResetMs({ resets_in_seconds: 7200 }), now + 2 * hour);
  near(parseResetMs({ error: { retry_after_seconds: 900 } }), now + 900e3);
  near(parseResetMs(null, null, `Your limit resets at ${iso(20)}. Please wait.`), now + 20 * hour);
  assert.equal(parseResetMs({ resets_at: sec(-1) }), null);
  assert.equal(parseResetMs({ resets_at_ms: now + MAX_RESET_MS + 60e3 }), null);
  assert.equal(parseResetMs({}, null, "slow down"), null);
});

test("readUpstreamError and stream error events fill resetsAtMs", async () => {
  const message = `Your weekly limit resets at ${iso(20)}. Please wait.`;
  const err = await readUpstreamError(new Response(JSON.stringify({ error: { message } }), { status: 429 }), "commandcode");
  assert.ok(Math.abs(err.resetsAtMs - (Date.now() + 20 * hour)) < 2000);

  const ccRes = new Response(
    `data: ${JSON.stringify({ type: "error", statusCode: 429, error: { message, resets_at: sec(8) } })}\n\n`,
  );
  await assert.rejects(
    () => streamCommandCode(ccRes, { write() {}, end() {} }, "m", null, null),
    (error) => Math.abs(error.resetsAtMs - sec(8) * 1000) < 2000,
  );

  const cgEvent = { type: "error", code: "usage_limit_reached", message: "limit", resets_in_seconds: 3600 };
  await assert.rejects(
    () => chatCompletionFromResponses(new Response(`data: ${JSON.stringify(cgEvent)}\n\n`), "m"),
    (error) => error.status === 429 && Math.abs(error.resetsAtMs - (Date.now() + hour)) < 2000,
  );
});

test("usageResetMs picks the longest full window and falls back on missing/partial/timed-out usage", async () => {
  const go = addProvider("opencode-go", "go-full", "go-full-key");
  const goConfig = createConfig({
    ROUTER_MINI_DATA_DIR: tempDir,
    ROUTER_MINI_OPENCODE_GO_ROOT: `${fake}/go`,
  });
  const goReset = await usageResetMs(goConfig, "opencode-go", go);
  assert.ok(Math.abs(goReset - (Date.now() + 20 * hour)) < 2000);

  const cc = addProvider("commandcode", "cc-full", "cc-full-key");
  const ccConfig = createConfig({
    ROUTER_MINI_DATA_DIR: tempDir,
    ROUTER_MINI_COMMANDCODE_BASE_URL: fake,
  });
  const ccReset = await usageResetMs(ccConfig, "commandcode", cc);
  assert.ok(Math.abs(ccReset - (Date.now() + 20 * hour)) < 2000);

  assert.equal(await usageResetMs(goConfig, "opencode-go", addProvider("opencode-go", "go-partial", "go-key")), null);
  const started = Date.now();
  const hangConfig = createConfig({ ROUTER_MINI_DATA_DIR: tempDir, ROUTER_MINI_OPENCODE_GO_ROOT: fake });
  assert.equal(await usageResetMs(hangConfig, "opencode-go", addProvider("opencode-go", "go-hang", "go-hang-key"), 300), null);
  assert.ok(Date.now() - started < 1000, "usage lookup stays short");

  cleanup([
    ["opencode-go", "go-full"], ["commandcode", "cc-full"],
    ["opencode-go", "go-partial"], ["opencode-go", "go-hang"],
  ]);
});

test("429/402 without a reset time uses the full usage window, persists it, and fails over quickly", async () => {
  const limited = addProvider("opencode-go", "go-limited", "go-plain-key");
  addProvider("opencode-go", "go-healthy", "go-key");
  try {
    const started = Date.now();
    const result = await call({ model: "ocg/deepseek-v4.1-flash" });
    assert.equal(result.response.status, 200, result.text.slice(0, 200));
    assert.equal(result.data.choices[0].message.content, "ok");
    assert.ok(Date.now() - started < 5000, "failover is not held by usage lookup");

    const row = getProvider(router.db, "opencode-go").find((item) => item.name === "go-limited");
    const until = row.data.modelCooldowns?.["deepseek-v4.1-flash"];
    assert.ok(Math.abs(until - (Date.now() + 20 * hour)) < 2000, "long reset stored in providers.data");
    assert.equal(cooldownLeft(row), 0, "only that model on that account is parked");
    resetCooldowns();
    assert.equal(modelCooldownLeft("opencode-go", "deepseek-v4.1-flash"), 0);
    assert.ok(until > Date.now(), "cooldown survives clearing in-memory state (restart)");
  } finally {
    cleanup([["opencode-go", "go-limited"], ["opencode-go", "go-healthy"]]);
  }
});

test("401/403 stay at 60 minutes even when the error carries a reset time", async () => {
  const cc = addProvider("commandcode", "cc-403", "cc-403-key");
  const go = addProvider("opencode-go", "go-403", "go-403-key");
  try {
    const { markCooldown } = await import("../src/credentials.js");
    const err = await readUpstreamError(new Response(JSON.stringify({ error: { message: "blocked", resets_at: sec(20) } }), { status: 403 }), "commandcode");
    assert.ok(err.resetsAtMs > 0, "parser still reads the 403 reset time");
    markCooldown(go, 403, null, err.resetsAtMs, router.db);
    assert.ok(Math.abs(cooldownLeft(go) - 60 * 60e3) < 2000);
    markCooldown(cc, 401, "m", err.resetsAtMs, router.db);
    assert.ok(Math.abs(cooldownLeft(cc) - 60 * 60e3) < 2000);
  } finally {
    cleanup([["commandcode", "cc-403"], ["opencode-go", "go-403"]]);
  }
});

test("stream error reset parks the account after SSE headers", async () => {
  const model = "deepseek/deepseek-v4-flash";
  addProvider("commandcode", "cc-stream-429", "cc-stream-429-key");
  try {
    const result = await call({ model: "cmc/deepseek/deepseek-v4-flash", stream: true });
    assert.equal(result.response.status, 200);
    assert.match(result.text, /"code":429/);
    const until = getProvider(router.db, "commandcode").find((item) => item.name === "cc-stream-429").data.modelCooldowns?.[model];
    assert.ok(Math.abs(until - (Date.now() + 20 * hour)) < 2000, `stream cooldown was ${until}`);
  } finally {
    cleanup([["commandcode", "cc-stream-429"]]);
  }
});

test("combo per-model cooldown uses the usage reset", async () => {
  addProvider("opencode-go", "go-combo-limited", "go-plain-key");
  addProvider("opencode-go", "go-combo-healthy", "go-key");
  setCombo(router.db, "smart-cooldown-combo", ["ocg/deepseek-v4.1-flash@go-combo-limited", "ocg/deepseek-v4.1-flash@go-combo-healthy"]);
  try {
    const result = await call({ model: "smart-cooldown-combo" });
    assert.equal(result.response.status, 200, result.text.slice(0, 200));
    const left = modelCooldownLeft("opencode-go", "deepseek-v4.1-flash", "go-combo-limited");
    assert.ok(Math.abs(left - 20 * hour) < 2000, `combo cooldown was ${left}`);
  } finally {
    router.db.prepare("DELETE FROM combos WHERE name = 'smart-cooldown-combo'").run();
    cleanup([["opencode-go", "go-combo-limited"], ["opencode-go", "go-combo-healthy"]]);
  }
});

test("Command Code credit 400 parks the pinned seat until billing reset; ordinary 400 stays eligible", async () => {
  const model = "tencent/hy4-flash";
  addProvider("commandcode", "credit", "cc-credit");
  addProvider("commandcode", "invalid", "cc-invalid");
  addProvider("commandcode", "healthy", "cc-healthy");
  setCombo(router.db, "credit-combo", [`cmc/${model}@credit`, `cmc/${model}@invalid`, `cmc/${model}@healthy`]);
  try {
    const start = commandCodeAttempts.length;
    const first = await call({ model: "credit-combo" });
    assert.equal(first.response.status, 200, first.text);
    assert.deepEqual(commandCodeAttempts.slice(start), ["Bearer cc-credit", "Bearer cc-invalid", "Bearer cc-healthy"]);
    const left = modelCooldownLeft("commandcode", model, "credit");
    assert.ok(Math.abs(left - 720 * hour) < 2000, `credit cooldown was ${left}`);
    assert.equal(modelCooldownLeft("commandcode", model, "invalid"), 0);
    const invalid = await call({ model: `cmc/${model}@invalid` });
    assert.equal(invalid.response.status, 400);
    resetCooldowns();
    const next = await call({ model: "credit-combo" });
    assert.equal(next.response.status, 200, next.text);
    assert.deepEqual(commandCodeAttempts.slice(start + 4), ["Bearer cc-invalid", "Bearer cc-healthy"]);
  } finally {
    router.db.prepare("DELETE FROM combos WHERE name = 'credit-combo'").run();
    cleanup([["commandcode", "credit"], ["commandcode", "invalid"], ["commandcode", "healthy"]]);
  }
});

test("Command Code credit 400 without a billing reset uses the existing ten-minute fallback", async () => {
  addProvider("commandcode", "credit", "cc-credit-no-reset");
  try {
    const failure = await call({ model: "cmc/tencent/hy4-flash@credit" });
    assert.equal(failure.response.status, 402);
    assert.match(failure.data.error.message, /insufficient credits/);
    const start = commandCodeAttempts.length;
    const cooling = await call({ model: "cmc/tencent/hy4-flash@credit" });
    assert.equal(cooling.response.status, 429);
    assert.equal(commandCodeAttempts.length, start);
  } finally {
    cleanup([["commandcode", "credit"]]);
  }
});

test("a fresh quota fetch with credits left clears a stuck billing-period cooldown", async () => {
  const model = "tencent/hy4-flash";
  addProvider("commandcode", "credit-reset", "cc-credit");
  const config = createConfig({
    ROUTER_MINI_DATA_DIR: tempDir,
    ROUTER_MINI_COMMANDCODE_BASE_URL: fake,
  });
  creditsRefilled = false;
  try {
    const failure = await call({ model: `cmc/${model}@credit-reset` });
    assert.equal(failure.response.status, 402);
    const row = () => getProvider(router.db, "commandcode").find((item) => item.name === "credit-reset");
    const until = row().data.modelCooldowns?.[model];
    assert.ok(Math.abs(until - Date.parse(iso(720))) < 2000, `expected billing-period cooldown, got ${until}`);
    assert.equal(availableAccounts(router.db, "commandcode", model).length, 0, "account is parked");

    // Credits are refilled before the old billing period ends; a dashboard quota refresh runs.
    creditsRefilled = true;
    const quota = await getQuota(router.db, config, "commandcode");
    assert.equal(quota.ok, true);
    assert.ok(Number(quota.quotas[0].remaining) > 0);
    assert.equal(row().data.modelCooldowns, undefined, "stale cooldown removed from providers.data");
    assert.equal(availableAccounts(router.db, "commandcode", model).length, 1, "account is usable again");

    const start = commandCodeAttempts.length;
    const ok = await call({ model: `cmc/${model}@credit-reset` });
    assert.equal(ok.response.status, 200, ok.text.slice(0, 200));
    assert.deepEqual(commandCodeAttempts.slice(start), ["Bearer cc-credit"]);
  } finally {
    creditsRefilled = false;
    cleanup([["commandcode", "credit-reset"]]);
  }
});
