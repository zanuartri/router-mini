import { checkProviderToolName } from "./tool-names.js";

export function sseHeaders(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
}

export async function relayOpenAIStream(upstream, res, onUsage, onDone, offered, provider) {
  const decoder = new TextDecoder();
  let buffer = "";
  let usage = null;
  const pending = [];
  const names = new Map();

  function forward(frame) {
    const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart()).join("\n");
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      // Comments and the [DONE] marker have no JSON payload.
    }
    if (chunk?.usage) usage = chunk.usage;
    for (const choice of chunk?.choices || []) {
      const delta = choice.delta;
      const calls = delta?.tool_calls || [];
      if (delta?.function_call) calls.push({ index: "legacy", function: delta.function_call });
      for (const call of calls) {
        const key = `${choice.index ?? 0}:${call.index ?? 0}`;
        const part = call.function?.name ?? "";
        if (typeof part !== "string") checkProviderToolName(part, offered, provider);
        const name = (names.get(key) || "") + part;
        if (name.length > 128) checkProviderToolName(name, offered, provider);
        names.set(key, name);
      }
    }
    if (names.size) pending.push(frame);
    else res.write(frame);
  }

  try {
    for await (const part of upstream.body) {
      buffer += decoder.decode(part, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const end = boundary.index + boundary[0].length;
        forward(buffer.slice(0, end));
        buffer = buffer.slice(end);
      }
    }
    buffer += decoder.decode();
    if (buffer) forward(buffer);
    for (const name of names.values()) checkProviderToolName(name, offered, provider);
    for (const frame of pending) res.write(frame);
  } finally {
    onUsage?.(usage);
  }
  onDone?.();
  res.end();
}

export function writeSseError(res, status, message) {
  res.write(
    `data: ${JSON.stringify({ error: { message, type: "upstream_error", code: status } })}\n\n`,
  );
  res.write("data: [DONE]\n\n");
  res.end();
}
