import crypto from "node:crypto";
import { credentialSecret } from "../credentials.js";

const OPENROUTER_HEADERS = {
  "HTTP-Referer": "http://127.0.0.1:20129",
  "X-Title": "router-mini",
};

const DEEPSEEK_MODEL_MAP = {
  "deepseek-v4.1-flash": "deepseek-flash",
};

export function buildOpenAIUpstream(provider, model, body, row, config) {
  const secret = credentialSecret(row);
  const headers = { "Content-Type": "application/json" };
  let url;
  let upstreamModel = model;

  if (provider === "opencode-go") {
    url = `${config.upstream["opencode-go"].replace(/\/+$/, "")}/openai/v1/chat/completions`;
    headers.Authorization = `Bearer ${secret}`;
    headers["x-opencode-session"] = "ses_" + crypto.createHash("sha256").update(`router-mini\0${model}\0${secret}`).digest("hex").slice(0, 32);
    headers["User-Agent"] = "opencode/1.18.31";
  } else if (provider === "deepseek") {
    url = `${config.upstream.deepseek.replace(/\/+$/, "")}/chat/completions`;
    headers.Authorization = `Bearer ${secret}`;
    upstreamModel = DEEPSEEK_MODEL_MAP[model] || model;
  } else if (provider === "openrouter") {
    url = `${config.upstream.openrouter.replace(/\/+$/, "")}/chat/completions`;
    headers.Authorization = `Bearer ${secret}`;
    Object.assign(headers, OPENROUTER_HEADERS);
  } else {
    throw new Error(`unsupported OpenAI provider: ${provider}`);
  }

  const payload = { ...body, model: upstreamModel };
  if (payload.stream && payload.stream_options == null) {
    payload.stream_options = { include_usage: true };
  }
  return { url, headers, body: payload };
}

export function buildEmbeddingUpstream(model, body, row, config) {
  const secret = credentialSecret(row);
  return {
    url: `${config.upstream.openrouter.replace(/\/+$/, "")}/embeddings`,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${secret}`,
      ...OPENROUTER_HEADERS,
    },
    body: { ...body, model },
    apiKey: secret,
  };
}
