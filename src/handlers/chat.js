import { checkProviderToolName, invalidHistoryToolName, offeredToolNames } from "../tool-names.js";
import {
  buildCommandCodeRequest,
  commandCodeHeaders,
  commandCodeOnce,
  streamCommandCode,
} from "../providers/commandcode.js";
import { buildOpenAIUpstream } from "../providers/openai.js";
import {
  accessToken,
  buildChatGPTUpstream,
  chatCompletionFromResponses,
  holdUntilContent,
  readChatGPTError,
  redactSecrets,
  relayChatGPTStream,
} from "../providers/chatgpt.js";
import { credentialSecret, markCooldown, markModelCooldown, modelCooldownLeft, withAccounts } from "../credentials.js";
import { getCombo, getProvider, recordUsage } from "../db.js";
import { parseModelRef } from "../catalog.js";
import { shouldFallback, UpstreamError, errorPayload, readUpstreamError } from "../errors.js";
import { usageResetMs } from "../usage.js";
import { relayOpenAIStream, sseHeaders, writeSseError } from "../stream.js";
import { trackRequest } from "../events.js";

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function comboAttempts(db, name) {
  const combo = getCombo(db, name);
  if (!combo) return null;
  return combo.models;
}

function upstreamFailure(error) {
  if (error instanceof UpstreamError) return error;
  const message = error?.name === "TimeoutError" ? "upstream timed out" : error?.message || String(error);
  return new UpstreamError(504, message, "upstream", true);
}

// A stream error arrives after SSE headers (200), so it cannot fail over this request,
// but its reset time still parks the account/model for the next one.
async function parkStreamError(db, parsed, account, error, combo, resolveUsageReset) {
  if (!shouldFallback(error.status)) return;
  const rows = getProvider(db, parsed.provider);
  const row = rows.find((item) => item.name === account) || rows[0] || null;
  if (!row) return;
  let resetsAtMs = error.resetsAtMs;
  if (!resetsAtMs && (error.status === 429 || error.status === 402)) resetsAtMs = await resolveUsageReset(parsed.provider, row);
  markCooldown(row, error.status, parsed.model, resetsAtMs, db);
  if (combo) markModelCooldown(parsed.provider, parsed.model, error.status, parsed.account, resetsAtMs, db, row);
}

async function fetchUpstream(url, options) {
  const limit = AbortSignal.timeout(10 * 60 * 1000);
  try {
    return await fetch(url, { ...options, signal: options.signal ? AbortSignal.any([limit, options.signal]) : limit });
  } catch (error) {
    throw upstreamFailure(error);
  }
}

function logAttempt(db, { provider, model, endpoint, status, httpStatus, usage, ms, error, account }) {
  recordUsage(db, {
    provider,
    model,
    endpoint,
    status,
    httpStatus,
    promptTokens: usage?.prompt_tokens,
    completionTokens: usage?.completion_tokens,
    cachedTokens: usage?.prompt_tokens_details?.cached_tokens,
    ms,
    error,
    account,
  });
}

async function attemptCommandCode({ db, config, provider, model, body, stream, account, resolveUsageReset = null }) {
  return withAccounts(db, provider, async (row) => {
    const built = buildCommandCodeRequest(model, body, row.data);
    const response = await fetchUpstream(`${config.upstream.commandcode.replace(/\/+$/, "")}/alpha/generate`, {
      method: "POST",
      headers: commandCodeHeaders(built.apiKey, built.request.threadId, "text/event-stream"),
      body: JSON.stringify(built.request),
    });
    if (!response.ok) throw await readUpstreamError(response, provider);
    return { response, kind: "commandcode", row };
  }, account, model, resolveUsageReset);
}

async function attemptOpenAI({ db, config, provider, model, body, account, resolveUsageReset = null }) {
  return withAccounts(db, provider, async (row) => {
    const built = buildOpenAIUpstream(provider, model, body, row, config);
    const response = await fetchUpstream(built.url, {
      method: "POST",
      headers: built.headers,
      body: JSON.stringify(built.body),
    });
    if (!response.ok) throw await readUpstreamError(response, provider);
    return { response, kind: "openai", row };
  }, account, model, resolveUsageReset);
}

