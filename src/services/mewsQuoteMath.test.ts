import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addDays } from "./dateUtils.js";
import { pickQuarterlyRate } from "./mewsQuarterlyRates.js";
import { zonedMidnightUtcIso } from "./mewsTimeUnits.js";
import {
  buildStayQuote,
  calculateDetailedMonthlyBreakdown,
  isFiveMonthsAndOneDay,
  runBusinessRuleAvailability,
} from "./mewsQuoteMath.js";

describe("mews time units", () => {
  it("uses Madrid local midnight, including the daylight-saving shift", () => {
    assert.equal(zonedMidnightUtcIso("2026-01-01", "Europe/Madrid"), "2025-12-31T23:00:00Z");
    assert.equal(zonedMidnightUtcIso("2026-07-01", "Europe/Madrid"), "2026-06-30T22:00:00Z");
  });
});

describe("quarterly rate lookup", () => {
  const rates = [
    { Id: "exact", IsActive: true, Names: { "en-US": "Q2 2026 Mid-Term Stays" } },
    { Id: "loose", IsActive: true, Names: { "en-US": "Special Q4 2026 Long stay product" } },
    { Id: "inactive", IsActive: false, Names: { "en-US": "Q2 2026 Short-Term Stays" } },
  ];

  it("prefers the exact check-in quarter name", () => {
    const picked = pickQuarterlyRate(rates, "2026-04-10", "mid");
    assert.equal(picked?.id, "exact");
    assert.equal(picked?.match, "year_quarter");
  });

  it("accepts a loose name that contains the quarter, year, and stay bucket", () => {
    const picked = pickQuarterlyRate(rates, "2026-11-02", "long");
    assert.equal(picked?.id, "loose");
    assert.equal(picked?.match, "loose");
  });

  it("ignores inactive rates", () => {
    assert.equal(pickQuarterlyRate(rates, "2026-04-10", "short"), null);
  });
});

describe("calendar proration and deposit", () => {
  it("bills 12 January as 20 inclusive days", () => {
    const breakdown = calculateDetailedMonthlyBreakdown(
      "the-comfort",
      "2026-01-12",
      "2026-02-01",
      1025,
      1,
      1025
    );
    assert.equal(breakdown.breakdown[0]?.days, 20);
    assert.equal(breakdown.breakdown[0]?.rent, 661.29);
    assert.equal(breakdown.breakdown[0]?.isFullMonth, false);
  });

  it("bills a full calendar month at the list rate", () => {
    const breakdown = calculateDetailedMonthlyBreakdown(
      "the-standard",
      "2026-02-01",
      "2026-03-01",
      1025,
      1,
      1025
    );
    assert.equal(breakdown.breakdown[0]?.isFullMonth, true);
    assert.equal(breakdown.breakdown[0]?.rent, 1025);
  });

  it("charges half the pre-promo basis on a short stay and the full basis after that", () => {
    const short = buildStayQuote({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-04-01",
      checkOut: "2026-05-02",
      people: 2,
      listMonthlyRate: 1000,
      today: "2026-01-01",
    });
    assert.equal(short.stayKind, "short");
    assert.equal(short.securityDeposit, 550);
    assert.equal(short.totalDueNow > 0, true);
    assert.equal(short.totalDueOnDocs, 0);

    const mid = buildStayQuote({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-04-01",
      checkOut: addDays("2026-04-01", 120),
      people: 1,
      listMonthlyRate: 1000,
      today: "2026-01-01",
    });
    assert.equal(mid.stayKind, "mid");
    assert.equal(mid.securityDeposit, 1000);
  });

  it("keeps a long stay's second-person fee out of the amount due on documents", () => {
    const quote = buildStayQuote({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-01-01",
      checkOut: "2026-09-01",
      people: 2,
      listMonthlyRate: 1000,
      today: "2025-12-01",
    });
    assert.equal(quote.stayKind, "long");
    assert.equal(quote.totalDueNow, 0);
    assert.equal(quote.totalDueOnDocs, quote.totalRent);
    assert.equal(quote.additionalPersonFee > 0, true);
    assert.notEqual(quote.totalDueOnDocs, quote.totalRent + quote.additionalPersonFee);
  });

  it("charges only the first breakdown month of the second-person fee for a monthly installment", () => {
    const quote = buildStayQuote({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-04-01",
      checkOut: "2026-08-01",
      people: 2,
      listMonthlyRate: 1000,
      paymentOption: "monthly",
      today: "2026-01-01",
    });
    assert.equal(quote.stayKind, "mid");
    assert.equal(quote.additionalPersonFee, 100);
  });

  it("does not add a second-person fee on Studio Standard", () => {
    const quote = buildStayQuote({
      unitTypeSlug: "the-standard",
      checkIn: "2026-04-01",
      checkOut: addDays("2026-04-01", 180),
      people: 2,
      listMonthlyRate: 1000,
      today: "2026-01-01",
    });
    assert.equal(quote.additionalPersonFee, 0);
    assert.equal(quote.precioMensualDisplay, 1000);
  });
});

