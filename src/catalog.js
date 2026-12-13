export const PROVIDERS = {
  commandcode: {
    id: "commandcode",
    name: "Command Code",
    aliases: ["commandcode", "cmc"],
    authType: "apiKey",
    format: "commandcode",
    quota: true,
  },
  "opencode-go": {
    id: "opencode-go",
    name: "OpenCode Go",
    aliases: ["opencode-go", "ocg"],
    authType: "apiKey",
    format: "openai",
    quota: true,
  },
  deepseek: {
    id: "deepseek",
    name: "DeepSeek",
    aliases: ["deepseek", "ds"],
    authType: "apiKey",
    format: "openai",
    quota: true,
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    aliases: ["openrouter", "or"],
    authType: "apiKey",
    format: "openai",
    quota: true,
  },
};

export const ALIAS_TO_PROVIDER = Object.fromEntries(
  Object.values(PROVIDERS).flatMap((p) => p.aliases.map((alias) => [alias, p.id])),
);

export const MODEL_CATALOG = {
  commandcode: [
    ["deepseek/deepseek-v4-pro", "DeepSeek V4 Pro"],
    ["deepseek/deepseek-v4-flash", "DeepSeek V4 Flash"],
    ["moonshotai/Kimi-K3.1-Pro", "Kimi K3.1 Pro"],
    ["moonshotai/Kimi-K2.7-Code", "Kimi K2.7 Code"],
    ["moonshotai/Kimi-K2.7-Code-Highspeed", "Kimi K2.7 Code HighSpeed"],
    ["moonshotai/Kimi-K2.6", "Kimi K2.6"],
    ["moonshotai/Kimi-K2.5", "Kimi K2.5"],
    ["zai-org/GLM-5.4", "GLM 5.4"],
    ["zai-org/GLM-5.2", "GLM 5.2"],
    ["zai-org/GLM-5.2-Fast", "GLM 5.2 Fast"],
    ["zai-org/GLM-5.1", "GLM 5.1"],
    ["zai-org/GLM-5", "GLM 5"],
    ["MiniMaxAI/MiniMax-M3", "MiniMax M3"],
    ["MiniMaxAI/MiniMax-M2.7", "MiniMax M2.7"],
    ["MiniMaxAI/MiniMax-M2.5", "MiniMax M2.5"],
    ["xiaomi/mimo-v2.5-pro", "MiMo V2.5 Pro"],
    ["xiaomi/mimo-v2.5", "MiMo V2.5"],
    ["Qwen/Qwen3.6-Max-Preview", "Qwen 3.6 Max Preview"],
    ["Qwen/Qwen3.6-Plus", "Qwen 3.6 Plus"],
    ["Qwen/Qwen3.7-Max", "Qwen 3.7 Max"],
    ["Qwen/Qwen3.7-Plus", "Qwen 3.7 Plus"],
    ["stepfun/Step-3.7-Flash", "Step 3.7 Flash"],
    ["stepfun/Step-3.5-Flash", "Step 3.5 Flash"],
    ["nvidia/nemotron-3-ultra-550b-a55b", "Nemotron 3 Ultra"],
    ["google/gemini-4-carbon", "Gemini 4 Carbon"],
    ["claude-fable-5-2", "Claude Fable 5.2"],
  ],
  "opencode-go": [
    ["deepseek-flash", "DeepSeek Flash", 128000, 64000],
    ["glm-5.3-flash", "GLM 5.3 Flash", 256000, 64000],
    ["glm-5.3", "GLM 5.3", 200000, 64000],
    ["glm-5.2", "GLM 5.2", 200000, 64000],
    ["glm-5.1", "GLM 5.1", 200000, 64000],
    ["glm-5", "GLM 5", 200000, 64000],
    ["kimi-k2.7-code", "Kimi K2.7 Code", 256000, 64000],
    ["kimi-k2.6", "Kimi K2.6", 256000, 64000],
    ["kimi-k2.5", "Kimi K2.5", 256000, 64000],
    ["kimi-k3", "Kimi K3", 256000, 64000],
    ["kimi-k3.1-pro", "Kimi K3.1 Pro", 256000, 64000],
    ["deepseek-v4-pro", "DeepSeek V4 Pro", 200000, 64000],
    ["deepseek-v4-flash", "DeepSeek V4 Flash", 200000, 64000],
    ["deepseek-v4-flash-vision-exp", "DeepSeek V4 Flash Vision", 200000, 64000],
    ["deepseek-v4.1-flash", "DeepSeek V4.1 Flash", 200000, 64000],
    ["longcat-2.0", "LongCat 2.0", 200000, 64000],
    ["mimo-v2.6-flash", "MiMo V2.6 Flash", 200000, 64000],
    ["mimo-v2.6-pro", "MiMo V2.6 Pro", 200000, 64000],
    ["mimo-v2.5", "MiMo V2.5", 200000, 64000],
    ["mimo-v2.5-pro", "MiMo V2.5 Pro", 200000, 64000],
    ["mimo-v2-pro", "MiMo V2 Pro", 200000, 64000],
    ["mimo-v2-omni", "MiMo V2 Omni", 200000, 64000],
    ["minimax-m3", "MiniMax M3", 200000, 64000],
    ["minimax-m2.7", "MiniMax M2.7", 200000, 64000],
    ["minimax-m2.5", "MiniMax M2.5", 200000, 64000],
    ["space-bunny-free", "Space Bunny Free", 200000, 64000],
    ["qwen3.8-max", "Qwen 3.8 Max", 200000, 64000],
    ["qwen3.8-flash", "Qwen 3.8 Flash", 200000, 64000],
    ["qwen3.7-max", "Qwen 3.7 Max", 200000, 64000],
    ["qwen3.7-plus", "Qwen 3.7 Plus", 200000, 64000],
    ["qwen3.6-plus", "Qwen 3.6 Plus", 200000, 64000],
    ["qwen3.5-plus", "Qwen 3.5 Plus", 200000, 64000],
    ["hy4-preview", "Hy4 Preview", 200000, 64000],
    ["hy3", "Hy3", 200000, 64000],
    ["hy3-preview", "Hy3 Preview", 200000, 64000],
    ["omen-alpha", "Omen Alpha", 200000, 64000],
    ["grok-4.7", "Grok 4.7", 200000, 64000],
    ["grok-4.6", "Grok 4.6", 200000, 64000],
    ["grok-4.5", "Grok 4.5", 200000, 64000],
    ["gpt-5.6-luna", "GPT 5.6 Luna", 200000, 64000],
    ["gpt-6-luna", "GPT 6 Luna", 200000, 64000],
    ["claude-haiku-5-5", "Claude Haiku 5.5", 200000, 64000],
  ],
  deepseek: [
    ["deepseek-v4-pro", "DeepSeek V4 Pro", 200000, 64000],
    ["deepseek-v4.1-flash", "DeepSeek V4.1 Flash", 128000, 64000],
    ["deepseek-v4-flash", "DeepSeek V4 Flash", 128000, 64000],
    ["deepseek-v4-flash-vision-exp", "DeepSeek V4 Flash Vision", 128000, 64000],
    ["deepseek-chat", "DeepSeek V3.2 Chat", 128000, 64000],
    ["deepseek-reasoner", "DeepSeek V3.2 Reasoner", 128000, 64000],
  ],
  openrouter: [
    ["openai/text-embedding-3-large", "OpenAI Text Embedding 3 Large", null, null, "embedding"],
    ["openai/text-embedding-3-small", "OpenAI Text Embedding 3 Small", null, null, "embedding"],
    ["openai/text-embedding-ada-002", "OpenAI Text Embedding Ada 002", null, null, "embedding"],
    ["qwen/qwen3-embedding-8b", "Qwen3 Embedding 8B", null, null, "embedding"],
    ["perplexity/pplx-embed-v1-4b", "Perplexity Embed V1 4B", null, null, "embedding"],
    ["perplexity/pplx-embed-v1-0.6b", "Perplexity Embed V1 0.6B", null, null, "embedding"],
    ["nvidia/llama-nemotron-embed-vl-1b-v2:free", "NVIDIA Nemotron Embed VL 1B V2 (Free)", null, null, "embedding"],
    ["baai/bge-m3", "BAAI BGE-M3", null, null, "embedding"],
    ["openai/gpt-4o-mini", "OpenAI GPT-4o mini", 128000, 16384],
    ["openai/gpt-4.1-mini", "OpenAI GPT-4.1 mini", 1047576, 32768],
    ["anthropic/claude-sonnet-4", "Claude Sonnet 4", 200000, 64000],
    ["google/gemini-2.5-flash", "Gemini 2.5 Flash", 1048576, 65536],
  ],
};

