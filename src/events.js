import { EventEmitter } from "node:events";

// Live routing events for the dashboard map. Only fixed fields go out:
// never prompts, keys, or upstream error text. `model` is the internal model id
// the router actually sent the attempt to, never the string the client asked for.
export function createEvents() {
  const events = new EventEmitter();
  events.setMaxListeners(0);
  events.seq = 0;
  return events;
}

export function clientLabel(userAgent) {
  const ua = String(userAgent || "").toLowerCase();
  if (/\bopencode\b/.test(ua)) return "opencode";
  if (/\b(omp|oh-my-pi)\b/.test(ua)) return "omp";
  if (/\b(pi|pi-coding-agent)\b/.test(ua)) return "pi";
  return "client";
}

export function trackRequest(events, req, apiKey) {
  const id = ++events.seq;
  const client = clientLabel(req.headers["user-agent"]);
  const key = apiKey ? { id: "key-" + apiKey.id, name: apiKey.name || "API key" } : null;
  return (type, provider = null, status = null, model = null, account = null) =>
    events.emit("route", { type, id, key, client, provider, status, model, account, ts: Date.now() });
}
