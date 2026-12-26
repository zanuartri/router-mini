// No raw provider response containing cache counts is stored in this repo, so the
// input names below follow published schemas, not captured samples:
// - cachedInputTokens: Vercel AI SDK LanguageModelUsage (CommandCode /alpha/generate NDJSON)
// - input_tokens_details.cached_tokens: OpenAI Responses API (ChatGPT)
// - prompt_tokens_details.cached_tokens: OpenAI Chat Completions (OpenRouter, pass-through)
// - prompt_cache_hit_tokens: DeepSeek chat completions
export function cachedTokens(raw) {
  if (!raw || typeof raw !== "object") return null;
  const value =
    raw.cachedInputTokens ??
    raw.prompt_cache_hit_tokens ??
    raw.input_tokens_details?.cached_tokens ??
    raw.prompt_tokens_details?.cached_tokens;
  if (value == null) return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function withCachedTokens(usage, raw) {
  const cached = cachedTokens(raw);
  if (usage && cached != null) usage.prompt_tokens_details = { ...usage.prompt_tokens_details, cached_tokens: cached };
  return usage;
}
