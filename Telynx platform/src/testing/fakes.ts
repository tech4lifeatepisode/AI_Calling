import type { GeneratedLink, PaymentLinkContext, PaymentLinkStay } from "../clients/booking.js";
import type { HubSpotContact } from "../clients/hubspot.js";
import type { LiveToolResult } from "../clients/liveMcp.js";
import type { WhatsAppMessage } from "../clients/telnyx.js";
import { parseEnv, type Env } from "../config/env.js";
import { createDeps, type Deps } from "../deps.js";
import { addMessage, createConversation } from "../domain/conversations.js";
import type { HttpResult } from "../lib/http.js";
import { MemoryStore } from "../store/memory.js";
import type { Conversation } from "../store/types.js";

process.env.LOG_SILENT = "true";

export const PHONE = "+34600000001";
export const EMAIL = "guest@example.com";
export const DEAL = "9001";
export const NOW = new Date("2027-01-05T10:00:00Z");

export const CONTACT: HubSpotContact = {
  id: "501",
  email: EMAIL,
  firstName: "Ana",
  lastName: "García",
  phone: PHONE,
};

/** More than 92 nights, so payment plans apply. */
export const STAY = { room: "the-comfort", checkIn: "2027-02-20", checkOut: "2027-08-20", people: 1 } as const;
export const TOOL_STAY = { unitTypeSlug: STAY.room, checkIn: STAY.checkIn, checkOut: STAY.checkOut, people: STAY.people };

const ok = <T>(data: T): HttpResult<T> => ({ ok: true, status: 200, data });

export interface Calls {
  live: Array<{ tool: string; args: Record<string, unknown> }>;
  whatsapp: Array<{ to: string; message: WhatsAppMessage }>;
  chat: string[];
  emails: Array<{ to: string; subject: string; text: string }>;
  generated: Array<Record<string, unknown>>;
  proposals: Array<Record<string, unknown>>;
  dialed: string[];
  answered: string[];
  rejected: string[];
}

export interface TestDeps extends Deps {
  store: MemoryStore;
  calls: Calls;
  /** Change these to try another situation. */
  world: {
    contact: HubSpotContact | null;
    deals: number;
    context: PaymentLinkContext;
    monthlyRate: number;
    bookingRate: number;
    available: boolean;
    slots: Array<{ startTime: string; durationMinutes: number }>;
    bookTour: LiveToolResult;
    reply: (content: string) => Promise<string | null> | string | null;
    link: Partial<GeneratedLink>;
  };
  tick(ms: number): void;
}

export function testEnv(overrides: Record<string, string> = {}): Env {
  return parseEnv({
    NODE_ENV: "test",
    PUBLIC_BASE_URL: "http://localhost:4100",
    DRY_RUN: "false",
    ALLOWED_PHONES: PHONE,
    ALLOWED_EMAILS: EMAIL,
    ALLOWED_DEAL_IDS: DEAL,
    TELNYX_API_KEY: "KEYtest",
    TELNYX_CHAT_ASSISTANT_ID: "assistant-chat",
    TELNYX_VOICE_ASSISTANT_ID: "assistant-voice",
    TELNYX_FROM_NUMBER: "+34910000000",
    TELNYX_CALL_CONTROL_APP_ID: "app-1",
    TEAM_NOTIFY_EMAIL: "team@example.com",
    ...overrides,
  });
}

