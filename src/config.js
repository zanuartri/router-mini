import os from "node:os";
import path from "node:path";

const envOr = (env, key, fallback) => {
  const value = env[key];
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
};

export const HOST = "127.0.0.1";
export const PORT = 20129;

export function createConfig(env = process.env) {
  const dataDir = path.resolve(
    envOr(env, "ROUTER_MINI_DATA_DIR", path.join(env.LOCALAPPDATA || os.homedir(), "router-mini")),
  );
  return {
    dataDir,
    dbPath: path.join(dataDir, "router-mini.sqlite"),
    host: HOST,
    port: PORT,
    upstream: {
      commandcode: envOr(env, "ROUTER_MINI_COMMANDCODE_BASE_URL", "https://api.commandcode.ai"),
      "opencode-go": envOr(env, "ROUTER_MINI_OPENCODE_GO_ROOT", "https://opencode.ai/inference/go"),
      "opencode-zen": envOr(env, "ROUTER_MINI_OPENCODE_ZEN_ROOT", "https://opencode.ai/zen"),
      deepseek: envOr(env, "ROUTER_MINI_DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
      openrouter: envOr(env, "ROUTER_MINI_OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1"),
      jev: envOr(env, "ROUTER_MINI_JEV_BASE_URL", "https://opencode.ai/zen/v1"),
    },
  };
}
