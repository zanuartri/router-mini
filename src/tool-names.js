import { UpstreamError } from "./errors.js";

const validName = (name) => typeof name === "string" && name.length > 0 && name.length <= 128 && !/[^A-Za-z0-9_-]/.test(name);

export function invalidHistoryToolName(messages) {
  for (const [index, message] of (Array.isArray(messages) ? messages : []).entries()) {
    if (message?.role !== "assistant") continue;
    const calls = message.tool_calls;
    for (const [callIndex, call] of (Array.isArray(calls) ? calls : []).entries()) {
      if (!validName(call?.function?.name ?? call?.name)) return `messages[${index}].tool_calls[${callIndex}] has an invalid function name`;
    }
    if (message.function_call && !validName(message.function_call.name)) {
      return `messages[${index}].function_call has an invalid function name`;
    }
  }
  return null;
}

export function offeredToolNames(body) {
  return new Set([
    ...(Array.isArray(body.tools) ? body.tools.filter((tool) => tool?.type === "function").map((tool) => tool.function?.name) : []),
    ...(Array.isArray(body.functions) ? body.functions.map((fn) => fn?.name) : []),
  ].filter(validName));
}

export function checkProviderToolName(name, offered, provider) {
  if (!validName(name) || (offered && !offered.has(name))) {
    throw new UpstreamError(502, `[${provider}] upstream returned an invalid or unoffered tool name`, provider, true);
  }
}
