import type { PaymentOption } from "../clients/booking.js";
import type { Deps } from "../deps.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { formatDate } from "../lib/dates.js";
import type { Conversation, Language } from "../store/types.js";
import { bookingLink } from "./bookingLink.js";
import { addCard, recordAction } from "./conversations.js";
import { decide } from "./guard.js";
import { handOff } from "./handoff.js";
import { isStrongIdentity } from "./identity.js";
import { VERIFY_FIRST } from "./paymentLink.js";
import { ROOM_TYPES, verifyQuote, type Stay, type VerifiedQuote } from "./stay.js";
import type { ToolReply } from "./toolReply.js";

const FILE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESEND_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_PER_DAY = 3;
const LONG_STAY_LABEL_NIGHTS = 270;

function stayLengthLabel(nights: number, language: Language): string {
  if (nights >= LONG_STAY_LABEL_NIGHTS) {
    return `${Math.round(nights / 30)} ${language === "es" ? "meses" : "months"}`;
  }
  return `${nights} ${language === "es" ? "días" : "days"}`;
}

export function proposalFilename(name: string, checkIn: string): string {
  const safe = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `Episode_The_Carabanchel_${safe || "Guest"}_${checkIn}_Proposal.pdf`;
}

function proposalBody(
  deps: Deps,
  quote: VerifiedQuote,
  guest: { name: string; email: string; phone: string | null },
  language: Language,
  reference: string
): Record<string, unknown> {
  return {
    tenantName: guest.name,
    tenantEmail: guest.email,
    tenantPhone: guest.phone ?? "",
    unitType: quote.stay.room,
    monthlyRent: quote.monthlyRate,
    leaseTermMonths: Math.max(1, Math.round(quote.nights / 30)),
    stayLengthLabel: stayLengthLabel(quote.nights, language),
    extrasLines: [],
    checkInDate: quote.stay.checkIn,
    checkOutDate: quote.stay.checkOut,
    securityDeposit: quote.securityDeposit,
    additionalPersonFee: quote.additionalPersonFee,
    totalPrice: quote.dueByCheckIn,
    amountDueBeforeCheckIn: quote.dueByCheckIn,
    salesAgent: deps.env.PROPOSAL_AGENT_NAME,
    proposalReference: reference,
    paymentOption: quote.paymentOption,
    priceBreakdown: quote.breakdown,
    language,
  };
}

