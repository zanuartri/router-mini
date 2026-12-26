import { checkProviderToolName } from "../tool-names.js";
import crypto from "node:crypto";
import { getSessionSecret } from "../auth.js";
import { listProviders, setProviderActive, updateProviderData, upsertProvider } from "../db.js";
import { shouldFallback, UpstreamError } from "../errors.js";

// Public OAuth client used by the Codex CLI. It is not a secret.
export const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const SCOPE = "openid profile email offline_access api.connectors.read api.connectors.invoke";
export const CALLBACK_PATH = "/auth/callback";
export const CHATGPT_CLI_VERSION = "0.167.1";

const ORIGINATOR = "codex_cli_rs";
const CLI_VERSION = CHATGPT_CLI_VERSION;
const REFRESH_LEAD_MS = 10 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 20_000;
const AAD = Buffer.from("router-mini:chatgpt:token:v1");
const refreshLocks = new WeakMap();

const trim = (value) => String(value ?? "").trim().replace(/\/+$/, "");
const b64url = (value) => Buffer.from(value).toString("base64url");

export function createPkce() {
  return {
    verifier: b64url(crypto.randomBytes(32)),
    state: b64url(crypto.randomBytes(32)),
  };
}

export function challengeFor(verifier) {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

export function buildAuthorizeUrl(config, { state, challenge, redirectUri }) {
  // OpenAI's authorize endpoint treats '+' as a literal plus; URLSearchParams would
  // encode scope spaces as '+', so match the Codex CLI's percent encoding.
  let endpoint;
  try {
    endpoint = new URL(config.chatgpt.authorizeUrl).toString();
  } catch {
    throw new Error("Invalid ChatGPT authorize URL");
  }
  const separator = endpoint.includes("?") ? "&" : "?";
  const params = [
    ["response_type", "code"],
    ["client_id", CLIENT_ID],
    ["redirect_uri", redirectUri],
    ["scope", SCOPE],
    ["code_challenge", challenge],
    ["code_challenge_method", "S256"],
    ["id_token_add_organizations", "true"],
    ["codex_cli_simplified_flow", "true"],
    ["state", state],
    ["originator", ORIGINATOR],
  ];
  return `${endpoint}${separator}${params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&")}`;
}

function tokenKey(db) {
  return crypto.createHash("sha256").update(getSessionSecret(db)).digest();
}

function seal(db, plain) {
  if (!plain) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", tokenKey(db), iv);
  cipher.setAAD(AAD);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return { v: 1, iv: b64url(iv), tag: b64url(cipher.getAuthTag()), data: b64url(data) };
}

function unseal(db, envelope) {
  if (!envelope || envelope.v !== 1) return null;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", tokenKey(db), Buffer.from(envelope.iv, "base64url"));
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function secretsOf(db, row) {
  const box = row?.data?.secrets || {};
  return {
    accessToken: unseal(db, box.accessToken),
    refreshToken: unseal(db, box.refreshToken),
    idToken: unseal(db, box.idToken),
  };
}

export function redactSecrets(db, row, text) {
  let value = String(text ?? "");
  for (const secret of Object.values(secretsOf(db, row))) if (secret) value = value.split(secret).join("***");
  return value;
}

function claimsOf(idToken) {
  try {
    const part = String(idToken).split(".")[1];
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

function accountFromClaims(idToken) {
  const claims = idToken ? claimsOf(idToken) : {};
  return {
    email: typeof claims.email === "string" ? claims.email.slice(0, 200) : null,
    accountId:
      claims.chatgpt_account_id || claims["https://chatgpt.com/account_id"] || claims.account_id || null,
    plan: claims.chatgpt_plan_type || null,
  };
}

function tokenData(db, previous, tokens, label) {
  const accessToken = tokens.access_token || tokens.accessToken;
  if (!accessToken) throw new UpstreamError(401, "Token response missing access token", "chatgpt", true);
  const old = secretsOf(db, { data: previous });
  const refreshToken = tokens.refresh_token || tokens.refreshToken || old.refreshToken;
  const idToken = tokens.id_token || tokens.idToken || old.idToken;
  const account = accountFromClaims(idToken);
  const seconds = Number(tokens.expires_in);
  return {
    ...previous,
    label,
    email: account.email || previous?.email || null,
    accountId: account.accountId || previous?.accountId || null,
    plan: account.plan || previous?.plan || null,
    expiresAt: Date.now() + (Number.isFinite(seconds) ? seconds : 3600) * 1000,
    lastRefreshAt: Date.now(),
    needsReconnect: false,
    secrets: {
      accessToken: seal(db, accessToken),
      refreshToken: refreshToken ? seal(db, refreshToken) : null,
      idToken: idToken ? seal(db, idToken) : null,
    },
  };
}

// One SQL row update holds all rotated values; no half-written refresh token is visible.
export function saveTokens(db, row, tokens, label) {
  const data = tokenData(db, row?.data || {}, tokens, label || row?.name || "chatgpt");
  if (row?.id) {
    updateProviderData(db, row.id, data);
    setProviderActive(db, row.id, true);
    return row.id;
  }
  return upsertProvider(db, "chatgpt", "oauth", data, label || "chatgpt");
}

async function withRefreshLock(db, id, fn) {
  let locks = refreshLocks.get(db);
  if (!locks) {
    locks = new Map();
    refreshLocks.set(db, locks);
  }
  const previous = locks.get(id) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const chain = previous.then(() => gate);
  locks.set(id, chain);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(id) === chain) locks.delete(id);
  }
}

function permanentRefreshError(status, payload) {
  const code = payload?.error || payload?.error_description || "";
  return status === 401 || code === "invalid_grant" || code === "invalid_client" || code === "invalid_request";
}

async function disableForReconnect(db, row) {
  updateProviderData(db, row.id, { ...row.data, needsReconnect: true });
  setProviderActive(db, row.id, false);
}

export async function accessToken(db, row, config, force = false) {
  const current = secretsOf(db, row);
  const freshEnough = current.accessToken && (row.data?.expiresAt || 0) - Date.now() > REFRESH_LEAD_MS;
  if (!force && freshEnough) return current.accessToken;

  return withRefreshLock(db, row.id, async () => {
    const latest = listProviders(db, "chatgpt").find((item) => item.id === row.id) || row;
    if (!latest.active) throw new UpstreamError(401, "ChatGPT account needs reconnect", "chatgpt", true);
    const secrets = secretsOf(db, latest);
    const stillFresh = secrets.accessToken && (latest.data?.expiresAt || 0) - Date.now() > REFRESH_LEAD_MS;
    if (!force && stillFresh) return secrets.accessToken;
    if (!secrets.refreshToken) {
      await disableForReconnect(db, latest);
      throw new UpstreamError(401, "ChatGPT account needs reconnect", "chatgpt", true);
    }

    const response = await fetch(trim(config.chatgpt.tokenUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        grant_type: "refresh_token",
        refresh_token: secrets.refreshToken,
      }),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    if (!response.ok) {
      let payload = {};
      try {
        payload = await response.json();
      } catch {
        /* keep the generic message */
      }
      if (permanentRefreshError(response.status, payload)) await disableForReconnect(db, latest);
      throw new UpstreamError(
        permanentRefreshError(response.status, payload) ? 401 : 502,
        `ChatGPT token refresh failed (${response.status})`,
        "chatgpt",
        true,
      );
    }
    const data = tokenData(db, latest.data, await response.json(), latest.name);
    updateProviderData(db, latest.id, data);
    return unseal(db, data.secrets.accessToken);
  });
}

export async function exchangeCode(config, { code, verifier, redirectUri }) {
  const response = await fetch(trim(config.chatgpt.tokenUrl), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  const text = await response.text();
  let payload = {};
  try {
    payload = JSON.parse(text);
  } catch {
    /* handled below */
  }
  if (!response.ok) {
    const message = payload?.error || `token exchange failed (${response.status})`;
    throw new UpstreamError(401, `ChatGPT login failed: ${String(message).slice(0, 200)}`, "chatgpt", true);
  }
  return payload;
}

function contentParts(content, type) {
  if (typeof content === "string") return content ? [{ type, text: content }] : [];
  if (!Array.isArray(content)) return [];
  const parts = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" || part.type === "input_text" || part.type === "output_text") {
      if (part.text) parts.push({ type, text: String(part.text) });
    } else if (part.type === "image_url") {
      const image = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      if (image) parts.push({ type: "input_image", image_url: String(image) });
    }
  }
  return parts;
}

function argumentText(value) {
  if (typeof value === "string") return value;
  return value == null ? "" : JSON.stringify(value);
}

export function buildChatGPTUpstream(model, body, token, accountId, config) {
  const input = [];
  const instructions = [];
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!message || typeof message !== "object") continue;
    if (message.role === "system" || message.role === "developer") {
      const text = contentParts(message.content, "input_text")
        .map((part) => part.text)
        .join("\n");
      if (text) instructions.push(text);
    } else if (message.role === "user") {
      input.push({ role: "user", content: contentParts(message.content, "input_text") });
    } else if (message.role === "assistant") {
      const text = contentParts(message.content, "output_text");
      if (text.length) input.push({ role: "assistant", content: text });
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        input.push({
          type: "function_call",
          call_id: call.id || call.call_id || "call_" + input.length,
          name: call.function?.name || call.name || "tool",
          arguments: argumentText(call.function?.arguments ?? call.arguments),
        });
      }
    } else if (message.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.tool_call_id || message.call_id || "call_" + input.length,
        output: contentParts(message.content, "output_text")
          .map((part) => part.text)
          .join("\n"),
      });
    }
  }
  const tools = (Array.isArray(body.tools) ? body.tools : [])
    .filter((tool) => tool?.type === "function" && tool.function?.name)
    .map((tool) => ({
      type: "function",
      name: tool.function.name,
      description: tool.function.description || "",
      parameters: tool.function.parameters || { type: "object", properties: {} },
    }));

  const request = { model, input, stream: true, store: false };
  if (instructions.length) request.instructions = instructions.join("\n\n");
  if (tools.length) request.tools = tools;
  const maxOutput = body.max_completion_tokens ?? body.max_tokens;
  if (Number.isFinite(Number(maxOutput)) && Number(maxOutput) > 0) request.max_output_tokens = Number(maxOutput);

  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    Authorization: `Bearer ${token}`,
    originator: ORIGINATOR,
    "User-Agent": `codex_cli_rs/${CLI_VERSION}`,
    version: CLI_VERSION,
    "session_id": crypto
      .createHash("sha256")
      .update(`router-mini\0${accountId || "default"}\0${model}`)
      .digest("hex")
      .slice(0, 32),
  };
  if (accountId) headers["ChatGPT-Account-ID"] = String(accountId);
  return { url: trim(config.chatgpt.responsesUrl), headers, body: request };
}

