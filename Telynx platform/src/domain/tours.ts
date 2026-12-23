import type { Deps } from "../deps.js";
import {
  addDays,
  formatDateTimeMadrid,
  isIsoDate,
  MADRID,
  madridDate,
  madridHour,
  madridWeekday,
} from "../lib/dates.js";
import type { Conversation } from "../store/types.js";
import { guestConfirmed } from "./confirmation.js";
import { recordAction } from "./conversations.js";
import { decide } from "./guard.js";
import { handOff } from "./handoff.js";
import type { ToolReply } from "./toolReply.js";

const TOUR_DAYS = new Set(["Monday", "Wednesday"]);
const NOTICE_MS = 24 * 60 * 60 * 1000;
const LOOKAHEAD_DAYS = 28;
const MAX_DATES = 4;
const MAX_SLOTS = 6;
const AFTERNOON_STARTS = 12;

export type TourType = "virtual" | "in_person";
export type TimeOfDay = "morning" | "afternoon" | "any";

interface Slot {
  startTime: string;
  durationMinutes: number;
}

function slotAllowed(slot: Slot, now: Date, checkIn?: string): boolean {
  const start = new Date(slot.startTime);
  if (Number.isNaN(start.getTime()) || start.getTime() - now.getTime() < NOTICE_MS) return false;
  if (!TOUR_DAYS.has(madridWeekday(start))) return false;
  return !checkIn || madridDate(start) < checkIn;
}

/** The next Mondays and Wednesdays, optionally only from one date on and always before check-in. */
export function tourDates(now: Date, options: { from?: string; checkIn?: string } = {}): string[] {
  const today = madridDate(now);
  const start = options.from && options.from > today ? options.from : addDays(today, 1);
  const dates: string[] = [];
  for (let offset = 0; offset <= LOOKAHEAD_DAYS && dates.length < MAX_DATES; offset += 1) {
    const date = addDays(start, offset);
    if (options.checkIn && date >= options.checkIn) break;
    if (TOUR_DAYS.has(madridWeekday(new Date(`${date}T12:00:00Z`)))) dates.push(date);
  }
  return dates;
}

function monthOffset(now: Date, date: string): number {
  const [year, month] = madridDate(now).split("-").map(Number);
  const [targetYear, targetMonth] = date.split("-").map(Number);
  return (targetYear - year) * 12 + targetMonth - month;
}

export async function getTourSlots(
  deps: Deps,
  conversation: Conversation,
  input: { tourType: TourType; timeOfDay: TimeOfDay; fromDate?: string; checkIn?: string }
): Promise<ToolReply> {
  const now = deps.now();
  for (const date of [input.fromDate, input.checkIn]) {
    if (date && !isIsoDate(date)) {
      return { success: false, messageForAgent: "Dates must be in YYYY-MM-DD format." };
    }
  }
  const dates = tourDates(now, { from: input.fromDate, checkIn: input.checkIn });
  if (dates.length === 0) {
    return {
      success: true,
      slots: [],
      messageForAgent:
        "There is no Monday or Wednesday before check-in. Don't offer a later tour. Suggest the photos and virtual tours on episode.life/madrid.",
    };
  }

  const results = await Promise.all(
    dates.map((date) =>
      deps.live.call("get_tour_availability", {
        tourType: input.tourType,
        timezone: MADRID,
        preferredDay: date,
        monthOffset: monthOffset(now, date),
        ...(input.timeOfDay !== "any" ? { preferredTime: input.timeOfDay } : {}),
      })
    )
  );
  if (results.every((result) => !result.ok || result.data.success !== true)) {
    return {
      success: false,
      messageForAgent: "Tour times could not be checked. Don't guess. Offer to have a colleague follow up.",
    };
  }

  const slots = new Map<string, Slot>();
  for (const result of results) {
    if (!result.ok || !Array.isArray(result.data.availableSlots)) continue;
    for (const slot of result.data.availableSlots as Slot[]) {
      // The live tool falls back to other days and times, so its results are filtered again here.
      if (!slotAllowed(slot, now, input.checkIn)) continue;
      const afternoon = madridHour(new Date(slot.startTime)) >= AFTERNOON_STARTS;
      if (input.timeOfDay === "afternoon" && !afternoon) continue;
      if (input.timeOfDay === "morning" && afternoon) continue;
      slots.set(slot.startTime, { startTime: slot.startTime, durationMinutes: slot.durationMinutes });
    }
  }

  const language = conversation.language ?? "en";
  const offered = [...slots.values()]
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime))
    .slice(0, MAX_SLOTS);
  await recordAction(deps, {
    conversationId: conversation.id,
    type: "tour_slots",
    status: "done",
    payload: { tourType: input.tourType, checkIn: input.checkIn ?? null, slots: offered },
  });
  return {
    success: true,
    slots: offered.map((slot) => ({ ...slot, display: formatDateTimeMadrid(slot.startTime, language) })),
    messageForAgent:
      offered.length > 0
        ? "Offer one or two of these times (Madrid time). When the guest picks one, ask if you should book it, then call book_tour with the exact startTime."
        : `No ${input.timeOfDay === "any" ? "" : `${input.timeOfDay} `}times were found on the next Mondays and Wednesdays. Say so and ask if another time of day or a later date works.`,
  };
}

