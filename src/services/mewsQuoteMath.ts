import { addDays, nightsBetween } from "./dateUtils.js";
import type { StayKind } from "./mewsQuarterlyRates.js";

export const MIN_STAY_NIGHTS = 30;
export const MAX_STAY_NIGHTS = 363;
export const CHECKIN_BUFFER_DAYS = 4;
export const SECOND_PERSON_MONTHLY_FEE = 100;

const SECOND_PERSON_SLUGS = new Set([
  "the-comfort",
  "the-standard-with-terrace",
  "studio-comfort",
  "studio-standard-terrace",
]);

const SLUG_ALIASES: Record<string, string> = {
  "studio-comfort": "the-comfort",
  "studio-standard": "the-standard",
  "studio-standard-terrace": "the-standard-with-terrace",
  "studio-rooftop": "the-rooftop",
  "2bed-double-single": "the-two-bedroom-2-1",
  "2bed-double-double": "the-two-bedroom-2-2",
  "2bed-terrace-double-single": "the-two-bedroom-with-terrace",
  "2bed-rooftop-double-double": "the-two-bedroom-rooftop",
};

const STUDIO_INVENTORY_SLUGS = new Set([
  "the-comfort",
  "the-standard",
  "the-standard-with-terrace",
]);

export function canonicalRoomSlug(unitTypeSlug: string): string {
  const slug = String(unitTypeSlug || "").trim();
  return SLUG_ALIASES[slug] ?? slug;
}

export function isStudioInventorySlug(unitTypeSlug: string): boolean {
  return STUDIO_INVENTORY_SLUGS.has(canonicalRoomSlug(unitTypeSlug));
}

export function isTwoBedroomSlug(unitTypeSlug: string): boolean {
  return canonicalRoomSlug(unitTypeSlug).startsWith("the-two-bedroom-");
}

export function secondPersonApplies(unitTypeSlug: string, people: number): boolean {
  return people === 2 && SECOND_PERSON_SLUGS.has(canonicalRoomSlug(unitTypeSlug));
}

export function classifyStay(days: number): StayKind {
  if (days >= 30 && days <= 92) return "short";
  if (days > 92 && days <= 241) return "mid";
  if (days >= 242 && days <= 363) return "long";
  return "other";
}

function parseIsoParts(value: string): { year: number; monthIndex: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || "").trim());
  if (!match) return null;
  return { year: Number(match[1]), monthIndex: Number(match[2]) - 1, day: Number(match[3]) };
}

function isoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addMonthsIso(value: string, months: number): string | null {
  const parsed = parseIsoParts(value);
  if (!parsed) return null;
  const cursor = new Date(Date.UTC(parsed.year, parsed.monthIndex + months, 1));
  const lastDay = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).getUTCDate();
  return isoDate(cursor.getUTCFullYear(), cursor.getUTCMonth(), Math.min(parsed.day, lastDay));
}

/** Checkout must be at least 5 calendar months plus 1 day after check-in. */
export function isFiveMonthsAndOneDay(checkIn: string, checkOut: string): boolean {
  const plusFive = addMonthsIso(checkIn, 5);
  if (!plusFive) return false;
  const earliest = addDays(plusFive, 1);
  return String(checkOut).slice(0, 10) >= earliest;
}

export function isSummerStay(checkIn: string, checkOut: string): boolean {
  const start = parseIsoParts(checkIn);
  const end = parseIsoParts(checkOut);
  if (!start || !end) return false;
  if (start.year !== end.year) return false;
  const startKey = start.monthIndex * 100 + start.day;
  const endKey = end.monthIndex * 100 + end.day;
  const june1 = 5 * 100 + 1;
  const august31 = 7 * 100 + 31;
  return startKey >= june1 && endKey <= august31;
}

function daysFromToday(checkIn: string, today: string): number {
  const start = parseIsoParts(today);
  const target = parseIsoParts(checkIn);
  if (!start || !target) return -1;
  const startUtc = Date.UTC(start.year, start.monthIndex, start.day);
  const targetUtc = Date.UTC(target.year, target.monthIndex, target.day);
  return Math.round((targetUtc - startUtc) / 86_400_000);
}

export interface BusinessRuleResult {
  available: boolean;
  message?: string;
  code?: string;
}

