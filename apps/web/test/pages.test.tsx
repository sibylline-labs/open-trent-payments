import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import axe from "axe-core";
import { Window } from "happy-dom";
import { renderToString } from "react-dom/server";
import { cy } from "../src/i18n/cy.ts";
import { en } from "../src/i18n/en.ts";
import type { Locale } from "../src/i18n/index.tsx";
import { estateFiles, live, makeSite } from "./support.ts";

// Vite supplies these two when it builds the site.
const files = await estateFiles();
Bun.plugin({
  name: "vite-imports",
  setup(build) {
    build.onResolve({ filter: /\.css\?url$/ }, () => ({ path: "styles", namespace: "vite" }));
    build.onLoad({ filter: /^styles$/, namespace: "vite" }, () => ({ loader: "object", exports: { default: "/app.css" } }));
    build.onLoad({ filter: /src\/domain\/estate-files\.ts$/ }, () => ({ loader: "object", exports: { ESTATE_FILES: files } }));
  },
});
const { routeTree } = await import("../src/routeTree.gen.ts");

const site = makeSite({ renderPage: () => new Response(""), enforceCsp: false });
const ACCOUNTS: Readonly<Record<Locale, string>> = { "en-GB": "A-1A2B3C4D", "cy-GB": "A-5E6F7A8B" };

/** The page with the schedule it would fetch, from the real gateway, so the filled page is what gets checked. */
async function render(path: string, locale: Locale): Promise<string> {
  const queryClient = new QueryClient();
  const account = ACCOUNTS[locale];
  const response = await site.fetch(new Request(`https://portal.example/api/schedules/${account}`), live);
  queryClient.setQueryData(["schedule", account], await response.json());
  const router = createRouter({ routeTree, context: { queryClient }, history: createMemoryHistory({ initialEntries: [`${path}?lang=${locale}`] }) });
  await router.load();
  return renderToString(<RouterProvider router={router} />);
}

async function violationsIn(html: string, locale: Locale): Promise<ReadonlyArray<string>> {
  const page = new Window({ url: "https://portal.example/" });
  page.document.write(html.includes("<html") ? html : `<html lang="${locale}"><head><title>Page</title></head><body>${html}</body></html>`);
  const names = ["window", "document", "Node", "Element", "HTMLElement", "SVGElement", "NodeList"] as const;
  const held = names.map((name) => [name, Reflect.get(globalThis, name)] as const);
  for (const name of names) Reflect.set(globalThis, name, name === "window" ? page : Reflect.get(page, name));
  try {
    const { violations } = await axe.run(page.document.documentElement as unknown as Element, {
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
      // Needs computed styles. `contrast.test.ts` works it out from the tokens.
      rules: { "color-contrast": { enabled: false } },
    });
    return violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ html: node }) => node).join(" ")}`);
  } finally {
    for (const [name, value] of held) Reflect.set(globalThis, name, value);
    await page.happyDOM.close();
  }
}

const TITLES = { "/": "bank.title", "/wire": "wire.title", "/lab": "lab.title", "/architecture": "graph.title", "/cost": "cost.title" } as const;
const COMPANY: Readonly<Record<Locale, string>> = { "en-GB": "Severn Trent Water", "cy-GB": "Gwarant Debyd Uniongyrchol" };

for (const locale of ["en-GB", "cy-GB"] as const) {
  // admits: integration: every page with real data, in each language, against axe's WCAG 2.2 AA rules
  test(`every page is accessible in ${locale}`, async () => {
    const messages = locale === "cy-GB" ? cy : en;
    for (const [path, title] of Object.entries(TITLES)) {
      const html = await render(path, locale);
      expect(html.replaceAll("&#x27;", "'")).toContain(messages[title]);
      expect(html).toContain("£1,560,000");
      expect([path, ...(await violationsIn(html, locale))]).toEqual([path]);
    }
    expect(await render("/", locale)).toContain(COMPANY[locale]);
  }, 30_000);
}
