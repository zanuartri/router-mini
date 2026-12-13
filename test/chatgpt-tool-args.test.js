import assert from "node:assert/strict";
import { test } from "node:test";
import { chatCompletionFromResponses, relayChatGPTStream } from "../src/providers/chatgpt.js";

// Real Responses streams: output_item.added carries id (fc_...) AND call_id (call_...); argument events carry only item_id (fc_...).
const sse = (events) => ({ body: [Buffer.from(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n")] });
const added = (id, call_id, name, output_index) => ({ type: "response.output_item.added", output_index, item: { type: "function_call", id, call_id, name, arguments: "" } });

async function relay(events) {
  const lines = [];
  const res = { write: (text) => lines.push(text), end() {} };
  await relayChatGPTStream(sse(events), res, "gpt-6-luna");
  const chunks = lines.join("").split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6).trim()).filter((v) => v !== "[DONE]").map((v) => JSON.parse(v));
  const calls = new Map();
  for (const entry of chunks) for (const call of entry.choices[0].delta.tool_calls || []) {
    const cur = calls.get(call.index) || { id: null, name: null, args: "" };
    cur.id ||= call.id || null;
    cur.name ||= call.function?.name || null;
    cur.args += call.function?.arguments || "";
    calls.set(call.index, cur);
  }
  return calls;
}

test("stream: argument deltas keyed by item_id (fc_) reach the call announced with call_id (call_)", async () => {
  const calls = await relay([
    added("fc_1", "call_1", "bash", 0),
    { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: '{"command":' },
    { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: '"ls"}' },
    { type: "response.function_call_arguments.done", item_id: "fc_1", output_index: 0, arguments: '{"command":"ls"}' },
    { type: "response.completed", response: { id: "r" } },
  ]);
  assert.equal(calls.get(0).name, "bash");
  assert.equal(calls.get(0).args, '{"command":"ls"}');
});

test("stream: arguments that only arrive in .done or output_item.done are still sent", async () => {
  const doneOnly = await relay([added("fc_1", "call_1", "bash", 0), { type: "response.function_call_arguments.done", item_id: "fc_1", arguments: '{"command":"pwd"}' }, { type: "response.completed", response: { id: "r" } }]);
  assert.equal(doneOnly.get(0).args, '{"command":"pwd"}');
  const itemDone = await relay([added("fc_1", "call_1", "read", 0), { type: "response.output_item.done", output_index: 0, item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "read", arguments: '{"path":"a.md"}' } }, { type: "response.completed", response: { id: "r" } }]);
  assert.equal(itemDone.get(0).args, '{"path":"a.md"}');
});

test("stream: two parallel calls keep their own arguments", async () => {
  const calls = await relay([
    added("fc_a", "call_a", "read", 0),
    added("fc_b", "call_b", "bash", 1),
    { type: "response.function_call_arguments.delta", item_id: "fc_b", output_index: 1, delta: '{"command":"ls"}' },
    { type: "response.function_call_arguments.delta", item_id: "fc_a", output_index: 0, delta: '{"path":"x"}' },
    { type: "response.completed", response: { id: "r" } },
  ]);
  assert.equal(calls.get(0).name, "read");
  assert.equal(calls.get(0).args, '{"path":"x"}');
  assert.equal(calls.get(1).name, "bash");
  assert.equal(calls.get(1).args, '{"command":"ls"}');
});

test("nonstream: fc_ delta ids map to call_ calls, and parallel calls stay separate", async () => {
  const body = await chatCompletionFromResponses(
    sse([
      added("fc_a", "call_a", "read", 0),
      added("fc_b", "call_b", "bash", 1),
      { type: "response.function_call_arguments.delta", item_id: "fc_b", output_index: 1, delta: '{"command":"ls"}' },
      { type: "response.function_call_arguments.delta", item_id: "fc_a", output_index: 0, delta: '{"path":"x"}' },
      { type: "response.completed", response: { id: "r" } },
    ]),
    "gpt-6-luna",
  );
  const [read, bash] = body.choices[0].message.tool_calls;
  assert.deepEqual([read.id, read.function.name, read.function.arguments], ["call_a", "read", '{"path":"x"}']);
  assert.deepEqual([bash.id, bash.function.name, bash.function.arguments], ["call_b", "bash", '{"command":"ls"}']);
});
