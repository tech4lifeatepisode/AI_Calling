import assert from "node:assert/strict";
import { test } from "node:test";
import { PHONE, testDeps } from "../testing/fakes.js";
import { addCard, addMessage } from "./conversations.js";
import { handOff } from "./handoff.js";
import { handleInbound, parseInbound, recoverUnanswered } from "./whatsapp.js";

const inbound = (id: string, text: string | null = "Hello, how much is a room?", from = PHONE) => ({ id, from, text });
const texts = (deps: ReturnType<typeof testDeps>) =>
  deps.calls.whatsapp.map(({ message }) => (message.type === "text" ? message.text.body : message.type));

test("reads WhatsApp messages and ignores edits and outgoing ones", () => {
  const payload = {
    id: "m1",
    type: "WHATSAPP",
    direction: "inbound",
    from: { phone_number: PHONE },
    body: { from: PHONE.slice(1), type: "text", text: { body: " Hi " } },
  };
  assert.deepEqual(parseInbound(payload), { id: "m1", from: PHONE, text: "Hi" });
  assert.equal(parseInbound({ ...payload, body: { ...payload.body, type: "edit" } }), null);
  assert.equal(parseInbound({ ...payload, direction: "outbound" }), null);
  assert.equal(parseInbound({ ...payload, body: { type: "image", from: PHONE } })?.text, null);
  assert.equal(parseInbound({ ...payload, from: {}, body: { type: "text", from_user_id: "ES.123" } })?.from, "ES.123");
});

test("answers a listed guest and recognises them", async () => {
  const deps = testDeps();
  await handleInbound(deps, inbound("m1"));
  assert.deepEqual(texts(deps), ["Hello"]);
  const [conversation] = [...deps.store.conversations.values()];
  assert.equal(conversation.identity?.method, "whatsapp_number");
  assert.equal(conversation.language, "en");
});

test("ignores numbers that are not listed", async () => {
  const deps = testDeps();
  await handleInbound(deps, inbound("m1", "Hi", "+34699999999"));
  assert.equal(deps.calls.chat.length, 0);
  assert.equal(deps.store.conversations.size, 0);
});

test("the same webhook twice gives one answer", async () => {
  const deps = testDeps();
  await Promise.all([handleInbound(deps, inbound("m1")), handleInbound(deps, inbound("m1"))]);
  assert.equal(deps.calls.chat.length, 1);
  assert.equal(deps.store.conversations.size, 1);
});

test("quick messages are answered in order, without crossed replies", async () => {
  const deps = testDeps();
  let running = 0;
  deps.world.reply = async (content) => {
    running += 1;
    assert.equal(running, 1);
    await new Promise((done) => setTimeout(done, 5));
    running -= 1;
    return `Answer to ${content.split("\n").length}`;
  };
  await Promise.all(["a", "b", "c"].map((id) => handleInbound(deps, inbound(id))));
  assert.equal(deps.calls.chat.join("\n").split("\n").length, 3);
  assert.equal(deps.store.messages.filter((message) => message.status === "received").length, 0);
});

test("buttons follow the text they belong to", async () => {
  const deps = testDeps();
  deps.world.reply = async () => {
    const [conversation] = [...deps.store.conversations.values()];
    await addCard(deps, conversation.id, { type: "link", label: "Pay now", url: "https://booking.episode.life/pago/x", text: "Payment link" });
    return "Here it is.";
  };
  await handleInbound(deps, inbound("m1"));
  assert.deepEqual(texts(deps), ["Here it is.", "interactive"]);
});

test("a failed assistant gives an apology and tells the team", async () => {
  const deps = testDeps();
  deps.world.reply = () => null;
  await handleInbound(deps, inbound("m1"));
  assert.match(texts(deps)[0], /technical problem/);
  assert.equal(deps.calls.emails.length, 1);
});

test("Cara stays quiet while a person handles the chat, then comes back", async () => {
  const deps = testDeps();
  await handleInbound(deps, inbound("m1"));
  const [conversation] = [...deps.store.conversations.values()];
  await handOff(deps, conversation, { reason: "Asked for a person", pauseAssistant: true });
  await handleInbound(deps, inbound("m2"));
  assert.equal(deps.calls.chat.length, 1);
  await deps.store.updateConversation(conversation.id, { handoffAt: "2027-01-01T00:00:00.000Z" });
  await handleInbound(deps, inbound("m3"));
  assert.equal(deps.calls.chat.length, 2);
});

test("messages waiting at a restart are answered", async () => {
  const deps = testDeps();
  await handleInbound(deps, inbound("m1"));
  const [conversation] = [...deps.store.conversations.values()];
  await addMessage(deps, conversation.id, { role: "guest", text: "Still there?", status: "received" });
  await recoverUnanswered(deps);
  assert.equal(deps.calls.chat.at(-1), "Still there?");
});
