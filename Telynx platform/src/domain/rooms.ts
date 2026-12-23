import type { PaymentOption } from "../clients/booking.js";
import type { LiveToolName } from "../clients/liveMcp.js";
import type { Deps } from "../deps.js";
import { madridDate } from "../lib/dates.js";
import { ROOM_TYPES, stayDatesProblem, stayProblem, type RoomSlug, type Stay } from "./stay.js";
import type { ToolReply } from "./toolReply.js";

const isRoom = (slug: unknown): slug is RoomSlug => typeof slug === "string" && slug in ROOM_TYPES;

const CHECK_FAILED: ToolReply = {
  success: false,
  messageForAgent:
    "Live information could not be checked. Don't guess. Point the guest to booking.episode.life or offer to have a colleague follow up.",
};

/**
 * Same live tools as the phone agent, so prices match. No session, contact or deal ID is ever
 * passed on: with one of those the live service would write to Retell records or HubSpot.
 */
async function readLive(
  deps: Deps,
  tool: LiveToolName,
  args: Record<string, unknown>
): Promise<Record<string, unknown> | null> {
  const result = await deps.live.call(tool, args);
  return result.ok ? result.data : null;
}

export async function listRooms(deps: Deps, checkIn: string, checkOut: string, people?: number): Promise<ToolReply> {
  const problem = stayDatesProblem(checkIn, checkOut, madridDate(deps.now()));
  if (problem) return { success: false, status: "rules", messageForAgent: problem };

  const data = await readLive(deps, "list_selectable_room_types", { checkIn, checkOut });
  if (!data || data.ok === false || !Array.isArray(data.rooms)) return CHECK_FAILED;
  const rooms = (data.rooms as Array<Record<string, unknown>>).flatMap(({ slug, selectable }) => {
    if (!isRoom(slug) || (people && people > ROOM_TYPES[slug].maxPeople)) return [];
    return [{ unitTypeSlug: slug, name: ROOM_TYPES[slug].name, maxGuests: ROOM_TYPES[slug].maxPeople, selectable: selectable === true }];
  });
  return {
    success: true,
    rooms,
    messageForAgent:
      "Offer only rooms with selectable true. This is not availability yet. Ask which one to check, then call check_room_availability and get_room_pricing.",
  };
}

export async function checkRoom(deps: Deps, room: RoomSlug, checkIn: string, checkOut: string): Promise<ToolReply> {
  const problem = stayProblem({ room, checkIn, checkOut, people: 1 }, madridDate(deps.now()));
  if (problem) return { success: false, status: "rules", messageForAgent: problem };
  const data = await readLive(deps, "check_room_availability", { unitTypeSlug: room, checkIn, checkOut });
  if (!data || data.ok !== true) return CHECK_FAILED;
  const available = data.available === true;
  return {
    success: true,
    room: ROOM_TYPES[room].name,
    available,
    messageForAgent: available
      ? "Available. Call get_room_pricing now, before you answer."
      : "Not available for these dates. Offer another room type or slightly different dates. Don't mention unit numbers.",
  };
}

export async function priceRoom(deps: Deps, stay: Stay, paymentOption?: PaymentOption): Promise<ToolReply> {
  const problem = stayProblem(stay, madridDate(deps.now()));
  if (problem) return { success: false, status: "rules", messageForAgent: problem };
  const data = await readLive(deps, "get_room_pricing", {
    unitTypeSlug: stay.room,
    checkIn: stay.checkIn,
    checkOut: stay.checkOut,
    people: stay.people,
    ...(paymentOption ? { paymentOption } : {}),
  });
  if (!data) return CHECK_FAILED;
  if (data.available === false) {
    return { success: true, available: false, messageForAgent: "Not available for these dates. Offer another room or dates." };
  }
  if (data.ok !== true || typeof data.monthlyRate !== "number") return CHECK_FAILED;
  return {
    success: true,
    room: ROOM_TYPES[stay.room].name,
    people: stay.people,
    monthlyRate: data.monthlyRate,
    securityDeposit: data.securityDeposit ?? null,
    totalDueNow: data.totalDueNow ?? null,
    totalPrice: data.totalPrice ?? null,
    currency: "EUR",
    messageForAgent:
      "Give monthlyRate exactly as returned. It already includes the second guest. Mention the deposit, amount due now or full stay price only if asked.",
  };
}
