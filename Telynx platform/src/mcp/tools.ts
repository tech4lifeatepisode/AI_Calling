import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Deps } from "../deps.js";
import { bookingLink } from "../domain/bookingLink.js";
import { addCard, recordAction } from "../domain/conversations.js";
import { handOff } from "../domain/handoff.js";
import { confirmEmailCode, isStrongIdentity, requestEmailCode } from "../domain/identity.js";
import { captureLead } from "../domain/leads.js";
import { preparePaymentLink, sendPaymentLink } from "../domain/paymentLink.js";
import { sendProposal } from "../domain/proposal.js";
import { checkRoom, listRooms, priceRoom } from "../domain/rooms.js";
import { ROOM_SLUGS, stayProblem } from "../domain/stay.js";
import type { ToolReply } from "../domain/toolReply.js";
import { bookTour, getTourSlots } from "../domain/tours.js";
import { conversationForTool } from "../domain/turn.js";
import { madridDate } from "../lib/dates.js";
import { errorMessage, logger } from "../lib/logger.js";
import type { Conversation } from "../store/types.js";

export type ToolSet = "chat" | "voice";

const WINDOW_MS = 10 * 60 * 1000;
const MAX_CALLS_PER_WINDOW = 60;

const date = z.string().describe("Date as YYYY-MM-DD");
const room = z.enum(ROOM_SLUGS).describe("Room type from list_selectable_room_types");
const people = z.number().int().min(1).max(2).describe("Number of guests, children included");
const paymentOption = z
  .enum(["monthly", "3meses", "6meses", "completo"])
  .optional()
  .describe("Only when the guest asked for a payment plan. Leave out otherwise.");
const tourType = z.enum(["virtual", "in_person"]);
const sessionRef = z.string().optional().describe("Always pass the session_ref value from your instructions");
const stayFields = { unitTypeSlug: room, checkIn: date, checkOut: date, people, paymentOption };

const SESSION_UNKNOWN: ToolReply = {
  success: false,
  status: "unknown_session",
  messageForAgent: "The tool could not identify this conversation. Call it once more with session_ref. If it fails again, apologise.",
};
const TOOL_ERROR: ToolReply = {
  success: false,
  status: "error",
  messageForAgent: "Something went wrong. Don't say it worked and don't repeat the action. Offer to have a colleague follow up.",
};