export function runBusinessRuleAvailability(
  unitTypeSlug: string,
  checkIn: string,
  checkOut: string,
  today: string,
  knownSlug: boolean
): BusinessRuleResult {
  const canonical = canonicalRoomSlug(unitTypeSlug);
  const nights = nightsBetween(checkIn, checkOut);

  if (nights < MIN_STAY_NIGHTS) {
    return { available: false, message: "Minimum stay is 30 nights.", code: "MIN_STAY" };
  }
  if (nights > MAX_STAY_NIGHTS) {
    return { available: false, message: "Maximum stay is 363 nights.", code: "MAX_STAY" };
  }
  if (daysFromToday(checkIn, today) < CHECKIN_BUFFER_DAYS) {
    return {
      available: false,
      message: "Check-in must be at least 4 days from today.",
      code: "INVALID_CHECKIN",
    };
  }

  const summerOk = isSummerStay(checkIn, checkOut);

  if (canonical === "the-two-bedroom-rooftop" && nights < 180) {
    return {
      available: false,
      message: "This room type requires a minimum stay of 180 nights.",
      code: "MIN_STAY_UNIT",
    };
  }

  if (isTwoBedroomSlug(canonical) && canonical !== "the-two-bedroom-rooftop" && nights < 180 && !summerOk) {
    return {
      available: false,
      message: "This room type requires a minimum stay of 180 nights.",
      code: "MIN_STAY_UNIT",
    };
  }

  if (canonical === "the-rooftop" && nights < 90 && !summerOk) {
    return {
      available: false,
      message: "This room type requires a minimum stay of 90 nights.",
      code: "MIN_STAY_UNIT",
    };
  }

  if (canonical === "the-standard" && !isFiveMonthsAndOneDay(checkIn, checkOut)) {
    return {
      available: false,
      message: "Studio Standard requires a stay of 5 months and 1 day or more.",
      code: "MIN_STAY_UNIT",
    };
  }

  if (!knownSlug) {
    return { available: false, message: "Unknown room type.", code: "UNKNOWN_UNIT" };
  }

  return { available: true };
}

export function categoryMeetsInventory(totalUnits: number, freeUnits: number): boolean {
  return totalUnits > 50 && freeUnits > 10;
}

function money(value: number): number {
  return parseFloat(value.toFixed(2));
}

function toLocalStayDate(value: string): Date {
  const parts = parseIsoParts(value);
  if (!parts) return new Date(NaN);
  return new Date(parts.year, parts.monthIndex, parts.day);
}

function diffLocalDays(later: Date, earlier: Date): number {
  const a = Date.UTC(later.getFullYear(), later.getMonth(), later.getDate());
  const b = Date.UTC(earlier.getFullYear(), earlier.getMonth(), earlier.getDate());
  return Math.round((a - b) / 86_400_000);
}

export interface MonthRow {
  month: string;
  days: number;
  rent: number;
  additionalPersonFee: number;
  amount: number;
  isFullMonth: boolean;
}

export interface MonthlyBreakdown {
  breakdown: MonthRow[];
  totalRent: number;
  additionalPersonFee: number;
  securityDeposit: number;
  totalPrice: number;
}

/**
 * Full calendar months bill the monthly rate. A partial month is
 * monthlyRate × inclusive days / days in that month.
 * Check-in on 12 January is 20 days, so €1,025 × 20 / 31 = €661.29.
 */
