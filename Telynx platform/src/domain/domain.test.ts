import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEnv } from "../config/env.js";
import { CONTACT, EMAIL, knownGuest, caraSays, guestSays, PHONE, STAY, testDeps, testEnv } from "../testing/fakes.js";
import { bookingLink } from "./bookingLink.js";
import { handleCallEvent, startCall } from "./calls.js";
import { isClearYes } from "./confirmation.js";
import { createConversation, detectLanguage } from "./conversations.js";
import { decide, mayContact } from "./guard.js";
import { confirmEmailCode, requestEmailCode } from "./identity.js";
import { captureLead } from "./leads.js";
import { sendProposal } from "./proposal.js";
import { listRooms, priceRoom } from "./rooms.js";
import { dueByCheckIn, stayProblem } from "./stay.js";
import { bookTour, getTourSlots, tourDates } from "./tours.js";
import { cleanReply } from "./turn.js";

test("safe settings are the default, and production needs its secrets", () => {
  const env = parseEnv({});
  assert.equal(env.DRY_RUN, true);
  assert.equal(env.ALLOWLIST_ENABLED, true);
  assert.throws(() => parseEnv({ NODE_ENV: "production" }), /Missing configuration/);
  assert.throws(() => parseEnv({ PORT: "abc" }), /PORT/);
});

test("the allowlist needs every person and deal to be listed", () => {
  const env = testEnv();
  assert.equal(decide(env, { email: EMAIL, dealId: "9001" }).mode, "live");
  assert.equal(decide(env, { email: EMAIL, dealId: "1" }).mode, "blocked");
  assert.equal(decide(env, {}).mode, "blocked");
  assert.equal(decide(testEnv({ DRY_RUN: "true" }), { email: EMAIL }).mode, "simulate");
});

test("in dry run Cara only talks to listed people, even with the allowlist off", () => {
  const env = testEnv({ DRY_RUN: "true", ALLOWLIST_ENABLED: "false" });
  assert.equal(mayContact(env, { phone: PHONE }), true);
  assert.equal(mayContact(env, { phone: "+34699999999" }), false);
});

test("recognises a clear yes in both languages", () => {
  for (const text of ["Yes", "Sí, gracias", "ok!", "Perfecto, adelante", "Envíamelo por favor", "👍"]) {
    assert.equal(isClearYes(text), true, text);
  }
  for (const text of ["", "¿Sí?", "yes, but later", "no", "vale, pero cambia la fecha", "hmm", "don't send it", "yes ".repeat(60)]) {
    assert.equal(isClearYes(text), false, text);
  }
});

test("detects the language only when it is clear", () => {
  assert.equal(detectLanguage("Hola, ¿cuánto cuesta?"), "es");
  assert.equal(detectLanguage("How much is a room?"), "en");
  assert.equal(detectLanguage("ok"), null);
});

test("stay rules from the script", () => {
  const today = "2027-01-05";
  assert.equal(stayProblem(STAY, today), null);
  assert.match(stayProblem({ ...STAY, room: "the-standard", people: 2 }, today) ?? "", /1 guest at most/);
  assert.match(stayProblem({ ...STAY, room: "the-standard", checkOut: "2027-05-20" }, today) ?? "", /six months/);
  assert.match(stayProblem({ ...STAY, checkIn: "2027-01-07" }, today) ?? "", /2027-01-09/);
  assert.match(stayProblem({ ...STAY, checkOut: "2027-03-01" }, today) ?? "", /under 30 nights/);
  assert.match(stayProblem({ ...STAY, checkOut: "2028-02-19" }, today) ?? "", /11 months and 28 days/);
  assert.match(stayProblem({ ...STAY, room: "the-two-bedroom-2-1" }, today) ?? "", /June 1 and August 31/);
});

test("amount due by check-in for each payment plan", () => {
  const price = {
    securityDeposit: 1140,
    additionalPersonFee: 0,
    priceBreakdown: [366.43, 1140, 1140, 1140, 1140, 1140, 735.48].map((rent) => ({ rent, monthlyRate: 1140 })),
  };
  const due = (paymentOption: "monthly" | "3meses" | "6meses" | "completo") =>
    dueByCheckIn({ checkIn: "2027-02-20", nights: 181, paymentOption, price });
  assert.equal(due("completo"), 7941.91);
  assert.equal(due("monthly"), 2646.43);
  assert.equal(due("3meses"), 4926.43);
});

