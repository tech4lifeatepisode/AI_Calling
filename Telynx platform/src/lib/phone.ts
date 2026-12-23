const E164_RE = /^\+[1-9]\d{6,14}$/;

/** Formats a number as +countrycode… A 9-digit number without a prefix is read as Spanish. */
export function toE164(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, "");
  let result: string;
  if (trimmed.startsWith("+")) result = `+${digits}`;
  else if (digits.startsWith("00")) result = `+${digits.slice(2)}`;
  else if (digits.length === 9) result = `+34${digits}`;
  else result = `+${digits}`;
  return E164_RE.test(result) ? result : null;
}

/** WhatsApp users who hide their number appear as an id such as "US.1349…", not a phone. */
export function isE164(value: string | null | undefined): value is string {
  return typeof value === "string" && E164_RE.test(value);
}

/** Exact match on the full international number. Never matches on the last digits only. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = toE164(a);
  return left !== null && left === toE164(b);
}