export function calculateDetailedMonthlyBreakdown(
  unitTypeSlug: string,
  checkIn: string,
  checkOut: string,
  baseMonthlyRate: number,
  people: number,
  depositMonthlyRate: number
): MonthlyBreakdown {
  const checkInDate = toLocalStayDate(checkIn);
  const checkOutDate = toLocalStayDate(checkOut);
  const extraPersonMonthly = secondPersonApplies(unitTypeSlug, people) ? SECOND_PERSON_MONTHLY_FEE : 0;
  const stayKind = classifyStay(nightsBetween(checkIn, checkOut));
  const breakdown: MonthRow[] = [];
  let totalRent = 0;
  let personFeeSum = 0;

  let year = checkInDate.getFullYear();
  let monthIndex = checkInDate.getMonth();
  const endYear = checkOutDate.getFullYear();
  const endMonth = checkOutDate.getMonth();

  while (year < endYear || (year === endYear && monthIndex <= endMonth)) {
    const monthStart = new Date(year, monthIndex, 1);
    const monthEnd = new Date(year, monthIndex + 1, 0);
    const actualStart = new Date(Math.max(checkInDate.getTime(), monthStart.getTime()));
    const actualEnd = new Date(Math.min(checkOutDate.getTime(), monthEnd.getTime()));

    if (actualStart.getTime() <= actualEnd.getTime()) {
      const isFullMonth =
        actualStart.getTime() === monthStart.getTime() && actualEnd.getTime() === monthEnd.getTime();
      const daysInMonth = diffLocalDays(monthEnd, monthStart) + 1;
      const daysInThisMonth = isFullMonth ? daysInMonth : Math.max(0, diffLocalDays(actualEnd, actualStart) + 1);

      if (daysInThisMonth > 0) {
        const monthlyRentAmount = isFullMonth
          ? baseMonthlyRate
          : (baseMonthlyRate / daysInMonth) * daysInThisMonth;
        const monthlyPersonFee =
          extraPersonMonthly === 0
            ? 0
            : isFullMonth
              ? extraPersonMonthly
              : (extraPersonMonthly / daysInMonth) * daysInThisMonth;

        breakdown.push({
          month: monthStart.toLocaleString("en-US", { month: "long", year: "numeric" }),
          days: daysInThisMonth,
          rent: money(monthlyRentAmount),
          additionalPersonFee: money(monthlyPersonFee),
          amount: money(monthlyRentAmount),
          isFullMonth,
        });
        totalRent += monthlyRentAmount;
        personFeeSum += monthlyPersonFee;
      }
    }

    monthIndex += 1;
    if (monthIndex > 11) {
      monthIndex = 0;
      year += 1;
    }
  }

  const additionalPersonFee = money(personFeeSum);
  const depositMultiplier = stayKind === "short" ? 0.5 : 1;
  const depositBasis = depositMonthlyRate + extraPersonMonthly;
  const securityDeposit = Math.round(depositMultiplier * depositBasis);
  const totalPrice = money(totalRent + additionalPersonFee + securityDeposit);

  return {
    breakdown,
    totalRent: money(totalRent),
    additionalPersonFee,
    securityDeposit,
    totalPrice,
  };
}

function chargeMonths(days: number, paymentOption: string | null | undefined): number {
  const full = days / 30;
  if (!paymentOption || days <= 92) return full;
  const option = paymentOption.trim().toLowerCase();
  if (option === "monthly") return 1;
  if (option === "3meses") return 3;
  if (option === "6meses") return 6;
  if (option === "completo") return full;
  return full;
}

function scalePersonFeeForPaymentOption(
  breakdown: MonthlyBreakdown,
  days: number,
  paymentOption: string | null | undefined
): MonthlyBreakdown {
  if (!breakdown.additionalPersonFee || days <= 92 || !paymentOption) return breakdown;
  const fullMonths = days / 30;
  const payMonths = chargeMonths(days, paymentOption);
  const scale = fullMonths > 0 ? Math.min(1, payMonths / fullMonths) : 1;
  if (scale >= 1) return breakdown;

  const count = Math.min(payMonths, breakdown.breakdown.length);
  const kept = breakdown.breakdown
    .slice(0, count)
    .reduce((sum, row) => sum + (Number(row.additionalPersonFee) || 0), 0);
  const additionalPersonFee = money(kept);
  const delta = breakdown.additionalPersonFee - additionalPersonFee;
  return {
    ...breakdown,
    additionalPersonFee,
    totalPrice: money(breakdown.totalPrice - delta),
  };
}

interface PromoDefinition {
  id: string;
  name: string;
  deadline: string;
  unitTypes: string[];
  minStayDays?: number;
  maxStayDays?: number;
  priceAdjustment:
    | { type: "percentage"; value: number }
    | { type: "fixed_monthly"; value: number }
    | { type: "price_swap"; useUnitPricing: string }
    | { type: "none" }
    | { type: "waive_second_person_fee" };
}

