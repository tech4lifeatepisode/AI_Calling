import assert from "node:assert/strict";
import { test } from "node:test";
import { caraSays, guestSays, knownGuest, STAY, testDeps, type TestDeps } from "../testing/fakes.js";
import { preparePaymentLink, sendPaymentLink } from "./paymentLink.js";

async function confirmed(deps: TestDeps, answer = "Yes, please send it") {
  const guest = await knownGuest(deps);
  const prepared = await preparePaymentLink(deps, guest, STAY, "completo");
  assert.equal(prepared.status, "waiting_for_confirmation");
  await caraSays(deps, guest);
  await guestSays(deps, guest, answer);
  return guest;
}
const cards = (deps: TestDeps) => deps.store.messages.filter((message) => message.role === "card");

test("sends one link with the server's deal and amounts after a clear yes", async () => {
  const deps = testDeps();
  const guest = await confirmed(deps);
  const result = await sendPaymentLink(deps, guest);
  assert.equal(result.status, "sent");
  assert.equal(deps.calls.generated.length, 1);
  assert.equal(deps.calls.generated[0].dealId, "9001");
  assert.deepEqual(deps.calls.generated[0].amounts, {
    securityDeposit: 1140,
    checkInAmount: 6801.91,
    monthlyRent: 1140,
    totalRent: 6801.91,
  });
  assert.equal(cards(deps).length, 1);
  assert.doesNotMatch(JSON.stringify(result), /secret-token/, "the assistant never sees the link");
});

test("shows the amounts the guest will pay", async () => {
  const deps = testDeps();
  const result = await preparePaymentLink(deps, await knownGuest(deps), STAY, "completo");
  assert.match(String(result.summary), /Deposit: €1,140\.00/);
  assert.match(String(result.summary), /Payment before check-in: €6,801\.91/);
});

test("a repeated call does not create a second link", async () => {
  const deps = testDeps();
  const guest = await confirmed(deps);
  const results = await Promise.all([sendPaymentLink(deps, guest), sendPaymentLink(deps, guest)]);
  assert.equal(results.filter((result) => result.status === "sent").length, 1);
  assert.equal((await sendPaymentLink(deps, guest)).status, "nothing_prepared");
  assert.equal(deps.calls.generated.length, 1);
});

test("nothing is sent without a clear yes", async () => {
  for (const answer of ["How much is the deposit?", "Yes but change it to July", "no", "Sí, pero mejor en marzo", "Is that right?"]) {
    const deps = testDeps();
    const guest = await confirmed(deps, answer);
    assert.equal((await sendPaymentLink(deps, guest)).status, "not_confirmed", answer);
    assert.equal(deps.calls.generated.length, 0);
  }
});

test("a yes from before the summary was shown does not count", async () => {
  const deps = testDeps();
  const guest = await knownGuest(deps);
  await guestSays(deps, guest, "yes");
  await preparePaymentLink(deps, guest, STAY, "completo");
  assert.equal((await sendPaymentLink(deps, guest)).status, "not_confirmed");
  await guestSays(deps, guest, "yes");
  assert.equal((await sendPaymentLink(deps, guest)).status, "not_confirmed");
});

test("dry run checks everything and creates nothing", async () => {
  const deps = testDeps({ DRY_RUN: "true" });
  const guest = await confirmed(deps);
  assert.equal((await sendPaymentLink(deps, guest)).status, "simulated");
  assert.equal(deps.calls.generated.length, 0);
  assert.equal(cards(deps).length, 0);
});

test("a deal that is not on the allowlist is blocked", async () => {
  const deps = testDeps({ ALLOWED_DEAL_IDS: "1" });
  const guest = await confirmed(deps);
  assert.equal((await sendPaymentLink(deps, guest)).status, "passed_to_team");
  assert.equal(deps.calls.generated.length, 0);
});

test("an unverified guest, a caller and an unclear deal get no link", async () => {
  const deps = testDeps();
  const guest = await knownGuest(deps);
  assert.equal((await preparePaymentLink(deps, { ...guest, identity: null }, STAY)).status, "identity_needed");
  const caller = { ...guest, identity: { ...guest.identity!, method: "caller_id" as const } };
  assert.equal((await preparePaymentLink(deps, caller, STAY)).status, "identity_needed");
  for (const deals of [0, 2]) {
    deps.world.deals = deals;
    assert.equal((await preparePaymentLink(deps, guest, STAY)).status, "passed_to_team");
  }
});

test("a deal with another person's email is refused", async () => {
  const deps = testDeps();
  deps.world.context.guest.email = "someone.else@example.com";
  assert.equal((await preparePaymentLink(deps, await knownGuest(deps), STAY)).status, "passed_to_team");
});

test("different prices on the two systems stop the link and tell the team", async () => {
  const deps = testDeps();
  deps.world.bookingRate = 1190;
  assert.equal((await preparePaymentLink(deps, await knownGuest(deps), STAY)).status, "passed_to_team");
  assert.equal(deps.calls.emails.length, 1);
});

test("a price change after the summary needs a new yes", async () => {
  const deps = testDeps();
  const guest = await confirmed(deps);
  deps.world.monthlyRate = deps.world.bookingRate = 1200;
  assert.equal((await sendPaymentLink(deps, guest)).status, "price_changed");
  assert.equal(deps.calls.generated.length, 0);
});

test("a link that does not match, or points elsewhere, is not shown", async () => {
  for (const link of [{ mode: "tarifa" as const }, { url: "https://evil.example/pay" }]) {
    const deps = testDeps();
    const guest = await confirmed(deps);
    deps.world.link = link;
    assert.equal((await sendPaymentLink(deps, guest)).status, "passed_to_team");
    assert.equal(cards(deps).length, 0);
  }
});

test("monthly payment links are off by default", async () => {
  const deps = testDeps();
  assert.equal((await preparePaymentLink(deps, await knownGuest(deps), STAY, "monthly")).status, "documents_needed");
});

test("a paid deposit only allows the same stay", async () => {
  const deps = testDeps();
  const guest = await knownGuest(deps);
  deps.world.context = {
    ...deps.world.context,
    mode: "tarifa",
    payments: { deposit: { paid: true }, rent: { paid: false } },
    stay: {
      unitType: STAY.room, checkIn: "2027-03-01", checkOut: STAY.checkOut, numberOfPeople: 1,
      paymentOption: "completo", promoCode: null, discountPercentage: null, selectedExtras: [],
    },
  };
  assert.equal((await preparePaymentLink(deps, guest, STAY, "completo")).status, "passed_to_team");
  deps.world.context.stay!.checkIn = STAY.checkIn;
  const prepared = await preparePaymentLink(deps, guest, STAY, "completo");
  assert.match(String(prepared.summary), /Deposit: already paid/);
});

test("the summary expires after 30 minutes", async () => {
  const deps = testDeps();
  const guest = await confirmed(deps);
  deps.tick(31 * 60 * 1000);
  assert.equal((await sendPaymentLink(deps, guest)).status, "nothing_prepared");
});
