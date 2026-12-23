import type { PaymentLinkContext, PaymentLinkStay, PaymentOption } from "../clients/booking.js";
import type { Deps } from "../deps.js";
import { formatDate } from "../lib/dates.js";
import type { Conversation, Identity, Language } from "../store/types.js";
import { guestConfirmed } from "./confirmation.js";
import { addCard, recordAction } from "./conversations.js";
import { decide } from "./guard.js";
import { handOff } from "./handoff.js";
import { isStrongIdentity } from "./identity.js";
import { money, ROOM_TYPES, verifyQuote, type Stay, type VerifiedQuote } from "./stay.js";
import type { ToolReply } from "./toolReply.js";

const PENDING_TTL_MS = 30 * 60 * 1000;
export const PAYMENT_LINK_ACTION = "payment_link";

type Eligibility =
  | { ok: true; identity: Identity & { email: string }; dealId: string; context: PaymentLinkContext }
  | { ok: false; reply: ToolReply };

const teamReply = (reason: string): ToolReply => ({
  success: false,
  status: "passed_to_team",
  reason,
  messageForAgent:
    "Don't share a payment link. Tell the guest a colleague will check this and get back to them, and continue helping with other questions.",
});

export const VERIFY_FIRST: ToolReply = {
  success: false,
  status: "identity_needed",
  messageForAgent:
    "The guest is not verified yet. Say you need to confirm their email first, then call start_identity_check.",
};

/** Who the guest is, and which deal the link is for, always come from HubSpot, never from the chat. */
async function checkEligibility(deps: Deps, conversation: Conversation): Promise<Eligibility> {
  const { identity } = conversation;
  if (!isStrongIdentity(identity)) return { ok: false, reply: VERIFY_FIRST };

  const block = async (reason: string, details?: Record<string, unknown>): Promise<Eligibility> => {
    await handOff(deps, conversation, { reason: `Payment link: ${reason}`, details });
    return { ok: false, reply: teamReply(reason) };
  };

  if (!identity.contactId) return block("the guest is not in HubSpot yet");
  const deal = await deps.hubspot.findOpenDeal(identity.contactId);
  if (deal.status !== "found") {
    const reasons = {
      none: "the guest has no open deal",
      multiple: "the guest has more than one open deal",
      error: "the deal could not be checked in HubSpot",
    };
    return block(reasons[deal.status]);
  }

  const context = await deps.booking.paymentLinkContext(deal.value.id);
  if (!context.ok || !context.data?.ok) return block("the booking system could not load the deal");
  if (context.data.guest?.email?.trim().toLowerCase() !== identity.email.toLowerCase()) {
    return block("the email on the deal is different from the verified guest");
  }
  if (context.data.mode === "paid") {
    return {
      ok: false,
      reply: {
        success: false,
        status: "already_paid",
        messageForAgent:
          "The deposit and check-in payment are already paid. Tell the guest nothing is due by link now.",
      },
    };
  }
  return { ok: true, identity, dealId: deal.value.id, context: context.data };
}

function toLinkStay(quote: VerifiedQuote): PaymentLinkStay {
  return {
    unitType: quote.stay.room,
    checkIn: quote.stay.checkIn,
    checkOut: quote.stay.checkOut,
    numberOfPeople: quote.stay.people,
    paymentOption: quote.paymentOption,
    promoCode: null,
    discountPercentage: null,
    selectedExtras: [],
  };
}

export function sameLinkStay(a: PaymentLinkStay | null | undefined, b: PaymentLinkStay): boolean {
  return Boolean(
    a &&
      a.unitType === b.unitType &&
      a.checkIn === b.checkIn &&
      a.checkOut === b.checkOut &&
      a.numberOfPeople === b.numberOfPeople &&
      a.paymentOption === b.paymentOption &&
      !a.promoCode &&
      !a.discountPercentage &&
      (a.selectedExtras ?? []).length === 0
  );
}

const PLAN_NAMES: Record<PaymentOption, Record<Language, string>> = {
  monthly: { en: "monthly payments", es: "pago mensual" },
  "3meses": { en: "three-month instalments", es: "pago cada tres meses" },
  "6meses": { en: "six-month instalments", es: "pago cada seis meses" },
  completo: { en: "full payment in advance", es: "pago completo por adelantado" },
};

export function euros(value: number, language: Language): string {
  return new Intl.NumberFormat(language === "es" ? "es-ES" : "en-GB", {
    style: "currency",
    currency: "EUR",
    useGrouping: true,
  }).format(value);
}

