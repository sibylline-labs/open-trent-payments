import { expect, test } from "bun:test";
import type { WebEnv } from "../src/bff.ts";
import { live, makeSite } from "./support.ts";

const site = makeSite({ renderPage: () => new Response("<p>page</p>"), enforceCsp: true });
const get = (path: string, env = live) => site.fetch(new Request(`https://portal.example${path}`), env);
const problem = async (path: string, env?: WebEnv) => {
  const response = await get(path, env);
  const { code } = (await response.json()) as { readonly code: string };
  return `${response.status} ${code}`;
};
const answering = (body: Response): WebEnv => ({ GATEWAY: { fetch: async () => body } });

// admits: integration: the site, the real gateway and the Kraken bridge have to agree on one answer's shape
test("shows a schedule from the gateway, with the Guarantee in both languages", async () => {
  const response = await get("/api/schedules/A-5E6F7A8B");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const schedule = (await response.json()) as any;
  expect(schedule).toMatchObject({ accountId: "A-5E6F7A8B", serviceUserName: "Hafren Dyfrdwy", instruction: { status: "active" } });
  expect(schedule.instalments[0]).toEqual({ dueOn: "2027-01-05", amountPence: 2910, status: "collected" });
  expect(schedule.notices.map(({ locale }: { readonly locale: string }) => locale)).toEqual(["en-GB", "cy-GB"]);
});

// admits: integration: which failures are the reader's, and that no failure is papered over with other data
test("passes on an unknown account, and says so when the gateway fails", async () => {
  const known = "/api/schedules/A-1A2B3C4D";
  expect(await problem("/api/schedules/A-00000000")).toBe("404 not_found");
  expect((await get("/api/schedules/..%2F..%2Fhealthz")).status).toBe(400);
  expect((await get(`${known}?admin=1`)).status).toBe(400);
  expect(await problem(known, {})).toBe("503 service_unavailable");
  expect(await problem(known, { GATEWAY: { fetch: () => Promise.reject(new Error("down")) } })).toBe("503 service_unavailable");
  expect(await problem(known, answering(Response.json({ instalments: "none" })))).toBe("503 service_unavailable");
  expect(await problem(known, answering(new Response("oops", { status: 500 })))).toBe("503 service_unavailable");
});

// admits: boundary-io: a page whose policy and scripts carry different nonces loads with no scripts at all
test("gives each page its own script nonce", async () => {
  const seen: string[] = [];
  const pages = makeSite({ renderPage: (_, nonce) => (seen.push(nonce), new Response("<p>page</p>")), enforceCsp: true });
  for (const index of [0, 1]) {
    const { headers } = await pages.fetch(new Request("https://portal.example/"), live);
    expect(headers.get("content-security-policy")).toContain(`'nonce-${seen[index]}'`);
  }
  expect(new Set(seen).size).toBe(2);
});
