import { EventEmitter } from "node:events";

// Live routing events for the dashboard map. Only fixed fields go out:
// never prompts, keys, or upstream error text. `model` is the internal model id
// the router actually sent the attempt to, never the string the client asked for.
export function createEvents() {
  const events = new EventEmitter();
  events.setMaxListeners(0);
  events.seq = 0;
  events.clients = new Map(); // last time each client label was seen
  return events;
}

// The route map keeps clients that only show up while they are sending traffic.
const CLIENT_WINDOW_MS = 5 * 60 * 1000;
export function clientSeenRecently(events, label) {
  return Date.now() - (events.clients.get(label) || 0) < CLIENT_WINDOW_MS;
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
  events.clients.set(client, Date.now());
  return (type, provider = null, status = null, model = null, account = null) =>
    events.emit("route", { type, id, client, provider, status, model, account, ts: Date.now() });
}
