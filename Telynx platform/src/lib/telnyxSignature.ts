import { createPublicKey, verify, type KeyObject } from "node:crypto";

const MAX_SKEW_SECONDS = 5 * 60;

const keyCache = new Map<string, KeyObject>();

function publicKeyFromBase64(publicKeyBase64: string): KeyObject {
  const cached = keyCache.get(publicKeyBase64);
  if (cached) return cached;

  const raw = Buffer.from(publicKeyBase64, "base64");
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
    format: "jwk",
  });
  keyCache.set(publicKeyBase64, key);
  return key;
}

/**
 * Verifies the `telnyx-signature-ed25519` header: an Ed25519 signature over
 * `${telnyx-timestamp}|${rawBody}` made with the account key shown in Mission Control.
 */
export function verifyTelnyxSignature(params: {
  rawBody: string;
  signature: string | undefined;
  timestamp: string | undefined;
  publicKey: string;
  nowMs?: number;
}): boolean {
  const { rawBody, signature, timestamp, publicKey } = params;
  if (!signature || !timestamp || !publicKey) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;

  const nowSeconds = (params.nowMs ?? Date.now()) / 1000;
  if (Math.abs(nowSeconds - ts) > MAX_SKEW_SECONDS) return false;

  try {
    return verify(
      null,
      Buffer.from(`${timestamp}|${rawBody}`, "utf-8"),
      publicKeyFromBase64(publicKey),
      Buffer.from(signature, "base64")
    );
  } catch {
    return false;
  }
}