const PROMOS: Record<string, PromoDefinition> = {
  "UPGRADE 2026": {
    id: "upgrade-2026",
    name: "UPGRADE 2026",
    deadline: "2026-08-01",
    unitTypes: ["the-comfort"],
    minStayDays: 180,
    priceAdjustment: { type: "price_swap", useUnitPricing: "the-standard" },
  },
  "10% LONG STAY": {
    id: "10-percent-long-stay",
    name: "10% Long Stay",
    deadline: "2026-09-05",
    unitTypes: ["the-comfort"],
    minStayDays: 270,
    priceAdjustment: { type: "percentage", value: 10 },
  },
  "5% LONG STAY": {
    id: "5-percent-long-stay",
    name: "5% Long Stay",
    deadline: "2026-07-01",
    unitTypes: ["the-comfort"],
    minStayDays: 270,
    priceAdjustment: { type: "percentage", value: 5 },
  },
  "15% LONG STAY": {
    id: "15-percent-long-stay",
    name: "15% Long Stay",
    deadline: "2026-07-01",
    unitTypes: ["the-comfort"],
    minStayDays: 270,
    priceAdjustment: { type: "percentage", value: 15 },
  },
  "BLACK FRIDAY STANDARD MID": {
    id: "black-friday-standard-mid",
    name: "Black Friday - The Standard Mid Term Stay",
    deadline: "2027-12-31",
    unitTypes: ["the-standard"],
    minStayDays: 180,
    maxStayDays: 269,
    priceAdjustment: { type: "fixed_monthly", value: 1025 },
  },
  "BLACK FRIDAY STANDARD LONG": {
    id: "black-friday-standard-long",
    name: "Black Friday - The Standard Long Term Stay",
    deadline: "2027-12-31",
    unitTypes: ["the-standard"],
    minStayDays: 270,
    maxStayDays: 363,
    priceAdjustment: { type: "fixed_monthly", value: 875 },
  },
  "FREE PARKING": {
    id: "free-parking",
    name: "Free Parking",
    deadline: "2030-12-31",
    unitTypes: [],
    minStayDays: 91,
    priceAdjustment: { type: "none" },
  },
  "SECOND PERSON FREE": {
    id: "second-person-free",
    name: "Second Person Free",
    deadline: "2030-12-31",
    unitTypes: ["the-comfort", "the-standard-with-terrace"],
    minStayDays: 271,
    priceAdjustment: { type: "waive_second_person_fee" },
  },
};

export function normalizePromoCode(input: string | null | undefined): string | null {
  if (!input) return null;
  let value = String(input).replace(/\+/g, " ").trim();
  if (/%[0-9A-Fa-f]{2}/.test(value)) {
    try {
      value = decodeURIComponent(value);
    } catch {
      /* keep value */
    }
  }
  const normalized = value.trim().toUpperCase();
  return normalized || null;
}

export function promoSwapTarget(promoCode: string | null | undefined): string | null {
  const code = normalizePromoCode(promoCode);
  if (!code) return null;
  const promo = PROMOS[code];
  if (promo?.priceAdjustment.type === "price_swap") return promo.priceAdjustment.useUnitPricing;
  return null;
}

function freeParkingWindow(checkIn: string): { valid: boolean; message?: string } {
  const parts = parseIsoParts(checkIn);
  if (!parts) return { valid: false, message: "Invalid check-in date" };
  const iso = isoDate(parts.year, parts.monthIndex, parts.day);
  if (iso >= "2027-01-01") {
    return { valid: false, message: "Free parking is no longer available for this check-in date." };
  }
  if (parts.monthIndex < 8 || parts.monthIndex > 11) {
    return {
      valid: false,
      message: "Free parking applies to check-ins between September 1 and December 31.",
    };
  }
  return { valid: true };
}

interface PromoCheck {
  valid: boolean;
  promo?: PromoDefinition;
  message?: string;
}

function validatePromo(
  code: string,
  unitTypeSlug: string,
  checkIn: string,
  stayDays: number,
  today: string
): PromoCheck {
  const promo = PROMOS[code];
  if (!promo) return { valid: false, message: "Invalid promotion code" };
  if (today > promo.deadline) {
    return { valid: false, message: `This promotion expired on ${promo.deadline}.` };
  }
  const canonical = canonicalRoomSlug(unitTypeSlug);
  if (promo.unitTypes.length > 0 && !promo.unitTypes.includes(canonical)) {
    return { valid: false, message: "This promotion does not apply to the selected room." };
  }
  if (promo.minStayDays && stayDays < promo.minStayDays) {
    return {
      valid: false,
      message: `This promotion requires a minimum stay of ${promo.minStayDays} nights.`,
    };
  }
  if (promo.maxStayDays && stayDays > promo.maxStayDays) {
    return {
      valid: false,
      message: `This promotion applies to stays of up to ${promo.maxStayDays} nights.`,
    };
  }
  if (code === "FREE PARKING") {
    const window = freeParkingWindow(checkIn);
    if (!window.valid) return { valid: false, message: window.message };
  }
  return { valid: true, promo };
}

function adjustedRate(
  promo: PromoDefinition,
  listRate: number,
  swapMonthlyRate: number | null | undefined
): number | null {
  const adjustment = promo.priceAdjustment;
  if (adjustment.type === "none" || adjustment.type === "waive_second_person_fee") return listRate;
  if (adjustment.type === "price_swap") {
    return swapMonthlyRate != null && swapMonthlyRate > 0 ? swapMonthlyRate : null;
  }
  if (adjustment.type === "fixed_monthly") return adjustment.value;
  if (adjustment.type === "percentage") {
    return parseFloat((listRate * (1 - adjustment.value / 100)).toFixed(2));
  }
  return null;
}