/** The exact text Cara must show before asking for a yes. */
export function linkSummary(quote: VerifiedQuote, depositPaid: boolean, language: Language): string {
  const { stay } = quote;
  const rest = money(quote.dueByCheckIn - quote.securityDeposit);
  const dates = `${formatDate(stay.checkIn, language)} - ${formatDate(stay.checkOut, language)}`;
  const lines =
    language === "es"
      ? [
          `Habitación: ${ROOM_TYPES[stay.room].name}`,
          `Fechas: ${dates}`,
          `Huéspedes: ${stay.people}`,
          `Precio mensual: ${euros(quote.monthlyRate, language)}`,
          `Forma de pago: ${PLAN_NAMES[quote.paymentOption].es}`,
          depositPaid ? "Depósito: ya pagado" : `Depósito: ${euros(quote.securityDeposit, language)}`,
          `Pago antes del check-in: ${euros(rest, language)}`,
        ]
      : [
          `Room: ${ROOM_TYPES[stay.room].name}`,
          `Dates: ${dates}`,
          `Guests: ${stay.people}`,
          `Monthly rate: ${euros(quote.monthlyRate, language)}`,
          `Payment plan: ${PLAN_NAMES[quote.paymentOption].en}`,
          depositPaid ? "Deposit: already paid" : `Deposit: ${euros(quote.securityDeposit, language)}`,
          `Payment before check-in: ${euros(rest, language)}`,
        ];
  return lines.join("\n");
}

export async function preparePaymentLink(
  deps: Deps,
  conversation: Conversation,
  stay: Stay,
  requestedOption?: PaymentOption
): Promise<ToolReply> {
  const eligible = await checkEligibility(deps, conversation);
  if (!eligible.ok) return eligible.reply;

  const verified = await verifyQuote(deps, stay, requestedOption);
  if (!verified.ok) {
    if (verified.kind === "mismatch" || verified.kind === "error") {
      await handOff(deps, conversation, {
        reason: `Payment link: ${verified.message}`,
        details: verified.details,
      });
      return teamReply(verified.message);
    }
    return { success: false, status: verified.kind, messageForAgent: verified.message };
  }

  const { quote } = verified;
  if (quote.paymentOption === "monthly" && !deps.env.ALLOW_MONTHLY_PAYMENT_LINKS) {
    return {
      success: false,
      status: "documents_needed",
      messageForAgent:
        "Monthly payments need document validation first, so there is no direct payment link. Offer the online booking page with get_booking_link, or another payment plan.",
    };
  }

  const depositPaid = eligible.context.payments?.deposit?.paid === true;
  if (depositPaid && !sameLinkStay(eligible.context.stay, toLinkStay(quote))) {
    const reason = "the deposit is already paid and the guest asked for a different stay";
    await handOff(deps, conversation, { reason: `Payment link: ${reason}`, details: { stay } });
    return teamReply(reason);
  }

  await expirePending(deps, conversation.id);
  await recordAction(deps, {
    conversationId: conversation.id,
    type: PAYMENT_LINK_ACTION,
    status: "pending",
    payload: { dealId: eligible.dealId, quote, depositPaid },
  });
  const language = conversation.language ?? "en";
  return {
    success: true,
    status: "waiting_for_confirmation",
    summary: linkSummary(quote, depositPaid, language),
    messageForAgent:
      "Show this summary exactly as written, then ask one clear question: should you send the payment link for this stay? Call send_payment_link only after the guest answers yes.",
  };
}

/** Also used when a reply failed, because the guest then never saw the summary. */
export async function expirePending(deps: Deps, conversationId: string): Promise<void> {
  const previous = await deps.store.latestAction(conversationId, PAYMENT_LINK_ACTION, ["pending"]);
  if (previous) await deps.store.claimAction(previous.id, "pending", "expired");
}