export async function bookTour(
  deps: Deps,
  conversation: Conversation,
  input: { tourType: TourType; startTime: string; guestConfirmed: boolean }
): Promise<ToolReply> {
  const offered = await deps.store.latestAction(conversation.id, "tour_slots");
  const payload = offered?.payload as { tourType: TourType; checkIn: string | null; slots: Slot[] } | undefined;
  const slot = payload?.slots.find((entry) => Date.parse(entry.startTime) === Date.parse(input.startTime));
  if (!payload || payload.tourType !== input.tourType || !slot) {
    return {
      success: false,
      status: "unknown_slot",
      messageForAgent: "That time was not offered. Call get_tour_availability and use an exact startTime from it.",
    };
  }
  if (!slotAllowed(slot, deps.now(), payload.checkIn ?? undefined)) {
    return { success: false, status: "too_late", messageForAgent: "That time is no longer possible. Check times again." };
  }

  // In chat the guest's own last message must be the yes. A call has no written messages to check.
  const confirmed =
    input.guestConfirmed &&
    (conversation.channel === "phone" || (await guestConfirmed(deps, conversation.id, offered?.createdAt ?? "")));
  if (!confirmed) {
    return {
      success: false,
      status: "not_confirmed",
      messageForAgent: "Repeat the tour type, day and time, and ask if you should book it. Book after a clear yes.",
    };
  }

  const { identity } = conversation;
  if (!identity?.email) {
    return {
      success: false,
      status: "identity_needed",
      messageForAgent:
        conversation.channel === "phone"
          ? "This caller is not in our records. Don't ask for an email by voice. Take their name with capture_lead so a colleague can book the tour."
          : "An email is needed to book. Call start_identity_check so the guest can confirm theirs.",
    };
  }

  const target = conversation.channel === "phone" ? { phone: identity.phone } : { email: identity.email };
  const decision = decide(deps.env, target);
  if (decision.mode === "blocked") {
    await recordAction(deps, { conversationId: conversation.id, type: "book_tour", status: "blocked", payload: input });
    await handOff(deps, conversation, { reason: "Tour: guest is not on the test allowlist", details: input });
    return { success: false, status: "passed_to_team", messageForAgent: "Say a colleague will confirm the tour time." };
  }

  const action = await recordAction(deps, {
    conversationId: conversation.id,
    type: "book_tour",
    status: "running",
    payload: { ...input },
    dedupeKey: `tour:${conversation.id}:${input.tourType}:${Date.parse(slot.startTime)}`,
  });
  if (!action) {
    return { success: true, status: "already_requested", messageForAgent: "This tour was already requested. Don't book it again." };
  }
  if (decision.mode === "simulate") {
    await deps.store.updateAction(action.id, { status: "simulated" });
    return {
      success: true,
      status: "simulated",
      messageForAgent: "TEST MODE: the time is valid but no tour was booked. Tell the guest this is a test booking.",
    };
  }

  const deal = identity.contactId ? await deps.hubspot.findOpenDeal(identity.contactId) : null;
  const result = await deps.live.call("book_tour", {
    tourType: input.tourType,
    startTime: slot.startTime,
    durationMinutes: slot.durationMinutes,
    timezone: MADRID,
    email: identity.email,
    ...(identity.firstName ? { firstName: identity.firstName } : {}),
    ...(identity.lastName ? { lastName: identity.lastName } : {}),
    ...(identity.phone ? { phone: identity.phone } : {}),
    ...(identity.contactId ? { hubspotContactId: identity.contactId } : {}),
    ...(deal?.status === "found" ? { hubspotDealId: deal.value.id } : {}),
  });
  if (result.ok && result.data.success === true) {
    await deps.store.updateAction(action.id, { status: "done", result: { startTime: slot.startTime } });
    return {
      success: true,
      status: "booked",
      display: formatDateTimeMadrid(slot.startTime, conversation.language ?? "en"),
      messageForAgent:
        "The tour is booked. Repeat the day and time (Madrid time) and say it must be confirmed at least 24 hours before.",
    };
  }

  const uncertain = !result.ok && result.uncertain;
  const error = result.ok ? String(result.data.error ?? "Booking failed") : result.error;
  await deps.store.updateAction(action.id, { status: "failed", result: { error, uncertain } });
  await handOff(deps, conversation, {
    reason: uncertain ? "Tour: booking result unknown, please check the calendar" : "Tour: booking failed",
    details: { ...input, error },
  });
  return {
    success: false,
    status: uncertain ? "unknown" : "failed",
    messageForAgent: "The tour is not confirmed. Don't try again. Say a colleague will confirm the time.",
  };
}
