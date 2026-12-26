import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createConfig } from "../src/config.js";
import { startRouter } from "../src/app.js";
import { createApiKey } from "../src/auth.js";
import { openDb, recordUsage, upsertProvider } from "../src/db.js";
import { cachedTokens } from "../src/providers/usage.js";
import { openAIUsage } from "../src/providers/commandcode.js";
import { chatCompletionFromResponses, relayChatGPTStream } from "../src/providers/chatgpt.js";

test("provider cache token fields map to OpenAI prompt_tokens_details.cached_tokens", () => {
  assert.equal(cachedTokens({ cachedInputTokens: 12 }), 12);
  assert.equal(cachedTokens({ input_tokens_details: { cached_tokens: 9 } }), 9);
  assert.equal(cachedTokens({ prompt_tokens_details: { cached_tokens: 7 } }), 7);
  assert.equal(cachedTokens({ prompt_cache_hit_tokens: 4 }), 4);
  assert.equal(cachedTokens({ cachedInputTokens: "not-a-number" }), null);
  assert.equal(cachedTokens({ cachedInputTokens: -1 }), null);
  assert.deepEqual(openAIUsage({ inputTokens: 10, outputTokens: 5, cachedInputTokens: 6 }), {
    prompt_tokens: 10,
    completion_tokens: 5,
    total_tokens: 15,
    prompt_tokens_details: { cached_tokens: 6 },
  });
  assert.deepEqual(openAIUsage({ inputTokens: 4, outputTokens: 2 }), {
    prompt_tokens: 4,
    completion_tokens: 2,
    total_tokens: 6,
  });
});

function fakeResponses(events) {
  const bytes = events.map((event) => Buffer.from(`data: ${JSON.stringify(event)}\n\n`));
  return { body: { [Symbol.asyncIterator]: async function* () { yield* bytes; } } };
}

test("ChatGPT Responses usage keeps cached_tokens in non-stream and stream output", async () => {
  const events = [
    { type: "response.output_text.delta", delta: "hi" },
    { type: "response.completed", response: { id: "resp_1", usage: { input_tokens: 8, output_tokens: 2, input_tokens_details: { cached_tokens: 5 } } } },
  ];
  const completion = await chatCompletionFromResponses(fakeResponses(events), "gpt-test", []);
  assert.deepEqual(completion.usage, {
    prompt_tokens: 8,
    completion_tokens: 2,
    total_tokens: 10,
    prompt_tokens_details: { cached_tokens: 5 },
  });

  let streamUsage;
  let written = "";
  const res = { write: (text) => { written += text; }, end: () => {} };
  await relayChatGPTStream(fakeResponses(events), res, "gpt-test", (u) => { streamUsage = u; }, null, []);
  const chunks = written.trim().split("\n\n").filter((frame) => !frame.includes("[DONE]")).map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(streamUsage, completion.usage);
  assert.deepEqual(chunks.at(-1).usage, completion.usage);
});

test("usage_log migration keeps old rows and records cached_tokens", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-cache-migration-"));
  try {
    const dbPath = path.join(dir, "data.db");
    const legacy = openDb(dbPath);
    legacy.exec("DROP TABLE usage_log");
    legacy.exec("CREATE TABLE usage_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, provider TEXT, model TEXT, endpoint TEXT, status TEXT, http_status INTEGER, prompt_tokens INTEGER DEFAULT 0, completion_tokens INTEGER DEFAULT 0, ms INTEGER DEFAULT 0, error TEXT)");
    legacy.prepare("INSERT INTO usage_log(ts, provider, prompt_tokens) VALUES(?,?,?)").run("2020-01-01", "old", 3);
    legacy.close();

    const db = openDb(dbPath);
    const old = db.prepare("SELECT * FROM usage_log ORDER BY id").all();
    assert.equal(old.length, 1);
    assert.equal(old[0].provider, "old");
    assert.equal(old[0].cached_tokens, 0);
    recordUsage(db, { provider: "commandcode", status: "ok", promptTokens: 10, completionTokens: 2, cachedTokens: 6 });
    assert.equal(db.prepare("SELECT cached_tokens FROM usage_log ORDER BY id DESC LIMIT 1").get().cached_tokens, 6);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

let upstream;
let router;
let tempDir;
let apiKey;

before(async () => {
  upstream = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    const events = [
      { type: "text-delta", text: "ok" },
      { type: "finish-step", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 3, cachedInputTokens: 7 } },
      { type: "finish" },
    ];
    for (const event of events) res.write(`${JSON.stringify(event)}\n`);
    res.end();
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-mini-cache-"));
  const config = createConfig({
    ROUTER_MINI_DATA_DIR: tempDir,
    ROUTER_MINI_COMMANDCODE_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
  });
  router = await startRouter({ config, port: 0 });
  apiKey = createApiKey(router.db, "cache-test");
  upsertProvider(router.db, "commandcode", "apiKey", { apiKey: "cc-key" }, "cc");
});

after(async () => {
  await router?.close();
  await new Promise((resolve) => upstream.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("Command Code cached tokens reach the client and usage_log", async () => {
  const model = "cmc/deepseek/deepseek-v4-flash";
  const response = await fetch(router.url + "/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], stream: false }),
  });
  const json = await response.json();
  assert.equal(response.status, 200);
  assert.equal(json.usage.prompt_tokens_details.cached_tokens, 7);
  const row = router.db.prepare("SELECT prompt_tokens, cached_tokens FROM usage_log WHERE provider = 'commandcode' AND status = 'ok' ORDER BY id DESC LIMIT 1").get();
  assert.equal(row.prompt_tokens, 10);
  assert.equal(row.cached_tokens, 7);
});
