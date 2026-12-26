import { checkProviderToolName } from "../tool-names.js";
import { parseResetMs } from "../errors.js";
import { withCachedTokens } from "./usage.js";
import crypto from "node:crypto";

const WORKING_DIR = process.cwd();

function slugifyPath(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z\d]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function commandCodeHeaders(apiKey, sessionId, accept) {
  const headers = {
    "Content-Type": "application/json",
    "User-Agent": "cli",
    "x-command-code-version": "1.97.0",
    "x-cli-environment": "production",
    "x-cli-surface": "cli",
    "x-taste-learning": "false",
    "x-project-slug": slugifyPath(WORKING_DIR),
    "x-session-id": sessionId || crypto.randomUUID(),
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (accept) headers.Accept = accept;
  return headers;
}

function flattenText(content) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part.text === "string") return part.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return String(content);
}

function parseDataUrl(url) {
  if (typeof url !== "string") return null;
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url);
  if (!match) return null;
  return { mimeType: match[1] || "image/png", base64: match[3] };
}

function contentBlocks(content) {
  if (content == null) return [{ type: "text", text: "" }];
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [{ type: "text", text: String(content) }];
  const out = [];
  for (const part of content) {
    if (typeof part === "string") {
      out.push({ type: "text", text: part });
      continue;
    }
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") {
      out.push({ type: "text", text: part.text });
      continue;
    }
    if (part.type === "image_url") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      const parsed = parseDataUrl(url);
      if (parsed) {
        out.push({
          type: "image",
          image: `data:${parsed.mimeType};base64,${parsed.base64}`,
          mimeType: parsed.mimeType,
          mediaType: parsed.mimeType,
        });
        continue;
      }
    }
    if ((part.type === "image" || part.source?.type === "base64") && part.source?.data) {
      const mime = part.source.media_type || part.mimeType || "image/png";
      out.push({
        type: "image",
        image: `data:${mime};base64,${part.source.data}`,
        mimeType: mime,
        mediaType: mime,
      });
      continue;
    }
    if (typeof part.text === "string") out.push({ type: "text", text: part.text });
  }
  return out.length ? out : [{ type: "text", text: "" }];
}

function parseJsonArguments(value) {
  if (value == null) return {};
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" ? parsed : { value: parsed };
  } catch {
    return { raw: String(value) };
  }
}

function convertMessages(messages = []) {
  const out = [];
  const systemTexts = [];
  const toolNames = new Map();
  for (const message of messages) {
    if (message?.role === "assistant" && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        const name = call?.function?.name || call?.name;
        if (call?.id && name) toolNames.set(call.id, name);
      }
    }
  }

  for (const message of messages) {
    if (!message) continue;
    const role = message.role;
    if (role === "system" || role === "developer") {
      const text = flattenText(message.content);
      if (text) systemTexts.push(text);
      continue;
    }
    if (role === "tool") {
      const value = typeof message.content === "string" ? message.content : flattenText(message.content);
      const isError = Boolean(message.is_error || message.status === "error");
      out.push({
        role: "tool",
        content: [{
          type: "tool-result",
          toolCallId: message.tool_call_id || "",
          toolName: message.name || toolNames.get(message.tool_call_id) || "unknown",
          output: { type: isError ? "error-text" : "text", value },
        }],
      });
      continue;
    }
    if (role === "assistant") {
      const blocks = [];
      const reasoning = message.reasoning_content || message.reasoning || message.thought;
      if (typeof reasoning === "string" && reasoning.trim()) blocks.push({ type: "reasoning", text: reasoning });
      const text = flattenText(message.content);
      if (text) blocks.push({ type: "text", text });
      if (Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
          const fn = call.function || {};
          blocks.push({
            type: "tool-call",
            toolCallId: call.id || "",
            toolName: fn.name || call.name || "",
            input: parseJsonArguments(fn.arguments ?? call.input),
          });
        }
      }
      out.push({ role: "assistant", content: blocks.length ? blocks : [{ type: "text", text: "" }] });
      continue;
    }
    out.push({ role: "user", content: contentBlocks(message.content) });
  }
  return { messages: out, system: systemTexts.join("\n\n") };
}

function convertTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  const result = [];
  for (const tool of tools) {
    if (!tool) continue;
    if (tool.type === "function" && tool.function) {
      result.push({
        name: tool.function.name,
        description: tool.function.description,
        input_schema: tool.function.parameters || { type: "object" },
      });
    } else if (tool.name && (tool.input_schema || tool.parameters)) {
      result.push({
        name: tool.name,
        description: tool.description,
        input_schema: tool.input_schema || tool.parameters,
      });
    }
  }
  return result.length ? result : undefined;
}

export function buildCommandCodeRequest(model, body, credentials) {
  const { messages, system } = convertMessages(body.messages || []);
  const requestedMax = body.max_tokens ?? body.max_output_tokens ?? 64000;
  const maxTokens = Number.isFinite(Number(requestedMax)) ? Math.min(Math.max(1, Number(requestedMax)), 200000) : 64000;
  const params = {
    model,
    messages,
    stream: true,
    max_tokens: maxTokens,
    temperature: body.temperature ?? 0.3,
  };
  if (system) params.system = system;
  const tools = convertTools(body.tools);
  if (tools) params.tools = tools;
  if (body.top_p != null) params.top_p = body.top_p;
  const effort = body.reasoning_effort ?? body.output_config?.effort ?? body.reasoning?.effort;
  if (typeof effort === "string" && effort) params.reasoning_effort = effort;

  const threadId = crypto.randomUUID();
  return {
    threadId,
    request: {
      threadId,
      memory: null,
      taste: null,
      skills: null,
      permissionMode: "standard",
      config: {
        workingDir: WORKING_DIR,
        date: new Date().toISOString().slice(0, 10),
        environment: process.platform,
        structure: [],
        isGitRepo: false,
        currentBranch: "",
        mainBranch: "",
        gitStatus: "",
        recentCommits: [],
      },
      params,
    },
    apiKey: credentials.apiKey,
  };
}

function chunk(state, delta, finishReason = null, usage = null) {
  const value = {
    id: state.id,
    object: "chat.completion.chunk",
    created: state.created,
    model: state.model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  if (usage) value.usage = usage;
  return value;
}

function mapFinish(reason) {
  switch (reason) {
    case "length":
      return "length";
    case "tool-calls":
    case "tool_use":
      return "tool_calls";
    case "content-filter":
      return "content_filter";
    default:
      return isFinite(reason) || (typeof reason === "string" && reason) ? reason : "stop";
  }
}

export function openAIUsage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const input = Number(raw.inputTokens ?? raw.input_tokens ?? raw.prompt_tokens ?? 0);
  const output = Number(raw.outputTokens ?? raw.output_tokens ?? raw.completion_tokens ?? 0);
  const total = Number(raw.totalTokens ?? raw.total_tokens ?? input + output);
  return withCachedTokens({ prompt_tokens: input, completion_tokens: output, total_tokens: total }, raw);
}

export class CommandCodeState {
  constructor(model, offered) {
    this.offered = offered;
    this.id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    this.created = Math.floor(Date.now() / 1000);
    this.model = model;
    this.chunkIndex = 0;
    this.toolIndex = 0;
    this.toolIndexById = new Map();
    this.finishReason = null;
    this.usage = null;
  }
}

