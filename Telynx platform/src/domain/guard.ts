import type { Env } from "../config/env.js";
import { toE164 } from "../lib/phone.js";

export type Decision = { mode: "live" } | { mode: "simulate" } | { mode: "blocked"; reason: string };

export interface Target {
  phone?: string | null;
  email?: string | null;
  dealId?: string | null;
}

function phoneAllowed(env: Env, phone: string): boolean {
  const wanted = toE164(phone) ?? phone;
  return env.ALLOWED_PHONES.some((entry) => (toE164(entry) ?? entry) === wanted);
}

function emailAllowed(env: Env, email: string): boolean {
  return env.ALLOWED_EMAILS.some((entry) => entry.toLowerCase() === email.toLowerCase());
}

/** Every target that is given must be on its list, and at least one must be given. */
export function isAllowlisted(env: Env, target: Target): boolean {
  if (!env.ALLOWLIST_ENABLED) return true;
  const checks: boolean[] = [];
  if (target.phone) checks.push(phoneAllowed(env, target.phone));
  if (target.email) checks.push(emailAllowed(env, target.email));
  if (target.dealId) checks.push(env.ALLOWED_DEAL_IDS.includes(target.dealId));
  return checks.length > 0 && checks.every(Boolean);
}

/**
 * Who Cara may talk to: chat replies, email codes and test calls. While DRY_RUN is on this is always
 * limited to the listed people, even if the allowlist itself is switched off.
 */
export function mayContact(env: Env, target: Target): boolean {
  return isAllowlisted({ ...env, ALLOWLIST_ENABLED: env.ALLOWLIST_ENABLED || env.DRY_RUN }, target);
}

/** The one place that decides whether something with a real effect may happen. */
export function decide(env: Env, target: Target): Decision {
  if (env.DRY_RUN) return { mode: "simulate" };
  if (!isAllowlisted(env, target)) {
    return { mode: "blocked", reason: "This guest or deal is not on the test allowlist" };
  }
  return { mode: "live" };
}