async function attemptChatGPT({ db, config, provider, model, body, account, resolveUsageReset = null }) {
  return withAccounts(db, provider, async (row) => {
    const send = async (refreshed) => {
      const token = await accessToken(db, row, config, refreshed);
      const built = buildChatGPTUpstream(model, body, token, row.data?.accountId, config);
      // One deadline from request to first content; cleared afterwards so long answers are not cut.
      const deadline = new AbortController();
      const timer = setTimeout(
        () => deadline.abort(new DOMException("no content in time", "TimeoutError")),
        config.chatgpt.firstContentTimeoutMs,
      );
      let response;
      try {
        response = await fetchUpstream(built.url, {
          method: "POST",
          headers: built.headers,
          body: JSON.stringify(built.body),
          signal: deadline.signal,
        });
        if (response.ok) return await holdUntilContent(response);
      } catch (error) {
        throw upstreamFailure(error);
      } finally {
        clearTimeout(timer);
      }
      const error = await readChatGPTError(response, db, row);
      if (error.status === 401 && !refreshed) {
        await accessToken(db, row, config, true);
        return send(true);
      }
      throw error;
    };
    return { response: await send(false), kind: "chatgpt", row };
  }, account, model, resolveUsageReset);
}

function normalizedBody(body, stream) {
  return { ...body, stream };
}

