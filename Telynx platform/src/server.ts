import { fileURLToPath } from "node:url";
import express, { type ErrorRequestHandler, type Express } from "express";
import type { Deps } from "./deps.js";
import { sha256 } from "./lib/crypto.js";
import { errorMessage, logger } from "./lib/logger.js";
import { adminRoutes } from "./routes/admin.js";
import { chatRoutes } from "./routes/chat.js";
import { mcpRoutes } from "./routes/mcp.js";
import { telnyxRoutes, type RawBodyRequest } from "./routes/telnyx.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));

export function createApp(deps: Deps): Express {
  const { env } = deps;
  const app = express();
  app.disable("x-powered-by");
  // Render puts one proxy in front, so the visitor's address is one step back.
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(
    express.json({
      limit: "1mb",
      verify: (req, _res, buffer) => {
        (req as RawBodyRequest).rawBody = buffer;
      },
    })
  );

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      dryRun: env.DRY_RUN,
      allowlist: env.ALLOWLIST_ENABLED,
      storage: deps.store.kind,
      configured: {
        telnyx: deps.telnyx.configured,
        chatAssistant: Boolean(env.TELNYX_CHAT_ASSISTANT_ID),
        voiceAssistant: Boolean(env.TELNYX_VOICE_ASSISTANT_ID),
        rooms: deps.live.configured,
        hubspot: deps.hubspot.configured,
        email: deps.mailer.configured,
      },
    });
  });

  app.use("/mcp", mcpRoutes(deps));
  app.use("/webhooks/telnyx", telnyxRoutes(deps));
  app.use("/admin", adminRoutes(deps));
  app.use("/api/chat", chatRoutes(deps));

  app.get("/files/:token", async (req, res) => {
    if (!deps.limiter.allow(`files:${req.ip}`, 60, 60_000)) return void res.status(429).send("Too many requests");
    const file = await deps.store.getFile(sha256(req.params.token));
    if (!file || file.expiresAt <= deps.now().toISOString()) {
      return void res.status(404).send("This link has expired. Ask Cara for a new proposal.");
    }
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Disposition", `inline; filename="${file.filename}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    res.send(Buffer.from(file.contentBase64, "base64"));
  });

  if (env.WIDGET_ENABLED) {
    app.get("/widget", (_req, res) => {
      const parents = ["'self'", ...env.WIDGET_ALLOWED_ORIGINS].join(" ");
      res.setHeader(
        "Content-Security-Policy",
        `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors ${parents}`
      );
      res.sendFile("widget.html", { root: PUBLIC_DIR });
    });
    if (env.NODE_ENV !== "production") {
      app.get("/demo", (_req, res) => res.sendFile("demo.html", { root: PUBLIC_DIR }));
    }
    app.use("/assets", express.static(`${PUBLIC_DIR}/assets`, { maxAge: "5m", index: false }));
  }

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  const onError: ErrorRequestHandler = (err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number((err as { status?: number }).status) || 500;
    if (status >= 500) logger.error("Request failed", { path: req.path, error: errorMessage(err) });
    res.status(status).json({ error: status >= 500 ? "server_error" : "bad_request" });
  };
  app.use(onError);
  return app;
}
