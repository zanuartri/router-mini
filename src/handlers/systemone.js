import crypto from "node:crypto";
import { recordUsage } from "../db.js";
import { errorPayload, readUpstreamError } from "../errors.js";
import { sendJson } from "./chat.js";
import { trackRequest } from "../events.js";

const ALLOWED = new Set(["jev-1.13-free", "oc/jev-1.13-free", "jev/jev-1.13-free", "opencode/jev-1.13-free"]);

export async function handleSystemone({ db, config, events }, req, res, rawBody) {
  let body;
  try {
    body = JSON.parse(rawBody || "{}");
  } catch {
    return sendJson(res, 400, errorPayload(400, "Invalid JSON body"));
  }
  const requested = String(body.model || "");
  if (!ALLOWED.has(requested)) {
    return sendJson(res, 400, errorPayload(400, `Unknown System One model: ${requested || "(missing)"}`));
  }

  const started = Date.now();
  const track = trackRequest(events, req);
  track("start");
  track("provider", "jev");
  const url = `${config.upstream.jev.replace(/\/+$/, "")}/systemone`;
  const payload = { ...body, model: "jev-1.13-free" };
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-opencode-client": "desktop",
        "x-opencode-session": crypto.randomUUID(),
        "User-Agent": "opencode/1.18.31",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) {
      const error = await readUpstreamError(response, "jev");
      recordUsage(db, {
        provider: "jev",
        model: "jev-1.13-free",
        endpoint: "/v1/systemone",
        status: "error",
        httpStatus: response.status,
        ms: Date.now() - started,
        error: error.message,
      });
      track("error", "jev", response.status);
      return sendJson(res, response.status, errorPayload(response.status, error.message));
    }
    const json = await response.json();
    recordUsage(db, {
      provider: "jev",
      model: "jev-1.13-free",
      endpoint: "/v1/systemone",
      status: "ok",
      httpStatus: 200,
      promptTokens: json?.usage?.input_tokens,
      completionTokens: json?.usage?.output_tokens,
      ms: Date.now() - started,
    });
    track("success", "jev", 200);
    return sendJson(res, 200, json);
  } catch (error) {
    recordUsage(db, {
      provider: "jev",
      model: "jev-1.13-free",
      endpoint: "/v1/systemone",
      status: "error",
      httpStatus: error.status || 502,
      ms: Date.now() - started,
      error: error.message,
    });
    track("error", "jev", error.status || 502);
    return sendJson(res, error.status || 502, errorPayload(error.status || 502, error.message));
  }
}