export async function handleChat({ db, config, events }, req, res, rawBody, options = {}) {
  let body;
  try {
    body = JSON.parse(rawBody || "{}");
  } catch {
    return sendJson(res, 400, errorPayload(400, "Invalid JSON body"));
  }
  if (!body || typeof body !== "object" || !body.model) {
    return sendJson(res, 400, errorPayload(400, "Missing model"));
  }

  const historyError = invalidHistoryToolName(body.messages);
  if (historyError) return sendJson(res, 400, errorPayload(400, historyError, "invalid_request_error"));
  const offered = offeredToolNames(body);
  const requested = String(body.model);
  const stream = body.stream === true;
  const combo = comboAttempts(db, requested);
  let attempts;
  if (combo) {
    if (!combo.length) return sendJson(res, 400, errorPayload(400, `Combo "${requested}" has no models`));
    attempts = combo;
  } else {
    const parsed = parseModelRef(requested);
    if (!parsed) return sendJson(res, 400, errorPayload(400, `Unknown model or combo: ${requested}`));
    attempts = [requested];
  }

  const track = trackRequest(events, req, options.apiKey);
  const onMeta = options.onMeta;
  const traceMeta = (parsed, index, usage, started) =>
    onMeta?.({
      provider: parsed.provider,
      model: parsed.model,
      attempt: index + 1,
      attempts: attempts.length,
      fallback: index > 0,
      ms: Date.now() - started,
      usage: usage || null,
    });
  track("start");
  let lastError = null;
  let curAccount = null;
  const label = (_provider, name) => name || null;
  // One short usage lookup per provider+account for this request, so failover never waits on repeated API calls.
  const resetLookups = new Map();
  const resolveUsageReset = (provider, row, includeBalanceReset = false) => {
    if (!row) return Promise.resolve(null);
    const key = provider + "|" + row.id + "|" + includeBalanceReset;
    if (!resetLookups.has(key)) resetLookups.set(key, usageResetMs(config, provider, row, undefined, includeBalanceReset));
    return resetLookups.get(key);
  };
  for (let i = 0; i < attempts.length; i++) {
    curAccount = null;
    const ref = attempts[i];
    const parsed = parseModelRef(ref);
    if (!parsed) {
      lastError = new UpstreamError(400, `Invalid combo model: ${ref}`, "combo", false);
      continue;
    }
    // combos skip a seat that just failed with a limit or server error, but never the last seat
    if (combo && i < attempts.length - 1 && modelCooldownLeft(parsed.provider, parsed.model, parsed.account)) continue;
    const started = Date.now();
    track("provider", parsed.provider, null, parsed.model);
    try {
      const payload = normalizedBody(body, stream);
      const result =
        parsed.provider === "commandcode"
          ? await attemptCommandCode({ db, config, provider: parsed.provider, model: parsed.model, body: payload, stream, account: parsed.account, resolveUsageReset })
          : parsed.provider === "chatgpt"
            ? await attemptChatGPT({ db, config, provider: parsed.provider, model: parsed.model, body: payload, account: parsed.account, resolveUsageReset })
            : await attemptOpenAI({ db, config, provider: parsed.provider, model: parsed.model, body: payload, account: parsed.account, resolveUsageReset });
      curAccount = label(parsed.provider, result.row?.name);

      if (result.kind === "commandcode") {
        if (!stream) {
          let usage = null;
          const completion = await commandCodeOnce(result.response, parsed.model, (u) => {
            usage = u;
          }, offered);
          logAttempt(db, { account: curAccount,
            provider: parsed.provider,
            model: parsed.model,
            endpoint: "/v1/chat/completions",
            status: "ok",
            httpStatus: 200,
            usage,
            ms: Date.now() - started,
          });
          track("success", parsed.provider, 200, parsed.model, curAccount);
          return sendJson(res, 200, completion);
        }
        sseHeaders(res);
        let usage = null;
        try {
          await streamCommandCode(
            result.response,
            res,
            parsed.model,
            (u) => {
              usage = u;
            },
            () => traceMeta(parsed, i, usage, started),
            offered,
          );
          logAttempt(db, { account: curAccount,
            provider: parsed.provider,
            model: parsed.model,
            endpoint: "/v1/chat/completions",
            status: "ok",
            httpStatus: 200,
            usage,
            ms: Date.now() - started,
          });
          track("success", parsed.provider, 200, parsed.model, curAccount);
        } catch (error) {
          await parkStreamError(db, parsed, curAccount, error, combo, resolveUsageReset);
          logAttempt(db, { account: curAccount,
            provider: parsed.provider,
            model: parsed.model,
            endpoint: "/v1/chat/completions",
            status: "error",
            httpStatus: 200,
            ms: Date.now() - started,
            error: error.message,
          });
          track("error", parsed.provider, error.status || 502, parsed.model, curAccount);
          writeSseError(res, error.status || 502, error.message);
        }
        return undefined;
      }

      if (!stream) {
        let payloadJson;
        try {
          payloadJson =
            result.kind === "chatgpt"
              ? await chatCompletionFromResponses(result.response, parsed.model, offered)
              : await result.response.json();
        } catch (error) {
          if (error instanceof UpstreamError) throw error;
          throw new UpstreamError(502, `[${parsed.provider}] upstream returned invalid data`, parsed.provider, true);
        }
        for (const choice of payloadJson?.choices || []) {
          for (const call of choice.message?.tool_calls || []) {
            checkProviderToolName(call?.function?.name, offered, parsed.provider);
          }
          if (choice.message?.function_call) {
            checkProviderToolName(choice.message.function_call.name, offered, parsed.provider);
          }
        }
        logAttempt(db, { account: curAccount,
          provider: parsed.provider,
          model: parsed.model,
          endpoint: "/v1/chat/completions",
          status: "ok",
          httpStatus: 200,
          usage: payloadJson?.usage,
          ms: Date.now() - started,
        });
        track("success", parsed.provider, 200, parsed.model, curAccount);
        return sendJson(res, 200, payloadJson);
      }

      sseHeaders(res);
      let usage = null;
      try {
        const onUsage = (u) => {
          usage = u;
        };
        const onDone = () => traceMeta(parsed, i, usage, started);
        if (result.kind === "chatgpt") await relayChatGPTStream(result.response, res, parsed.model, onUsage, onDone, offered);
        else await relayOpenAIStream(result.response, res, onUsage, onDone, offered, parsed.provider);
        logAttempt(db, { account: curAccount,
          provider: parsed.provider,
          model: parsed.model,
          endpoint: "/v1/chat/completions",
          status: "ok",
          httpStatus: 200,
          usage,
          ms: Date.now() - started,
        });
        track("success", parsed.provider, 200, parsed.model, curAccount);
      } catch (error) {
        await parkStreamError(db, parsed, curAccount, error, combo, resolveUsageReset);
        logAttempt(db, { account: curAccount,
          provider: parsed.provider,
          model: parsed.model,
          endpoint: "/v1/chat/completions",
          status: "error",
          httpStatus: 200,
          ms: Date.now() - started,
          error: error.message,
        });
        track("error", parsed.provider, 502, parsed.model, curAccount);
        writeSseError(res, 502, error.message);
      }
      return undefined;
    } catch (error) {
      lastError = error;
      curAccount = label(parsed.provider, error?.account) ?? curAccount;
      if (combo) {
        let resetsAtMs = error.resetsAtMs;
        const rows = getProvider(db, parsed.provider);
        const row = rows.find((item) => item.name === (error.account || parsed.account)) || rows[0] || null;
        if (!resetsAtMs && row && (error.status === 429 || error.status === 402)) {
          resetsAtMs = await resolveUsageReset(parsed.provider, row, error.insufficientCredits);
        }
        markModelCooldown(parsed.provider, parsed.model, error.status || 502, parsed.account, resetsAtMs, db, row);
      }
      logAttempt(db, { account: curAccount,
        provider: parsed.provider,
        model: parsed.model,
        endpoint: "/v1/chat/completions",
        status: "error",
        httpStatus: error.status || 502,
        ms: Date.now() - started,
        error: error.message,
      });
      const canRetry = i < attempts.length - 1;
      if (!canRetry) {
        track("error", parsed.provider, error.status || 502, parsed.model, curAccount);
        return sendJson(res, error.status || 502, errorPayload(error.status || 502, error.message, error.status === 401 ? "authentication_error" : undefined));
      }
      // A combo tries every seat, including on protocol/model errors (400/404) that
      // only that provider cannot serve.
      if (!combo && !(error.retryable ?? shouldFallback(error.status || 502))) {
        track("error", parsed.provider, error.status || 502, parsed.model, curAccount);
        return sendJson(res, error.status || 502, errorPayload(error.status || 502, error.message, error.status === 401 ? "authentication_error" : undefined));
      }
      track("fallback", parsed.provider, error.status || 502, parsed.model, curAccount);
    }
  }

  const status = lastError?.status || 502;
  track("error", null, status);
  return sendJson(res, status, errorPayload(status, lastError?.message || "All providers failed"));
}

