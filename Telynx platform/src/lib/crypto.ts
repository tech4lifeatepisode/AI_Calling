import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hmac(secret: string, purpose: string, value: string): string {
  return createHmac("sha256", secret).update(`${purpose}:${value}`).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(sha256(a));
  const right = Buffer.from(sha256(b));
  return timingSafeEqual(left, right);
}

export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

export function randomCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

const SESSION_REF = "session-ref";

/**
 * A signed reference to one conversation. The assistant passes it back with each tool call,
 * so a tool can only ever act on the conversation it came from.
 */
export function signSessionRef(secret: string, conversationId: string): string {
  return `${conversationId}.${hmac(secret, SESSION_REF, conversationId).slice(0, 32)}`;
}

export function readSessionRef(secret: string, ref: string | undefined): string | null {
  const [conversationId, signature, ...rest] = (ref ?? "").trim().split(".");
  if (!conversationId || !signature || rest.length > 0) return null;
  const expected = hmac(secret, SESSION_REF, conversationId).slice(0, 32);
  return safeEqual(signature, expected) ? conversationId : null;
}
