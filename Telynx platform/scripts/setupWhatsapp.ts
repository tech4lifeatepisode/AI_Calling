import { APPLY, loadEnv, requireHttps, run, say, telnyx } from "./lib/cli.js";

interface Profile {
  data: { id: string; name?: string; webhook_url?: string | null };
}

/** Points the number's messaging profile at this service. Shows the current address first. */
run(async () => {
  const env = loadEnv(["TELNYX_API_KEY", "TELNYX_MESSAGING_PROFILE_ID"]);
  const path = `/messaging_profiles/${env.TELNYX_MESSAGING_PROFILE_ID}`;
  const { data } = await telnyx<Profile>(env, "GET", path);
  const wanted = `${env.PUBLIC_BASE_URL}/webhooks/telnyx/messages`;

  say(`Messaging profile: ${data.name ?? data.id}`);
  say(`  Messages go to now: ${data.webhook_url || "nowhere"}`);
  say(`  After the change:   ${wanted}`);
  if (data.webhook_url === wanted) return say("\nAlready set. Nothing to do.");
  if (!APPLY) {
    say("\nPreview only. If another system uses this profile, it stops getting messages.");
    say("To change it: npm run setup:whatsapp -- --apply");
    return;
  }

  requireHttps(env);
  await telnyx(env, "PATCH", path, { webhook_url: wanted, webhook_api_version: "2" });
  say("\nDone. Write to the WhatsApp number from a phone in ALLOWED_PHONES to test it.");
  if (data.webhook_url) say(`To undo it, set the profile's webhook back to: ${data.webhook_url}`);
});
