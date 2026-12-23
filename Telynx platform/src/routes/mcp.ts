import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router } from "express";
import type { Deps } from "../deps.js";
import { requireBearer } from "../lib/bearer.js";
import { buildMcpServer, type ToolSet } from "../mcp/tools.js";

/** Two addresses, so the phone assistant never even sees the proposal and payment tools. */
export function mcpRoutes(deps: Deps): Router {
  const router = Router();
  router.use(requireBearer(deps.env, "TELNYX_MCP_SECRET"));

  for (const set of ["chat", "voice"] satisfies ToolSet[]) {
    router.post(`/${set}`, async (req, res) => {
      const server = buildMcpServer(deps, set);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });
    router.all(`/${set}`, (_req, res) => {
      res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
    });
  }
  return router;
}
