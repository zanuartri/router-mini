import { buildEmbeddingUpstream } from "../providers/openai.js";
import { ensureCredential } from "../credentials.js";
import { recordUsage } from "../db.js";
import { parseModelRef } from "../catalog.js";
import { errorPayload, readUpstreamError } from "../errors.js";
import { sendJson } from "./chat.js";
import { trackRequest } from "../events.js";

export async function handleEmbeddings({ db, config, events }, req, res, rawBody, apiKey) {
  let body;
  try {
    body = JSON.parse(rawBody || "{}");
  } catch {
    return sendJson(res, 400, errorPayload(400, "Invalid JSON body"));
  }
  if (!body.model) return sendJson(res, 400, errorPayload(400, "Missing model"));

  const parsed = parseModelRef(String(body.model));
  if (!parsed || parsed.provider !== "openrouter") {
    return sendJson(res, 400, errorPayload(400, "Embeddings are only configured for OpenRouter models"));
  }

  const started = Date.now();
  const track = trackRequest(events, req, apiKey);
  track("start");
  track("provider", "openrouter", null, parsed.model);
  try {
    const row = await ensureCredential(db, "openrouter");
    const built = buildEmbeddingUpstream(parsed.model, body, row, config);
    const response = await fetch(built.url, {
      method: "POST",
      headers: built.headers,
      body: JSON.stringify(built.body),
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) {
      const error = await readUpstreamError(response, "openrouter");
      recordUsage(db, {
        provider: "openrouter",
        model: parsed.model,
        endpoint: "/v1/embeddings",
        status: "error",
        httpStatus: response.status,
        ms: Date.now() - started,
        error: error.message,
      });
      track("error", "openrouter", response.status, parsed.model);
      return sendJson(res, response.status, errorPayload(response.status, error.message));
    }
    const json = await response.json();
    recordUsage(db, {
      provider: "openrouter",
      model: parsed.model,
      endpoint: "/v1/embeddings",
      status: "ok",
      httpStatus: 200,
      promptTokens: json?.usage?.prompt_tokens,
      cachedTokens: json?.usage?.prompt_tokens_details?.cached_tokens,
      ms: Date.now() - started,
    });
    track("success", "openrouter", 200, parsed.model);
    return sendJson(res, 200, json);
  } catch (error) {
    recordUsage(db, {
      provider: "openrouter",
      model: parsed.model,
      endpoint: "/v1/embeddings",
      status: "error",
      httpStatus: error.status || 502,
      ms: Date.now() - started,
      error: error.message,
    });
    track("error", "openrouter", error.status || 502, parsed.model);
    return sendJson(res, error.status || 502, errorPayload(error.status || 502, error.message));
  }
}
