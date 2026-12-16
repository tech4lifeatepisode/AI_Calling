import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  MCP_SERVER_SECRET: z.string().min(1),
  HUBSPOT_ACCESS_TOKEN: z.string().min(1),
  HUBSPOT_API_BASE: z.string().url().default("https://api.hubapi.com"),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  DEFAULT_TIMEZONE: z.string().default("Europe/Madrid"),
  HUBSPOT_IN_PERSON_MEETING_URL: z.string().url(),
  HUBSPOT_VIRTUAL_MEETING_URL: z.string().url(),
  HUBSPOT_IN_PERSON_SLUG: z.string().min(1),
  HUBSPOT_VIRTUAL_SLUG: z.string().min(1),
  DEFAULT_TOUR_DURATION_MINUTES: z.coerce.number().default(30),
  RETELL_API_KEY: z.string().min(1).optional(),
  RETELL_API_BASE: z.string().url().default("https://api.retellai.com"),
  HUBSPOT_AI_CALL_ATTEMPTED_PROPERTY: z.string().default("ai_call_attempted"),
  HUBSPOT_RETELL_CALL_ID_PROPERTIES: z
    .string()
    .default("retell_call_id,retell_session_id,ai_retell_call_id"),
  HUBSPOT_DEAL_UNIT_TYPE_PROPERTY: z.string().default("unit_type__carabanchel_"),
  HUBSPOT_DEAL_CONTRACT_START_PROPERTY: z.string().default("desired_check_in_date"),
  HUBSPOT_DEAL_CONTRACT_END_PROPERTY: z.string().default("desired_check_out_date"),
  HUBSPOT_DEAL_PIPELINE_LABEL: z.string().default("Hubs B2C - Carabanchel"),
  RETELL_SYNC_CALL_STATUSES: z.string().default("ended,not_connected"),
  RETELL_SYNC_FAILED_DISCONNECTION_REASONS: z
    .string()
    .default("dial_no_answer,dial_busy,telephony_provider_permission_denied,dial_failed"),
  SYNC_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  SYNC_INTERVAL_MS: z.coerce.number().default(3_600_000),
  SYNC_INITIAL_DELAY_MS: z.coerce.number().default(60_000),
  EPISODE_BACKEND_URL: z.string().url().default("https://episode-booking.onrender.com"),
  EPISODE_BACKEND_TIMEOUT_MS: z.coerce.number().default(25_000),
  MEWS_PRICING_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  MEWS_FALLBACK_LEGACY: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  MEWS_REQUIRE_EUR: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  MEWS_CONNECTOR_BASE_URL: z.string().url().default("https://api.mews.com/api/connector/v1"),
  MEWS_CLIENT: z.string().default("Episode Website"),
  MEWS_CLIENT_TOKEN: z.string().min(1).optional(),
  MEWS_ACCESS_TOKEN: z.string().min(1).optional(),
  MEWS_ENTERPRISE_ID: z.string().min(1).optional(),
  MEWS_SERVICE_ID: z.string().min(1).optional(),
  MEWS_LONG_STAY_SERVICE_ID: z.string().min(1).optional(),
  HUBSPOT_PRICING_DEAL_UPDATE_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  HUBSPOT_DEAL_MONTHLY_RATE_PROPERTY: z.string().default("ai_quoted_monthly_rate"),
  HUBSPOT_DEAL_TOTAL_DUE_NOW_PROPERTY: z.string().default("ai_total_due_now"),
  HUBSPOT_DEAL_TOTAL_PRICE_PROPERTY: z.string().default("ai_total_price"),
  HUBSPOT_DEAL_QUOTED_UNIT_PROPERTY: z.string().default("ai_quoted_unit_type"),
  HUBSPOT_DEAL_QUOTED_CHECKIN_PROPERTY: z.string().default("ai_quoted_check_in"),
  HUBSPOT_DEAL_QUOTED_CHECKOUT_PROPERTY: z.string().default("ai_quoted_check_out"),
  HUBSPOT_PORTAL_ID: z.coerce.number().optional(),
  TOUR_BOOKING_EMAIL_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  TOUR_BOOKING_NOTIFY_EMAIL: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  NOTION_API_KEY: z.string().min(1).optional(),
  NOTION_CLIENT_ID: z.string().min(1).optional(),
  NOTION_CLIENT_SECRET: z.string().min(1).optional(),
  NOTION_REFRESH_TOKEN: z.string().min(1).optional(),
  NOTION_REDIRECT_URI: z
    .string()
    .url()
    .default("https://ai-calling-j1hu.onrender.com/auth/notion/callback"),
  NOTION_SPRINTS_PAGE_ID: z
    .string()
    .min(1)
    .default("3ab762e2-8bfc-802b-82db-cd3dfc1c05e3"),
  NOTION_SEARCH_PAGE_IDS: z
    .string()
    .default("3ab762e2-8bfc-802b-82db-cd3dfc1c05e3,28b762e2-8bfc-8039-a24b-cee7a5cdb094"),
  NOTION_DATABASE_TITLE: z.string().default("Supabase retell_sessions"),
  NOTION_AUTO_CREATE_DATABASE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  NOTION_RETELL_DATABASE_ID: z
    .string()
    .min(1)
    .default("3ab762e2-8bfc-81ec-8245-c735f9e2bca1"),
  NOTION_RETELL_DATA_SOURCE_ID: z
    .string()
    .min(1)
    .default("3ab762e2-8bfc-8195-986f-000bb2230e5e"),
  NOTION_API_VERSION: z.string().default("2022-06-28"),
  NOTION_SYNC_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  NOTION_SYNC_INTERVAL_MS: z.coerce.number().default(300_000),
  NOTION_SYNC_INITIAL_DELAY_MS: z.coerce.number().default(30_000),
  NOTION_MCP_TOOLS_SECTION_TITLE: z
    .string()
    .default("MCP/General Tools Implemented or Needed"),
  NOTION_MCP_TOOLS_SECTION_BLOCK_ID: z.string().min(1).optional(),
});

export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (!cachedEnv) {
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) {
      const missing = parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ");
      throw new Error(`Invalid environment configuration: ${missing}`);
    }
    cachedEnv = parsed.data;
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}

export function requireRetellApiKey(): string {
  const key = getEnv().RETELL_API_KEY;
  if (!key) {
    throw new Error("RETELL_API_KEY is required for call sync");
  }
  return key;
}
