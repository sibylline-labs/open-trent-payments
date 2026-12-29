import { formatGbp, type IsoDate, type Pence, pence } from "@open-trent-payments/payments-core";
import type { Locale } from "./i18n/index.tsx";

/** Written out, because a Worker and a browser may not carry the same Welsh locale data. */
const NAMES: Readonly<Record<Locale, { readonly days: ReadonlyArray<string>; readonly months: ReadonlyArray<string> }>> = {
  "en-GB": {
    days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    months: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  },
  "cy-GB": {
    days: ["Dydd Sul", "Dydd Llun", "Dydd Mawrth", "Dydd Mercher", "Dydd Iau", "Dydd Gwener", "Dydd Sadwrn"],
    months: ["Ionawr", "Chwefror", "Mawrth", "Ebrill", "Mai", "Mehefin", "Gorffennaf", "Awst", "Medi", "Hydref", "Tachwedd", "Rhagfyr"],
  },
};
export const WEEKDAY_HEADINGS: Readonly<Record<Locale, ReadonlyArray<string>>> = {
  "en-GB": ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  "cy-GB": ["Llun", "Maw", "Mer", "Iau", "Gwe", "Sad", "Sul"],
};

/** `Monday 1 February 2027`. */
export function dateText(date: IsoDate, locale: Locale): string {
  const { days, months } = NAMES[locale];
  const day = new Date(`${date}T00:00:00Z`);
  return `${days[day.getUTCDay()]} ${day.getUTCDate()} ${months[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
}

export const dayOfMonth = (date: IsoDate) => Number(date.slice(8));

/** `£1,560,000`, or `£17.60` when there are odd pence. */
export const poundsText = (amount: Pence) => formatGbp(amount).replace(/\.00$/, "");

/** Up to the next whole pound, for a figure that is only an estimate. */
export const roundedPoundsText = (amount: Pence) => poundsText(pence(amount + ((100 - (amount % 100)) % 100)));

export const countText = (count: number) => count.toLocaleString("en-GB");
