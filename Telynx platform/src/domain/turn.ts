import type { Deps } from "../deps.js";
import { readSessionRef, signSessionRef } from "../lib/crypto.js";
import { secret } from "../config/env.js";
import { madridDate } from "../lib/dates.js";
import { errorMessage, logger } from "../lib/logger.js";
import type { Conversation, Language, Message } from "../store/types.js";
import { addMessage, detectLanguage } from "./conversations.js";
import { handOff, isPaused, notifyTeam } from "./handoff.js";
import { expirePending } from "./paymentLink.js";

const NOTE_PREFIX = "[SYSTEM NOTE]";
const ALLOWED_LINK_HOSTS = new Set([
  "episode.life",
  "www.episode.life",
  "booking.episode.life",
  "meetings-eu1.hubspot.com",
  "www.youtube.com",
  "youtu.be",
  "www.booking.com",
  "booking.com",
  "www.expedia.com",
  "expedia.com",
  "www.expedia.es",
  "expedia.es",
]);

const FALLBACK: Record<Language, string> = {
  en: "Sorry, I had a technical problem and couldn't answer. A colleague has been told. You can also write to infomadrid@episode.life.",
  es: "Lo siento, he tenido un problema técnico y no he podido responder. He avisado a un compañero. También puedes escribir a infomadrid@episode.life.",
};
const NOT_CONNECTED: Record<Language, string> = {
  en: "Test mode: Telnyx is not connected yet, so I can't answer. Your message was received.",
  es: "Modo de prueba: Telnyx todavía no está conectado, así que no puedo responder. He recibido tu mensaje.",
};

/** Sends one message to the guest. Web messages need no sending, so this is only used for WhatsApp. */
export type Deliver = (conversation: Conversation, message: Message) => Promise<boolean>;

/** The values the assistant's prompt can use. No email, phone number or deal is included. */
export function promptVariables(deps: Deps, conversation: Conversation): Record<string, string> {
  const { identity, details } = conversation;
  const page = typeof details.pageContext === "string" ? details.pageContext : "";
  return {
    channel: conversation.channel,
    language: conversation.language === "es" ? "Spanish" : conversation.language === "en" ? "English" : "unknown",
    today_madrid: madridDate(deps.now()),
    guest_known: identity ? "yes" : "no",
    guest_first_name: identity?.firstName ?? "",
    page: page || conversation.page || "",
    session_ref: signSessionRef(secret(deps.env, "APP_SECRET"), conversation.id),
  };
}

/** Removes links Cara should not write herself, such as payment links or invented addresses. */
export function cleanReply(text: string): string {
  return text
    .replace(/https?:\/\/[^\s)\]>"]+/g, (link) => {
      try {
        const url = new URL(link);
        return ALLOWED_LINK_HOSTS.has(url.hostname) && !url.pathname.startsWith("/pago") ? link : "";
      } catch {
        return "";
      }
    })
    .replace(/\[([^\]]+)\]\(\s*\)/g, "$1")
    .replace(/[0-9a-f-]{36}\.[\w-]{32}/gi, "")
    .trim();
}

function toPrompt(messages: Message[]): string {
  return messages
    .map((message) =>
      message.role === "event"
        ? `${NOTE_PREFIX} ${message.text}`
        : message.text.replaceAll(NOTE_PREFIX, "")
    )
    .join("\n");
}

/**
 * Answers everything the guest has written since the last reply, as one turn. Runs one at a time
 * per conversation, so quick messages never get crossed replies.
 */
export function answerGuest(deps: Deps, conversationId: string, deliver?: Deliver): Promise<void> {
  return deps.queue.run(`turn:${conversationId}`, () => runTurn(deps, conversationId, deliver));
}

