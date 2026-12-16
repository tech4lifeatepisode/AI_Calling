import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { nightsBetween, todayDateOnly } from "./dateUtils.js";
import { logger } from "./logger.js";
import type { MewsRate } from "./mewsQuarterlyRates.js";
import { calendarQuarterFromCheckIn, pickQuarterlyRate } from "./mewsQuarterlyRates.js";
import {
  buildStayQuote,
  canonicalRoomSlug,
  categoryMeetsInventory,
  classifyStay,
  isStudioInventorySlug,
  promoSwapTarget,
  runBusinessRuleAvailability,
  type BuiltQuote,
} from "./mewsQuoteMath.js";
import { monthStayRange } from "./mewsTimeUnits.js";

export interface MewsPostResult {
  status: number;
  body: Record<string, unknown> | null;
  networkError?: boolean;
}

export type MewsPost = (endpoint: string, body: Record<string, unknown>) => Promise<MewsPostResult>;

interface MappingSlug {
  resourceCategoryId: string;
  label: string;
}

interface PropertyMapping {
  enterpriseId: string;
  enterpriseName: string;
  serviceId: string;
  serviceName: string;
  timeUnitPeriod: string;
  monthTimeUnitStartUtcHour: number;
  enterpriseTimeZone?: string;
  slugs: Record<string, MappingSlug>;
}

const RATES_CACHE_MS = 10 * 60 * 1000;
const INVENTORY_CACHE_MS = 90_000;
const TOTALS_CACHE_MS = 60 * 60 * 1000;
const SCOPE_CACHE_MS = 10 * 60 * 1000;
const TOTALS_CHECK_IN = "2029-01-01";
const TOTALS_CHECK_OUT = "2029-02-01";

let ratesCache: { serviceId: string; rates: MewsRate[]; at: number } | null = null;
let scopeCache: { serviceId: string; at: number } | null = null;
let totalsCache: { at: number; totals: Record<string, number> } | null = null;
const inventoryCache = new Map<string, { at: number; value: InventoryResult }>();
let postOverride: MewsPost | null = null;

function envStr(key: string): string {
  const raw = process.env[key];
  if (raw == null) return "";
  return String(raw).trim().replace(/^["']|["']$/g, "");
}

function loadMapping(): PropertyMapping {
  const mappingPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "../config/mews-carabanchel-mapping.json"
  );
  const mapping = JSON.parse(readFileSync(mappingPath, "utf8")) as PropertyMapping;
  const serviceId = envStr("MEWS_LONG_STAY_SERVICE_ID") || envStr("MEWS_SERVICE_ID") || mapping.serviceId;
  const enterpriseId = envStr("MEWS_ENTERPRISE_ID") || mapping.enterpriseId;
  return {
    ...mapping,
    serviceId,
    enterpriseId,
  };
}

function authBody(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ClientToken: envStr("MEWS_CLIENT_TOKEN"),
    AccessToken: envStr("MEWS_ACCESS_TOKEN"),
    Client: envStr("MEWS_CLIENT") || "Episode Website",
    ...extra,
  };
}

