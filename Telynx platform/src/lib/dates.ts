export const MADRID = "Europe/Madrid";
const DAY_MS = 86_400_000;

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function madridDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: MADRID }).format(date);
}

export function madridWeekday(date: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: MADRID, weekday: "long" }).format(date);
}

export function madridHour(date: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: MADRID, hour: "2-digit", hour12: false }).format(date)
  );
}

export function addDays(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function addMonths(isoDate: string, months: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

export function nightsBetween(checkIn: string, checkOut: string): number {
  return Math.round(
    (Date.parse(`${checkOut}T00:00:00Z`) - Date.parse(`${checkIn}T00:00:00Z`)) / DAY_MS
  );
}

export function formatDate(isoDate: string, language: "en" | "es"): string {
  return new Intl.DateTimeFormat(language === "en" ? "en-GB" : "es-ES", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${isoDate}T12:00:00Z`));
}

export function formatDateTimeMadrid(iso: string, language: "en" | "es"): string {
  return new Intl.DateTimeFormat(language === "en" ? "en-GB" : "es-ES", {
    timeZone: MADRID,
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}