describe("promos", () => {
  it("prices Comfort on the Standard list rate for UPGRADE 2026", () => {
    const quote = buildStayQuote({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-04-01",
      checkOut: addDays("2026-04-01", 180),
      people: 1,
      listMonthlyRate: 1100,
      swapMonthlyRate: 900,
      promoCode: "UPGRADE 2026",
      today: "2026-06-01",
    });
    assert.equal(quote.appliedPromo, "UPGRADE 2026");
    assert.equal(quote.baseMonthlyRate, 900);
    assert.equal(quote.prePromoMonthlyRent, 1100);
    assert.equal(quote.securityDeposit, 1100);
  });

  it("leaves an expired percentage promo off the rate", () => {
    const quote = buildStayQuote({
      unitTypeSlug: "the-comfort",
      checkIn: "2026-04-01",
      checkOut: addDays("2026-04-01", 270),
      people: 1,
      listMonthlyRate: 1000,
      promoCode: "5% LONG STAY",
      today: "2026-12-16",
    });
    assert.equal(quote.baseMonthlyRate, 1000);
    assert.match(quote.promoError ?? "", /expired/);
  });

  it("replaces the Standard monthly rate for the mid-term Black Friday code and keeps the deposit on the list rate", () => {
    const quote = buildStayQuote({
      unitTypeSlug: "the-standard",
      checkIn: "2026-04-01",
      checkOut: addDays("2026-04-01", 200),
      people: 1,
      listMonthlyRate: 1200,
      promoCode: "BLACK FRIDAY STANDARD MID",
      today: "2026-12-16",
    });
    assert.equal(quote.baseMonthlyRate, 1025);
    assert.equal(quote.securityDeposit, 1200);
    assert.equal(quote.appliedPromo, "Black Friday - The Standard Mid Term Stay");
  });

  it("waives the second-person fee without reducing the deposit", () => {
    const quote = buildStayQuote({
      unitTypeSlug: "studio-comfort",
      checkIn: "2026-04-01",
      checkOut: addDays("2026-04-01", 271),
      people: 2,
      listMonthlyRate: 1000,
      promoCode: "SECOND PERSON FREE",
      today: "2026-01-01",
    });
    assert.equal(quote.additionalPersonFee, 0);
    assert.equal(quote.securityDeposit, 1100);
    assert.equal(quote.appliedPromo, "Second Person Free");
  });
});

describe("business rules", () => {
  it("requires 5 months and 1 day for Studio Standard", () => {
    assert.equal(isFiveMonthsAndOneDay("2026-06-01", "2026-11-01"), false);
    assert.equal(isFiveMonthsAndOneDay("2026-06-01", "2026-11-02"), true);
    const tooShort = runBusinessRuleAvailability(
      "the-standard",
      "2026-06-01",
      "2026-11-01",
      "2026-01-01",
      true
    );
    assert.equal(tooShort.available, false);
  });

  it("allows a summer Rooftop under 90 nights and still blocks the two-bedroom rooftop", () => {
    const rooftop = runBusinessRuleAvailability(
      "the-rooftop",
      "2026-06-15",
      "2026-08-15",
      "2026-01-01",
      true
    );
    const twoBedRoof = runBusinessRuleAvailability(
      "the-two-bedroom-rooftop",
      "2026-06-15",
      "2026-08-15",
      "2026-01-01",
      true
    );
    assert.equal(rooftop.available, true);
    assert.equal(twoBedRoof.available, false);
  });
});