async function runTurn(deps: Deps, conversationId: string, deliver?: Deliver): Promise<void> {
  const conversation = await deps.store.getConversation(conversationId);
  if (!conversation) return;
  const waiting = (await deps.store.listMessages(conversationId)).filter((message) => message.status === "received");
  if (waiting.length === 0) return;
  const markAnswered = () =>
    Promise.all(waiting.map((message) => deps.store.updateMessage(message.id, { status: "done" })));

  if (await isPaused(deps, conversation)) {
    await markAnswered();
    await notifyTeam(deps, "New message in a chat you are handling", [
      `Conversation: ${conversation.id}`,
      ...waiting.map((message) => `Guest: ${message.text}`),
    ]);
    return;
  }

  const guestText = waiting.filter((message) => message.role === "guest").map((message) => message.text);
  const language = detectLanguage(guestText.join("\n")) ?? conversation.language;
  if (language !== conversation.language) {
    conversation.language = language;
    await deps.store.updateConversation(conversationId, { language });
  }

  const reply = await askAssistant(deps, conversation, toPrompt(waiting));
  await markAnswered();
  if (reply === null) {
    await expirePending(deps, conversationId);
    await handOff(deps, conversation, { reason: "Cara could not answer because of a technical problem" });
  }
  const text = reply ? cleanReply(reply) : FALLBACK[conversation.language ?? "en"];

  // Cards were added by tools while the assistant was working. They go out after its text.
  const cards = (await deps.store.listMessages(conversationId)).filter(
    (message) => message.role === "card" && message.status === "pending"
  );
  const answer = text
    ? await addMessage(deps, conversationId, { role: "assistant", text, status: "pending" })
    : null;
  for (const message of [answer, ...cards]) {
    if (message) await deliverMessage(deps, conversation, message, deliver);
  }
}

export async function deliverMessage(
  deps: Deps,
  conversation: Conversation,
  message: Message,
  deliver?: Deliver
): Promise<boolean> {
  let delivered = false;
  try {
    delivered = deliver ? await deliver(conversation, message) : true;
  } catch (err) {
    logger.error("Message delivery failed", { conversationId: conversation.id, error: errorMessage(err) });
  }
  await deps.store.updateMessage(message.id, { status: delivered ? "done" : "failed" });
  if (!delivered) {
    await handOff(deps, conversation, { reason: "A message could not be delivered to the guest" });
  }
  return delivered;
}

/** Null when the assistant could not answer. */
async function askAssistant(deps: Deps, conversation: Conversation, content: string): Promise<string | null> {
  const assistantId = deps.env.TELNYX_CHAT_ASSISTANT_ID;
  if (!deps.telnyx.configured || !assistantId) {
    if (deps.env.NODE_ENV === "production") return null;
    return NOT_CONNECTED[conversation.language ?? "en"];
  }

  let telnyxId = conversation.telnyxConversationId;
  if (!telnyxId) {
    const created = await deps.telnyx.createConversation(`${conversation.channel} ${conversation.id}`, {
      source: "telynx-platform",
      channel: conversation.channel,
      platform_conversation_id: conversation.id,
    });
    if (!created.data) {
      logger.error("Telnyx conversation could not be created", { error: created.error });
      return null;
    }
    telnyxId = created.data.id;
    // Saved before the first turn, because tool calls look the conversation up by this ID.
    await deps.store.updateConversation(conversation.id, { telnyxConversationId: telnyxId });
  }

  const result = await deps.telnyx.chat(assistantId, telnyxId, content);
  if (!result.ok || !result.data?.content) {
    logger.error("Telnyx assistant did not answer", { conversationId: conversation.id, error: result.error });
    return null;
  }
  return result.data.content;
}

/** Finds the conversation a tool call belongs to. IDs written by the model are never trusted. */
export async function conversationForTool(
  deps: Deps,
  source: { telnyxConversationId?: string; sessionRef?: string }
): Promise<Conversation | null> {
  if (source.telnyxConversationId) {
    const found = await deps.store.getConversationByTelnyxId(source.telnyxConversationId);
    if (found) return found;
  }
  const id = readSessionRef(secret(deps.env, "APP_SECRET"), source.sessionRef);
  return id ? deps.store.getConversation(id) : null;
}

/** Cards are stored while the reply is being written, so they are moved to just after it. */
export function forDisplay(messages: Message[]): Message[] {
  const result: Message[] = [];
  let held: Message[] = [];
  for (const message of messages) {
    if (message.role === "event" || (message.status === "pending" && message.role !== "guest")) continue;
    if (message.role === "card") {
      held.push(message);
      continue;
    }
    if (message.role === "guest") {
      result.push(...held, message);
      held = [];
    } else {
      result.push(message, ...held);
      held = [];
    }
  }
  return [...result, ...held];
}