export function testDeps(overrides: Record<string, string> = {}): TestDeps {
  let time = NOW.getTime();
  const calls: Calls = {
    live: [], whatsapp: [], chat: [], emails: [], generated: [], proposals: [], dialed: [], answered: [], rejected: [],
  };
  const world: TestDeps["world"] = {
    contact: CONTACT,
    deals: 1,
    context: {
      ok: true,
      deal: { id: DEAL },
      guest: { email: EMAIL },
      bookingId: null,
      payments: { deposit: { paid: false }, rent: { paid: false } },
      mode: "both",
      stay: null,
    },
    monthlyRate: 1140,
    bookingRate: 1140,
    available: true,
    slots: [],
    bookTour: { ok: true, data: { success: true } },
    reply: () => "Hello",
    link: {},
  };
  const store = new MemoryStore();
  const deps = createDeps(testEnv(overrides), {
    store,
    // Every reading moves the clock a little, so messages always have an order.
    now: () => new Date((time += 1)),
    fetch: () => Promise.reject(new Error("Tests must not use the network")),
    mailer: {
      configured: true,
      send: async (email) => {
        calls.emails.push(email);
        return true;
      },
    },
    telnyx: {
      configured: true,
      createConversation: async () => ok({ id: "telnyx-conversation-1" }),
      chat: async (_assistant, _conversation, content) => {
        calls.chat.push(content);
        const reply = await world.reply(content);
        return reply === null ? { ok: false, status: 500, data: null, error: "down" } : ok({ content: reply });
      },
      sendWhatsApp: async (to, message) => {
        calls.whatsapp.push({ to, message });
        return ok({ data: { id: `out-${calls.whatsapp.length}` } });
      },
      dial: async ({ to }) => {
        calls.dialed.push(to);
        return ok({ data: { call_control_id: "call-1" } });
      },
      answer: async ({ callControlId }) => {
        calls.answered.push(callControlId);
        return ok({});
      },
      reject: async (id) => {
        calls.rejected.push(id);
        return ok({});
      },
    },
    hubspot: {
      configured: true,
      findContactByPhone: async (phone) =>
        world.contact?.phone === phone ? { status: "found", value: world.contact } : { status: "none" },
      findContactByEmail: async (email) =>
        world.contact?.email === email ? { status: "found", value: world.contact } : { status: "none" },
      findOpenDeal: async () =>
        world.deals === 1
          ? { status: "found", value: { id: DEAL, name: "Test deal" } }
          : { status: world.deals === 0 ? "none" : "multiple" },
      getContactForDeal: async () => ({ status: "none" }),
      createContact: async () => "502",
    },
    live: {
      configured: true,
      call: async (tool, args) => {
        calls.live.push({ tool, args });
        if (tool === "check_room_availability") return { ok: true, data: { ok: true, available: world.available } };
        if (tool === "get_room_pricing") {
          return {
            ok: true,
            data: { ok: true, available: world.available, monthlyRate: world.monthlyRate, securityDeposit: 1140, totalRent: 6801.91, totalDueNow: 0, totalPrice: 7941.91, freeUnits: 23 },
          };
        }
        if (tool === "get_tour_availability") return { ok: true, data: { success: true, availableSlots: world.slots } };
        if (tool === "book_tour") return world.bookTour;
        return {
          ok: true,
          data: { ok: true, rooms: ["the-comfort", "the-standard"].map((slug) => ({ slug, displayName: `Studio ${slug}`, selectable: true })) },
        };
      },
    },
    booking: {
      calculatePrice: async () =>
        ok({
          isAvailable: world.available,
          precioMensualDisplay: world.bookingRate,
          securityDeposit: 1140,
          totalRent: 6801.91,
          additionalPersonFee: 0,
          priceBreakdown: [
            { rent: 366.43, monthlyRate: 1140 },
            ...Array.from({ length: 5 }, () => ({ rent: 1140, monthlyRate: 1140 })),
            { rent: 735.48, monthlyRate: 1140 },
          ],
        }),
      fillProposalPdf: async () => ok({ success: true, pdf: Buffer.from("%PDF-1.4 test").toString("base64") }),
      sendProposal: async (body) => {
        calls.proposals.push(body);
        return ok({ success: true });
      },
      syncProposal: async () => ok({}),
      paymentLinkContext: async () => ok(world.context),
      generatePaymentLink: async (body) => {
        calls.generated.push(body);
        return ok({
          ok: true,
          url: "https://booking.episode.life/pago/enlace?token=secret-token",
          mode: "both",
          bookingId: "B-1",
          stay: body.stay as PaymentLinkStay,
          ...world.link,
        });
      },
    },
  });
  return Object.assign(deps, { store, calls, world, tick: (ms: number) => void (time += ms) });
}

/** A WhatsApp guest whose number belongs to exactly one HubSpot contact. */
export async function knownGuest(deps: TestDeps): Promise<Conversation> {
  return createConversation(deps, {
    channel: "whatsapp",
    endUser: PHONE,
    language: "en",
    identity: {
      method: "whatsapp_number",
      verifiedAt: NOW.toISOString(),
      email: EMAIL,
      phone: PHONE,
      firstName: "Ana",
      lastName: "García",
      contactId: CONTACT.id,
    },
  });
}

export const guestSays = (deps: Deps, conversation: Conversation, text: string) =>
  addMessage(deps, conversation.id, { role: "guest", text });
export const caraSays = (deps: Deps, conversation: Conversation, text = "Here is the summary. Should I send it?") =>
  addMessage(deps, conversation.id, { role: "assistant", text });