function futureTime(value) {
  const time = Number(value);
  return Number.isFinite(time) && time > Date.now() ? time : null;
}

function resetFromPayload(payload, headers) {
  const error = payload?.error || payload || {};
  const now = Date.now();
  const candidates = [
    futureTime(Number(error.resets_at) * 1000),
    futureTime(error.resets_at_ms),
    futureTime(Date.parse(error.reset_at)),
    futureTime(Date.parse(error.resets_at)),
    futureTime(now + Number(error.resets_in_seconds) * 1000),
    futureTime(now + Number(error.retry_after_seconds) * 1000),
  ];
  const retryAfter = headers.get?.("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    candidates.push(futureTime(now + (Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter))));
  }
  const resetHeader = headers.get?.("x-reset-at") || headers.get?.("x-ratelimit-reset");
  if (resetHeader) {
    const raw = Number(resetHeader);
    candidates.push(futureTime(raw > 1e12 ? raw : raw * 1000));
  }
  return candidates.find(Boolean) || null;
}

export async function readChatGPTError(response, db, row) {
  const text = await response.text();
  let payload = {};
  try {
    payload = JSON.parse(text);
  } catch {
    /* keep the generic message */
  }
  const raw = payload?.error?.message || payload?.message || `upstream returned ${response.status}`;
  const error = new UpstreamError(
    response.status,
    `[chatgpt] ${redactSecrets(db, row, String(raw)).slice(0, 500)}`,
    "chatgpt",
    shouldFallback(response.status),
  );
  const resetsAtMs = resetFromPayload(payload, response.headers);
  if (resetsAtMs) error.resetsAtMs = resetsAtMs;
  return error;
}

