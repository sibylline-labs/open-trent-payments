# Contributing to Open Trent Payments

Welcome! Every PR that makes UK utility Direct Debit, Open Banking (`PISP`/`VRP`), Kraken billing integration, and financial reconciliation cleaner, safer, and more transparent is warmly welcomed.

Before writing code, read **[`NOTICE.md`](NOTICE.md)**, **[`DESIGN.md`](DESIGN.md)**, and the live Sibylline platform docs below — **Pragma 2.0** and **Hera** enforce the repository's architecture and financial invariants automatically in CI.

---

## 1. Required Reading: Hera, Pragma 2.0 & Mandate

### Hera (`@sibylline-labs/hera` — Effect v4 LTS Runtime)
* **Docs:** [https://docs.sibylline.group/hera/](https://docs.sibylline.group/hera/)
* **Source:** [https://github.com/sibylline-labs/hera](https://github.com/sibylline-labs/hera)
* **Rules:** Effect v4 LTS only (`effect@4.2+`) — verify imports against `node_modules/effect`, never write Effect v3 idioms (`Context.Tag`, `catchAll`, `fork`, `@effect/platform`). Pure packages (`packages/*`) import only `@sibylline-labs/hera/core` or `@sibylline-labs/hera/testing/dst` (zero `cloudflare:workers` or `node:*` imports).

### Pragma 2.0 (`@sibylline-labs/pragma` — Typed `pragma.ts` Architecture & Financial Gates)
* **Docs:** [https://docs.sibylline.group/pragma/](https://docs.sibylline.group/pragma/) · [Quickstart](https://docs.sibylline.group/pragma/quickstart/) · [Boundaries](https://docs.sibylline.group/pragma/boundaries/) · [Pragmas](https://docs.sibylline.group/pragma/pragmas/)
* **Source:** [https://github.com/sibylline-labs/pragma](https://github.com/sibylline-labs/pragma)
* **Rules:** Declare services, doors, clients, keys, and financial money boundaries strictly in `pragma.ts`. Zero YAML manifests (`eris.yaml`, `pragma.yaml` fail closed). Zero home-rolled shims.
  ```bash
  bunx pragma lint . --strict
  bunx pragma inspect open-trent-payments-collections
  bunx pragma graph . --format mermaid
  ```

### Mandate (`@sibylline-labs/mandate`)
* **Docs:** [https://docs.sibylline.group/mandate/](https://docs.sibylline.group/mandate/) · [Playground](https://docs.sibylline.group/mandate/playground/)
* **Source:** [https://github.com/sibylline-labs/mandate](https://github.com/sibylline-labs/mandate)

---

## 2. Development Setup

```bash
bun install --frozen-lockfile
bun run ci
```

`bun run ci` includes `bun run threat-sim` ([attack scenarios](packages/threat-sim/README.md)) and the ledger simulation over 250 seeds. For the 1,000-seed run against the real ledger, commit first, then `bun run --cwd apps/collections dst:attest`. See [Proofs You Can Run](README.md#proofs-you-can-run).

Cloudflare Workers use the GA **`cf` CLI** (`cloudflare.config.ts`) — **never add `wrangler`, `wrangler.jsonc`, or `wrangler.toml`**.

---

## 3. Non-Negotiable Engineering Invariants

1. **Integer pence only (`Minted<Pence>`):** Zero floating-point division/multiplication on currency (`rules/no-float-currency-literal.yml` enforced by `ast-grep`).
2. **Exact value conservation:** Every collection, `ARUDD` return, `DDICA` indemnity claim, and Open Banking VRP settlement must conserve value across double-entry accounts to the exact penny.
3. **Pure zero-I/O core:** `packages/payments-core` and `packages/payment-twins` never import `node:*` or `cloudflare:workers` (`rules/no-platform-import.yml` enforced by `ast-grep`) so Bacs codecs and `HeraDst` simulations run identically in Workers, Bun CI, and the browser DST Seed Lab.
4. **Strict `FinancialWorker` money doors:** Every payment collection or refund door in `apps/collections` requires `srn:obj:payments/mandate#verified` minted by `open-trent-payments-gateway` with explicit `mandateScope`.
5. **Bilingual & accessible:** All customer-facing UI in `apps/web` supports `en-GB` (Severn Trent) and `cy-GB` (Hafren Dyfrdwy) at WCAG 2.2 AA contrast.
6. **Supply-chain hardening:** Never weaken `.npmrc` or `bunfig.toml`.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
