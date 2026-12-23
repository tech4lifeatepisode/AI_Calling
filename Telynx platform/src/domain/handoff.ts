import type { Deps } from "../deps.js";
import { logger } from "../lib/logger.js";
import type { Conversation } from "../store/types.js";
import { recordAction } from "./conversations.js";

const TRANSCRIPT_LINES = 20;

/** Emails the team. With DRY_RUN on it is only written to the log. */
export async function notifyTeam(deps: Deps, subject: string, lines: string[]): Promise<boolean> {
  const text = lines.join("\n");
  if (deps.env.DRY_RUN || !deps.env.TEAM_NOTIFY_EMAIL || !deps.mailer.configured) {
    logger.info("Team email not sent (test mode or email not configured)", { subject });
    return false;
  }
  return deps.mailer.send({ to: deps.env.TEAM_NOTIFY_EMAIL, subject: `[Cara Telnyx test] ${subject}`, text });
}

export async function describeConversation(deps: Deps, conversation: Conversation): Promise<string[]> {
  const messages = await deps.store.listMessages(conversation.id, TRANSCRIPT_LINES);
  const { identity } = conversation;
  const name = [identity?.firstName, identity?.lastName].filter(Boolean).join(" ") || "Unknown guest";
  return [
    `Guest: ${name}`,
    `Verified by: ${identity?.method ?? "not verified"}`,
    `Email: ${identity?.email ?? "-"}`,
    `Phone: ${identity?.phone ?? conversation.endUser ?? "-"}`,
    `HubSpot contact: ${identity?.contactId ?? "-"}`,
    `Channel: ${conversation.channel}${conversation.page ? ` (${conversation.page})` : ""}`,
    `Conversation: ${conversation.id}`,
    "",
    "Last messages:",
    ...messages
      .filter((message) => message.role !== "event")
      .map((message) => `${message.role === "guest" ? "Guest" : "Cara"}: ${message.text}`),
  ];
}

export async function handOff(
  deps: Deps,
  conversation: Conversation,
  input: { reason: string; details?: Record<string, unknown>; pauseAssistant?: boolean }
): Promise<void> {
  // One notification per reason and conversation, so a repeated tool call does not email twice.
  const action = await recordAction(deps, {
    conversationId: conversation.id,
    type: "handoff",
    status: "done",
    payload: { reason: input.reason, ...input.details },
    dedupeKey: `handoff:${conversation.id}:${input.reason.toLowerCase().slice(0, 80)}`,
  });
  if (input.pauseAssistant) {
    await deps.store.updateConversation(conversation.id, {
      status: "handoff",
      handoffAt: deps.now().toISOString(),
    });
  }
  if (!action) return;

  await notifyTeam(deps, `Follow-up needed: ${input.reason.slice(0, 100)}`, [
    `Reason: ${input.reason}`,
    ...(input.details ? [`Details: ${JSON.stringify(input.details)}`] : []),
    "",
    ...(await describeConversation(deps, conversation)),
  ]);
}

/** True while a person has taken over. Cara starts answering again after HANDOFF_RESUME_HOURS. */
export async function isPaused(deps: Deps, conversation: Conversation): Promise<boolean> {
  if (conversation.status !== "handoff") return false;
  const since = Date.parse(conversation.handoffAt ?? "") || 0;
  if (deps.now().getTime() - since < deps.env.HANDOFF_RESUME_HOURS * 60 * 60 * 1000) return true;
  await deps.store.updateConversation(conversation.id, { status: "active", handoffAt: null });
  return false;
}
