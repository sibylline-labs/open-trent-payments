# Notice: Honest Scope, Tender `117829-2026`, and the Four Real Walls

> **Legal & Affiliation Disclaimer:** Open Trent Payments is an independent, MIT-licensed open-source reference architecture published by Sibylline Labs. It is **not** affiliated with, endorsed by, or acting on behalf of Severn Trent Water Limited, Hafren Dyfrdwy Cyfyngedig, Kraken Technologies, Pay.UK / Bacs, or Open Banking Limited.
>
> All Bacs Standard 18 files, `AUDDIS`/`ADDACS`/`ARUDD` return fixtures, and Open Banking payloads produced by this repo use **synthetic test Service User Numbers (`SUN`) and ephemeral keys**. They are never valid for live clearing without FCA / Bacs / bank sponsorship.

---

## 1. What Tender `117829-2026` Actually Procures

Public UK utility tender **`117829-2026`** (*Payment Solutions — Direct Debit Management*, OCID `ocds-h6vhtk-07d10d`, published 11 December 2026, closing **12 February 2027 12:00 GMT**) seeks a payment solutions partner for **Severn Trent Water Ltd** and **Hafren Dyfrdwy Cyfyngedig**:

* **Scale:** ~2.4 million customers, **>£1.39 billion/year** of Direct Debit collections
* **Estimated Value:** **£1,300,000 ex-VAT (£1,560,000 inc-VAT)** for 3 years (extendable to 5.75 years)
* **Evaluation:** **65% Quality / 35% Price** (Most Advantageous Tender, SME-marked), explicitly scoring:
  1. Direct Debit Processing, Customer Journeys & Payment Operations
  2. Integration Architecture, API Capability & **Kraken Connectivity**
  3. Security, Information Assurance & Data Protection
  4. Reconciliation, Financial Control & Management Information
  5. Open Banking & Future Payment Innovation
  6. Implementation, Testing, Transition, Resilience & Business Continuity

---

## 2. The Four Real Walls (Honest Boundary Map)

| # | Wall | Nature of Wall | How Open Trent Payments Handles It |
|---|---|---|---|
| **1** | **Bacs Bureau Accreditation & Sponsor Bank HSM Submission** | **Clearing / banking gate** | Live Bacs Standard 18 submissions require a Bacs-approved Bureau / Direct Submitter certificate (`Bacstel-IP` / HSM smartcard) sponsored by a clearing bank tied to the utility's Service User Numbers (`SUN`). We implement the exact byte-for-byte Standard 18, `AUDDIS`, `ADDACS`, `ARUDD`, and `DDICA` codecs behind a 1-file `BacsBureauPort` backed by a deterministic fault-injected twin (`packages/payment-twins`). |
| **2** | **FCA Open Banking PISP / VRP Authorisation & OBIE Directory** | **Regulatory gate** | Initiating live UK Faster Payments (`PISP`) or Variable Recurring Payments (`VRP`) requires FCA Payment Initiation authorisation (or partnering with an FCA-regulated TSP) and OBIE QWAC/QSEAL transport & signing certificates. We implement the full UK Open Banking consent + payment + VRP cap state machine behind `OpenBankingPort` and enforce passkey-signed spending caps via `@sibylline-labs/mandate`. |
| **3** | **Live Kraken Utility Billing Credentials & Data Migration** | **Enterprise integration gate** | Migrating 2.4M live Direct Debit Instructions (DDIs) cleanly via Bacs **Bulk Change** without missing a single billing cycle or breaching the Direct Debit Guarantee requires formal Kraken tenant API credentials and dual-run cutover rehearsal. We model `KrakenPort` and a Bulk Change migration verifier, tested against a synthetic book of 2.4 million instructions with planted faults. |
| **4** | **ISO 27001 / Cyber Essentials Plus / Welsh Language Standards** | **Assurance & statutory craft** | Financial-grade boundary enforcement (`Pragma 2.0` compile-time proofs), zero floating-point currency math (`ast-grep`), WCAG 2.2 AA accessibility, and full `en-GB` + `cy-GB` (Welsh, required for Hafren Dyfrdwy) support are built in from commit #1. |

---

## 3. Built On

* [Hera](https://docs.sibylline.group/hera/): the Effect v4 runtime the Workers, Durable Object and simulations use
* [Pragma 2.0](https://docs.sibylline.group/pragma/): the typed architecture graph and static gates
* [Mandate](https://docs.sibylline.group/mandate/): passkey-signed spending authority
