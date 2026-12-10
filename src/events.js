import { EventEmitter } from "node:events";

// Live routing events for the dashboard map. Only fixed fields go out:
// never prompts, keys, model strings from the client, or upstream error text.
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

export function trackRequest(events, req) {
  const id = ++events.seq;
  const client = clientLabel(req.headers["user-agent"]);
  return (type, provider = null, status = null) =>
    events.emit("route", { type, id, client, provider, status, ts: Date.now() });
}
