import http from "node:http";
import { openDb } from "./db.js";
import { loadCustomModels } from "./providerAdmin.js";
import { createConfig, HOST } from "./config.js";
import { extractApiKey, findApiKey } from "./auth.js";
import { isLoopbackHost, securityHeaders, sameOrigin } from "./net.js";
import { handleChat, sendJson } from "./handlers/chat.js";
import { handleModels } from "./handlers/models.js";
import { handleEmbeddings } from "./handlers/embeddings.js";
import { handleDashboard, handleFavicon } from "./dashboard.js";
import { errorPayload } from "./errors.js";
import { createEvents } from "./events.js";

const MAX_BODY = 32 * 1024 * 1024;

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) {
      const error = new Error("Request body too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function unauthorized(res) {
  return sendJson(res, 401, errorPayload(401, "Missing or invalid API key", "authentication_error"));
}

export function createRouter(ctx) {
  return async function router(req, res) {
    securityHeaders(res);
    const localPort = req.socket.localPort;
    if (!isLoopbackHost(req.headers.host, localPort)) {
      return sendJson(res, 403, errorPayload(403, "Only loopback Host is allowed"));
    }

    const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
    const method = req.method || "GET";
    const pathname = url.pathname;

    // Writes are always checked; dashboard reads are too when the browser names an Origin.
    const checkOrigin = (method !== "GET" && method !== "HEAD") || (pathname.startsWith("/dashboard") && req.headers.origin);
    if (checkOrigin && !sameOrigin(req, localPort)) {
      return sendJson(res, 403, errorPayload(403, "Cross-origin requests are not allowed"));
    }

    let rawBody = "";
    try {
      if (method === "POST" || method === "PUT" || method === "PATCH") rawBody = await readBody(req);
    } catch (error) {
      return sendJson(res, error.status || 400, errorPayload(error.status || 400, error.message));
    }

    try {
      if (pathname === "/v1/models" && method === "GET") {
        const apiKey = findApiKey(ctx.db, extractApiKey(req));
        if (!apiKey) return unauthorized(res);
        return handleModels(ctx, req, res);
      }
      if (pathname === "/v1/chat/completions" && method === "POST") {
        const apiKey = findApiKey(ctx.db, extractApiKey(req));
        if (!apiKey) return unauthorized(res);
        return await handleChat(ctx, req, res, rawBody, { apiKey });
      }
      if (pathname === "/v1/embeddings" && method === "POST") {
        const apiKey = findApiKey(ctx.db, extractApiKey(req));
        if (!apiKey) return unauthorized(res);
        return await handleEmbeddings(ctx, req, res, rawBody, apiKey);
      }
      if ((pathname === "/favicon.svg" || pathname === "/favicon.ico") && method === "GET") {
        return handleFavicon(res, pathname);
      }
      if (pathname === "/" && method === "GET") {
        res.writeHead(303, { Location: "/dashboard" });
        return res.end();
      }
      if (pathname.startsWith("/dashboard")) {
        return await handleDashboard(ctx, req, res, url, method, rawBody);
      }
      return sendJson(res, 404, errorPayload(404, "Not found", "invalid_request_error"));
    } catch (error) {
      return sendJson(res, error.status || 500, errorPayload(error.status || 500, error.message || "Internal error"));
    }
  };
}

export function startRouter({ config = createConfig(), port = config.port, host = config.host } = {}) {
  const db = openDb(config.dbPath);
  loadCustomModels(db);
  const ctx = { db, config, events: createEvents() };
  const router = createRouter(ctx);
  const server = http.createServer((req, res) => {
    Promise.resolve(router(req, res)).catch((error) => {
      if (!res.headersSent) {
        try {
          sendJson(res, 500, errorPayload(500, "Internal error"));
        } catch {
          res.destroy();
        }
      } else {
        res.destroy();
      }
      if (process.env.NODE_ENV !== "test") console.error("request failed:", error.message);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const actualPort = server.address().port;
      resolve({
        server,
        db,
        ctx,
        port: actualPort,
        url: `http://${HOST}:${actualPort}`,
        close: () =>
          new Promise((done) => {
            server.close(() => {
              try {
                db.close();
              } catch {
                /* ignore */
              }
              done();
            });
            server.closeAllConnections(); // open dashboard event streams
          }),
      });
    });
  });
}