test("room tools never pass on IDs and hide internal numbers", async () => {
  const deps = testDeps();
  const rooms = await listRooms(deps, STAY.checkIn, STAY.checkOut, 2);
  assert.deepEqual((rooms.rooms as Array<{ name: string }>).map((entry) => entry.name), ["The Comfort"]);
  const price = await priceRoom(deps, STAY);
  assert.equal(price.monthlyRate, 1140);
  assert.equal("freeUnits" in price, false);
  assert.doesNotMatch(JSON.stringify(deps.calls.live), /sessionId|hubspot/i);
});

test("booking links carry the stay but no personal details", () => {
  const url = new URL(bookingLink(testEnv(), { ...STAY, language: "es" }));
  assert.equal(url.pathname, "/reservar/unidad");
  assert.equal(url.searchParams.get("sharingType"), "the-comfort");
  assert.equal(url.searchParams.has("email"), false);
});

test("replies lose payment links, unknown links and the session value", () => {
  const ref = "0f307a83-a4e9-4d88-8862-535f186d0569.abcdefghijklmnopqrstuvwxyz012345";
  const reply = cleanReply(`See https://episode.life/madrid/ or [pay](https://booking.episode.life/pago/x?token=1) or https://evil.example ${ref}`);
  assert.equal(reply, "See https://episode.life/madrid/ or pay or");
});

test("email codes: verified once, wrong ones are limited", async () => {
  const deps = testDeps();
  const chat = await createConversation(deps, { channel: "web", language: "en" });
  assert.equal(await requestEmailCode(deps, chat, EMAIL.toUpperCase(), "en"), "sent");
  const code = /code is (\d{6})/.exec(deps.calls.emails[0].text)![1];
  const wrong = code === "000000" ? "111111" : "000000";
  assert.equal((await confirmEmailCode(deps, chat, wrong)).status, "wrong_code");
  assert.equal((await confirmEmailCode(deps, chat, code)).status, "verified");
  assert.equal((await deps.store.getConversation(chat.id))?.identity?.contactId, CONTACT.id);
  assert.equal((await confirmEmailCode(deps, chat, code)).status, "expired");

  await requestEmailCode(deps, chat, EMAIL, "en");
  const second = /code is (\d{6})/.exec(deps.calls.emails[1].text)![1];
  for (let attempt = 0; attempt < 5; attempt += 1) await confirmEmailCode(deps, chat, second === "000000" ? "111111" : "000000");
  assert.equal((await confirmEmailCode(deps, chat, second)).status, "expired");
});

test("an unknown or unlisted email gets the same answer and no email", async () => {
  const deps = testDeps();
  const chat = await createConversation(deps, { channel: "web" });
  assert.equal(await requestEmailCode(deps, chat, "stranger@example.com", "en"), "sent");
  assert.equal(deps.calls.emails.length, 0);
});

test("proposals: sent once, with the amount due by check-in", async () => {
  const deps = testDeps();
  const guest = await knownGuest(deps);
  assert.equal((await sendProposal(deps, guest, STAY, "completo")).status, "sent");
  assert.equal((await sendProposal(deps, guest, STAY, "completo")).status, "already_sent");
  assert.equal(deps.calls.proposals.length, 1);
  assert.equal(deps.calls.proposals[0].amountDueBeforeCheckIn, 7941.91);
  assert.equal(deps.calls.proposals[0].tenantEmail, EMAIL);
  const card = deps.store.messages.find((message) => message.role === "card")?.card;
  assert.equal(card?.type === "file" && card.filename, "Episode_The_Carabanchel_Ana_Garcia_2027-02-20_Proposal.pdf");
});

test("proposals: nothing in dry run, and only for verified guests", async () => {
  const deps = testDeps({ DRY_RUN: "true" });
  const guest = await knownGuest(deps);
  assert.equal((await sendProposal(deps, guest, STAY)).status, "simulated");
  assert.equal((await sendProposal(deps, { ...guest, identity: null }, STAY)).status, "identity_needed");
  assert.equal(deps.calls.proposals.length, 0);
  assert.equal(deps.store.files.size, 0);
});

