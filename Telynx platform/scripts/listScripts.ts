import { composeAssistant, loadRegistry, unregisteredScripts, type AssistantKey } from "../src/prompts/compose.js";
import { ROOT, run, say } from "./lib/cli.js";

run(async () => {
  const registry = loadRegistry(ROOT);
  for (const key of ["chat", "voice"] satisfies AssistantKey[]) {
    const composed = composeAssistant(ROOT, registry, key);
    say(`${composed.name}`);
    say(`  Script: ${registry.assistants[key].script}`);
    say(`  Prompt length: ${composed.instructions.length.toLocaleString("en")} characters`);
    for (const warning of composed.warnings) say(`  Warning: ${warning}`);
  }
  const unregistered = unregisteredScripts(ROOT, registry);
  if (unregistered.length > 0) {
    say("\nNot used by any assistant. Add them to config/scripts.json:");
    for (const file of unregistered) say(`  ${file}`);
  }
});
