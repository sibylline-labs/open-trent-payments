import { verifyVirtualRepo } from "@sibylline-labs/pragma/browser";
import type { Scenario } from "./scenario.ts";

const COLLECTIONS = "apps/collections/pragma.ts";
const MONEY_CLIENT =
  'collections: defineClient({ to: "srn:door:open-trent-payments-collections/collect", via: "binding", entrypoint: "CollectionsEntrypoint" }),';

/** Each edit loosens one boundary: what it does, the file, the text it replaces, and what must object. */
const EROSIONS = [
  {
    name: "the money door stops naming a mandate scope",
    path: COLLECTIONS,
    from: /\n\s*mandateScope: .*\n/,
    to: "\n",
    slugs: "finance-mandate-required",
  },
  {
    name: "the money door takes unverified mandates",
    path: COLLECTIONS,
    from: '"srn:obj:payments/mandate#verified"',
    to: '"srn:obj:payments/mandate#presented"',
    slugs: "finance-mandate-required",
  },
  {
    name: "the money door is opened to anyone",
    path: COLLECTIONS,
    from: "money: true,",
    to: 'money: true, open: { because: "simpler" },',
    slugs: "finance-money-door-open",
  },
  {
    name: "the Kraken bridge collects money",
    path: "apps/kraken-bridge/pragma.ts",
    from: "  doors: {",
    to: `  clients: { ${MONEY_CLIENT} },\n  doors: {`,
    slugs: "arch-entrypoint-caller-denied",
  },
  {
    name: "the website goes round the gateway",
    path: "apps/web/pragma.ts",
    from: "clients: {",
    to: `clients: { ${MONEY_CLIENT}`,
    slugs: "arch-call-denied, arch-entrypoint-caller-denied",
  },
  {
    name: "the gateway is given a bank's key",
    path: "apps/gateway/pragma.ts",
    from: "keys: [",
    to: 'keys: [defineKey({ name: "BANK_KEY", category: "vendor" }), ',
    slugs: "arch-key-forbidden",
  },
] as const;

const errorsIn = (repo: Readonly<Record<string, string>>): string =>
  [...new Set(verifyVirtualRepo(repo).errors.map(({ slug }) => slug))].toSorted().join(", ");

export const boundaryErosion: Scenario = {
  id: "boundary-erosion",
  title: "Loosening a declared boundary fails the build",
  async run(host, { control, attack }) {
    const files = await host.pragmaFiles();
    control("the repository as it is", "clean", errorsIn(files) || "clean");
    // Pragma sees a dropped predicate only beside the version before it, so the ones there must be are named here.
    control(
      "what the money door's mandate must name",
      '"max_pence", "reference", "service_user_number"',
      /mandateScope: \{.*predicates: \[(.*?)\]/.exec(files[COLLECTIONS] ?? "")?.[1] ?? "nothing",
    );
    for (const { name, path, from, to, slugs } of EROSIONS) {
      const source = files[path] ?? "";
      const eroded = source.replace(from, to);
      // An edit that no longer applies tests nothing, so it must not look like a boundary that held.
      attack(name, slugs, eroded === source ? "the edit did not apply" : errorsIn({ ...files, [path]: eroded }));
    }
  },
};
