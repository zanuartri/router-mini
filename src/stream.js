export function sseHeaders(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
}

function parseUsageFromLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  const json = trimmed.slice(5).trim();
  if (!json || json === "[DONE]") return null;
  try {
    return JSON.parse(json)?.usage || null;
  } catch {
    return null;
  }
}

export async function relayOpenAIStream(upstream, res, onUsage, onDone) {
  const decoder = new TextDecoder();
  let buffer = "";
  let usage = null;
  try {
    for await (const part of upstream.body) {
      res.write(part);
      buffer += decoder.decode(part, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        const found = parseUsageFromLine(line);
        if (found) usage = found;
      }
    }
    buffer += decoder.decode();
    const found = parseUsageFromLine(buffer);
    if (found) usage = found;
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