const MONDAY_10 = "2027-01-11T09:00:00Z";
const MONDAY_16 = "2027-01-11T15:00:00Z";

test("tours: only valid days and the asked time of day are offered", async () => {
  const deps = testDeps();
  assert.deepEqual(tourDates(new Date("2027-01-05T10:00:00Z")).slice(0, 2), ["2027-01-06", "2027-01-11"]);
  deps.world.slots = [MONDAY_10, MONDAY_16, "2027-01-12T15:00:00Z", "2027-01-06T08:00:00Z"].map((startTime) => ({
    startTime,
    durationMinutes: 30,
  }));
  const guest = await knownGuest(deps);
  const afternoon = await getTourSlots(deps, guest, { tourType: "virtual", timeOfDay: "afternoon" });
  assert.deepEqual((afternoon.slots as Array<{ startTime: string }>).map((slot) => slot.startTime), [MONDAY_16]);
  const early = await getTourSlots(deps, guest, { tourType: "virtual", timeOfDay: "any", checkIn: "2027-01-06" });
  assert.deepEqual(early.slots, []);
});

test("tours: booked only for an offered time and after a yes", async () => {
  const deps = testDeps();
  deps.world.slots = [{ startTime: MONDAY_16, durationMinutes: 30 }];
  const guest = await knownGuest(deps);
  const input = { tourType: "virtual" as const, startTime: MONDAY_16, guestConfirmed: true };
  assert.equal((await bookTour(deps, guest, input)).status, "unknown_slot");
  await getTourSlots(deps, guest, { tourType: "virtual", timeOfDay: "any" });
  assert.equal((await bookTour(deps, guest, input)).status, "not_confirmed");
  await caraSays(deps, guest, "Should I book Monday at 16:00?");
  await guestSays(deps, guest, "Yes please");
  assert.equal((await bookTour(deps, guest, input)).status, "booked");
  assert.equal((await bookTour(deps, guest, input)).status, "already_requested");
  const booked = deps.calls.live.filter((call) => call.tool === "book_tour");
  assert.equal(booked.length, 1);
  assert.equal(booked[0].args.email, EMAIL);
});

test("tours: an unclear result is passed to the team, not repeated", async () => {
  const deps = testDeps();
  deps.world.slots = [{ startTime: MONDAY_16, durationMinutes: 30 }];
  deps.world.bookTour = { ok: false, error: "timeout", uncertain: true };
  const guest = await knownGuest(deps);
  await getTourSlots(deps, guest, { tourType: "virtual", timeOfDay: "any" });
  await caraSays(deps, guest);
  await guestSays(deps, guest, "yes");
  const input = { tourType: "virtual" as const, startTime: MONDAY_16, guestConfirmed: true };
  assert.equal((await bookTour(deps, guest, input)).status, "unknown");
  assert.equal(deps.calls.emails.length, 1);
});

test("leads are saved once and the team is told", async () => {
  const deps = testDeps();
  const chat = await createConversation(deps, { channel: "web" });
  assert.equal((await captureLead(deps, chat, { firstName: "Luis" })).success, false);
  const lead = { firstName: "Luis", email: "luis@example.com" };
  await captureLead(deps, chat, lead);
  await captureLead(deps, chat, lead);
  assert.equal(deps.store.leads.length, 1);
  assert.equal(deps.calls.emails.length, 1);
});

test("calls: only listed numbers are called or answered", async () => {
  const deps = testDeps();
  assert.equal((await startCall(deps, "+34699999999")).ok, false);
  assert.equal((await startCall(deps, PHONE)).ok, true);
  assert.deepEqual(deps.calls.dialed, [PHONE]);

  const incoming = (from: string, id: string) =>
    handleCallEvent(deps, "call.initiated", { direction: "incoming", from, call_control_id: id });
  await incoming("+34699999999", "c1");
  await incoming(PHONE, "c2");
  await incoming(PHONE, "c2");
  assert.deepEqual(deps.calls.rejected, ["c1"]);
  assert.deepEqual(deps.calls.answered, ["c2"]);
});
