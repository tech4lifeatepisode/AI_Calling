import type { Env } from "../config/env.js";
import { requestJson, type FetchLike, type HttpResult } from "../lib/http.js";

export type PaymentOption = "monthly" | "3meses" | "6meses" | "completo";

export interface BreakdownRow {
  month?: string;
  days?: number;
  rent?: number;
  amount?: number;
  monthlyRate?: number;
  amountBeforePromo?: number;
  monthlyRateBeforePromo?: number;
  additionalPersonFee?: number;
}

export interface BookingPrice {
  isAvailable?: boolean;
  message?: string;
  totalRent?: number;
  totalPrice?: number;
  securityDeposit?: number;
  additionalPersonFee?: number;
  precioMensualDisplay?: number;
  priceBreakdown?: BreakdownRow[];
}

export interface PaymentLinkStay {
  unitType: string;
  checkIn: string;
  checkOut: string;
  numberOfPeople: number;
  paymentOption: PaymentOption | null;
  promoCode: string | null;
  discountPercentage: number | null;
  selectedExtras: string[];
}

export interface PaymentLinkContext {
  ok: boolean;
  deal: { id: string };
  guest: { email?: string; firstName?: string; lastName?: string };
  bookingId: string | null;
  payments: { deposit: { paid: boolean }; rent: { paid: boolean } };
  mode: "both" | "tarifa" | "paid";
  stay: PaymentLinkStay | null;
}

export interface GeneratedLink {
  ok: boolean;
  url: string;
  mode: "both" | "tarifa";
  bookingId: string;
  stay: PaymentLinkStay;
  hubspot?: { ok: boolean; error?: string };
}

export interface BookingClient {
  calculatePrice(input: {
    roomTypeId: string;
    checkInDate: string;
    checkOutDate: string;
    numberOfPeople: number;
    paymentOption: PaymentOption;
  }): Promise<HttpResult<BookingPrice>>;
  fillProposalPdf(body: Record<string, unknown>): Promise<HttpResult<{ success?: boolean; pdf?: string }>>;
  sendProposal(body: Record<string, unknown>): Promise<HttpResult<{ success?: boolean; error?: string }>>;
  syncProposal(body: Record<string, unknown>): Promise<HttpResult<unknown>>;
  paymentLinkContext(dealId: string): Promise<HttpResult<PaymentLinkContext>>;
  generatePaymentLink(body: Record<string, unknown>): Promise<HttpResult<GeneratedLink>>;
}

export function createBookingClient(env: Env, fetchImpl: FetchLike): BookingClient {
  const call = <T>(method: string, path: string, body?: unknown, timeoutMs = 45_000) =>
    requestJson<T>(fetchImpl, {
      service: "Booking API",
      url: `${env.BOOKING_API_BASE}${path}`,
      method,
      headers: {
        "x-booking-base-url": env.BOOKING_SITE_BASE,
        ...(env.BOOKING_INTERNAL_API_KEY ? { "x-internal-api-key": env.BOOKING_INTERNAL_API_KEY } : {}),
      },
      body,
      timeoutMs,
    });

  return {
    calculatePrice: (input) => call("POST", "/api/calculate-price", { ...input, selectedExtras: [] }),
    fillProposalPdf: (body) => call("POST", "/api/fill-proposal-pdf", body, 60_000),
    sendProposal: (body) => call("POST", "/api/send-proposal", body, 60_000),
    syncProposal: (body) => call("POST", "/api/hubspot/proposals/sync", body),
    paymentLinkContext: (dealId) => call("GET", `/api/payment-links/context/${encodeURIComponent(dealId)}`),
    generatePaymentLink: (body) => call("POST", "/api/payment-links/generate", body, 60_000),
  };
}
