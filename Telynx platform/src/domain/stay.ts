import type { BookingPrice, BreakdownRow, PaymentOption } from "../clients/booking.js";
import type { Deps } from "../deps.js";
import { addDays, addMonths, isIsoDate, madridDate, nightsBetween } from "../lib/dates.js";

export const ROOM_TYPES = {
  "the-comfort": { name: "The Comfort", maxPeople: 2, minNights: 30 },
  "the-standard-with-terrace": { name: "The Standard with Terrace", maxPeople: 2, minNights: 30 },
  "the-standard": { name: "The Standard", maxPeople: 1, minNights: 180 },
  "the-two-bedroom-2-1": { name: "The Two Bedroom", maxPeople: 2, minNights: 30 },
} as const;

export type RoomSlug = keyof typeof ROOM_TYPES;
export const ROOM_SLUGS = Object.keys(ROOM_TYPES) as [RoomSlug, ...RoomSlug[]];

const SHORT_STAY_MAX_NIGHTS = 92;
const EARLIEST_CHECK_IN_DAYS = 4;

export interface Stay {
  room: RoomSlug;
  checkIn: string;
  checkOut: string;
  people: number;
}

export interface VerifiedQuote {
  stay: Stay;
  nights: number;
  paymentOption: PaymentOption;
  monthlyRate: number;
  securityDeposit: number;
  totalRent: number;
  additionalPersonFee: number;
  /** Deposit plus everything due before check-in. */
  dueByCheckIn: number;
  breakdown: BreakdownRow[];
}

export function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Script rules that apply before any tool is called. Returns a message for the assistant, or null. */
export function stayProblem(stay: Stay, today: string): string | null {
  const datesProblem = stayDatesProblem(stay.checkIn, stay.checkOut, today);
  if (datesProblem) return datesProblem;
  const room = ROOM_TYPES[stay.room];
  const nights = nightsBetween(stay.checkIn, stay.checkOut);
  if (stay.people > room.maxPeople) {
    return `${room.name} is for ${room.maxPeople} guest${room.maxPeople === 1 ? "" : "s"} at most.`;
  }
  if (nights < room.minNights) return `${room.name} needs a stay of at least six months.`;
  if (stay.room === "the-two-bedroom-2-1") {
    const year = stay.checkIn.slice(0, 4);
    if (stay.checkIn < `${year}-06-01` || stay.checkOut > `${year}-08-31`) {
      return "The Two Bedroom is only available for stays between June 1 and August 31 of the same year.";
    }
  }
  return null;
}

export function stayDatesProblem(checkIn: string, checkOut: string, today: string): string | null {
  if (!isIsoDate(checkIn) || !isIsoDate(checkOut)) return "Dates must be real dates in YYYY-MM-DD format.";
  const nights = nightsBetween(checkIn, checkOut);
  if (nights <= 0) return "Check-out must be after check-in.";
  const earliest = addDays(today, EARLIEST_CHECK_IN_DAYS);
  if (checkIn < earliest) return `The earliest check-in for long stays is ${earliest}.`;
  if (nights < 30) {
    return "Stays under 30 nights are hotel bookings. Direct the guest to Booking.com or Expedia.";
  }
  if (checkOut > addDays(addMonths(checkIn, 11), 28)) return "The maximum stay is 11 months and 28 days.";
  return null;
}

export function defaultPaymentOption(nights: number, requested?: PaymentOption): PaymentOption {
  return nights <= SHORT_STAY_MAX_NIGHTS ? "completo" : (requested ?? "completo");
}

/**
 * What the guest pays by check-in, deposit included. Mirrors the booking admin page
 * (`computeMoveInDisplayTotals`) for stays without promotions or extras.
 */
