import type { Env } from "../config/env.js";
import { requestJson, type FetchLike, type HttpResult } from "../lib/http.js";

const CHAT_TIMEOUT_MS = 90_000;
const WHATSAPP_BODY_MAX = 4096;
const CTA_BODY_MAX = 1024;
const CTA_LABEL_MAX = 20;

export type WhatsAppMessage =
  | { type: "text"; text: { body: string; preview_url: boolean } }
  | { type: "document"; document: { link: string; caption: string; filename: string } }
  | {
      type: "interactive";
      interactive: {
        type: "cta_url";
        body: { text: string };
        action: { name: "cta_url"; parameters: { display_text: string; url: string } };
      };
    };

export interface TelnyxClient {
  readonly configured: boolean;
  createConversation(name: string, metadata: Record<string, string>): Promise<HttpResult<{ id: string }>>;
  chat(assistantId: string, conversationId: string, content: string): Promise<HttpResult<{ content: string }>>;
  sendWhatsApp(to: string, message: WhatsAppMessage): Promise<HttpResult<{ data: { id: string } }>>;
  dial(input: { to: string; assistantId: string; clientState: string; dynamicVariables: Record<string, string> }): Promise<
    HttpResult<{ data: { call_control_id: string; call_session_id?: string } }>
  >;
  answer(input: { callControlId: string; assistantId: string; clientState: string; dynamicVariables: Record<string, string> }): Promise<
    HttpResult<unknown>
  >;
  reject(callControlId: string): Promise<HttpResult<unknown>>;
}

export function createTelnyxClient(env: Env, fetchImpl: FetchLike): TelnyxClient {
  const call = <T>(method: string, path: string, body?: unknown, timeoutMs?: number) =>
    requestJson<T>(fetchImpl, {
      service: "Telnyx",
      url: `${env.TELNYX_API_BASE}${path}`,
      method,
      headers: { Authorization: `Bearer ${env.TELNYX_API_KEY ?? ""}` },
      body,
      timeoutMs,
    });
  const webhookUrl = `${env.PUBLIC_BASE_URL}/webhooks/telnyx/calls`;

  return {
    configured: Boolean(env.TELNYX_API_KEY),

    async createConversation(name, metadata) {
      const result = await call<{ id?: string; data?: { id: string } }>("POST", "/ai/conversations", { name, metadata });
      const id = result.data?.id ?? result.data?.data?.id;
      if (!result.ok || !id) return { ...result, ok: false, data: null };
      return { ok: true, status: result.status, data: { id } };
    },

    chat: (assistantId, conversationId, content) =>
      call(
        "POST",
        `/ai/assistants/${encodeURIComponent(assistantId)}/chat`,
        { content, conversation_id: conversationId },
        CHAT_TIMEOUT_MS
      ),

    sendWhatsApp: (to, message) =>
      call("POST", "/messages/whatsapp", { from: env.TELNYX_WHATSAPP_NUMBER, to, whatsapp_message: message }),

    dial: (input) =>
      call("POST", "/calls", {
        to: input.to,
        from: env.TELNYX_FROM_NUMBER,
        connection_id: env.TELNYX_CALL_CONTROL_APP_ID,
        assistant: { id: input.assistantId, dynamic_variables: input.dynamicVariables },
        client_state: input.clientState,
        webhook_url: webhookUrl,
        timeout_secs: 40,
        time_limit_secs: 1200,
      }),

    answer: (input) =>
      call("POST", `/calls/${encodeURIComponent(input.callControlId)}/actions/answer`, {
        assistant: { id: input.assistantId, dynamic_variables: input.dynamicVariables },
        client_state: input.clientState,
        webhook_url: webhookUrl,
      }),

    reject: (callControlId) =>
      call("POST", `/calls/${encodeURIComponent(callControlId)}/actions/reject`, { cause: "CALL_REJECTED" }),
  };
}

/** WhatsApp uses *bold* and has no markdown links or headings. */
export function toWhatsAppText(markdown: string): string {
  return markdown
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_match, label: string, link: string) =>
      label === link ? link : `${label}: ${link}`
    )
    .replace(/\*\*([^*\n]+)\*\*/g, "*$1*")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .trim();
}

export function splitWhatsAppText(text: string, max = WHATSAPP_BODY_MAX): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const slice = rest.slice(0, max);
    const breakAt = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(". ") + 1, slice.lastIndexOf(" "));
    const cut = breakAt > max / 2 ? breakAt : max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export function linkMessage(text: string, label: string, url: string): WhatsAppMessage {
  return {
    type: "interactive",
    interactive: {
      type: "cta_url",
      body: { text: text.slice(0, CTA_BODY_MAX) },
      action: { name: "cta_url", parameters: { display_text: label.slice(0, CTA_LABEL_MAX), url } },
    },
  };
}

export function encodeClientState(state: Record<string, string>): string {
  return Buffer.from(JSON.stringify(state), "utf-8").toString("base64");
}

export function decodeClientState(value: unknown): Record<string, string> {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64").toString("utf-8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    );
  } catch {
    return {};
  }
}
