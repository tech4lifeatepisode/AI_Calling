import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { z } from "zod";

const assistantSchema = z.object({
  name: z.string().min(1),
  script: z.string().min(1),
  leaveOutSections: z.array(z.number().int().positive()),
  overlays: z.array(z.string().min(1)),
});
const registrySchema = z.object({
  scriptsFolder: z.string().min(1),
  assistants: z.object({ chat: assistantSchema, voice: assistantSchema }),
  notUsed: z.array(z.string()),
});

export type AssistantKey = "chat" | "voice";
export type Registry = z.infer<typeof registrySchema>;

/** Values this service fills in. Anything else in braces is a leftover from Retell. */
const KNOWN_VARIABLES = new Set([
  "today_madrid",
  "session_ref",
  "channel",
  "language",
  "page",
  "guest_known",
  "guest_first_name",
  "call_direction",
]);

export function loadRegistry(root: string): Registry {
  return registrySchema.parse(JSON.parse(readFileSync(join(root, "config/scripts.json"), "utf-8")));
}

/** Leaves out numbered top-level sections, such as "# 5. Voicemail". */
export function dropSections(script: string, numbers: number[]): string {
  const parts = script.replaceAll("\r\n", "\n").split(/^(?=# \d+\.)/m);
  return parts
    .filter((part) => {
      const number = /^# (\d+)\./.exec(part)?.[1];
      return !number || !numbers.includes(Number(number));
    })
    .join("");
}

/** Lines with Retell values such as {{call_id}} would confuse the assistant, so they are removed. */
export function dropRetellLines(script: string): string {
  return script
    .split("\n")
    .filter((line) => !line.includes("{{"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

export function looksCutOff(script: string): boolean {
  const lastLine = script.trimEnd().split("\n").at(-1)?.trim() ?? "";
  const openBold = (lastLine.match(/\*\*/g)?.length ?? 0) % 2 === 1;
  return openBold || !/[.!?)"”*\-|]$/.test(lastLine);
}

export interface Composed {
  name: string;
  instructions: string;
  warnings: string[];
}

export function composeAssistant(root: string, registry: Registry, key: AssistantKey): Composed {
  const entry = registry.assistants[key];
  const script = readFileSync(join(root, registry.scriptsFolder, entry.script), "utf-8");
  const overlays = entry.overlays.map((file) => readFileSync(join(root, file), "utf-8").trim());
  const warnings: string[] = [];

  const missing = entry.leaveOutSections.filter((number) => !new RegExp(`^# ${number}\\.`, "m").test(script));
  if (missing.length > 0) {
    warnings.push(`Sections ${missing.join(", ")} are not in the script. Check leaveOutSections in config/scripts.json.`);
  }
  if (looksCutOff(script)) warnings.push(`${entry.script} seems to be cut off at the end.`);

  const instructions = [
    ...overlays,
    "# Script\n\nThe rules above win whenever they differ from this script.",
    dropRetellLines(dropSections(script, entry.leaveOutSections)).trim(),
    "# Reminder\n\nThe rules at the start win over the script: allowed words, prices only from tools, session_ref on every tool call, and no booking, proposal or payment without a clear yes.",
  ].join("\n\n---\n\n");

  const unknown = [...instructions.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)]
    .map((match) => match[1])
    .filter((name) => !KNOWN_VARIABLES.has(name));
  if (unknown.length > 0) throw new Error(`Unknown values in the prompt: ${[...new Set(unknown)].join(", ")}`);
  return { name: entry.name, instructions, warnings };
}

export function listFiles(folder: string, extensions: RegExp): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && extensions.test(entry.name))
    .map((entry) => relative(folder, resolve(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .sort();
}

/** Scripts in the folder that no assistant uses and that are not marked as unused. */
export function unregisteredScripts(root: string, registry: Registry): string[] {
  const known = new Set([...Object.values(registry.assistants).map((entry) => entry.script), ...registry.notUsed]);
  return listFiles(join(root, registry.scriptsFolder), /\.(txt|md)$/i).filter((file) => !known.has(file));
}