export function dueByCheckIn(input: {
  checkIn: string;
  nights: number;
  paymentOption: PaymentOption;
  price: BookingPrice;
}): number {
  const rows = input.price.priceBreakdown ?? [];
  const deposit = input.price.securityDeposit ?? 0;
  const personFee = input.price.additionalPersonFee ?? 0;
  const rowRent = (row: BreakdownRow | undefined): number =>
    Number(row?.amountBeforePromo ?? row?.amount ?? row?.rent) || 0;

  let rent: number;
  if (input.nights <= SHORT_STAY_MAX_NIGHTS || input.paymentOption === "completo") {
    rent = rows.reduce((sum, row) => sum + rowRent(row), 0);
  } else {
    const fullMonth = Number(rows[0]?.monthlyRateBeforePromo ?? rows[0]?.monthlyRate) || 0;
    const first = rowRent(rows[0]);
    const startsLate = Number(input.checkIn.slice(8, 10)) > 15 && first < fullMonth;
    const extraMonths =
      { monthly: 0, "3meses": 2, "6meses": 5 }[input.paymentOption] + (startsLate ? 1 : 0);
    rent = first + extraMonths * fullMonth;
  }
  return money(rent + personFee + deposit);
}

export type QuoteResult =
  | { ok: true; quote: VerifiedQuote }
  | { ok: false; kind: "rules" | "unavailable" | "mismatch" | "error"; message: string; details?: Record<string, unknown> };

const num = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * A price that may go on a proposal or payment link. The live MCP (what Cara quotes) and the
 * booking site (what is charged) must agree, otherwise nothing is sent.
 */
export async function verifyQuote(
  deps: Deps,
  stay: Stay,
  requestedOption?: PaymentOption
): Promise<QuoteResult> {
  const problem = stayProblem(stay, madridDate(deps.now()));
  if (problem) return { ok: false, kind: "rules", message: problem };

  const nights = nightsBetween(stay.checkIn, stay.checkOut);
  const paymentOption = defaultPaymentOption(nights, requestedOption);
  const dates = { checkIn: stay.checkIn, checkOut: stay.checkOut };

  const availability = await deps.live.call("check_room_availability", { unitTypeSlug: stay.room, ...dates });
  if (!availability.ok || availability.data.ok !== true) {
    return { ok: false, kind: "error", message: "Live availability could not be checked." };
  }
  if (availability.data.available !== true) {
    return { ok: false, kind: "unavailable", message: "This room is not available for those dates." };
  }

  const [quoted, charged] = await Promise.all([
    deps.live.call("get_room_pricing", {
      unitTypeSlug: stay.room,
      ...dates,
      people: stay.people,
      ...(nights > SHORT_STAY_MAX_NIGHTS ? { paymentOption } : {}),
    }),
    deps.booking.calculatePrice({
      roomTypeId: stay.room,
      checkInDate: stay.checkIn,
      checkOutDate: stay.checkOut,
      numberOfPeople: stay.people,
      paymentOption,
    }),
  ]);
  if (!quoted.ok || quoted.data.ok !== true || !charged.ok || !charged.data) {
    return { ok: false, kind: "error", message: "The price could not be confirmed." };
  }
  if (charged.data.isAvailable !== true) {
    return { ok: false, kind: "unavailable", message: "The booking site shows this stay as unavailable." };
  }

  const pairs = {
    monthlyRate: [num(quoted.data.monthlyRate), num(charged.data.precioMensualDisplay)],
    securityDeposit: [num(quoted.data.securityDeposit), num(charged.data.securityDeposit)],
    totalRent: [num(quoted.data.totalRent), num(charged.data.totalRent)],
  } as const;
  const different = Object.entries(pairs).filter(
    ([, [left, right]]) => left === null || right === null || Math.abs(left - right) > deps.env.PRICE_TOLERANCE_EUR
  );
  if (different.length > 0 || !charged.data.priceBreakdown?.length || !pairs.monthlyRate[1]) {
    return {
      ok: false,
      kind: "mismatch",
      message: "The quoted price and the booking site price are different.",
      details: { stay, paymentOption, quotedVsBookingSite: pairs },
    };
  }

  return {
    ok: true,
    quote: {
      stay,
      nights,
      paymentOption,
      monthlyRate: pairs.monthlyRate[1],
      securityDeposit: pairs.securityDeposit[1] ?? 0,
      totalRent: pairs.totalRent[1] ?? 0,
      additionalPersonFee: num(charged.data.additionalPersonFee) ?? 0,
      dueByCheckIn: dueByCheckIn({ checkIn: stay.checkIn, nights, paymentOption, price: charged.data }),
      breakdown: charged.data.priceBreakdown,
    },
  };
}
