import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { dropRetellLines, dropSections, loadRegistry, looksCutOff } from "./compose.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

test("leaves out only the listed sections", () => {
  const script = "Intro\n# 1. One\na\n## Sub\nb\n# 2. Two\nc\n# 10. Ten\nd";
  assert.equal(dropSections(script, [1]), "Intro\n# 2. Two\nc\n# 10. Ten\nd");
});

test("removes lines with Retell values", () => {
  assert.equal(dropRetellLines("a\n`sessionId: {{call_id}}`\nb"), "a\nb");
});

test("notices a script that stops halfway", () => {
  assert.equal(looksCutOff("Done.\n\n**Never claim it until `book_tour`"), true);
  assert.equal(looksCutOff("**All good.**\n"), false);
});

test("the settings and knowledge files are complete", () => {
  const registry = loadRegistry(ROOT);
  assert.notEqual(registry.assistants.chat.name, registry.assistants.voice.name);
  const knowledge = JSON.parse(readFileSync(join(ROOT, "config/knowledge.json"), "utf-8")) as { upload: string[] };
  const text = knowledge.upload.map((file) => readFileSync(join(ROOT, file), "utf-8")).join("\n");
  assert.doesNotMatch(text, /barcelona|studios|studio (standard|comfort|rooftop)|apartment|3\.25/i);
  assert.doesNotMatch(readFileSync(join(ROOT, "knowledge/rooms.md"), "utf-8"), /€|\d+ euros/);
});
