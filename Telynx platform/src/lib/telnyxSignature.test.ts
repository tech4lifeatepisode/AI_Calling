import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyTelnyxSignature } from "./telnyxSignature.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeyBase64 = Buffer.from(publicKey.export({ format: "jwk" }).x ?? "", "base64url").toString(
  "base64"
);

function signBody(rawBody: string, timestamp: string): string {
  return sign(null, Buffer.from(`${timestamp}|${rawBody}`), privateKey).toString("base64");
}

describe("verifyTelnyxSignature", () => {
  const rawBody = JSON.stringify({ data: { event_type: "call.hangup" } });
  const nowMs = 1_800_000_000_000;
  const timestamp = String(nowMs / 1000);

  it("accepts a valid signature", () => {
    assert.equal(
      verifyTelnyxSignature({
        rawBody,
        timestamp,
        signature: signBody(rawBody, timestamp),
        publicKey: publicKeyBase64,
        nowMs,
      }),
      true
    );
  });

  it("rejects a tampered body", () => {
    assert.equal(
      verifyTelnyxSignature({
        rawBody: rawBody.replace("hangup", "answered"),
        timestamp,
        signature: signBody(rawBody, timestamp),
        publicKey: publicKeyBase64,
        nowMs,
      }),
      false
    );
  });

  it("rejects stale timestamps", () => {
    assert.equal(
      verifyTelnyxSignature({
        rawBody,
        timestamp,
        signature: signBody(rawBody, timestamp),
        publicKey: publicKeyBase64,
        nowMs: nowMs + 10 * 60 * 1000,
      }),
      false
    );
  });

  it("rejects missing headers", () => {
    assert.equal(
      verifyTelnyxSignature({ rawBody, timestamp: undefined, signature: "x", publicKey: publicKeyBase64 }),
      false
    );
  });
});