export function providerModels(provider, kind = "llm") {
  return (MODEL_CATALOG[provider] || [])
    .filter((entry) => (entry[4] || "llm") === kind)
    .map(([id, name, contextLength, maxOutputTokens]) => ({
      id,
      name,
      ...(contextLength ? { context_length: contextLength } : {}),
      ...(maxOutputTokens ? { max_completion_tokens: maxOutputTokens } : {}),
    }));
}

export function parseModelRef(modelRef) {
  if (typeof modelRef !== "string" || !modelRef.includes("/")) return null;
  const slash = modelRef.indexOf("/");
  const alias = modelRef.slice(0, slash);
  const provider = ALIAS_TO_PROVIDER[alias];
  if (!provider) return null;
  // Route format: alias/model, or alias/model@account to pin one account (label after the last "@").
  const rest = modelRef.slice(slash + 1);
  const at = rest.lastIndexOf("@");
  const account = at > 0 && at < rest.length - 1 ? rest.slice(at + 1) : null;
  return { provider, alias, model: account ? rest.slice(0, at) : rest, account, ref: modelRef };
}

export function modelKind(modelRef) {
  const parsed = parseModelRef(modelRef);
  if (!parsed) return "llm";
  const entry = (MODEL_CATALOG[parsed.provider] || []).find(([id]) => id === parsed.model);
  return entry?.[4] || "llm";
}