function parseSseLine(line) {
  if (!line.startsWith("data:")) return null;
  const data = line.slice(5).trim();
  if (!data || data === "[DONE]") return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

async function* responsesEvents(response) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      const event = parseSseLine(line);
      if (event) yield event;
    }
  }
  const tail = parseSseLine(buffer.replace(/\r$/, ""));
  if (tail) yield tail;
}

// Reads ahead until the first text or tool call, so a stream that fails before that still throws while the router can
// fall back (nothing has been sent to the client yet). Returns a response-like object that replays the bytes read.
export async function holdUntilContent(response) {
  const source = response.body[Symbol.asyncIterator]();
  const held = [];
  // No return() here: leaving the read-ahead loop must not cancel the upstream body.
  const tee = {
    async next() {
      const result = await source.next();
      if (!result.done) held.push(result.value);
      return result;
    },
  };
  const state = newState();
  let ready = false;
  try {
    for await (const event of responsesEvents({ body: { [Symbol.asyncIterator]: () => tee } })) {
      applyEvent(state, event);
      ready = Boolean(state.content || state.tools.length) || /^response\.(completed|done|incomplete)$/.test(event.type);
      if (ready) break;
    }
    if (!ready) throw new UpstreamError(502, "[chatgpt] stream ended before any content", "chatgpt", true);
  } catch (error) {
    source.return?.()?.catch?.(() => {});
    throw error;
  }
  return {
    body: (async function* () {
      yield* held;
      yield* { [Symbol.asyncIterator]: () => source };
    })(),
  };
}

