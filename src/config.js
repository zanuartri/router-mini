import os from "node:os";
import path from "node:path";

const envOr = (env, key, fallback) => {
  const value = env[key];
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
};

export const HOST = "127.0.0.1";
export const PORT = 20129;

function portFrom(env) {
  const raw = envOr(env, "ROUTER_MINI_PORT", "");
  if (!raw) return PORT;
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid ROUTER_MINI_PORT: "${raw}" (expected a port from 1 to 65535)`);
  }
  return port;
}

function callbackPortFrom(env) {
  const raw = envOr(env, "ROUTER_MINI_CHATGPT_CALLBACK_PORT", "1455");
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid ROUTER_MINI_CHATGPT_CALLBACK_PORT: "${raw}" (expected a port from 0 to 65535)`);
  }
  return port;
}

export function createConfig(env = process.env) {
  const dataDir = path.resolve(
    envOr(env, "ROUTER_MINI_DATA_DIR", path.join(env.LOCALAPPDATA || os.homedir(), "router-mini")),
  );
  return {
    dataDir,
    dbPath: path.join(dataDir, "router-mini.sqlite"),
    host: HOST,
    port: portFrom(env),
    upstream: {
      commandcode: envOr(env, "ROUTER_MINI_COMMANDCODE_BASE_URL", "https://api.commandcode.ai"),
      "opencode-go": envOr(env, "ROUTER_MINI_OPENCODE_GO_ROOT", "https://opencode.ai/inference/go"),
      "opencode-zen": envOr(env, "ROUTER_MINI_OPENCODE_ZEN_ROOT", "https://opencode.ai/zen"),
      deepseek: envOr(env, "ROUTER_MINI_DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
      openrouter: envOr(env, "ROUTER_MINI_OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1"),
    },
    chatgpt: {
      firstContentTimeoutMs: Number(envOr(env, "ROUTER_MINI_CHATGPT_FIRST_CONTENT_TIMEOUT_MS", "120000")) || 120000,
      authorizeUrl: envOr(env, "ROUTER_MINI_CHATGPT_AUTHORIZE_URL", "https://auth.openai.com/oauth/authorize"),
      tokenUrl: envOr(env, "ROUTER_MINI_CHATGPT_TOKEN_URL", "https://auth.openai.com/oauth/token"),
      responsesUrl: envOr(
        env,
        "ROUTER_MINI_CHATGPT_RESPONSES_URL",
        "https://chatgpt.com/backend-api/codex/responses",
      ),
      usageUrl: envOr(env, "ROUTER_MINI_CHATGPT_USAGE_URL", "https://chatgpt.com/backend-api/wham/usage"),
      modelsUrl: envOr(env, "ROUTER_MINI_CHATGPT_MODELS_URL", "https://chatgpt.com/backend-api/codex/models"),
      callbackPort: callbackPortFrom(env),
      // Never open the owner's browser from automated runs (node --test sets NODE_TEST_CONTEXT); QA instances set ROUTER_MINI_CHATGPT_OPEN_BROWSER=0.
      openBrowser: envOr(env, "ROUTER_MINI_CHATGPT_OPEN_BROWSER", "1") !== "0" && !env.NODE_TEST_CONTEXT,
    },
  };
}