// Dashboard "Test" for one model: one tiny non-stream request through the same upstream path as the router.
// Returns a short, key-free result; never throws.
export async function testModel({ db, config, provider, model, account = null }) {
  const started = Date.now();
  const body = { model, messages: [{ role: "user", content: "Reply with: ok" }], max_tokens: 64, stream: false };
  try {
    const result =
      provider === "commandcode"
        ? await attemptCommandCode({ db, config, provider, model, body, stream: false, account })
        : provider === "chatgpt"
          ? await attemptChatGPT({ db, config, provider, model, body, account })
          : await attemptOpenAI({ db, config, provider, model, body, account });
    if (result.kind === "commandcode") await commandCodeOnce(result.response, model, () => {});
    else if (result.kind === "chatgpt") await chatCompletionFromResponses(result.response, model);
    else await result.response.json();
    return { ok: true, ms: Date.now() - started, message: "Passed" };
  } catch (error) {
    let message = String(error?.message || error);
    for (const row of getProvider(db, provider, { activeOnly: false })) {
      message = redactSecrets(db, row, message);
      const secret = credentialSecret(row);
      if (secret) message = message.split(secret).join("***");
    }
    const status = error?.status || 0;
    const reason =
      status === 401 || status === 403 ? "Key rejected" : status === 404 ? "Model not found" : status === 429 || status === 402 ? "Limit reached" : status === 504 ? "Network or timeout" : "Upstream error";
    return { ok: false, ms: Date.now() - started, status, message: `${reason}${status ? ` (${status})` : ""}: ${message}`.slice(0, 300) };
  }
}

export { sendJson };
