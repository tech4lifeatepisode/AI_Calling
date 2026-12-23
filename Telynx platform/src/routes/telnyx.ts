import { Router, type Request, type RequestHandler } from "express";
import type { Deps } from "../deps.js";
import { handleCallEvent } from "../domain/calls.js";
import { promptVariables } from "../domain/turn.js";
import { handleInbound, parseInbound } from "../domain/whatsapp.js";
import { errorMessage, logger } from "../lib/logger.js";
import { verifyTelnyxSignature } from "../lib/telnyxSignature.js";

export interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

interface TelnyxEvent {
  event_type?: string;
  payload?: Record<string, unknown>;
}

function verified(deps: Deps): RequestHandler {
  return (req, res, next) => {
    const valid = verifyTelnyxSignature({
      rawBody: (req as RawBodyRequest).rawBody?.toString("utf-8") ?? "",
      signature: req.header("telnyx-signature-ed25519"),
      timestamp: req.header("telnyx-timestamp"),
      publicKey: deps.env.TELNYX_PUBLIC_KEY ?? "",
      nowMs: deps.now().getTime(),
    });
    if (valid) return next();
    logger.warn("Webhook rejected: the Telnyx signature is missing or wrong", { path: req.path });
    res.status(401).json({ error: "Invalid signature" });
  };
}

export function telnyxRoutes(deps: Deps): Router {
  const router = Router();
  router.use(verified(deps));

  /** Telnyx expects an answer within seconds, so the work continues after the reply. */
  const accept = (handle: (event: TelnyxEvent) => Promise<void>): RequestHandler => (req, res) => {
    res.status(200).json({ received: true });
    const event = ((req.body as { data?: TelnyxEvent } | undefined)?.data ?? {}) as TelnyxEvent;
    handle(event).catch((err: unknown) => {
      logger.error("Webhook processing failed", { event: event.event_type, error: errorMessage(err) });
    });
  };

  router.post(
    "/messages",
    accept(async ({ event_type, payload }) => {
      if (event_type === "message.received") {
        const inbound = parseInbound(payload ?? {});
        if (inbound) await handleInbound(deps, inbound);
      } else if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
        logger.warn("Telnyx reported a WhatsApp delivery problem", { errors: payload.errors });
      }
    })
  );

  router.post(
    "/calls",
    accept(({ event_type, payload }) => handleCallEvent(deps, event_type ?? "", payload ?? {}))
  );

  /** Telnyx asks for the prompt values at the start of each chat turn. */
  router.post("/variables", async (req, res) => {
    const payload = ((req.body as { data?: TelnyxEvent } | undefined)?.data?.payload ?? {}) as Record<string, unknown>;
    const id = payload.telnyx_conversation_id ?? payload.conversation_id;
    const conversation = typeof id === "string" ? await deps.store.getConversationByTelnyxId(id) : null;
    if (!conversation) logger.warn("Prompt values requested for an unknown conversation");
    res.json({ dynamic_variables: conversation ? promptVariables(deps, conversation) : {} });
  });

  return router;
}
