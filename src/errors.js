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

export async function readUpstreamError(response, provider) {
  let message = `upstream returned ${response.status}`;
  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }
  if (text) {
    try {
      const parsed = JSON.parse(text);
      message = parsed?.error?.message || parsed?.error || parsed?.message || text;
      if (typeof message !== "string") message = JSON.stringify(message);
    } catch {
      message = text;
    }
  }
  return new UpstreamError(response.status, `[${provider}] ${String(message).slice(0, 500)}`, provider, shouldFallback(response.status));
}

export async function fetchJson(url, options = {}, timeoutMs = 30000) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  return response;
}
