import type { Env } from "../config/env.js";
import { requestJson, type FetchLike } from "../lib/http.js";

export type LiveToolName =
  | "list_selectable_room_types"
  | "check_room_availability"
  | "get_room_pricing"
  | "get_tour_availability"
  | "book_tour";

export type LiveToolResult =
  | { ok: true; data: Record<string, unknown> }
  /** `uncertain`: no clear answer arrived, so the action may still have happened. */
  | { ok: false; error: string; uncertain: boolean };

export interface LiveMcpClient {
  readonly configured: boolean;
  call(tool: LiveToolName, args: Record<string, unknown>): Promise<LiveToolResult>;
}

interface JsonRpcResponse {
  result?: {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type: string; text?: string }>;
  };
  error?: { message?: string };
}

export function createLiveMcpClient(env: Env, fetchImpl: FetchLike): LiveMcpClient {
  let id = 0;
  return {
    configured: Boolean(env.LIVE_MCP_SECRET),
    async call(tool, args) {
      if (!env.LIVE_MCP_SECRET) {
        return { ok: false, error: "LIVE_MCP_SECRET is not configured", uncertain: false };
      }
      const response = await requestJson<JsonRpcResponse>(fetchImpl, {
        service: "Live MCP",
        url: env.LIVE_MCP_URL,
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.LIVE_MCP_SECRET}`,
          Accept: "application/json, text/event-stream",
        },
        body: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: tool, arguments: args } },
        timeoutMs: 45_000,
      });
      if (!response.ok) {
        const uncertain = response.status === 0 || response.status >= 500;
        return { ok: false, error: response.error ?? "Live MCP request failed", uncertain };
      }

      const { result, error } = response.data ?? {};
      if (error || !result || result.isError) {
        return {
          ok: false,
          error: error?.message ?? result?.content?.[0]?.text ?? "The tool returned no result",
          uncertain: !error && !result,
        };
      }
      if (result.structuredContent) return { ok: true, data: result.structuredContent };
      try {
        return { ok: true, data: JSON.parse(result.content?.[0]?.text ?? "") as Record<string, unknown> };
      } catch {
        return { ok: false, error: "The tool returned an unreadable result", uncertain: true };
      }
    },
  };
}
