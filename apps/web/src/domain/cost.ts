/**
 * What the platform would charge to run this design at the tender's size, from Cloudflare's published prices.
 * Whole numbers throughout: prices are in tenths of a cent, and every step rounds up. It is an estimate from
 * the volumes below and not a measured bill.
 *
 * https://developers.cloudflare.com/workers/platform/pricing/
 * https://developers.cloudflare.com/durable-objects/platform/pricing/
 * https://developers.cloudflare.com/queues/platform/pricing/
 */
import { pence, type Pence } from "@open-trent-payments/payments-core";

export const CUSTOMERS = 2_400_000;
export const MONTHS = 36;
/** £1,300,000 before VAT. See `NOTICE.md`. */
export const TENDER_PENCE = pence(1_560_000_00);
export const TENDER_REFERENCE = "117829-2026";

/** A planning rate of 80p to the dollar. */
const PENCE_PER_DOLLAR = 80;
const TENTHS_OF_A_CENT_PER_DOLLAR = 1_000;
const PLAN = 5_000;
const MILLION = 1_000_000;

export interface Volumes {
  readonly collectionsPerCustomerPerYear: number;
  readonly visitsPerCustomerPerYear: number;
}
export const TENDER_VOLUMES: Volumes = { collectionsPerCustomerPerYear: 12, visitsPerCustomerPerYear: 4 };

const divideUp = (amount: number, by: number) => (amount + ((by - (amount % by)) % by)) / by;
const perMonth = (perCustomerPerYear: number) => divideUp(CUSTOMERS * perCustomerPerYear, 12);

const METERS = [
  // A page, its data and three assets that miss the cache.
  { id: "requests", included: 10 * MILLION, unit: MILLION, price: 300, use: (_: number, visits: number) => visits * 5 },
  { id: "cpu", included: 30 * MILLION, unit: MILLION, price: 20, use: (collections: number, visits: number) => visits * 50 + collections * 5 },
  { id: "ledger-calls", included: MILLION, unit: MILLION, price: 150, use: (collections: number) => collections },
  { id: "rows-written", included: 50 * MILLION, unit: MILLION, price: 1_000, use: (collections: number) => collections * 8 },
  // One collection in fifty comes back, over two queues of three operations each.
  { id: "queue", included: MILLION, unit: MILLION, price: 400, use: (collections: number) => divideUp(collections, 50) * 6 },
  // Every collection kept for the whole contract at 1 kB, charged from the first month.
  { id: "storage", included: 5, unit: 1, price: 200, use: (collections: number) => divideUp(collections * MONTHS, MILLION) },
] as const;
export type MeterId = (typeof METERS)[number]["id"];

export interface CostLine {
  readonly id: MeterId;
  readonly used: number;
  readonly included: number;
  readonly pence: Pence;
}

export interface Cost {
  readonly planPence: Pence;
  readonly lines: ReadonlyArray<CostLine>;
  readonly monthPence: Pence;
  readonly contractPence: Pence;
}

const toPence = (tenthsOfACent: number) => pence(divideUp(tenthsOfACent * PENCE_PER_DOLLAR, TENTHS_OF_A_CENT_PER_DOLLAR));

export function hostingCost({ collectionsPerCustomerPerYear, visitsPerCustomerPerYear }: Volumes): Cost {
  const collections = perMonth(collectionsPerCustomerPerYear);
  const visits = perMonth(visitsPerCustomerPerYear);
  const lines = METERS.map(({ id, included, unit, price, use }): CostLine => {
    const used = use(collections, visits);
    return { id, used, included, pence: toPence(divideUp(Math.max(used - included, 0), unit) * price) };
  });
  const planPence = toPence(PLAN);
  const monthPence = pence(lines.reduce<number>((total, line) => total + line.pence, planPence));
  return { planPence, lines, monthPence, contractPence: pence(monthPence * MONTHS) };
}
