export interface MonthStayRange {
  firstTimeUnitStartUtc: string;
  firstTimeUnitStartUtcCandidates: string[];
  lastTimeUnitStartUtc: string;
  stayEndUtc: string;
  availabilityLastTimeUnitCandidates: string[];
}

function parseDateOnlyParts(iso: string): { y: number; mo: number; d: number } | null {
  const match = String(iso).trim().split("T")[0]?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return { y: Number(match[1]), mo: Number(match[2]) - 1, d: Number(match[3]) };
}

function dateOnlyFromParts(y: number, monthIndex0: number, day: number): string {
  return `${y}-${String(monthIndex0 + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function monthTimeUnitStartUtc(year: number, monthIndex0: number, hourUtc: number): string {
  return new Date(Date.UTC(year, monthIndex0, 1, hourUtc, 0, 0)).toISOString().slice(0, 19) + "Z";
}

/** UTC instant of local midnight on dateStr in timeZone. */
export function zonedMidnightUtcIso(dateStr: string, timeZone: string): string {
  const parts = parseDateOnlyParts(dateStr);
  if (!parts) throw new Error("Invalid date for Mews time unit");
  const utcGuess = new Date(Date.UTC(parts.y, parts.mo, parts.d, 0, 0, 0));
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const bag: Record<string, string> = {};
  for (const part of dtf.formatToParts(utcGuess)) {
    if (part.type !== "literal") bag[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    Number(bag.year),
    Number(bag.month) - 1,
    Number(bag.day),
    Number(bag.hour) % 24,
    Number(bag.minute),
    Number(bag.second)
  );
  const midnightUtc = new Date(utcGuess.getTime() - (asUtc - utcGuess.getTime()));
  return midnightUtc.toISOString().slice(0, 19) + "Z";
}

function unique(values: string[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/**
 * Monthly service boundaries.
 * With a timezone, the time unit is local midnight on the 1st.
 * Without one, try hourUtc then the other of 04:00/05:00 UTC, because monthly
 * services shift an hour around daylight saving and Mews only accepts an exact start.
 */
export function monthStayRange(
  checkIn: string,
  checkOut: string,
  timeZone: string | undefined,
  hourUtc = 4
): MonthStayRange {
  const inParts = parseDateOnlyParts(checkIn);
  const outParts = parseDateOnlyParts(checkOut);
  if (!inParts || !outParts) {
    throw new Error("Invalid checkIn/checkOut for Mews month range");
  }

  let endY = outParts.y;
  let endMo = outParts.mo + 1;
  if (endMo > 11) {
    endMo = 0;
    endY += 1;
  }

  if (timeZone) {
    const firstTimeUnitStartUtc = zonedMidnightUtcIso(
      dateOnlyFromParts(inParts.y, inParts.mo, 1),
      timeZone
    );
    const lastTimeUnitStartUtc = zonedMidnightUtcIso(
      dateOnlyFromParts(outParts.y, outParts.mo, 1),
      timeZone
    );
    const stayEndUtc = zonedMidnightUtcIso(dateOnlyFromParts(endY, endMo, 1), timeZone);
    return {
      firstTimeUnitStartUtc,
      firstTimeUnitStartUtcCandidates: [firstTimeUnitStartUtc],
      lastTimeUnitStartUtc,
      stayEndUtc,
      availabilityLastTimeUnitCandidates: unique([stayEndUtc, lastTimeUnitStartUtc]),
    };
  }

  const altHour = hourUtc === 4 ? 5 : 4;
  const firstCandidates = [
    monthTimeUnitStartUtc(inParts.y, inParts.mo, hourUtc),
    monthTimeUnitStartUtc(inParts.y, inParts.mo, altHour),
  ];
  const stayEndUtc = monthTimeUnitStartUtc(endY, endMo, hourUtc);
  const lastTimeUnitStartUtc = monthTimeUnitStartUtc(outParts.y, outParts.mo, hourUtc);
  return {
    firstTimeUnitStartUtc: firstCandidates[0],
    firstTimeUnitStartUtcCandidates: firstCandidates,
    lastTimeUnitStartUtc,
    stayEndUtc,
    availabilityLastTimeUnitCandidates: unique([
      stayEndUtc,
      lastTimeUnitStartUtc,
      monthTimeUnitStartUtc(outParts.y, outParts.mo, altHour),
      monthTimeUnitStartUtc(endY, endMo, altHour),
    ]),
  };
}
