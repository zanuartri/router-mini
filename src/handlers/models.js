import { listCombos, getProvider } from "../db.js";
import { MODEL_CATALOG, providerModels } from "../catalog.js";
import { sendJson } from "./chat.js";

const OUTPUT_ALIAS = {
  commandcode: "cmc",
  "opencode-go": "ocg",
  deepseek: "ds",
  openrouter: "openrouter",
  jev: "oc",
};

export function handleModels({ db }, req, res) {
  const data = [];
  const seen = new Set();

  for (const combo of listCombos(db)) {
    if (seen.has(combo.name)) continue;
    seen.add(combo.name);
    data.push({ id: combo.name, object: "model", owned_by: "combo", name: combo.name });
  }

  for (const provider of Object.keys(MODEL_CATALOG)) {
    const configured = provider === "jev" || getProvider(db, provider).length > 0;
    if (!configured) continue;
    const alias = OUTPUT_ALIAS[provider] || provider;
    for (const kind of ["llm", "embedding", "systemone"]) {
      for (const model of providerModels(provider, kind)) {
        const id = `${alias}/${model.id}`;
        if (seen.has(id)) continue;
        seen.add(id);
        data.push({
          id,
          object: "model",
          owned_by: alias,
          name: model.name,
          ...(kind !== "llm" ? { kind } : {}),
          ...(model.context_length ? { context_length: model.context_length } : {}),
          ...(model.max_completion_tokens ? { max_completion_tokens: model.max_completion_tokens } : {}),
        });
      }
    }
  }

  return sendJson(res, 200, { object: "list", data });
}
