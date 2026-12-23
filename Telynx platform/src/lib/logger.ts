type LogMeta = Record<string, unknown>;

const SECRET_NAME = /secret|token|password|api_?key|authorization|code/i;
const SECRET_ENV_NAMES = [
  "APP_SECRET",
  "ADMIN_SECRET",
  "TELNYX_MCP_SECRET",
  "TELNYX_API_KEY",
  "LIVE_MCP_SECRET",
  "BOOKING_INTERNAL_API_KEY",
  "HUBSPOT_ACCESS_TOKEN",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SMTP_PASSWORD",
];

export function redact(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((entry) => redact(entry));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as LogMeta).map(([name, entry]) => [name, redact(entry, name)])
    );
  }
  if (typeof value !== "string") return value;
  if (SECRET_NAME.test(key)) return "[REDACTED]";
  for (const name of SECRET_ENV_NAMES) {
    const secret = process.env[name];
    if (secret && secret.length >= 8 && value.includes(secret)) return "[REDACTED]";
  }
  return value;
}

function write(level: "info" | "warn" | "error", message: string, meta?: LogMeta): void {
  if (process.env.LOG_SILENT === "true") return;
  const suffix = meta ? ` ${JSON.stringify(redact(meta))}` : "";
  console[level === "info" ? "log" : level](
    `[${new Date().toISOString()}] ${level.toUpperCase()} ${message}${suffix}`
  );
}

export const logger = {
  info: (message: string, meta?: LogMeta) => write("info", message, meta),
  warn: (message: string, meta?: LogMeta) => write("warn", message, meta),
  error: (message: string, meta?: LogMeta) => write("error", message, meta),
};

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Last four digits only, for logs. */
export function maskPhone(phone: string | null | undefined): string | null {
  return phone ? `…${phone.slice(-4)}` : null;
}
