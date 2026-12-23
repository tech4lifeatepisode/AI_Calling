import { decodeClientState, encodeClientState } from "../clients/telnyx.js";
import type { Deps } from "../deps.js";
import { logger, maskPhone } from "../lib/logger.js";
import { toE164 } from "../lib/phone.js";
import type { Conversation } from "../store/types.js";
import { addMessage, createConversation, recordAction } from "./conversations.js";
import { mayContact } from "./guard.js";
import { identifyByPhone } from "./identity.js";
import { promptVariables } from "./turn.js";

type Payload = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export type CallResult = { ok: true; conversationId: string } | { ok: false; status: number; error: string };

/** Starts a test call. Only listed numbers can be called, whatever the other settings are. */
export async function startCall(deps: Deps, rawTo: string): Promise<CallResult> {
  const { env } = deps;
  const to = toE164(rawTo);
  if (!to) return { ok: false, status: 400, error: "Enter a full phone number, for example +34600000000." };
  if (!env.VOICE_ENABLED) return { ok: false, status: 409, error: "Calls are switched off (VOICE_ENABLED)." };
  if (!mayContact(env, { phone: to })) {
    return { ok: false, status: 403, error: "This number is not in ALLOWED_PHONES." };
  }
  const assistantId = env.TELNYX_VOICE_ASSISTANT_ID;
  if (!deps.telnyx.configured || !assistantId || !env.TELNYX_FROM_NUMBER || !env.TELNYX_CALL_CONTROL_APP_ID) {
    return { ok: false, status: 503, error: "Telnyx calls are not configured yet." };
  }

  const identity = await identifyByPhone(deps, to, "outbound_call");
  const conversation = await createConversation(deps, {
    channel: "phone",
    endUser: to,
    identity,
    details: { direction: "outbound" },
  });
  const result = await deps.telnyx.dial({
    to,
    assistantId,
    clientState: encodeClientState({ conversation_id: conversation.id }),
    dynamicVariables: { ...promptVariables(deps, conversation), call_direction: "outbound" },
  });
  await recordAction(deps, {
    conversationId: conversation.id,
    type: "outbound_call",
    status: result.ok ? "done" : "failed",
    payload: { to },
    result: { error: result.error ?? null },
  });
  if (!result.ok) {
    await deps.store.updateConversation(conversation.id, { status: "closed" });
    return { ok: false, status: 502, error: "Telnyx could not start the call." };
  }
  return { ok: true, conversationId: conversation.id };
}

async function answerIncoming(deps: Deps, payload: Payload): Promise<void> {
  const callControlId = text(payload.call_control_id);
  const from = toE164(text(payload.from));
  const assistantId = deps.env.TELNYX_VOICE_ASSISTANT_ID;
  if (!callControlId) return;
  // Telnyx can send the same event twice.
  const first = await recordAction(deps, {
    conversationId: null,
    type: "incoming_call",
    status: "done",
    payload: { from: maskPhone(from) },
    dedupeKey: `call:${callControlId}`,
  });
  if (!first) return;

  if (!deps.env.VOICE_ENABLED || !assistantId || !from || !mayContact(deps.env, { phone: from })) {
    logger.info("Incoming call rejected: number is not in ALLOWED_PHONES or calls are off", { from: maskPhone(from) });
    await deps.telnyx.reject(callControlId);
    return;
  }
  const conversation = await createConversation(deps, {
    channel: "phone",
    endUser: from,
    identity: await identifyByPhone(deps, from, "caller_id"),
    details: { direction: "inbound" },
  });
  const result = await deps.telnyx.answer({
    callControlId,
    assistantId,
    clientState: encodeClientState({ conversation_id: conversation.id }),
    dynamicVariables: { ...promptVariables(deps, conversation), call_direction: "inbound" },
  });
  if (!result.ok) {
    logger.error("Incoming call could not be answered", { error: result.error });
    await deps.store.updateConversation(conversation.id, { status: "closed" });
  }
}

async function conversationFor(deps: Deps, payload: Payload): Promise<Conversation | null> {
  const id = decodeClientState(payload.client_state).conversation_id;
  if (id) return deps.store.getConversation(id);
  const telnyxId = text(payload.conversation_id);
  return telnyxId ? deps.store.getConversationByTelnyxId(telnyxId) : null;
}

async function saveTranscript(deps: Deps, conversation: Conversation, payload: Payload): Promise<void> {
  const messages = Array.isArray(payload.messages) ? (payload.messages as Payload[]) : [];
  for (const [index, message] of messages.entries()) {
    const content = text(message.text) || text(message.content);
    const role = message.role === "user" ? "guest" : message.role === "assistant" ? "assistant" : null;
    if (!role || !content) continue;
    await addMessage(deps, conversation.id, {
      role,
      text: content,
      externalId: `call:${conversation.id}:${index}`,
    });
  }
}

export async function handleCallEvent(deps: Deps, event: string, payload: Payload): Promise<void> {
  if (event === "call.initiated") {
    if (payload.direction === "incoming") await answerIncoming(deps, payload);
    return;
  }
  const conversation = await conversationFor(deps, payload);
  if (!conversation) return;

  if (event === "call.conversation.created") {
    const telnyxConversationId = text(payload.conversation_id);
    if (telnyxConversationId) await deps.store.updateConversation(conversation.id, { telnyxConversationId });
  } else if (event === "call.conversation.ended") {
    await saveTranscript(deps, conversation, payload);
    await deps.store.updateConversation(conversation.id, {
      status: "closed",
      details: { ...conversation.details, durationSeconds: payload.duration_sec ?? null, reason: text(payload.reason) },
    });
  } else if (event === "call.hangup") {
    await deps.store.updateConversation(conversation.id, {
      status: "closed",
      details: { ...conversation.details, hangupCause: text(payload.hangup_cause) },
    });
  }
}
