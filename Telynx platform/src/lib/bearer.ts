import type { RequestHandler } from "express";
import { secret, type Env } from "../config/env.js";
import { safeEqual } from "./crypto.js";

export function requireBearer(env: Env, name: "ADMIN_SECRET" | "TELNYX_MCP_SECRET"): RequestHandler {
  const expected = secret(env, name);
  return (req, res, next) => {
    const given = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim() ?? "";
    if (given && safeEqual(given, expected)) return next();
    res.status(401).json({ error: "Unauthorized" });
  };
}
