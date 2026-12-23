import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { secret, type Env } from "../src/config/env.js";
import { composeAssistant, loadRegistry, unregisteredScripts, type AssistantKey } from "../src/prompts/compose.js";
import { APPLY, loadEnv, requireHttps, ROOT, run, say, telnyx } from "./lib/cli.js";

const SECRET_NAME = "telynx_platform_mcp";
const KEYS: AssistantKey[] = ["chat", "voice"];

interface McpServer {
  id: string;
  name: string;
}

async function ensureSecret(env: Env): Promise<void> {
  const existing = await telnyx<{ data?: Array<{ id: string; identifier: string }> }>(
    env,
    "GET",
    "/integration_secrets?page[size]=250"
  );
  const found = existing.data?.find((entry) => entry.identifier === SECRET_NAME);
  // Telnyx cannot change a stored secret, so --new-secret replaces it after a key change.
  if (found && !process.argv.includes("--new-secret")) return;
  if (found) await telnyx(env, "DELETE", `/integration_secrets/${found.id}`);
  await telnyx(env, "POST", "/integration_secrets", {
    identifier: SECRET_NAME,
    type: "bearer",
    token: secret(env, "TELNYX_MCP_SECRET"),
  });
  say("Stored the tool password in Telnyx.");
}

async function ensureMcpServer(env: Env, key: AssistantKey, existing: McpServer[]): Promise<string> {
  const name = `telynx-platform-${key}`;
  const body = { name, type: "http", url: `${env.PUBLIC_BASE_URL}/mcp/${key}`, api_key_ref: SECRET_NAME };
  const found = existing.find((entry) => entry.name === name);
  if (found) {
    await telnyx(env, "PUT", `/ai/mcp_servers/${found.id}`, { ...body, id: found.id });
    return found.id;
  }
  return (await telnyx<McpServer>(env, "POST", "/ai/mcp_servers", body)).id;
}

function assistantBody(env: Env, key: AssistantKey, name: string, instructions: string, mcpId: string) {
  const retrieval = { type: "retrieval", retrieval: { bucket_ids: [env.TELNYX_KNOWLEDGE_BUCKET], max_num_results: 5 } };
  const shared = {
    name,
    instructions,
    ...(env.TELNYX_MODEL ? { model: env.TELNYX_MODEL } : {}),
    mcp_servers: [{ id: mcpId }],
    tags: ["telynx-platform"],
  };
  if (key === "chat") {
    return {
      ...shared,
      greeting: "",
      tools: [retrieval],
      dynamic_variables_webhook_url: `${env.PUBLIC_BASE_URL}/webhooks/telnyx/variables`,
      dynamic_variables_webhook_timeout_ms: 5000,
      dynamic_variables: { session_ref: "", channel: "web", language: "unknown", page: "", guest_known: "no", guest_first_name: "" },
    };
  }
  const hangup = { type: "hangup", hangup: { description: "Ends the call after saying goodbye, or at once for voicemail." } };
  return {
    ...shared,
    tools: [retrieval, hangup],
    enabled_features: ["telephony"],
    ...(env.TELNYX_VOICE ? { voice_settings: { voice: env.TELNYX_VOICE } } : {}),
    telephony_settings: {
      supports_unauthenticated_web_calls: false,
      time_limit_secs: 1200,
      user_idle_timeout_secs: 45,
      voicemail_detection: { on_voicemail_detected: { action: "stop_assistant" } },
    },
    dynamic_variables: { session_ref: "", call_direction: "outbound", guest_known: "no", guest_first_name: "" },
  };
}

run(async () => {
  const registry = loadRegistry(ROOT);
  const prompts = KEYS.map((key) => ({ key, ...composeAssistant(ROOT, registry, key) }));

  mkdirSync(join(ROOT, "build"), { recursive: true });
  for (const { key, name, instructions, warnings } of prompts) {
    writeFileSync(join(ROOT, `build/prompt-${key}.md`), instructions, "utf-8");
    say(`${name}: ${instructions.length.toLocaleString("en")} characters. Read it in build/prompt-${key}.md`);
    for (const warning of warnings) say(`  Warning: ${warning}`);
  }
  for (const file of unregisteredScripts(ROOT, registry)) say(`Not used by any assistant: ${file}`);

  if (!APPLY) {
    say("\nPreview only. Nothing changed in Telnyx. To update it: npm run sync:assistants -- --apply");
    return;
  }

  const env = loadEnv(["TELNYX_API_KEY"]);
  requireHttps(env);
  await ensureSecret(env);
  const servers = await telnyx<McpServer[]>(env, "GET", "/ai/mcp_servers?page[size]=100");
  const assistants = await telnyx<{ data: Array<{ id: string; name: string }> }>(env, "GET", "/ai/assistants");

  say("");
  for (const { key, name, instructions } of prompts) {
    const mcpId = await ensureMcpServer(env, key, servers);
    const configured = key === "chat" ? env.TELNYX_CHAT_ASSISTANT_ID : env.TELNYX_VOICE_ASSISTANT_ID;
    const id = configured ?? assistants.data.find((entry) => entry.name === name)?.id;
    const body = assistantBody(env, key, name, instructions, mcpId);
    const saved = await telnyx<{ id: string }>(env, "POST", id ? `/ai/assistants/${id}` : "/ai/assistants", body);
    say(`${id ? "Updated" : "Created"} ${name}`);
    say(`  TELNYX_${key.toUpperCase()}_ASSISTANT_ID=${saved.id}`);
  }
  say("\nAdd the two IDs above to .env and to Render.");
});
