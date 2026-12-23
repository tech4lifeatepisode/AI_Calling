import { randomUUID } from "node:crypto";
import type { HubSpotContact } from "../clients/hubspot.js";
import { secret } from "../config/env.js";
import type { Deps } from "../deps.js";
import { hmac, randomCode, safeEqual } from "../lib/crypto.js";
import { logger } from "../lib/logger.js";
import type { Conversation, Identity, IdentityMethod, Language } from "../store/types.js";
import { recordAction } from "./conversations.js";
import { mayContact } from "./guard.js";

const CODE_TTL_MS = 10 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_CODES_PER_CONVERSATION = 3;
const MAX_CODES_PER_EMAIL = 3;
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;

export function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

export function toIdentity(
  contact: HubSpotContact,
  method: IdentityMethod,
  now: Date,
  phone?: string
): Identity {
  return {
    method,
    verifiedAt: now.toISOString(),
    email: contact.email,
    phone: phone ?? contact.phone,
    firstName: contact.firstName,
    lastName: contact.lastName,
    contactId: contact.id,
  };
}

/** Strong enough for proposals and payment links. A caller ID can be faked, so calls never are. */
export function isStrongIdentity(identity: Identity | null): identity is Identity & { email: string } {
  return Boolean(
    identity?.email && (identity.method === "whatsapp_number" || identity.method === "email_code")
  );
}

/** Links a phone number to a guest only when exactly one HubSpot contact has that full number. */
export async function identifyByPhone(
  deps: Deps,
  phone: string,
  method: "whatsapp_number" | "caller_id" | "outbound_call"
): Promise<Identity | null> {
  const lookup = await deps.hubspot.findContactByPhone(phone);
  return lookup.status === "found" ? toIdentity(lookup.value, method, deps.now(), phone) : null;
}

export type CodeRequest = "sent" | "invalid_email" | "too_many" | "unavailable";

export async function requestEmailCode(
  deps: Deps,
  conversation: Conversation,
  rawEmail: string,
  language: Language
): Promise<CodeRequest> {
  const email = rawEmail.trim().toLowerCase();
  if (!isEmail(email)) return "invalid_email";

  const now = deps.now();
  const since = new Date(now.getTime() - HOUR_MS).toISOString();
  const [forConversation, forEmail] = await Promise.all([
    deps.store.countEmailCodes({ conversationId: conversation.id }, since),
    deps.store.countEmailCodes({ email }, since),
  ]);
  if (forConversation >= MAX_CODES_PER_CONVERSATION || forEmail >= MAX_CODES_PER_EMAIL) return "too_many";

  const code = randomCode();
  const id = randomUUID();
  await deps.store.addEmailCode({
    id,
    conversationId: conversation.id,
    email,
    codeHash: hashCode(deps, id, code),
    attempts: 0,
    expiresAt: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
    usedAt: null,
    createdAt: now.toISOString(),
  });

  // The answer is the same for every address, so it never reveals who is in HubSpot.
  if (!mayContact(deps.env, { email })) {
    logger.info("Email code not sent: address is not in ALLOWED_EMAILS", { conversationId: conversation.id });
    return "sent";
  }
  if (!deps.mailer.configured) {
    if (deps.env.NODE_ENV === "production") return "unavailable";
    logger.info(`Local testing: the email code is ${code}`);
    return "sent";
  }

  const text =
    language === "es"
      ? `Tu código es ${code}. Caduca en 10 minutos.\n\nEscríbelo en el chat de Episode para confirmar que este correo es tuyo. Si no lo has pedido tú, ignora este mensaje.`
      : `Your code is ${code}. It expires in 10 minutes.\n\nEnter it in the Episode chat to confirm this email is yours. If you didn't ask for it, ignore this message.`;
  const sent = await deps.mailer.send({
    to: email,
    subject: language === "es" ? "Tu código de Episode" : "Your Episode code",
    text,
  });
  return sent ? "sent" : "unavailable";
}

function hashCode(deps: Deps, id: string, code: string): string {
  return hmac(secret(deps.env, "APP_SECRET"), "email-code", `${id}:${code}`);
}

export type CodeCheck =
  | { status: "verified"; identity: Identity }
  | { status: "wrong_code" | "expired" | "unavailable" };

export async function confirmEmailCode(
  deps: Deps,
  conversation: Conversation,
  rawCode: string
): Promise<CodeCheck> {
  const entry = await deps.store.latestEmailCode(conversation.id);
  const now = deps.now();
  if (!entry || entry.usedAt || entry.expiresAt <= now.toISOString()) return { status: "expired" };
  if ((await deps.store.countEmailCodeAttempt(entry.id)) > MAX_ATTEMPTS) return { status: "expired" };

  const code = rawCode.replace(/\D/g, "");
  if (!safeEqual(hashCode(deps, entry.id, code), entry.codeHash)) return { status: "wrong_code" };

  const lookup = await deps.hubspot.findContactByEmail(entry.email);
  if (lookup.status === "error" && deps.hubspot.configured) return { status: "unavailable" };
  if (!(await deps.store.useEmailCode(entry.id, now.toISOString()))) return { status: "expired" };

  const identity: Identity =
    lookup.status === "found"
      ? toIdentity(lookup.value, "email_code", now)
      : {
          method: "email_code",
          verifiedAt: now.toISOString(),
          email: entry.email,
          phone: null,
          firstName: null,
          lastName: null,
          contactId: null,
        };
  await deps.store.updateConversation(conversation.id, { identity });
  await recordAction(deps, {
    conversationId: conversation.id,
    type: "identity_verified",
    status: "done",
    payload: { method: "email_code", contactId: identity.contactId },
  });
  return { status: "verified", identity };
}
