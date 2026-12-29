# Open Trent Payments

**An open-source, taxpayer-built reference implementation of UK utility Direct Debit & Open Banking payments (Find a Tender `117829-2026` — Severn Trent Water & Hafren Dyfrdwy, 2.4M customers, >£1.39bn/yr) — built in public on Cloudflare Workers, [Hera](https://docs.sibylline.group/hera/), [Pragma 2.0](https://docs.sibylline.group/pragma/), and [Mandate](https://docs.sibylline.group/mandate/).**

> On 11 December 2026, Severn Trent Water Limited (and Hafren Dyfrdwy Cyfyngedig) published open tender **`117829-2026`** (*Payment Solutions — Direct Debit Management*, Find a Tender `ocds-h6vhtk-07d10d`) valued at **£1.3m ex-VAT (£1.56m inc-VAT)** over 3–5.75 years, closing **12 February 2027**. It must serve **~2.4 million customers**, collect **>£1.39 billion/year**, integrate cleanly with **Kraken** utility billing, support **UK Open Banking (`PISP` + `VRP`)**, and guarantee rock-solid financial control and reconciliation.
>
> Read **[`NOTICE.md`](NOTICE.md)** for the honest scope breakdown (including the FCA PISP, Bacs Bureau, and live Kraken commercial gates) and **[`CONTRIBUTING.md`](CONTRIBUTING.md)** for the stack guide.

---

## What Open Trent Payments Builds (on Real UK Payment Specs)

| Layer | UK Payments Standard / Tender Requirement | What Ships Here |
|---|---|---|
| **Bacs Direct Debit** | **Bacs Standard 18** (`VOL1`/`HDR1`/`UHL1`/100-byte txns/`99` contra/`EOF1`/`UTL1`), `AUDDIS`, `ADDACS`, `ARUDD`, `DDICA` | Pure Effect/TypeScript fixed-width generator & parser, Modulus 11 sort-code/account validation, Direct Debit Guarantee 10-working-day advance notice & 3-day Bacs clearing calendar |
| **Double-Entry Reconciliation** | Financial control across **£1.39bn/yr** (Severn Trent + Hafren Dyfrdwy SUNs) | Branded integer pence (`Minted<Pence>`), `ast-grep` float ban, double-entry ledger reconciling scheduled collections, `ARUDD` unpaid returns, and `DDICA` indemnity claims to the exact penny |
| **Open Banking (`PISP` / `VRP`)** | UK Open Banking (`OBIE`) Single Immediate Payments & **Variable Recurring Payments (VRP)** | Typed `OpenBankingPort` for sweeping & commercial VRP consent lifecycle, hard per-period spend caps, and fallback from failed Direct Debits to instant Open Banking pay-by-bank |
| **Kraken Utility Bridge** | Explicitly scored in `117829-2026`: *Integration Architecture, API Capability & Kraken Connectivity* | Clean `KrakenPort` adapter syncing customer payment schedules, Direct Debit mandates, instalment changes, and arrears events with deterministic fault-injected twin |
| **Deterministic Proofs (DST)** | [`@sibylline-labs/hera/testing/dst`](https://docs.sibylline.group/hera/) | Seeded simulation proving zero double-collections, idempotent Bacs resubmission, and exact integer-pence ledger conservation under crash/retry/reordered-`ARUDD` races |
| **Cryptographic Authority & Agents** | [`@sibylline-labs/mandate`](https://docs.sibylline.group/mandate/) + MCP | Passkey-signed payment mandates enforcing hard `max_pence` & `service_user_number` caps at the gateway before any collection instruction reaches `apps/collections` |
| **Bilingual Customer & Ops Portal** | `en-GB` (Severn Trent) & `cy-GB` (Hafren Dyfrdwy), WCAG 2.2 AA | TanStack Start + Tailwind v4 portal with Direct Debit setup, Bacs Standard 18 wire inspector, live browser DST Seed Lab, live Pragma 2.0 graph, and hosting-cost vs tender ticker |

---

## Architecture (Enforced Statically by Pragma 2.0 + Hera)

Every bounded context is a Cloudflare Worker configured with **`cf`** (`cloudflare.config.ts`, zero `wrangler`), built on **Effect v4 LTS + [`@sibylline-labs/hera`](https://docs.sibylline.group/hera/)**, and checked statically by **[`@sibylline-labs/pragma`](https://docs.sibylline.group/pragma/) (`pragma.ts`)** — zero YAML manifests, zero hand-drawn diagrams that rot.

```text
open-trent-payments/
├── pragma.ts                   # Estate root: domain objects, Arch & Finance packs
├── apps/
│   ├── gateway/                # EdgeGateway — public API + /mcp + Mandate verification
│   ├── collections/            # FinancialWorker — Minted<Pence>, PaymentLedger DO, Bacs & VRP money door
│   ├── bacs-ingest/            # IngestWorker — AUDDIS/ADDACS/ARUDD/DDICA & Open Banking webhook queue
│   ├── kraken-bridge/          # DomainWorker — Kraken billing sync, schedules & bilingual notices
│   └── web/                    # Bff — Customer & Ops UI (en-GB / cy-GB), Bacs inspector, DST Lab & Pragma graph
└── packages/
    ├── payments-core/          # Pure zero-I/O UK Bacs Standard 18, Modulus 11, DD Guarantee, VRP & ledger math
    └── payment-twins/          # Deterministic fault-injected Bacs, Open Banking & Kraken DST twins
```

### Core Platform Documentation

New to the stack? Start here before opening your first PR:

* **Hera SDK (Effect v4 LTS runtime for Workers, DOs & CLIs):** [docs.sibylline.group/hera](https://docs.sibylline.group/hera/) · [github.com/sibylline-labs/hera](https://github.com/sibylline-labs/hera)
* **Pragma 2.0 (typed `pragma.ts` architecture & financial gates):** [docs.sibylline.group/pragma](https://docs.sibylline.group/pragma/) · [Quickstart](https://docs.sibylline.group/pragma/quickstart/) · [Boundaries](https://docs.sibylline.group/pragma/boundaries/) · [github.com/sibylline-labs/pragma](https://github.com/sibylline-labs/pragma)
* **Mandate (passkey-signed cryptographic spend authority):** [docs.sibylline.group/mandate](https://docs.sibylline.group/mandate/) · [Playground](https://docs.sibylline.group/mandate/playground/) · [github.com/sibylline-labs/mandate](https://github.com/sibylline-labs/mandate)

---

## Quick Start

Requires [Bun](https://bun.sh) (`1.4+`) and [`ast-grep`](https://ast-grep.github.io).

```bash
bun install
bun run ci          # typecheck, oxlint, ast-grep, unit & DST tests, pragma lint --strict
bun run graph       # render live Mermaid architecture graph from pragma.ts
```

## License

MIT — see [`LICENSE`](LICENSE).
