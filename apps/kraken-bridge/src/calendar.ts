/** Bank holidays in England and Wales, the days Bacs does not process. Each year listed is complete. */
const BANK_HOLIDAYS: ReadonlySet<string> = new Set([
  "2026-01-01", "2026-04-03", "2026-04-06", "2026-05-04", "2026-05-25", "2026-08-31", "2026-12-25", "2026-12-28",
  "2027-01-01", "2027-03-26", "2027-03-29", "2027-05-03", "2027-05-31", "2027-08-30", "2027-12-27", "2027-12-28",
  "2028-01-03", "2028-04-14", "2028-04-17", "2028-05-01", "2028-05-29", "2028-08-28", "2028-12-25", "2028-12-26",
]);
const FIRST_YEAR = "2026";
const LAST_YEAR = "2028";

const toDate = (day: string) => new Date(`${day}T00:00:00Z`);
const toDay = (date: Date) => date.toISOString().slice(0, 10);

/** `null` when the count leaves the years whose holidays are known. */
export function addWorkingDays(from: string, days: number): string | null {
  const date = toDate(from);
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = toDay(date);
    if (day.slice(0, 4) < FIRST_YEAR || day.slice(0, 4) > LAST_YEAR) return null;
    const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6;
    if (!weekend && !BANK_HOLIDAYS.has(day)) left -= 1;
  }
  return toDay(date);
}

/** The same day next month, or that month's last day when it is shorter. */
export function addOneMonth(from: string): string {
  const start = toDate(from);
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 2, 0)).getUTCDate();
  return toDay(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, Math.min(start.getUTCDate(), lastDay))));
}