function mapUsage(usage) {
  if (!usage) return null;
  const prompt = usage.input_tokens ?? usage.prompt_tokens ?? 0;
  const completion = usage.output_tokens ?? usage.completion_tokens ?? 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: usage.total_tokens ?? prompt + completion,
  };
}

function newState(offered) {
  return { offered, id: null, content: "", tools: [], usage: null };
}

// Responses events name one function call by several ids: output_item.added carries id (fc_...) and call_id (call_...),
// while argument events only carry item_id (the fc_... id) and output_index. Match on any of them.
function toolIds(item) {
  return [item.call_id, item.id, item.item_id].filter(Boolean);
}

function findTool(state, event) {
  const ids = [event.item_id, event.call_id].filter(Boolean);
  if (ids.length) {
    const hit = state.tools.find((entry) => ids.some((id) => entry._ids.has(id)));
    if (hit) return hit;
  }
  if (Number.isInteger(event.output_index)) {
    const hit = state.tools.find((entry) => entry._outputIndex === event.output_index);
    if (hit) return hit;
  }
  return state.tools.at(-1);
}

function upsertTool(state, item, outputIndex) {
  if (!item || item.type !== "function_call") return null;
  const name = item.name ?? item.function?.name;
  if (name != null) checkProviderToolName(name, state.offered, "chatgpt");
  const ids = toolIds(item);
  let tool = state.tools.find((entry) => ids.some((id) => entry._ids.has(id)));
  if (!tool) {
    if (name == null) checkProviderToolName(name, state.offered, "chatgpt");
    tool = {
      _ids: new Set(ids),
      _outputIndex: Number.isInteger(outputIndex) ? outputIndex : null,
      _sent: 0,
      id: item.call_id || item.id || `call_${state.tools.length + 1}`,
      type: "function",
      function: { name, arguments: argumentText(item.arguments) },
    };
    state.tools.push(tool);
  } else {
    for (const id of ids) tool._ids.add(id);
    if (item.name || item.function?.name) tool.function.name = item.name || item.function.name;
    if (item.arguments != null && argumentText(item.arguments)) tool.function.arguments = argumentText(item.arguments);
  }
  return tool;
}

