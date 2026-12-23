import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../deps.js";
import { startCall } from "../domain/calls.js";
import { addMessage } from "../domain/conversations.js";
import { deliverMessage } from "../domain/turn.js";
import { whatsAppDeliver } from "../domain/whatsapp.js";
import { requireBearer } from "../lib/bearer.js";

const replySchema = z.object({ text: z.string().trim().min(1).max(4000) });
const callSchema = z.object({ to: z.string().min(5).max(30) });

/** For the team, with the ADMIN_SECRET. There are no screens for this in the test build. */
export function adminRoutes(deps: Deps): Router {
  const router = Router();
  router.use(requireBearer(deps.env, "ADMIN_SECRET"));

  router.get("/conversations", async (_req, res) => {
    const conversations = await deps.store.listConversations(50);
    res.json({ conversations: conversations.map(({ sessionTokenHash: _hash, ...rest }) => rest) });
  });

  router.get("/conversations/:id", async (req, res) => {
    const conversation = await deps.store.getConversation(req.params.id);
    if (!conversation) return void res.status(404).json({ error: "Conversation not found" });
    const { sessionTokenHash: _hash, ...rest } = conversation;
    const [messages, actions] = await Promise.all([
      deps.store.listMessages(conversation.id),
      deps.store.listActions(conversation.id),
    ]);
    res.json({ conversation: rest, messages, actions });
  });

  router.post("/conversations/:id/reply", async (req, res) => {
    const body = replySchema.safeParse(req.body);
    const conversation = await deps.store.getConversation(req.params.id);
    if (!body.success) return void res.status(400).json({ error: "text is required" });
    if (!conversation) return void res.status(404).json({ error: "Conversation not found" });
    if (conversation.channel === "phone") return void res.status(400).json({ error: "Calls cannot be answered in writing" });

    // A person has stepped in, so Cara stays quiet until HANDOFF_RESUME_HOURS or /resume.
    await deps.store.updateConversation(conversation.id, { status: "handoff", handoffAt: deps.now().toISOString() });
    const message = await addMessage(deps, conversation.id, { role: "team", text: body.data.text, status: "pending" });
    const deliver = conversation.channel === "whatsapp" ? whatsAppDeliver(deps) : undefined;
    const sent = message ? await deliverMessage(deps, conversation, message, deliver) : false;
    if (!sent) {
      return void res.status(502).json({
        error: "Not delivered. On WhatsApp this happens when the guest last wrote more than 24 hours ago.",
      });
    }
    res.json({ sent: true });
  });

  router.post("/conversations/:id/resume", async (req, res) => {
    await deps.store.updateConversation(req.params.id, { status: "active", handoffAt: null });
    res.json({ resumed: true });
  });

  router.post("/calls", async (req, res) => {
    const body = callSchema.safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: "to is required" });
    const result = await startCall(deps, body.data.to);
    if (!result.ok) return void res.status(result.status).json({ error: result.error });
    res.status(201).json(result);
  });

  return router;
}
