import type { PaymentOption } from "../clients/booking.js";
import type { Env } from "../config/env.js";
import type { Language } from "../store/types.js";

export interface BookingLinkInput {
  room?: string;
  checkIn?: string;
  checkOut?: string;
  people?: number;
  paymentOption?: PaymentOption;
  language: Language;
}

/**
 * A booking page link with the stay filled in. Names, emails and deal numbers are left out,
 * because links get forwarded.
 */
export function bookingLink(env: Env, input: BookingLinkInput): string {
  if (!input.room || !input.checkIn || !input.checkOut) {
    return `${env.BOOKING_SITE_BASE}/reservar?lang=${input.language}`;
  }
  const page = input.paymentOption === "monthly" ? "/reservar/informacion" : "/reservar/unidad";
  const params = new URLSearchParams({
    checkIn: input.checkIn,
    checkOut: input.checkOut,
    people: String(input.people ?? 1),
    sharingType: input.room,
    propertyId: env.BOOKING_PROPERTY_ID,
    lang: input.language,
    ...(input.paymentOption ? { paymentOption: input.paymentOption } : {}),
  });
  return `${env.BOOKING_SITE_BASE}${page}?${params.toString()}`;
}