async function defaultMewsPost(endpoint: string, body: Record<string, unknown>): Promise<MewsPostResult> {
  const clientToken = envStr("MEWS_CLIENT_TOKEN");
  const accessToken = envStr("MEWS_ACCESS_TOKEN");
  if (!clientToken || !accessToken) {
    return {
      status: 503,
      body: { Message: "Mews credentials are not configured" },
      networkError: true,
    };
  }

  const base = (envStr("MEWS_CONNECTOR_BASE_URL") || "https://api.mews.com/api/connector/v1").replace(/\/$/, "");
  const url = `${base}/${endpoint.replace(/^\//, "")}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: Record<string, unknown> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { Message: "Invalid JSON from Mews" };
      }
    }
    if (response.status === 429) {
      logger.warn("Mews rate limited", { endpoint });
    }
    return { status: response.status, body: parsed };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("Mews request failed", { endpoint, message });
    return { status: 0, body: { Message: message }, networkError: true };
  } finally {
    clearTimeout(timer);
  }
}

async function mewsPost(endpoint: string, body: Record<string, unknown>): Promise<MewsPostResult> {
  const post = postOverride ?? defaultMewsPost;
  return post(endpoint, body);
}

export function setMewsPostForTests(post: MewsPost | null): void {
  postOverride = post;
}

export function resetMewsPricingCaches(): void {
  ratesCache = null;
  scopeCache = null;
  totalsCache = null;
  inventoryCache.clear();
}

function categoryId(map: PropertyMapping, unitTypeSlug: string): string | null {
  const canonical = canonicalRoomSlug(unitTypeSlug);
  return map.slugs[canonical]?.resourceCategoryId ?? null;
}

async function assertConnectorScope(map: PropertyMapping): Promise<{ ok: true } | { ok: false; message: string }> {
  if (scopeCache && scopeCache.serviceId === map.serviceId && Date.now() - scopeCache.at < SCOPE_CACHE_MS) {
    return { ok: true };
  }
  const configuration = await mewsPost("configuration/get", authBody());
  if (configuration.status !== 200) {
    return { ok: false, message: "Mews configuration check failed" };
  }
  const services = await mewsPost(
    "services/getAll",
    authBody({ ServiceIds: [map.serviceId], Limitation: { Count: 1 } })
  );
  const list = (services.body?.Services as unknown[]) || [];
  if (services.status !== 200 || list.length === 0) {
    return { ok: false, message: "Mews token cannot see the Carabanchel long-stay service" };
  }
  scopeCache = { serviceId: map.serviceId, at: Date.now() };
  return { ok: true };
}

async function loadRates(serviceId: string): Promise<MewsRate[] | null> {
  const now = Date.now();
  if (ratesCache && ratesCache.serviceId === serviceId && now - ratesCache.at < RATES_CACHE_MS) {
    return ratesCache.rates;
  }
  const rates: MewsRate[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 50; page += 1) {
    const limitation: Record<string, unknown> = { Count: 100 };
    if (cursor) limitation.Cursor = cursor;
    const response = await mewsPost(
      "rates/getAll",
      authBody({
        ServiceIds: [serviceId],
        Extent: { Rates: true, RateGroups: false },
        Limitation: limitation,
      })
    );
    if (response.status !== 200) return page === 0 ? null : rates;
    const batch = (response.body?.Rates as MewsRate[]) || [];
    rates.push(...batch);
    cursor = typeof response.body?.Cursor === "string" ? response.body.Cursor : null;
    if (!cursor || batch.length < 100) break;
  }
  ratesCache = { serviceId, rates, at: now };
  return rates;
}

function listMonthlyRate(pricingBody: Record<string, unknown> | null, resourceCategoryId: string): {
  monthly: number | null;
  currency: string;
} {
  const rows = (pricingBody?.CategoryPrices as Array<Record<string, unknown>>) || [];
  const row = rows.find((entry) => entry.CategoryId === resourceCategoryId);
  const amounts = (row?.AmountPrices as Array<Record<string, unknown>>) || [];
  const first = amounts[0];
  const gross = Number(first?.GrossValue);
  const net = Number(first?.NetValue);
  const monthly = Number.isFinite(gross) && gross > 0 ? gross : net;
  const currency = String(first?.Currency || "").toUpperCase();
  if (!Number.isFinite(monthly) || monthly <= 0) return { monthly: null, currency };
  return { monthly: Math.round(monthly), currency };
}

export interface ListRateResult {
  ok: true;
  baseMonthlyRate: number;
  currency: string;
  rateId: string;
  rateName: string;
  stayKind: "short" | "mid" | "long";
  resourceCategoryId: string;
}

export async function fetchMewsListMonthlyRateForStay(input: {
  unitTypeSlug: string;
  checkIn: string;
  checkOut: string;
}): Promise<ListRateResult | { ok: false; reason: string; message: string }> {
  const map = loadMapping();
  const canonical = canonicalRoomSlug(input.unitTypeSlug);
  const resourceCategoryId = categoryId(map, canonical);
  if (!resourceCategoryId) {
    return { ok: false, reason: "mews_unit_not_mapped", message: "Unknown room type." };
  }

  const scope = await assertConnectorScope(map);
  if (!scope.ok) return { ok: false, reason: "mews_scope", message: scope.message };

  const stayKind = classifyStay(nightsBetween(input.checkIn, input.checkOut));
  if (stayKind === "other") {
    return { ok: false, reason: "mews_stay_not_bookable", message: "Stay must be between 30 and 363 nights." };
  }

  const rates = await loadRates(map.serviceId);
  if (!rates) {
    return { ok: false, reason: "mews_rates_http", message: "Could not load Mews rates." };
  }
  const rate = pickQuarterlyRate(rates, input.checkIn, stayKind);
  if (!rate) {
    const { year, quarter } = calendarQuarterFromCheckIn(input.checkIn);
    return {
      ok: false,
      reason: "mews_rate_not_found",
      message: `No quarterly rate for Q${quarter} ${year} / ${stayKind}.`,
    };
  }

  const range = monthStayRange(
    input.checkIn,
    input.checkOut,
    map.enterpriseTimeZone,
    map.monthTimeUnitStartUtcHour ?? 4
  );
  let pricing: MewsPostResult | null = null;
  for (const candidate of range.firstTimeUnitStartUtcCandidates) {
    pricing = await mewsPost(
      "rates/getPricing",
      authBody({
        RateId: rate.id,
        FirstTimeUnitStartUtc: candidate,
        LastTimeUnitStartUtc: candidate,
      })
    );
    if (pricing.status === 200) break;
    const message = String(pricing.body?.Message || "");
    if (!message.includes("FirstTimeUnitStartUtc")) break;
  }

  if (!pricing || pricing.status !== 200) {
    return { ok: false, reason: "mews_get_pricing_http", message: "Mews did not return a monthly rate." };
  }

  const priced = listMonthlyRate(pricing.body, resourceCategoryId);
  if (!priced.monthly) {
    return { ok: false, reason: "mews_get_pricing_empty", message: "Mews did not return a monthly rate." };
  }
  const requireEur = ["true", "1", "yes"].includes(envStr("MEWS_REQUIRE_EUR").toLowerCase());
  if (requireEur && priced.currency && priced.currency !== "EUR") {
    return { ok: false, reason: "mews_currency", message: "Mews rate is not in euros." };
  }

  return {
    ok: true,
    baseMonthlyRate: priced.monthly,
    currency: priced.currency,
    rateId: rate.id,
    rateName: rate.name,
    stayKind,
    resourceCategoryId,
  };
}

async function availabilityByCategory(input: {
  map: PropertyMapping;
  checkIn: string;
  checkOut: string;
}): Promise<{ ok: true; byId: Map<string, number[]> } | { ok: false; message: string }> {
  const range = monthStayRange(
    input.checkIn,
    input.checkOut,
    input.map.enterpriseTimeZone,
    input.map.monthTimeUnitStartUtcHour ?? 4
  );
  let last: MewsPostResult | null = null;
  for (const first of range.firstTimeUnitStartUtcCandidates) {
    for (const lastUnit of range.availabilityLastTimeUnitCandidates) {
      last = await mewsPost(
        "services/getAvailability",
        authBody({
          ServiceId: input.map.serviceId,
          FirstTimeUnitStartUtc: first,
          LastTimeUnitStartUtc: lastUnit,
          Metrics: ["Availability"],
        })
      );
      if (last.status === 200) {
        const rows = (last.body?.CategoryAvailabilities as Array<Record<string, unknown>>) || [];
        const byId = new Map<string, number[]>();
        for (const row of rows) {
          const id = String(row.CategoryId || "");
          if (!id) continue;
          const counts = ((row.Availabilities as unknown[]) || []).map((value) => Number(value) || 0);
          byId.set(id, counts);
        }
        return { ok: true, byId };
      }
      const message = String(last.body?.Message || "");
      if (message.includes("FirstTimeUnitStartUtc")) break;
      if (!message.includes("LastTimeUnitStartUtc")) {
        return { ok: false, message: "Mews availability request failed." };
      }
    }
  }
  return { ok: false, message: "Mews availability request failed." };
}

function countsFor(byId: Map<string, number[]>, resourceCategoryId: string): number[] | null {
  const counts = byId.get(resourceCategoryId);
  if (!counts || counts.length === 0) return null;
  return counts;
}

interface InventoryResult {
  ok: boolean;
  message?: string;
  units: Record<string, { selectable: boolean; totalUnits: number; availableUnits: number; reason?: string }>;
}

async function loadStudioInventory(checkIn: string, checkOut: string): Promise<InventoryResult> {
  const key = `${checkIn}|${checkOut}`;
  const cached = inventoryCache.get(key);
  if (cached && Date.now() - cached.at < INVENTORY_CACHE_MS) return cached.value;

  const map = loadMapping();
  const [totals, stay] = await Promise.all([
    categoryTotals(map),
    availabilityByCategory({ map, checkIn, checkOut }),
  ]);
  if (!totals.ok) return { ok: false, message: totals.message, units: {} };
  if (!stay.ok) return { ok: false, message: stay.message, units: {} };

  const units: InventoryResult["units"] = {};
  for (const slug of ["the-comfort", "the-standard", "the-standard-with-terrace"]) {
    const resourceCategoryId = map.slugs[slug]?.resourceCategoryId;
    if (!resourceCategoryId) continue;
    const counts = countsFor(stay.byId, resourceCategoryId);
    const availableUnits = counts ? Math.min(...counts) : 0;
    const totalUnits = totals.totals[slug] ?? 0;
    const selectable = categoryMeetsInventory(totalUnits, availableUnits);
    units[slug] = {
      selectable,
      totalUnits,
      availableUnits,
      reason: selectable
        ? undefined
        : "This room type needs more than 50 units and more than 10 free for those dates.",
    };
  }

  const value: InventoryResult = { ok: true, units };
  inventoryCache.set(key, { at: Date.now(), value });
  return value;
}

async function categoryTotals(
  map: PropertyMapping
): Promise<{ ok: true; totals: Record<string, number> } | { ok: false; message: string }> {
  if (totalsCache && Date.now() - totalsCache.at < TOTALS_CACHE_MS) {
    return { ok: true, totals: totalsCache.totals };
  }
  const probe = await availabilityByCategory({
    map,
    checkIn: TOTALS_CHECK_IN,
    checkOut: TOTALS_CHECK_OUT,
  });
  if (!probe.ok) return probe;
  const totals: Record<string, number> = {};
  for (const slug of ["the-comfort", "the-standard", "the-standard-with-terrace"]) {
    const resourceCategoryId = map.slugs[slug]?.resourceCategoryId;
    if (!resourceCategoryId) continue;
    const counts = countsFor(probe.byId, resourceCategoryId);
    totals[slug] = counts ? Math.max(...counts) : 0;
  }
  totalsCache = { at: Date.now(), totals };
  return { ok: true, totals };
}

export interface MewsAvailabilitySuccess {
  ok: true;
  available: boolean;
  days: number;
  stayType: string;
  dataSource: "mews";
  reason?: string;
  units: number;
  raw: Record<string, unknown>;
}

export async function getMewsAvailability(input: {
  unitTypeSlug: string;
  checkIn: string;
  checkOut: string;
  today?: string;
}): Promise<MewsAvailabilitySuccess | { ok: false; error: string; message: string }> {
  const map = loadMapping();
  const canonical = canonicalRoomSlug(input.unitTypeSlug);
  const known = Boolean(categoryId(map, canonical));
  const today = input.today ?? todayDateOnly();
  const rules = runBusinessRuleAvailability(canonical, input.checkIn, input.checkOut, today, known);
  const days = nightsBetween(input.checkIn, input.checkOut);
  if (!rules.available) {
    return {
      ok: true,
      available: false,
      days,
      stayType: classifyStay(days),
      dataSource: "mews",
      reason: rules.message,
      units: 0,
      raw: { dataSource: "mews", code: rules.code },
    };
  }

  const resourceCategoryId = categoryId(map, canonical);
  if (!resourceCategoryId) {
    return { ok: false, error: "mews_unit_not_mapped", message: "Unknown room type." };
  }

  try {
    if (isStudioInventorySlug(canonical)) {
      const inventory = await loadStudioInventory(input.checkIn, input.checkOut);
      if (!inventory.ok) {
        logger.warn("Mews studio inventory failed", { message: inventory.message });
        return {
          ok: false,
          error: "mews_availability_failed",
          message: "Could not check room availability right now. Please try again shortly.",
        };
      }
      const row = inventory.units[canonical];
      const available = Boolean(row?.selectable);
      return {
        ok: true,
        available,
        days,
        stayType: classifyStay(days),
        dataSource: "mews",
        reason: available ? undefined : row?.reason ?? "No availability for those dates.",
        units: row?.availableUnits ?? 0,
        raw: {
          dataSource: "mews",
          units: row?.availableUnits ?? 0,
          totalUnits: row?.totalUnits ?? 0,
          resourceCategoryId,
          serviceId: map.serviceId,
        },
      };
    }

    const stay = await availabilityByCategory({ map, checkIn: input.checkIn, checkOut: input.checkOut });
    if (!stay.ok) {
      logger.warn("Mews availability failed", { message: stay.message });
      return {
        ok: false,
        error: "mews_availability_failed",
        message: "Could not check room availability right now. Please try again shortly.",
      };
    }
    const counts = countsFor(stay.byId, resourceCategoryId);
    if (!counts) {
      return {
        ok: false,
        error: "mews_availability_failed",
        message: "Could not check room availability right now. Please try again shortly.",
      };
    }
    const minUnits = Math.min(...counts);
    const available = minUnits >= 1;
    return {
      ok: true,
      available,
      days,
      stayType: classifyStay(days),
      dataSource: "mews",
      reason: available ? undefined : "No availability for those dates.",
      units: minUnits,
      raw: {
        dataSource: "mews",
        minAvailability: minUnits,
        resourceCategoryId,
        serviceId: map.serviceId,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("Mews availability failed", { message });
    return {
      ok: false,
      error: "mews_availability_failed",
      message: "Could not check room availability right now. Please try again shortly.",
    };
  }
}

export async function getMewsQuote(input: {
  unitTypeSlug: string;
  checkIn: string;
  checkOut: string;
  people: number;
  promoCode?: string;
  paymentOption?: string;
  today?: string;
}): Promise<{ ok: true; quote: BuiltQuote; raw: Record<string, unknown> } | { ok: false; error: string; message: string }> {
  const availability = await getMewsAvailability(input);
  if (!availability.ok) return availability;
  if (!availability.available) {
    return {
      ok: false,
      error: "room_not_available",
      message: availability.reason ?? "No availability for those dates.",
    };
  }

  const rate = await fetchMewsListMonthlyRateForStay(input);
  if (!rate.ok) {
    logger.warn("Mews list rate failed", { reason: rate.reason });
    return {
      ok: false,
      error: rate.reason,
      message: "Could not retrieve pricing right now. Please try again shortly.",
    };
  }

  let swapMonthlyRate: number | null = null;
  const swapTarget = promoSwapTarget(input.promoCode);
  if (swapTarget) {
    const swapped = await fetchMewsListMonthlyRateForStay({
      unitTypeSlug: swapTarget,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
    });
    if (swapped.ok) swapMonthlyRate = swapped.baseMonthlyRate;
  }

  const today = input.today ?? todayDateOnly();
  const quote = buildStayQuote({
    unitTypeSlug: canonicalRoomSlug(input.unitTypeSlug),
    checkIn: input.checkIn,
    checkOut: input.checkOut,
    people: input.people,
    listMonthlyRate: rate.baseMonthlyRate,
    promoCode: input.promoCode,
    paymentOption: input.paymentOption,
    swapMonthlyRate,
    today,
  });

  return {
    ok: true,
    quote,
    raw: {
      dataSource: "mews",
      billingModel: quote.billingModel,
      rateId: rate.rateId,
      rateName: rate.rateName,
      currency: rate.currency,
      listMonthlyRate: rate.baseMonthlyRate,
      baseMonthlyRate: quote.baseMonthlyRate,
      precioMensualDisplay: quote.precioMensualDisplay,
      prePromoMonthlyRent: quote.prePromoMonthlyRent,
      securityDeposit: quote.securityDeposit,
      additionalPersonFee: quote.additionalPersonFee,
      totalDueNow: quote.totalDueNow,
      totalDueOnDocs: quote.totalDueOnDocs,
      totalRent: quote.totalRent,
      totalPrice: quote.totalPrice,
      stayKind: quote.stayKind,
      days: quote.days,
      appliedPromo: quote.appliedPromo,
      promoError: quote.promoError,
      breakdown: quote.breakdown,
    },
  };
}
