import assert from "node:assert/strict";

const port = process.env.ROUTER_MINI_PORT || "20129";
const key = process.env.ROUTER_MINI_API_KEY;
if (!key) {
  console.error("Set ROUTER_MINI_API_KEY to a router API key, then run: npm run chatgpt:smoke");
  process.exit(1);
}

const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
  method: "POST",
  headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  body: JSON.stringify({
    model: "cg/gpt-6-luna",
    messages: [{ role: "user", content: "Reply with OK." }],
    stream: false,
    max_tokens: 16,
  }),
});
const payload = await response.json().catch(() => ({}));
assert.ok(response.ok, `ChatGPT smoke failed: HTTP ${response.status} (${payload?.error?.code || payload?.error?.message || "no error code"})`);
const text = payload.choices?.[0]?.message?.content || "";
assert.ok(text.trim(), "ChatGPT smoke failed: empty assistant message");
console.log(`ChatGPT smoke OK · model=cg/gpt-6-luna · chars=${text.length} · tokens=${payload.usage?.total_tokens ?? "?"}`);
