export type StayKind = "short" | "mid" | "long" | "other";

const STAY_PRODUCT_LABEL: Record<"short" | "mid" | "long", string> = {
  short: "Short-Term Stays",
  mid: "Mid-Term Stays",
  long: "Long-Term Stays",
};

export interface MewsRate {
  Id?: string;
  Name?: string;
  IsActive?: boolean;
  Names?: Record<string, string>;
}

export interface PickedRate {
  id: string;
  name: string;
  match: "year_quarter" | "quarter_only" | "loose";
}

export function calendarQuarterFromCheckIn(checkIn: string): { year: number | null; quarter: number | null } {
  const match = String(checkIn).trim().split("T")[0]?.match(/^(\d{4})-(\d{2})-/);
  if (!match) return { year: null, quarter: null };
  const year = Number(match[1]);
  const month = Number(match[2]);
  return { year, quarter: Math.ceil(month / 3) };
}

export function rateDisplayName(rate: MewsRate): string {
  const names = rate.Names ?? {};
  const fromMap =
    names["en-US"] ||
    names["es-ES"] ||
    names.en ||
    Object.values(names).find((value) => value && String(value).trim());
  return String(fromMap || rate.Name || "").trim();
}

function normalizeRateName(name: string): string {
  return String(name || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** Active rate for the check-in quarter only. The stay does not reprice when it crosses a quarter. */
export function pickQuarterlyRate(
  rates: MewsRate[],
  checkIn: string,
  stayKind: "short" | "mid" | "long"
): PickedRate | null {
  const product = STAY_PRODUCT_LABEL[stayKind];
  const { year, quarter } = calendarQuarterFromCheckIn(checkIn);
  if (!year || !quarter) return null;

  const active = (rates || []).filter((rate) => rate.IsActive !== false && rate.Id);
  const withYear = `q${quarter} ${year} ${product.toLowerCase()}`;
  const withoutYear = `q${quarter} ${product.toLowerCase()}`;

  const exact = active.find((rate) => normalizeRateName(rateDisplayName(rate)) === withYear);
  if (exact?.Id) return { id: exact.Id, name: rateDisplayName(exact), match: "year_quarter" };

  const quarterOnly = active.find((rate) => normalizeRateName(rateDisplayName(rate)) === withoutYear);
  if (quarterOnly?.Id) {
    return { id: quarterOnly.Id, name: rateDisplayName(quarterOnly), match: "quarter_only" };
  }

  const looseToken = product.toLowerCase().replace("-term stays", "");
  const loose = active.find((rate) => {
    const name = normalizeRateName(rateDisplayName(rate));
    return name.includes(`q${quarter}`) && name.includes(String(year)) && name.includes(looseToken);
  });
  if (loose?.Id) return { id: loose.Id, name: rateDisplayName(loose), match: "loose" };

  return null;
}
