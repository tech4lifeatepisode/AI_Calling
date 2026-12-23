import "dotenv/config";
import { fileURLToPath } from "node:url";
import { parseEnv, type Env } from "../../src/config/env.js";
import { requestJson } from "../../src/lib/http.js";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const APPLY = process.argv.includes("--apply");

export function say(line = ""): void {
  console.log(line);
}

/** Ends the command with a readable message instead of a stack trace. */
export function run(main: () => Promise<void>): void {
  main().catch((err: unknown) => {
    console.error(`\nStopped: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}

export function loadEnv(required: Array<keyof Env> = []): Env {
  const env = parseEnv();
  const missing = required.filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`Add these to .env first: ${missing.join(", ")}`);
  return env;
}

export function requireHttps(env: Env): void {
  if (!env.PUBLIC_BASE_URL.startsWith("https://")) {
    throw new Error("PUBLIC_BASE_URL must be the public https address of this service, because Telnyx calls it.");
  }
}

export async function telnyx<T>(env: Env, method: string, path: string, body?: unknown): Promise<T> {
  const result = await requestJson<T>((input, init) => fetch(input, init), {
    service: "Telnyx",
    url: `${env.TELNYX_API_BASE}${path}`,
    method,
    headers: { Authorization: `Bearer ${env.TELNYX_API_KEY ?? ""}` },
    body,
    timeoutMs: 60_000,
  });
  if (!result.ok) throw new Error(result.error ?? `Telnyx ${method} ${path} failed`);
  return result.data as T;
}
