import { z } from "zod";

const flag = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((value) => {
      const text = value?.trim().toLowerCase();
      if (!text) return fallback;
      return ["true", "1", "yes", "on"].includes(text);
    });

const list = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
  );

const text = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined);

const url = (fallback: string) =>
  z
    .string()
    .optional()
    .transform((value) => (value?.trim() || fallback).replace(/\/+$/, ""));

const int = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (!value?.trim()) return fallback;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0) {
        ctx.addIssue({ code: "custom", message: "must be a whole number of 0 or more" });
        return z.NEVER;
      }
      return parsed;
    });

const schema = z.object({
  NODE_ENV: z.string().optional().transform((value) => value?.trim() || "development"),
  PORT: int(4100),
  PUBLIC_BASE_URL: url("http://localhost:4100"),

  // Safety. Both default to the safe setting.
  DRY_RUN: flag(true),
  ALLOWLIST_ENABLED: flag(true),
  ALLOWED_PHONES: list,
  ALLOWED_EMAILS: list,
  ALLOWED_DEAL_IDS: list,

  // Secrets for this service
  APP_SECRET: text,
  ADMIN_SECRET: text,
  TELNYX_MCP_SECRET: text,

  // Telnyx
  TELNYX_API_BASE: url("https://api.telnyx.com/v2"),
  TELNYX_API_KEY: text,
  TELNYX_PUBLIC_KEY: text,
  TELNYX_CHAT_ASSISTANT_ID: text,
  TELNYX_VOICE_ASSISTANT_ID: text,
  TELNYX_WHATSAPP_NUMBER: text,
  TELNYX_MESSAGING_PROFILE_ID: text,
  TELNYX_CALL_CONTROL_APP_ID: text,
  TELNYX_FROM_NUMBER: text,
  TELNYX_MODEL: text,
  TELNYX_VOICE: text,
  TELNYX_KNOWLEDGE_BUCKET: z
    .string()
    .optional()
    .transform((value) => value?.trim() || "episode-cara-knowledge"),

  // Live AI_Calling MCP, used read-only for rooms and for tour booking
  LIVE_MCP_URL: url("https://ai-calling-j1hu.onrender.com/mcp"),
  LIVE_MCP_SECRET: text,

  // episode-booking
  BOOKING_API_BASE: url("https://episode-booking.onrender.com"),
  BOOKING_SITE_BASE: url("https://booking.episode.life"),
  BOOKING_INTERNAL_API_KEY: text,
  BOOKING_PROPERTY_ID: z
    .string()
    .optional()
    .transform((value) => value?.trim() || "67c953946869ac17e8a80462"),
  PRICE_TOLERANCE_EUR: int(1),
  ALLOW_MONTHLY_PAYMENT_LINKS: flag(false),
  PROPOSAL_AGENT_NAME: z
    .string()
    .optional()
    .transform((value) => value?.trim() || "Cara, Episode"),
  PROPOSAL_HUBSPOT_SYNC: flag(false),

  // HubSpot
  HUBSPOT_API_BASE: url("https://api.hubapi.com"),
  HUBSPOT_ACCESS_TOKEN: text,
  HUBSPOT_PIPELINE_LABEL: z
    .string()
    .optional()
    .transform((value) => value?.trim() || "Hubs B2C - Carabanchel"),
  HUBSPOT_CREATE_CONTACTS: flag(false),

  // Storage
  SUPABASE_URL: text,
  SUPABASE_SERVICE_ROLE_KEY: text,

  // Email
  SMTP_HOST: text,
  SMTP_PORT: int(587),
  SMTP_SECURE: flag(false),
  SMTP_USER: text,
  SMTP_PASSWORD: text,
  SMTP_FROM: text,
  TEAM_NOTIFY_EMAIL: text,

  // Widget
  WIDGET_ENABLED: flag(true),
  WIDGET_ALLOWED_ORIGINS: list,

  WHATSAPP_ENABLED: flag(true),
  VOICE_ENABLED: flag(true),
  HANDOFF_RESUME_HOURS: int(24),
});

export type Env = z.infer<typeof schema>;

const REQUIRED_IN_PRODUCTION = [
  "APP_SECRET",
  "ADMIN_SECRET",
  "TELNYX_MCP_SECRET",
  "TELNYX_API_KEY",
  "TELNYX_PUBLIC_KEY",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const satisfies ReadonlyArray<keyof Env>;

const DEV_DEFAULTS = {
  APP_SECRET: "dev-app-secret-not-for-production",
  ADMIN_SECRET: "dev-admin-secret-not-for-production",
  TELNYX_MCP_SECRET: "dev-mcp-secret-not-for-production",
};

const MIN_SECRET_LENGTH = 24;

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`);
    throw new Error(`Invalid configuration: ${problems.join("; ")}`);
  }

  const env = result.data;
  if (env.NODE_ENV === "production") {
    const missing = REQUIRED_IN_PRODUCTION.filter((name) => !env[name]);
    if (missing.length > 0) throw new Error(`Missing configuration: ${missing.join(", ")}`);
    const weak = (["APP_SECRET", "ADMIN_SECRET", "TELNYX_MCP_SECRET"] as const).filter(
      (name) => (env[name] ?? "").length < MIN_SECRET_LENGTH
    );
    if (weak.length > 0) {
      throw new Error(`These secrets need at least ${MIN_SECRET_LENGTH} characters: ${weak.join(", ")}`);
    }
    if (!env.PUBLIC_BASE_URL.startsWith("https://")) {
      throw new Error("PUBLIC_BASE_URL must start with https:// in production");
    }
    return env;
  }

  return {
    ...env,
    APP_SECRET: env.APP_SECRET ?? DEV_DEFAULTS.APP_SECRET,
    ADMIN_SECRET: env.ADMIN_SECRET ?? DEV_DEFAULTS.ADMIN_SECRET,
    TELNYX_MCP_SECRET: env.TELNYX_MCP_SECRET ?? DEV_DEFAULTS.TELNYX_MCP_SECRET,
  };
}

/** Secrets are always set after `parseEnv`; this narrows the type at the point of use. */
export function secret(env: Env, name: "APP_SECRET" | "ADMIN_SECRET" | "TELNYX_MCP_SECRET"): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not configured`);
  return value;
}