function applyEvent(state, event) {
  if (event.type === "response.created" || event.type === "response.completed" || event.type === "response.done") {
    state.id = event.response?.id || state.id;
  }
  if (event.type === "response.output_text.delta") state.content += String(event.delta ?? "");
  if (event.type === "response.output_text.done" && event.text != null) state.content = String(event.text);
  if (event.type === "response.output_item.added" || event.type === "response.output_item.done") {
    upsertTool(state, event.item, event.output_index);
  }
  if (event.type === "response.function_call_arguments.delta") {
    const tool = findTool(state, event);
    if (tool) tool.function.arguments += String(event.delta ?? "");
  }
  if (event.type === "response.function_call_arguments.done" && event.arguments != null) {
    const tool = findTool(state, event);
    if (tool) tool.function.arguments = argumentText(event.arguments);
  }
  if (event.type === "response.completed" || event.type === "response.done") {
    state.usage = mapUsage(event.response?.usage || event.usage);
  }
  if (event.type === "error" || event.type === "response.failed") {
    const message = event.message || event.error?.message || "ChatGPT stream failed";
    throw new UpstreamError(event.type === "error" && event.code === "usage_limit_reached" ? 429 : 502, `[chatgpt] ${String(message).slice(0, 500)}`, "chatgpt", true);
  }
}

function publicTool(tool) {
  return { id: tool.id, type: "function", function: { name: tool.function.name, arguments: tool.function.arguments } };
}

export async function chatCompletionFromResponses(response, model, offered) {
  const state = newState(offered);
  for await (const event of responsesEvents(response)) applyEvent(state, event);
  const message = { role: "assistant", content: state.content || null };
  if (state.tools.length) message.tool_calls = state.tools.map(publicTool);
  return {
    id: state.id || "chatcmpl-" + crypto.randomUUID(),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: state.tools.length ? "tool_calls" : "stop" }],
    usage: state.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

const chunk = (res, delta, usage) =>
  res.write(
    `data: ${JSON.stringify({
      id: "chatcmpl-chatgpt",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: delta.model,
      choices: [{ index: 0, delta, finish_reason: delta.finish_reason ?? null }],
      ...(usage ? { usage } : {}),
    })}\n\n`,
  );

export async function relayChatGPTStream(response, res, model, onUsage, onDone, offered) {
  const state = newState(offered);
  const writtenTools = new Set();
  chunk(res, { role: "assistant", content: "", model });
  try {
    for await (const event of responsesEvents(response)) {
      const before = state.tools.length;
      applyEvent(state, event);
      if (event.type === "response.output_text.delta" && event.delta) {
        chunk(res, { content: String(event.delta), model });
      }
      for (let i = before; i < state.tools.length; i++) {
        writtenTools.add(i);
        chunk(res, {
          tool_calls: [{ index: i, id: state.tools[i].id, type: "function", function: { name: state.tools[i].function.name, arguments: "" } }],
          model,
        });
      }
      if (event.type === "response.function_call_arguments.delta" && event.delta) {
        const tool = findTool(state, event);
        const index = tool ? state.tools.indexOf(tool) : -1;
        if (index >= 0) {
          chunk(res, { tool_calls: [{ index, function: { arguments: String(event.delta) } }], model });
          tool._sent += String(event.delta).length;
        }
      }
    }
  } finally {
    onUsage?.(state.usage);
  }
  // Arguments that never streamed as deltas (only .done / output_item.done carried them) go out now, so a call is never empty.
  state.tools.forEach((tool, index) => {
    const rest = tool.function.arguments.slice(tool._sent);
    if (rest) chunk(res, { tool_calls: [{ index, function: { arguments: rest } }], model });
  });
  chunk(
    res,
    { finish_reason: state.tools.length ? "tool_calls" : "stop", model },
    state.usage ? { prompt_tokens: state.usage.prompt_tokens, completion_tokens: state.usage.completion_tokens, total_tokens: state.usage.total_tokens } : undefined,
  );
  onDone?.();
  res.write("data: [DONE]\n\n");
  res.end();
}