export async function sendProposal(
  deps: Deps,
  conversation: Conversation,
  stay: Stay,
  requestedOption?: PaymentOption
): Promise<ToolReply> {
  const { identity } = conversation;
  if (!isStrongIdentity(identity)) return VERIFY_FIRST;
  const language = conversation.language ?? "en";
  const now = deps.now();

  const toTeam = async (reason: string, details?: Record<string, unknown>): Promise<ToolReply> => {
    await handOff(deps, conversation, { reason: `Proposal: ${reason}`, details });
    return {
      success: false,
      status: "passed_to_team",
      messageForAgent: "The proposal could not be sent. Tell the guest a colleague will send it to them.",
    };
  };

  const verified = await verifyQuote(deps, stay, requestedOption);
  if (!verified.ok) {
    if (verified.kind === "mismatch" || verified.kind === "error") {
      return toTeam(verified.message, verified.details);
    }
    return { success: false, status: verified.kind, messageForAgent: verified.message };
  }
  const { quote } = verified;

  const dayStart = new Date(now.getTime() - RESEND_WINDOW_MS).toISOString();
  const recent = (await deps.store.listActions(conversation.id)).filter(
    (action) => action.type === "proposal" && action.status !== "failed" && action.createdAt >= dayStart
  );
  if (recent.length >= MAX_PER_DAY) return toTeam("the guest asked for several proposals in one day");

  const day = now.toISOString().slice(0, 10);
  const dedupeKey = `proposal:${identity.email}:${stay.room}:${stay.checkIn}:${stay.checkOut}:${stay.people}:${quote.paymentOption}:${day}`;
  const action = await recordAction(deps, {
    conversationId: conversation.id,
    type: "proposal",
    status: "running",
    dedupeKey,
    payload: { quote, contactId: identity.contactId },
  });
  if (!action) {
    return {
      success: true,
      status: "already_sent",
      messageForAgent: "This same proposal was already sent today. Tell the guest it is in this chat or in their email.",
    };
  }
  /** Frees the dedupe key, so the guest can ask again after a problem. */
  const fail = async (reason: string, details?: Record<string, unknown>): Promise<ToolReply> => {
    await deps.store.updateAction(action.id, {
      status: "failed",
      dedupeKey: `${dedupeKey}:failed:${action.id}`,
      result: { reason, ...details },
    });
    return toTeam(reason, details);
  };

  const decision = decide(deps.env, { email: identity.email });
  if (decision.mode === "blocked") return fail(decision.reason);
  if (decision.mode === "simulate") {
    await deps.store.updateAction(action.id, {
      status: "simulated",
      dedupeKey: `${dedupeKey}:simulated:${action.id}`,
    });
    return {
      success: true,
      status: "simulated",
      messageForAgent:
        "TEST MODE: the price was checked but no proposal was sent. Tell the guest this is a test and that the PDF would appear here and in their email.",
    };
  }

  const name = [identity.firstName, identity.lastName].filter(Boolean).join(" ") || identity.email.split("@")[0];
  const reference = `CARA-${action.id.slice(0, 8).toUpperCase()}`;
  const body = proposalBody(deps, quote, { name, email: identity.email, phone: identity.phone }, language, reference);
  const pdf = await deps.booking.fillProposalPdf(body);
  if (!pdf.ok || !pdf.data?.pdf) return fail("the PDF could not be created", { error: pdf.error });

  const filename = proposalFilename(name, stay.checkIn);
  const token = randomToken();
  await deps.store.addFile({
    tokenHash: sha256(token),
    conversationId: conversation.id,
    filename,
    contentType: "application/pdf",
    contentBase64: pdf.data.pdf,
    expiresAt: new Date(now.getTime() + FILE_TTL_MS).toISOString(),
  });
  const room = ROOM_TYPES[stay.room].name;
  await addCard(deps, conversation.id, {
    type: "file",
    label: language === "es" ? "Ver propuesta" : "View proposal",
    url: `${deps.env.PUBLIC_BASE_URL}/files/${token}`,
    filename,
    text:
      language === "es"
        ? `Propuesta para ${room}, del ${formatDate(stay.checkIn, language)} al ${formatDate(stay.checkOut, language)}.`
        : `Proposal for ${room}, ${formatDate(stay.checkIn, language)} to ${formatDate(stay.checkOut, language)}.`,
  });

  const deal = identity.contactId ? await deps.hubspot.findOpenDeal(identity.contactId) : null;
  const dealId = deal?.status === "found" ? deal.value.id : undefined;
  const email = await deps.booking.sendProposal({
    ...body,
    numberOfPeople: stay.people,
    reservationLink: bookingLink(deps.env, { ...stay, paymentOption: quote.paymentOption, language }),
    hubspotDealId: dealId,
    actorName: "Cara (AI)",
    attachSampleContract: false,
    pdfAttachment: { filename, content: pdf.data.pdf, contentType: "application/pdf" },
  });
  const emailed = email.ok && email.data?.success !== false;
  if (!emailed) {
    await handOff(deps, conversation, { reason: "Proposal: shared in the chat but the email failed", details: { reference } });
  }
  if (deps.env.PROPOSAL_HUBSPOT_SYNC && dealId) {
    await deps.booking.syncProposal({ ...body, numberOfPeople: stay.people, hubspotDealId: dealId });
  }

  await deps.store.updateAction(action.id, { status: "done", result: { reference, dealId, emailed } });
  return {
    success: true,
    status: "sent",
    emailed,
    messageForAgent: emailed
      ? "The proposal PDF appears below your message and was also emailed. Say so briefly and offer to answer questions. Don't write a link yourself."
      : "The proposal PDF appears below your message. The email did not go out, so don't say it was emailed.",
  };
}