export async function sendPaymentLink(deps: Deps, conversation: Conversation): Promise<ToolReply> {
  const pending = await deps.store.latestAction(conversation.id, PAYMENT_LINK_ACTION, ["pending"]);
  const age = pending ? deps.now().getTime() - Date.parse(pending.createdAt) : Infinity;
  if (!pending || age > PENDING_TTL_MS) {
    if (pending) await deps.store.claimAction(pending.id, "pending", "expired");
    return {
      success: false,
      status: "nothing_prepared",
      messageForAgent: "Call prepare_payment_link first and show the guest the new summary.",
    };
  }
  if (!(await guestConfirmed(deps, conversation.id, pending.createdAt))) {
    return {
      success: false,
      status: "not_confirmed",
      messageForAgent:
        "The guest has not clearly said yes to the summary. Answer any question they have, then ask again if you should send the link.",
    };
  }
  // From here only one request can continue, so a repeated tool call never makes a second link.
  if (!(await deps.store.claimAction(pending.id, "pending", "running"))) {
    return { success: false, status: "in_progress", messageForAgent: "The link is already being prepared." };
  }

  const prepared = pending.payload as unknown as { dealId: string; quote: VerifiedQuote; depositPaid: boolean };
  const finish = (status: "done" | "simulated" | "blocked" | "failed" | "expired", result: Record<string, unknown>) =>
    deps.store.updateAction(pending.id, { status, result });
  const stop = async (reason: string, details?: Record<string, unknown>): Promise<ToolReply> => {
    await finish("blocked", { reason, ...details });
    await handOff(deps, conversation, { reason: `Payment link: ${reason}`, details });
    return teamReply(reason);
  };

  try {
    const eligible = await checkEligibility(deps, conversation);
    if (!eligible.ok) {
      await finish("blocked", { reason: eligible.reply.status });
      return eligible.reply;
    }
    if (eligible.dealId !== prepared.dealId) return await stop("the guest's deal changed");

    const fresh = await verifyQuote(deps, prepared.quote.stay, prepared.quote.paymentOption);
    if (!fresh.ok) return await stop(fresh.message, fresh.details);
    const { quote } = fresh;
    const changed =
      quote.monthlyRate !== prepared.quote.monthlyRate ||
      quote.securityDeposit !== prepared.quote.securityDeposit ||
      quote.dueByCheckIn !== prepared.quote.dueByCheckIn ||
      (eligible.context.payments?.deposit?.paid === true) !== prepared.depositPaid;
    if (changed) {
      await finish("expired", { reason: "price_changed" });
      return {
        success: false,
        status: "price_changed",
        messageForAgent:
          "The amounts changed since the summary. Call prepare_payment_link again and show the new summary.",
      };
    }

    const decision = decide(deps.env, { email: eligible.identity.email, dealId: eligible.dealId });
    if (decision.mode === "blocked") return await stop(decision.reason);
    if (decision.mode === "simulate") {
      await finish("simulated", { dealId: eligible.dealId });
      return {
        success: true,
        status: "simulated",
        messageForAgent:
          "TEST MODE: everything was checked but no link was created. Tell the guest this is a test and that the payment link would appear here.",
      };
    }

    const stay = toLinkStay(quote);
    const language = conversation.language ?? "en";
    const generated = await deps.booking.generatePaymentLink({
      dealId: eligible.dealId,
      stay,
      amounts: {
        securityDeposit: quote.securityDeposit,
        checkInAmount: money(quote.dueByCheckIn - quote.securityDeposit),
        monthlyRent: quote.monthlyRate,
        totalRent: quote.totalRent,
      },
      language,
      actor: { name: "Cara (AI)" },
    });
    if (!generated.ok || !generated.data?.ok || !generated.data.url) {
      return await stop("the booking system could not create the link", { error: generated.error });
    }
    const link = generated.data;
    const expectedMode = prepared.depositPaid ? "tarifa" : "both";
    const trusted = new URL(link.url).origin === new URL(deps.env.BOOKING_SITE_BASE).origin;
    if (!trusted || link.mode !== expectedMode || !sameLinkStay(link.stay, stay)) {
      return await stop("the created link does not match the confirmed stay", { mode: link.mode, stay: link.stay });
    }

    await addCard(deps, conversation.id, {
      type: "link",
      label: language === "es" ? "Pagar ahora" : "Pay now",
      url: link.url,
      text:
        language === "es"
          ? `Enlace de pago para ${ROOM_TYPES[quote.stay.room].name}, del ${formatDate(quote.stay.checkIn, language)} al ${formatDate(quote.stay.checkOut, language)}.`
          : `Payment link for ${ROOM_TYPES[quote.stay.room].name}, ${formatDate(quote.stay.checkIn, language)} to ${formatDate(quote.stay.checkOut, language)}.`,
    });
    await finish("done", { dealId: eligible.dealId, bookingId: link.bookingId, mode: link.mode });
    return {
      success: true,
      status: "sent",
      messageForAgent:
        "The payment link appears as a button below your message. Say it is ready and that you can help if anything is unclear. Don't write the link yourself.",
    };
  } catch (err) {
    await finish("failed", { error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}