export function buildMcpServer(deps: Deps, set: ToolSet): McpServer {
  const server = new McpServer({ name: `telynx-platform-${set}`, version: "1.0.0" });

  function tool<Shape extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: Shape,
    run: (conversation: Conversation, input: z.infer<z.ZodObject<Shape>>) => Promise<ToolReply>
  ): void {
    const schema = z.object({ ...shape, session_ref: sessionRef });
    server.registerTool(name, { description, inputSchema: schema.shape as z.ZodRawShape }, async (raw, extra) => {
      const reply = await execute(raw, extra._meta?.telnyx_conversation_id);
      return { content: [{ type: "text" as const, text: JSON.stringify(reply) }] };
    });

    async function execute(raw: unknown, telnyxConversationId: unknown): Promise<ToolReply> {
      const { session_ref, ...input } = schema.parse(raw) as { session_ref?: string } & Record<string, unknown>;
      const conversation = await conversationForTool(deps, {
        telnyxConversationId: typeof telnyxConversationId === "string" ? telnyxConversationId : undefined,
        sessionRef: session_ref,
      });
      const rightChannel = conversation && (conversation.channel === "phone") === (set === "voice");
      if (!rightChannel) {
        logger.warn("Tool call without a known conversation", { tool: name });
        return SESSION_UNKNOWN;
      }
      if (!deps.limiter.allow(`tools:${conversation.id}`, MAX_CALLS_PER_WINDOW, WINDOW_MS)) return TOOL_ERROR;

      let reply: ToolReply;
      try {
        reply = await run(conversation, input as z.infer<z.ZodObject<Shape>>);
      } catch (err) {
        logger.error("Tool failed", { tool: name, conversationId: conversation.id, error: errorMessage(err) });
        reply = TOOL_ERROR;
      }
      await recordAction(deps, {
        conversationId: conversation.id,
        type: `tool:${name}`,
        status: reply.success ? "done" : "failed",
        payload: "code" in input ? { ...input, code: "[REDACTED]" } : input,
        result: reply,
      });
      return reply;
    }
  }

  tool(
    "list_selectable_room_types",
    "Room types that can be booked for the stay dates. First step before checking availability.",
    { checkIn: date, checkOut: date, people: people.optional() },
    (_conversation, input) => listRooms(deps, input.checkIn, input.checkOut, input.people)
  );
  tool(
    "check_room_availability",
    "Checks if one room type is free for the whole stay.",
    { unitTypeSlug: room, checkIn: date, checkOut: date },
    (_conversation, input) => checkRoom(deps, input.unitTypeSlug, input.checkIn, input.checkOut)
  );
  tool(
    "get_room_pricing",
    "Live monthly price for an available room. The only allowed source for prices.",
    stayFields,
    (_conversation, input) =>
      priceRoom(
        deps,
        { room: input.unitTypeSlug, checkIn: input.checkIn, checkOut: input.checkOut, people: input.people },
        input.paymentOption
      )
  );
  tool(
    "get_tour_availability",
    "Free tour times on the next Mondays and Wednesdays, before check-in.",
    {
      tourType,
      timeOfDay: z.enum(["morning", "afternoon", "any"]).describe("What the guest asked for. Afternoon starts at 12:00."),
      fromDate: date.optional().describe("Only when the guest wants a tour from a certain date on, YYYY-MM-DD"),
      checkIn: date.optional().describe("Guest's check-in date when known, YYYY-MM-DD"),
    },
    (conversation, input) => getTourSlots(deps, conversation, input)
  );
  tool(
    "book_tour",
    "Books a tour time returned by get_tour_availability, after the guest clearly said yes. The guest's contact details are added automatically.",
    {
      tourType,
      startTime: z.string().describe("Exact startTime from get_tour_availability"),
      guestConfirmed: z.boolean().describe("true only when the guest answered yes to booking this exact time"),
    },
    (conversation, input) => bookTour(deps, conversation, input)
  );
  tool(
    "capture_lead",
    "Saves the guest's details for the team when they want a follow-up.",
    {
      firstName: z.string().min(1).max(80),
      lastName: z.string().max(80).optional(),
      email: z.string().max(254).optional().describe("Chat only. Never ask for an email on a call."),
      phone: z.string().max(30).optional(),
      checkIn: date.optional(),
      checkOut: date.optional(),
      people: z.number().int().min(1).max(20).optional(),
      room: z.string().max(80).optional(),
      notes: z.string().max(600).optional().describe("What the guest needs, in one or two sentences"),
    },
    (conversation, input) => captureLead(deps, conversation, input)
  );
  tool(
    "request_human",
    "Tells the team that a person should follow up.",
    {
      reason: z.string().min(3).max(300),
      guestAskedForPerson: z.boolean().describe("true when the guest asked to talk to a person. Cara then stops answering."),
    },
    async (conversation, input) => {
      await handOff(deps, conversation, {
        reason: input.reason,
        pauseAssistant: input.guestAskedForPerson && conversation.channel !== "phone",
      });
      return {
        success: true,
        messageForAgent: "The team has the request. Tell the guest a colleague will reply, without promising a time.",
      };
    }
  );

  if (set === "chat") addChatTools();
  return server;

  function addChatTools(): void {
    tool(
      "send_booking_link",
      "Adds a button to the online booking page, filled in with the stay when it is known.",
      { unitTypeSlug: room.optional(), checkIn: date.optional(), checkOut: date.optional(), people: people.optional(), paymentOption },
      async (conversation, input) => {
        const language = conversation.language ?? "en";
        const { unitTypeSlug, checkIn, checkOut } = input;
        if (unitTypeSlug && checkIn && checkOut) {
          const stay = { room: unitTypeSlug, checkIn, checkOut, people: input.people ?? 1 };
          const problem = stayProblem(stay, madridDate(deps.now()));
          if (problem) return { success: false, status: "rules", messageForAgent: problem };
        }
        await addCard(deps, conversation.id, {
          type: "link",
          label: language === "es" ? "Reservar online" : "Book online",
          url: bookingLink(deps.env, { ...input, room: unitTypeSlug, language }),
          text:
            language === "es"
              ? "Aquí puedes revisar tu estancia y reservar en la web."
              : "Here you can check your stay and book on the website.",
        });
        return {
          success: true,
          messageForAgent: "The booking button appears below your message. Don't write the link yourself.",
        };
      }
    );

    tool(
      "start_identity_check",
      "Confirms who the guest is by sending a code to their email. Needed before a proposal, a payment link or a tour when the guest is not known.",
      { email: z.string().max(254).optional().describe("WhatsApp only: the email the guest wrote. Leave out on the website.") },
      async (conversation, input) => {
        if (isStrongIdentity(conversation.identity)) {
          return { success: true, status: "already_verified", messageForAgent: "The guest is already verified. Continue." };
        }
        const language = conversation.language ?? "en";
        if (conversation.channel === "web") {
          await addCard(deps, conversation.id, {
            type: "verify_email",
            text: language === "es" ? "Confirma tu correo para continuar." : "Confirm your email to continue.",
          });
          return {
            success: true,
            status: "form_shown",
            messageForAgent:
              "A form for the email and code appears below your message. Ask the guest to fill it in. Never ask for the code in the chat. You get a system note when it is done.",
          };
        }
        if (!input.email) {
          return { success: false, messageForAgent: "Ask for the email the guest used with Episode, then call this again with it." };
        }
        const messages = {
          sent: "Say: if that address is correct, a 6-digit code is on its way. Ask them to write the code here, then call confirm_identity_code.",
          invalid_email: "That email address looks wrong. Ask the guest to check it.",
          too_many: "Too many codes were requested. Ask the guest to try again in an hour or offer a colleague.",
          unavailable: "The code could not be sent. Offer to have a colleague follow up.",
        };
        const status = await requestEmailCode(deps, conversation, input.email, language);
        return { success: status === "sent", status, messageForAgent: messages[status] };
      }
    );

    tool(
      "confirm_identity_code",
      "WhatsApp only: checks the 6-digit code the guest wrote.",
      { code: z.string().min(4).max(12) },
      async (conversation, input) => {
        const messages = {
          verified: "The guest is verified. Continue with what they asked for.",
          wrong_code: "The code is wrong. Ask the guest to check it.",
          expired: "The code is no longer valid. Offer to send a new one with start_identity_check.",
          unavailable: "The code could not be checked. Offer to have a colleague follow up.",
        };
        const { status } = await confirmEmailCode(deps, conversation, input.code);
        return { success: status === "verified", status, messageForAgent: messages[status] };
      }
    );

    tool(
      "send_proposal",
      "Creates a PDF proposal for one stay, shows it in the chat and emails it to the verified guest. Only when the guest asks for a proposal or agrees to get one.",
      stayFields,
      (conversation, input) =>
        sendProposal(
          deps,
          conversation,
          { room: input.unitTypeSlug, checkIn: input.checkIn, checkOut: input.checkOut, people: input.people },
          input.paymentOption
        )
    );
    tool(
      "prepare_payment_link",
      "Step 1 of a payment link: checks the guest, room and price, and returns the summary to show. Creates nothing yet.",
      stayFields,
      (conversation, input) =>
        preparePaymentLink(
          deps,
          conversation,
          { room: input.unitTypeSlug, checkIn: input.checkIn, checkOut: input.checkOut, people: input.people },
          input.paymentOption
        )
    );
    tool(
      "send_payment_link",
      "Step 2 of a payment link: sends the link for the summary the guest just said yes to.",
      {},
      (conversation) => sendPaymentLink(deps, conversation)
    );
  }
}
