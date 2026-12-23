import { randomUUID } from "node:crypto";
import type { Deps } from "../deps.js";
import type {
  Action,
  ActionStatus,
  Card,
  Channel,
  Conversation,
  Language,
  Message,
} from "../store/types.js";

/** A guest who writes again within this time continues the same conversation. */
export const REUSE_CONVERSATION_MS = 24 * 60 * 60 * 1000;

export async function createConversation(
  deps: Deps,
  input: { channel: Channel } & Partial<
    Pick<
      Conversation,
      "telnyxConversationId" | "endUser" | "language" | "page" | "identity" | "sessionTokenHash" | "details"
    >
  >
): Promise<Conversation> {
  const now = deps.now().toISOString();
  return deps.store.createConversation({
    id: randomUUID(),
    channel: input.channel,
    telnyxConversationId: input.telnyxConversationId ?? null,
    endUser: input.endUser ?? null,
    language: input.language ?? null,
    page: input.page ?? null,
    status: "active",
    handoffAt: null,
    identity: input.identity ?? null,
    sessionTokenHash: input.sessionTokenHash ?? null,
    details: input.details ?? {},
    createdAt: now,
    lastMessageAt: now,
  });
}

export async function addMessage(
  deps: Deps,
  conversationId: string,
  input: Pick<Message, "role" | "text"> & Partial<Pick<Message, "card" | "externalId" | "status">>
): Promise<Message | null> {
  const message: Message = {
    id: randomUUID(),
    conversationId,
    role: input.role,
    text: input.text,
    card: input.card ?? null,
    externalId: input.externalId ?? null,
    status: input.status ?? "done",
    createdAt: deps.now().toISOString(),
  };
  if (!(await deps.store.addMessage(message))) return null;
  await deps.store.updateConversation(conversationId, { lastMessageAt: message.createdAt });
  return message;
}

/**
 * Links and files reach the guest as cards sent by this service, not as text written by the
 * assistant, so a long payment link can never be mistyped.
 */
export function addCard(deps: Deps, conversationId: string, card: Card): Promise<Message | null> {
  return addMessage(deps, conversationId, { role: "card", text: card.text, card, status: "pending" });
}

export async function recordAction(
  deps: Deps,
  input: {
    conversationId: string | null;
    type: string;
    status: ActionStatus;
    payload?: Record<string, unknown>;
    result?: Record<string, unknown> | null;
    dedupeKey?: string | null;
  }
): Promise<Action | null> {
  const now = deps.now().toISOString();
  const action: Action = {
    id: randomUUID(),
    conversationId: input.conversationId,
    type: input.type,
    status: input.status,
    actor: "Cara (AI)",
    dedupeKey: input.dedupeKey ?? null,
    payload: input.payload ?? {},
    result: input.result ?? null,
    createdAt: now,
    updatedAt: now,
  };
  return (await deps.store.addAction(action)) ? action : null;
}

const SPANISH_WORDS =
  /[¿¡ñáéíóú]|\b(hola|buenas|buenos|gracias|quiero|quisiera|precio|habitaci[oó]n|cu[aá]nto|para|est[aá]|estancia|disponibilidad|reserva|puedo|tengo|soy|una|los|las|por favor)\b/i;
const ENGLISH_WORDS =
  /\b(hello|hi|hey|thanks|thank|want|would|price|room|how|much|for|is|are|stay|available|availability|booking|can|have|the|please|and)\b/i;

/** Null when the text gives no clear answer, for example "ok" or a date. */
export function detectLanguage(text: string): Language | null {
  if (SPANISH_WORDS.test(text)) return "es";
  if (ENGLISH_WORDS.test(text)) return "en";
  return null;
}
