export function isLoopbackHost(hostHeader, port) {
  if (!hostHeader) return false;
  const raw = String(hostHeader).trim().toLowerCase();
  let hostname;
  let portPart = "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end < 0) return false;
    hostname = raw.slice(1, end);
    portPart = raw.slice(end + 1);
  } else {
    const idx = raw.lastIndexOf(":");
    if (idx > 0 && raw.indexOf(":") === idx) {
      hostname = raw.slice(0, idx);
      portPart = raw.slice(idx);
    } else {
      hostname = raw;
    }
  }
  if (portPart && portPart !== `:${port}`) return false;
  if (hostname === "::ffff:127.0.0.1") hostname = "127.0.0.1";
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

export function sameOrigin(req, port) {
  const host = req.headers.host;
  if (!isLoopbackHost(host, port)) return false;
  const origin = req.headers.origin;
  // Chrome serializes some same-origin form POSTs as "Origin: null"; the fetch
  // metadata still separates a real cross-site form (cross-site).
  if (!origin || origin === "null") {
    const site = req.headers["sec-fetch-site"];
    return !site || site === "same-origin" || site === "none";
  }
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "http:" && isLoopbackHost(parsed.host, port) && parsed.host.toLowerCase() === String(host).toLowerCase();
  } catch {
    return false;
  }
}

export function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
}
