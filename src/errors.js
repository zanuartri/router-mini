export class UpstreamError extends Error {
  constructor(status, message, provider, retryable = false) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
    this.provider = provider;
    this.retryable = retryable;
  }
}

export class HttpError extends Error {
  constructor(status, message, type = "invalid_request_error") {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.type = type;
  }
}

export function shouldFallback(status) {
  return status === 401 || status === 402 || status === 403 || status === 408 || status === 429 || status >= 500;
}

export function errorPayload(status, message, type) {
  return {
    error: {
      message,
      type: type || (status === 401 ? "authentication_error" : status === 429 ? "rate_limit_error" : "upstream_error"),
      code: status,
    },
  };
}

export const MAX_RESET_MS = 31 * 24 * 60 * 60 * 1000;

const validReset = (ms, now) => Number.isFinite(ms) && ms > now && ms <= now + MAX_RESET_MS ? ms : null;

function parseResetValue(value, now) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (value === "") return null;
  const num = Number(value);
  // Epoch seconds are < 1e12; milliseconds (and `now + seconds*1000`) are >= 1e12.
  if (Number.isFinite(num)) return validReset(num < 1e12 ? num * 1000 : num, now);
  return validReset(Date.parse(value), now);
}

function parseResetSeconds(value, now) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? validReset(now + seconds * 1000, now) : null;
}

function parseResetObject(obj, now) {
  if (!obj || typeof obj !== "object") return null;
  for (const [key, value] of Object.entries(obj)) {
    if (/^resets?_at/i.test(key)) {
      const ms = /seconds$/i.test(key) ? parseResetSeconds(value, now) : parseResetValue(value, now);
      if (ms) return ms;
    }
    if (/^(resets?_in_seconds|retry_after_seconds|retry_after)$/i.test(key)) {
      const ms = parseResetSeconds(value, now);
      if (ms) return ms;
    }
  }
  return null;
}

function headerValue(headers, name) {
  return headers?.get?.(name) ?? headers?.[name] ?? null;
}

// One reset parser shared by HTTP errors and stream error events; returns an epoch ms
// in the future (capped at 31 days), or null so callers keep their fixed fallback.
export function parseResetMs(payload, headers = null, message = "") {
  const now = Date.now();
  const error = payload?.error && typeof payload.error === "object" ? payload.error : null;
  for (const candidate of [parseResetObject(payload, now), parseResetObject(error, now)]) {
    if (candidate) return candidate;
  }
  const retryAfter = headerValue(headers, "retry-after");
  if (retryAfter != null) {
    const ms = parseResetSeconds(retryAfter, now) || parseResetValue(retryAfter, now);
    if (ms) return ms;
  }
  for (const name of ["x-ratelimit-reset", "x-reset-at"]) {
    const raw = headerValue(headers, name);
    const ms = parseResetValue(raw, now);
    if (ms) return ms;
  }
  const text = [message, error?.message, payload?.message].filter((item) => typeof item === "string").join(" ");
  const iso = text.match(/resets?\s+at\s+["']?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/i);
  return iso ? parseResetValue(iso[1], now) : null;
}

export async function readUpstreamError(response, provider) {
  let message = `upstream returned ${response.status}`;
  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
      message = parsed?.error?.message || parsed?.error || parsed?.message || text;
      if (typeof message !== "string") message = JSON.stringify(message);
    } catch {
      message = text;
    }
  }
  const insufficientCredits = provider === "commandcode" && response.status === 400 &&
    /^You have insufficient credits to make this request\./i.test(message.trim());
  const status = insufficientCredits ? 402 : response.status;
  const error = new UpstreamError(status, `[${provider}] ${String(message).slice(0, 500)}`, provider, shouldFallback(status));
  if (insufficientCredits) error.insufficientCredits = true;
  const resetsAtMs = parseResetMs(parsed, response.headers, message);
  if (resetsAtMs) error.resetsAtMs = resetsAtMs;
  return error;
}

export async function fetchJson(url, options = {}, timeoutMs = 30000) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  return response;
}
