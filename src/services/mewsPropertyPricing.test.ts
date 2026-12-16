import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getMewsAvailability,
  getMewsQuote,
  resetMewsPricingCaches,
  setMewsPostForTests,
  type MewsPost,
} from "./mewsPropertyPricing.js";
import { zonedMidnightUtcIso } from "./mewsTimeUnits.js";

const COMFORT = "f6367067-9a5d-4047-bd32-b4e500abd069";
const STANDARD = "b9572308-1df6-4243-ad35-b4e500abd069";
const TERRACE = "9f129699-01e9-4b8e-a82d-b4e500abd069";
const ROOFTOP = "e74f23b8-1aad-4835-9670-b4e500abd069";
const TOTALS_FIRST = zonedMidnightUtcIso("2029-01-01", "Europe/Madrid");

function availabilityBody(counts: number, categories: string[]) {
  return {
    CategoryAvailabilities: categories.map((CategoryId) => ({
      CategoryId,
      Availabilities: [counts],
    })),
  };
}

function mockMews(options: {
  stayFree: number;
  totals?: number;
  gross?: number;
  currency?: string;
  rateName?: string;
}): MewsPost {
  return async (endpoint, body) => {
    if (endpoint === "configuration/get") {
      return { status: 200, body: { Enterprise: { Id: "enterprise" } } };
    }
    if (endpoint === "services/getAll") {
      return { status: 200, body: { Services: [{ Id: "service" }] } };
    }
    if (endpoint === "rates/getAll") {
      return {
        status: 200,
        body: {
          Rates: [
            {
              Id: "rate-short",
              IsActive: true,
              Names: { "en-US": options.rateName ?? "Q2 2026 Short-Term Stays" },
            },
          ],
        },
      };
    }
    if (endpoint === "rates/getPricing") {
      return {
        status: 200,
        body: {
          CategoryPrices: [
            {
              CategoryId: COMFORT,
              AmountPrices: [
                { Currency: options.currency ?? "EUR", GrossValue: options.gross ?? 1025, NetValue: 900 },
              ],
            },
            {
              CategoryId: STANDARD,
              AmountPrices: [{ Currency: "EUR", GrossValue: 900, NetValue: 800 }],
            },
          ],
        },
      };
    }
    if (endpoint === "services/getAvailability") {
      const first = String(body.FirstTimeUnitStartUtc || "");
      const counts = first === TOTALS_FIRST ? (options.totals ?? 80) : options.stayFree;
      const categories = first === TOTALS_FIRST ? [COMFORT, STANDARD, TERRACE] : [COMFORT, STANDARD, TERRACE, ROOFTOP];
      return { status: 200, body: availabilityBody(counts, categories) };
    }
    return { status: 404, body: { Message: "unexpected" } };
  };
}

afterEach(() => {
  setMewsPostForTests(null);
  resetMewsPricingCaches();
  delete process.env.MEWS_REQUIRE_EUR;
});

describe("Mews availability", () => {
  it("selects Comfort when the category has more than 50 units and more than 10 free", async () => {
    setMewsPostForTests(mockMews({ stayFree: 20, totals: 80 }));
    const result = await getMewsAvailability({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-04-10",
      checkOut: "2026-05-11",
      today: "2026-01-01",
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.available, true);
    assert.equal(result.dataSource, "mews");
    assert.equal(result.units, 20);
  });

  it("blocks Comfort when fewer than 11 units are free", async () => {
    setMewsPostForTests(mockMews({ stayFree: 5, totals: 80 }));
    const result = await getMewsAvailability({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-04-10",
      checkOut: "2026-05-11",
      today: "2026-01-01",
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.available, false);
    assert.match(result.reason ?? "", /more than 10 free/);
  });

  it("treats Rooftop as bookable when the minimum free count is at least 1", async () => {
    setMewsPostForTests(mockMews({ stayFree: 3 }));
    const result = await getMewsAvailability({
      unitTypeSlug: "the-rooftop",
      checkIn: "2026-06-15",
      checkOut: "2026-08-15",
      today: "2026-01-01",
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.available, true);
    assert.equal(result.units, 3);
  });
});

describe("Mews monthly rate", () => {
  it("quotes from the rounded gross monthly rate and does not treat that as the stay total", async () => {
    setMewsPostForTests(mockMews({ stayFree: 20, totals: 80, gross: 1025.4 }));
    const result = await getMewsQuote({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-04-10",
      checkOut: "2026-05-11",
      people: 1,
      today: "2026-01-01",
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.quote.prePromoMonthlyRent, 1025);
    assert.equal(result.quote.billingModel, "calendar_month_at_list_rate");
    assert.notEqual(result.quote.totalPrice, 1025);
    assert.equal(result.raw.rateName, "Q2 2026 Short-Term Stays");
  });

  it("rejects a non-euro rate when MEWS_REQUIRE_EUR is set", async () => {
    process.env.MEWS_REQUIRE_EUR = "true";
    setMewsPostForTests(mockMews({ stayFree: 20, totals: 80, currency: "USD" }));
    const result = await getMewsQuote({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-04-10",
      checkOut: "2026-05-11",
      people: 1,
      today: "2026-01-01",
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error, "mews_currency");
  });
});