export function translateCommandCodeEvent(event, state) {
  if (!event || typeof event !== "object" || !event.type) return [];
  const out = [];
  switch (event.type) {
    case "text-delta": {
      const text = event.text || event.delta || "";
      if (!text) break;
      out.push(chunk(state, { ...(state.chunkIndex === 0 ? { role: "assistant" } : {}), content: text }));
      state.chunkIndex++;
      break;
    }
    case "reasoning-delta": {
      const text = event.text || "";
      if (!text) break;
      out.push(chunk(state, { ...(state.chunkIndex === 0 ? { role: "assistant" } : {}), reasoning_content: text }));
      state.chunkIndex++;
      break;
    }
    case "tool-input-start": {
      const id = event.id || event.toolCallId;
      if (!id || state.toolIndexById.has(id)) break;
      checkProviderToolName(event.toolName, state.offered, "commandcode");
      const idx = state.toolIndex++;
      state.toolIndexById.set(id, idx);
      out.push(
        chunk(state, {
          ...(state.chunkIndex === 0 ? { role: "assistant" } : {}),
          tool_calls: [{ index: idx, id, type: "function", function: { name: event.toolName || "", arguments: "" } }],
        }),
      );
      state.chunkIndex++;
      break;
    }
    case "tool-input-delta": {
      const id = event.id || event.toolCallId;
      const idx = state.toolIndexById.get(id);
      if (idx == null) break;
      out.push(chunk(state, { tool_calls: [{ index: idx, function: { arguments: event.delta || "" } }] }));
      break;
    }
    case "tool-call": {
      const id = event.toolCallId;
      if (!id || state.toolIndexById.has(id)) break;
      checkProviderToolName(event.toolName, state.offered, "commandcode");
      const idx = state.toolIndex++;
      state.toolIndexById.set(id, idx);
      const args = typeof event.input === "string" ? event.input : JSON.stringify(event.input ?? {});
      out.push(
        chunk(state, {
          ...(state.chunkIndex === 0 ? { role: "assistant" } : {}),
          tool_calls: [{ index: idx, id, type: "function", function: { name: event.toolName || "", arguments: args } }],
        }),
      );
      state.chunkIndex++;
      break;
    }
    case "finish-step":
      state.finishReason = mapFinish(event.finishReason);
      if (event.usage) state.usage = openAIUsage(event.usage);
      break;
    case "finish": {
      const finishReason = state.finishReason || mapFinish(event.finishReason || "stop");
      const usage = openAIUsage(event.totalUsage || state.usage);
      out.push(chunk(state, {}, finishReason, usage));
      break;
    }
    case "error": {
      const err = event.error ?? event.message ?? "unknown";
      const message = typeof err === "string" ? err : err?.message || JSON.stringify(err);
      const status = Number(event.statusCode || err?.statusCode || err?.status || 503);
      const error = new Error(`[CommandCode error: ${message}]`);
      error.status = status >= 400 && status <= 599 ? status : 503;
      error.provider = "commandcode";
      const resetsAtMs = parseResetMs(event, null, message);
      if (resetsAtMs) error.resetsAtMs = resetsAtMs;
      throw error;
    }
    default:
      break;
  }
  return out;
}

function parseEventLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const json = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
  if (!json || json === "[DONE]") return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

async function* lines(response) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const part of response.body) {
    buffer += decoder.decode(part, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      yield line;
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) yield buffer;
}

export async function streamCommandCode(response, res, model, onUsage, onDone, offered) {
  const state = new CommandCodeState(model, offered);
  for await (const line of lines(response)) {
    const event = parseEventLine(line);
    if (!event) continue;
    const chunks = translateCommandCodeEvent(event, state);
    for (const value of chunks) {
      res.write(`data: ${JSON.stringify(value)}\n\n`);
      if (value.usage) onUsage?.(value.usage);
    }
  }
  onDone?.();
  res.write("data: [DONE]\n\n");
  res.end();
}

export async function commandCodeOnce(response, model, onUsage, offered) {
  const state = new CommandCodeState(model, offered);
  let content = "";
  let reasoning = "";
  const toolCalls = new Map();
  let finishReason = "stop";
  let usage = null;
  for await (const line of lines(response)) {
    const event = parseEventLine(line);
    if (!event) continue;
    const chunks = translateCommandCodeEvent(event, state);
    for (const value of chunks) {
      const delta = value.choices?.[0]?.delta || {};
      if (typeof delta.content === "string") content += delta.content;
      if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
      for (const call of delta.tool_calls || []) {
        const current = toolCalls.get(call.index) || {
          index: call.index,
          id: call.id || "",
          type: "function",
          function: { name: "", arguments: "" },
        };
        if (call.id) current.id = call.id;
        if (call.function?.name) current.function.name = call.function.name;
        if (typeof call.function?.arguments === "string") current.function.arguments += call.function.arguments;
        toolCalls.set(call.index, current);
      }
      if (value.choices?.[0]?.finish_reason) finishReason = value.choices[0].finish_reason;
      if (value.usage) usage = value.usage;
    }
  }
  onUsage?.(usage);
  const message = { role: "assistant", content: content || null };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.size) {
    message.tool_calls = [...toolCalls.values()].sort((a, b) => a.index - b.index);
    for (const call of message.tool_calls) delete call.index;
  }
  return {
    id: state.id,
    object: "chat.completion",
    created: state.created,
    model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  };
}