export interface BuiltQuote {
  baseMonthlyRate: number;
  precioMensualDisplay: number;
  prePromoMonthlyRent: number;
  securityDeposit: number;
  additionalPersonFee: number;
  totalDueNow: number;
  totalDueOnDocs: number;
  totalRent: number;
  totalPrice: number;
  days: number;
  stayKind: StayKind;
  people: number;
  appliedPromo: string | null;
  promoError: string | null;
  billingModel: "calendar_month_at_list_rate";
  breakdown: MonthRow[];
}

export function buildStayQuote(input: {
  unitTypeSlug: string;
  checkIn: string;
  checkOut: string;
  people: number;
  listMonthlyRate: number;
  promoCode?: string | null;
  paymentOption?: string | null;
  swapMonthlyRate?: number | null;
  today: string;
}): BuiltQuote {
  const days = nightsBetween(input.checkIn, input.checkOut);
  const stayKind = classifyStay(days);
  const listRate = input.listMonthlyRate;
  let baseMonthlyRate = listRate;
  let appliedPromo: string | null = null;
  let promoError: string | null = null;
  let percentOff = 0;
  let waiveSecondPerson = false;
  const code = normalizePromoCode(input.promoCode);

  if (code) {
    const check = validatePromo(code, input.unitTypeSlug, input.checkIn, days, input.today);
    if (!check.valid || !check.promo) {
      promoError = check.message ?? "Invalid promotion code";
    } else {
      const nextRate = adjustedRate(check.promo, listRate, input.swapMonthlyRate);
      const adjustment = check.promo.priceAdjustment;
      const ancillary =
        (adjustment.type === "none" || adjustment.type === "waive_second_person_fee") && nextRate === listRate;
      if (nextRate != null && nextRate < listRate) {
        baseMonthlyRate = nextRate;
        appliedPromo = check.promo.name;
        if (adjustment.type === "percentage") percentOff = adjustment.value;
      } else if (ancillary) {
        appliedPromo = check.promo.name;
        waiveSecondPerson = adjustment.type === "waive_second_person_fee";
      } else if (adjustment.type === "price_swap" && nextRate == null) {
        promoError = "Could not price this promotion from the Standard rate.";
      }
    }
  }

  let monthly = calculateDetailedMonthlyBreakdown(
    input.unitTypeSlug,
    input.checkIn,
    input.checkOut,
    baseMonthlyRate,
    input.people,
    listRate
  );
  monthly = scalePersonFeeForPaymentOption(monthly, days, input.paymentOption);

  if (waiveSecondPerson && monthly.additionalPersonFee > 0) {
    const waived = monthly.additionalPersonFee;
    monthly = {
      ...monthly,
      additionalPersonFee: 0,
      totalPrice: money(monthly.totalPrice - waived),
      breakdown: monthly.breakdown.map((row) => ({ ...row, additionalPersonFee: 0 })),
    };
  } else if (percentOff > 0 && monthly.additionalPersonFee > 0) {
    const factor = 1 - percentOff / 100;
    const additionalPersonFee = money(monthly.additionalPersonFee * factor);
    monthly = {
      ...monthly,
      additionalPersonFee,
      totalPrice: money(monthly.totalRent + additionalPersonFee + monthly.securityDeposit),
      breakdown: monthly.breakdown.map((row) => ({
        ...row,
        additionalPersonFee: money(row.additionalPersonFee * factor),
      })),
    };
  }

  const secondPersonList = secondPersonApplies(input.unitTypeSlug, input.people) ? SECOND_PERSON_MONTHLY_FEE : 0;
  const extrasTotal = 0;
  const totalDueNow =
    stayKind !== "long" ? money(monthly.totalRent + monthly.additionalPersonFee + extrasTotal) : 0;
  const totalDueOnDocs = stayKind === "long" ? money(monthly.totalRent + extrasTotal) : 0;

  return {
    baseMonthlyRate,
    precioMensualDisplay: money(listRate + secondPersonList),
    prePromoMonthlyRent: listRate,
    securityDeposit: monthly.securityDeposit,
    additionalPersonFee: monthly.additionalPersonFee,
    totalDueNow,
    totalDueOnDocs,
    totalRent: money(monthly.totalRent + extrasTotal),
    totalPrice: money(monthly.totalPrice + extrasTotal),
    days,
    stayKind,
    people: input.people,
    appliedPromo,
    promoError,
    billingModel: "calendar_month_at_list_rate",
    breakdown: monthly.breakdown,
  };
}
