/** The browser's one call to this site's own `/api` route. */
import type { Schedule } from "./contract.ts";

/** Invented accounts the offline Kraken knows, one per situation. */
export const DEMO_ACCOUNTS = ["A-1A2B3C4D", "A-2B3C4D5E", "A-3C4D5E6F", "A-4D5E6F7A", "A-5E6F7A8B", "A-6F7A8B9C"] as const;

/** Null when the gateway has no such account. */
export async function getSchedule(accountId: string, signal: AbortSignal): Promise<Schedule | null> {
  const response = await fetch(`/api/schedules/${accountId}`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("schedule_unavailable");
  // Decoded against `contract.ts` by the Worker before it was sent.
  return (await response.json()) as Schedule;
}
