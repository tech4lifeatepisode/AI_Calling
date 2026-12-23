import { linkMessage, splitWhatsAppText, toWhatsAppText, type WhatsAppMessage } from "../clients/telnyx.js";
import type { Deps } from "../deps.js";
import { isE164, toE164 } from "../lib/phone.js";
import { logger, maskPhone } from "../lib/logger.js";
import type { Conversation, Message } from "../store/types.js";
import { addMessage, createConversation, REUSE_CONVERSATION_MS } from "./conversations.js";
import { mayContact } from "./guard.js";
import { identifyByPhone } from "./identity.js";
import { answerGuest, type Deliver } from "./turn.js";

const RECOVER_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_MESSAGES_PER_HOUR = 60;
const IGNORED_TYPES = new Set(["edit", "revoke", "reaction", "system"]);

export interface InboundWhatsApp {
  id: string;
  from: string;
  text: string | null;
}

/** Null for anything that is not a new message from a guest. */
export function parseInbound(payload: Record<string, unknown>): InboundWhatsApp | null {
  if (payload.direction !== "inbound" || String(payload.type).toUpperCase() !== "WHATSAPP") return null;
  const body = (payload.body ?? {}) as Record<string, unknown>;
  const kind = String(body.type ?? "text");
  if (IGNORED_TYPES.has(kind)) return null;

  const sender = (payload.from ?? {}) as Record<string, unknown>;
  const number = toE164(String(body.from || sender.phone_number || ""));
  // Guests can hide their number. WhatsApp then gives an ID to reply to instead.
  const from = number ?? String(body.from_user_id ?? "");
  const id = String(payload.id ?? body.id ?? "");
  if (!from || !id) return null;

  const text = (body.text as Record<string, unknown> | undefined)?.body;
  const button = (body.button as Record<string, unknown> | undefined)?.text;
  const written = typeof text === "string" ? text : typeof button === "string" ? button : "";
  return { id, from, text: written.trim() || null };
}

export function toWhatsAppMessages(message: Message): WhatsAppMessage[] {
  const { card } = message;
  if (card?.type === "link") return [linkMessage(card.text, card.label, card.url)];
  if (card?.type === "file") {
    return [{ type: "document", document: { link: card.url, caption: card.text, filename: card.filename } }];
  }
  return splitWhatsAppText(toWhatsAppText(message.text)).map((body) => ({
    type: "text",
    text: { body, preview_url: false },
  }));
}

export function whatsAppDeliver(deps: Deps): Deliver {
  return async (conversation, message) => {
    const to = conversation.endUser;
    if (!to || !mayContact(deps.env, { phone: to })) return false;
    for (const part of toWhatsAppMessages(message)) {
      const result = await deps.telnyx.sendWhatsApp(to, part);
      if (!result.ok) {
        logger.error("WhatsApp message not sent", { to: maskPhone(to), error: result.error });
        return false;
      }
    }
    return true;
  };
}

async function openConversation(deps: Deps, from: string): Promise<Conversation> {
  const since = new Date(deps.now().getTime() - REUSE_CONVERSATION_MS).toISOString();
  const existing = await deps.store.findRecentConversation("whatsapp", from, since);
  if (existing) return existing;
  const identity = isE164(from) ? await identifyByPhone(deps, from, "whatsapp_number") : null;
  return createConversation(deps, { channel: "whatsapp", endUser: from, identity });
}

export async function handleInbound(deps: Deps, inbound: InboundWhatsApp): Promise<void> {
  if (!deps.env.WHATSAPP_ENABLED) return;
  if (!mayContact(deps.env, { phone: inbound.from })) {
    logger.info("WhatsApp message ignored: number is not in ALLOWED_PHONES", { from: maskPhone(inbound.from) });
    return;
  }
  // One at a time per number, so two quick first messages do not open two conversations.
  const conversation = await deps.queue.run(`whatsapp:${inbound.from}`, () => openConversation(deps, inbound.from));
  const stored = await addMessage(deps, conversation.id, {
    role: "guest",
    text: inbound.text ?? "[The guest sent a photo, audio or file, which you cannot open. Ask them to write it instead.]",
    externalId: `whatsapp:${inbound.id}`,
    status: "received",
  });
  if (!stored) return;
  if (!deps.limiter.allow(`whatsapp:${inbound.from}`, MAX_MESSAGES_PER_HOUR, HOUR_MS)) {
    await deps.store.updateMessage(stored.id, { status: "done" });
    logger.warn("WhatsApp message not answered: too many messages", { from: maskPhone(inbound.from) });
    return;
  }
  await answerGuest(deps, conversation.id, whatsAppDeliver(deps));
}

/** Answers messages that were waiting when the service restarted. */
export async function recoverUnanswered(deps: Deps): Promise<void> {
  if (!deps.env.WHATSAPP_ENABLED) return;
  const since = new Date(deps.now().getTime() - RECOVER_MS).toISOString();
  for (const id of await deps.store.listUnansweredConversationIds(since)) {
    const conversation = await deps.store.getConversation(id);
    if (conversation?.channel === "whatsapp") await answerGuest(deps, id, whatsAppDeliver(deps));
  }
}
