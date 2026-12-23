import { createDeps } from "../src/deps.js";
import { addDays, madridDate } from "../src/lib/dates.js";
import { loadEnv, run, say } from "./lib/cli.js";

/** Read-only checks of the connected services. Sends, books and changes nothing. */
run(async () => {
  const env = loadEnv();
  const deps = createDeps(env);
  let failed = 0;
  const report = (name: string, ok: boolean | null, detail = ""): void => {
    if (ok === false) failed += 1;
    say(`${ok === null ? "SKIP" : ok ? "OK  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  };

  say(`DRY_RUN=${env.DRY_RUN} ALLOWLIST_ENABLED=${env.ALLOWLIST_ENABLED}\n`);
  const checkIn = addDays(madridDate(new Date()), 60);
  const checkOut = addDays(checkIn, 60);

  const price = await deps.booking.calculatePrice({
    roomTypeId: "the-comfort",
    checkInDate: checkIn,
    checkOutDate: checkOut,
    numberOfPeople: 1,
    paymentOption: "completo",
  });
  report("Booking site price", price.ok, price.ok ? `${price.data?.precioMensualDisplay ?? "-"} euros a month` : price.error);

  if (deps.live.configured) {
    const rooms = await deps.live.call("list_selectable_room_types", { checkIn, checkOut });
    report("Live room tools", rooms.ok, rooms.ok ? "" : rooms.error);
  } else report("Live room tools", null, "LIVE_MCP_SECRET is not set");

  if (deps.hubspot.configured) {
    const contact = await deps.hubspot.findContactByEmail("nobody@example.invalid");
    report("HubSpot", contact.status !== "error");
  } else report("HubSpot", null, "HUBSPOT_ACCESS_TOKEN is not set");

  if (deps.store.kind === "supabase") {
    const ok = await deps.store.listConversations(1).then(
      () => true,
      () => false
    );
    report("Supabase tables", ok, ok ? "" : "run supabase/migrations/20261223_telnyx_platform.sql");
  } else report("Supabase tables", null, "SUPABASE_URL is not set");

  report("Email", deps.mailer.configured ? true : null, deps.mailer.configured ? "configured, not tested" : "SMTP is not set");

  if (deps.telnyx.configured && env.TELNYX_CHAT_ASSISTANT_ID) {
    const created = await deps.telnyx.createConversation("smoke test", { source: "telynx-platform-smoke" });
    const answer = created.data
      ? await deps.telnyx.chat(env.TELNYX_CHAT_ASSISTANT_ID, created.data.id, "Hello, who are you?")
      : null;
    report("Telnyx chat assistant", Boolean(answer?.ok && answer.data?.content), answer?.data?.content ?? created.error);
  } else report("Telnyx chat assistant", null, "TELNYX_API_KEY or TELNYX_CHAT_ASSISTANT_ID is not set");

  if (failed > 0) throw new Error(`${failed} check(s) failed.`);
});
