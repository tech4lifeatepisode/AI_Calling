import { randomUUID } from "node:crypto";
import type { Deps } from "../deps.js";
import { toE164 } from "../lib/phone.js";
import type { Conversation } from "../store/types.js";
import { recordAction } from "./conversations.js";
import { decide } from "./guard.js";
import { describeConversation, notifyTeam } from "./handoff.js";
import { isEmail } from "./identity.js";
import type { ToolReply } from "./toolReply.js";

export interface LeadInput {
  firstName: string;
  lastName?: string;
  email?: string;
  phone?: string;
  checkIn?: string;
  checkOut?: string;
  people?: number;
  room?: string;
  notes?: string;
}

/** Saves the lead and tells the team. Never creates a deal, because that could start a Retell call. */
export async function captureLead(deps: Deps, conversation: Conversation, input: LeadInput): Promise<ToolReply> {
  const email = input.email?.trim().toLowerCase();
  if (email && !isEmail(email)) {
    return { success: false, messageForAgent: "That email address looks wrong. Ask the guest to check it." };
  }
  const phone =
    toE164(input.phone) ??
    (conversation.channel === "web" ? null : toE164(conversation.endUser));
  if (!email && !phone && !conversation.identity) {
    return { success: false, messageForAgent: "Ask for an email address or phone number so the team can reply." };
  }

  const details = { ...input, email: email ?? conversation.identity?.email ?? null, phone };
  const action = await recordAction(deps, {
    conversationId: conversation.id,
    type: "lead",
    status: "running",
    payload: details,
    dedupeKey: `lead:${conversation.id}:${JSON.stringify(details).slice(0, 400)}`,
  });
  const saved: ToolReply = {
    success: true,
    messageForAgent: "The details are saved for the team. Thank the guest and continue helping.",
  };
  if (!action) return saved;

  await deps.store.addLead(randomUUID(), conversation.id, details);
  let contactId: string | null = null;
  if (deps.env.HUBSPOT_CREATE_CONTACTS && email && !conversation.identity?.contactId) {
    if (decide(deps.env, { email }).mode === "live") {
      const existing = await deps.hubspot.findContactByEmail(email);
      if (existing.status === "none") {
        contactId = await deps.hubspot.createContact({
          email,
          firstName: input.firstName,
          lastName: input.lastName,
          phone: phone ?? undefined,
        });
      }
    }
  }
  await notifyTeam(deps, `New lead: ${input.firstName}`, [
    ...Object.entries(details)
      .filter(([, value]) => value !== undefined && value !== null && value !== "")
      .map(([key, value]) => `${key}: ${String(value)}`),
    "",
    ...(await describeConversation(deps, conversation)),
  ]);
  await deps.store.updateAction(action.id, { status: "done", result: { contactId } });
  return saved;
}
