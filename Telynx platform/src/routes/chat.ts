import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { Deps } from "../deps.js";
import { addMessage, createConversation } from "../domain/conversations.js";
import { confirmEmailCode, requestEmailCode } from "../domain/identity.js";
import { ROOM_SLUGS, ROOM_TYPES } from "../domain/stay.js";
import { answerGuest, forDisplay } from "../domain/turn.js";
import { randomToken, safeEqual, sha256 } from "../lib/crypto.js";
import { isIsoDate } from "../lib/dates.js";
import type { Conversation, Message } from "../store/types.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SESSION_MAX_AGE_MS = DAY;
/** Stops a flood on the public website from running up the AI bill. */
const MAX_MESSAGES_PER_DAY = 2000;

const optionalDate = z.string().refine(isIsoDate).optional().catch(undefined);
const sessionSchema = z.object({
  language: z.enum(["en", "es"]).catch("en"),
  page: z.string().regex(/^[\w\-/.]{1,120}$/).optional().catch(undefined),
  checkIn: optionalDate,
  checkOut: optionalDate,
  people: z.coerce.number().int().min(1).max(4).optional().catch(undefined),
  room: z.enum(ROOM_SLUGS).optional().catch(undefined),
});
const messageSchema = z.object({ text: z.string().trim().min(1).max(2000) });
const emailSchema = z.object({ email: z.string().trim().min(3).max(254) });
const codeSchema = z.object({ code: z.string().trim().min(4).max(12) });

function toClient(message: Message) {
  return { id: message.id, role: message.role, text: message.text, card: message.card, createdAt: message.createdAt };
}

/** Values come from the page address, so only known, checked fields reach the assistant. */
function pageContext(input: z.infer<typeof sessionSchema>): string {
  return [
    input.page && `page ${input.page}`,
    input.room && `room ${ROOM_TYPES[input.room].name}`,
    input.checkIn && `check-in ${input.checkIn}`,
    input.checkOut && `check-out ${input.checkOut}`,
    input.people && `guests ${input.people}`,
  ]
    .filter(Boolean)
    .join(", ");
}

export function chatRoutes(deps: Deps): Router {
  const router = Router();
  const ownOrigin = new URL(deps.env.PUBLIC_BASE_URL).origin;

  router.use((req, res, next) => {
    if (!deps.env.WIDGET_ENABLED) return void res.status(404).json({ error: "not_found" });
    // The chat runs in an iframe on this service's own address, so no other site should call this.
    const origin = req.header("origin");
    if (origin && origin !== ownOrigin && origin !== `${req.protocol}://${req.get("host")}`) {
      return void res.status(403).json({ error: "forbidden" });
    }
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  const limited = (req: Request, res: Response, name: string, limit: number, windowMs: number): boolean => {
    if (deps.limiter.allow(`web:${name}:${req.ip}`, limit, windowMs)) return false;
    res.status(429).json({ error: "too_many" });
    return true;
  };

  async function currentConversation(req: Request, res: Response): Promise<Conversation | null> {
    const [id, token] = (req.header("x-chat-session") ?? "").split(".");
    const conversation = id && token && /^[0-9a-f-]{36}$/.test(id) ? await deps.store.getConversation(id) : null;
    const fresh = conversation && deps.now().getTime() - Date.parse(conversation.lastMessageAt) < SESSION_MAX_AGE_MS;
    if (fresh && conversation.sessionTokenHash && safeEqual(sha256(token), conversation.sessionTokenHash)) {
      return conversation;
    }
    res.status(401).json({ error: "session_expired" });
    return null;
  }

  async function sendMessages(res: Response, conversationId: string): Promise<void> {
    const conversation = await deps.store.getConversation(conversationId);
    res.json({
      messages: forDisplay(await deps.store.listMessages(conversationId)).map(toClient),
      verified: conversation?.identity?.method === "email_code",
      withTeam: conversation?.status === "handoff",
    });
  }

  router.post("/session", async (req, res) => {
    if (limited(req, res, "session", 20, 60 * MINUTE)) return;
    const input = sessionSchema.parse(req.body ?? {});
    const token = randomToken();
    const conversation = await createConversation(deps, {
      channel: "web",
      language: input.language,
      page: input.page ?? null,
      sessionTokenHash: sha256(token),
      details: { pageContext: pageContext(input) },
    });
    res.status(201).json({ session: `${conversation.id}.${token}` });
  });

  router.get("/messages", async (req, res) => {
    if (limited(req, res, "read", 120, MINUTE)) return;
    const conversation = await currentConversation(req, res);
    if (conversation) await sendMessages(res, conversation.id);
  });

  router.post("/messages", async (req, res) => {
    if (limited(req, res, "message", 15, MINUTE) || limited(req, res, "message-day", 200, DAY)) return;
    const body = messageSchema.safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: "invalid_message" });
    const conversation = await currentConversation(req, res);
    if (!conversation) return;
    if (!deps.limiter.allow("web:all", MAX_MESSAGES_PER_DAY, DAY)) {
      return void res.status(429).json({ error: "too_many" });
    }
    await addMessage(deps, conversation.id, { role: "guest", text: body.data.text, status: "received" });
    await answerGuest(deps, conversation.id);
    await sendMessages(res, conversation.id);
  });

  router.post("/verify/start", async (req, res) => {
    if (limited(req, res, "verify-start", 6, 60 * MINUTE)) return;
    const body = emailSchema.safeParse(req.body);
    if (!body.success) return void res.status(400).json({ status: "invalid_email" });
    const conversation = await currentConversation(req, res);
    if (!conversation) return;
    res.json({ status: await requestEmailCode(deps, conversation, body.data.email, conversation.language ?? "en") });
  });

  router.post("/verify/confirm", async (req, res) => {
    if (limited(req, res, "verify-confirm", 20, 60 * MINUTE)) return;
    const body = codeSchema.safeParse(req.body);
    if (!body.success) return void res.status(400).json({ status: "wrong_code" });
    const conversation = await currentConversation(req, res);
    if (!conversation) return;
    const { status } = await confirmEmailCode(deps, conversation, body.data.code);
    if (status !== "verified") return void res.json({ status });
    await addMessage(deps, conversation.id, {
      role: "event",
      text: "The guest confirmed their email. Continue with what they asked for. This is not a yes to any booking or payment.",
      status: "received",
    });
    await answerGuest(deps, conversation.id);
    res.json({ status });
  });

  return router;
}
