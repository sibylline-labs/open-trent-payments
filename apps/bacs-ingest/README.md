# bacs-ingest

Reads Bacs `ARUDD`, `ADDACS`, `AUDDIS` and `DDICA` reports each weekday at 06:00 UTC and puts one `BacsReturnEvent` per advice on two queues: `payment-events` (read by `kraken-bridge`) and `collection-returns` (read by `collections`).

* **Verified:** a report is accepted whole or refused whole. Stated totals, service user number, reason codes and dates must all check out; the reading rules are `packages/payments-core`'s. A refused report fails the cron run after the good ones are recorded.
* **Once each:** an advice's id comes from its own contents, and `BacsReturnStore` commits the id and one message for each queue together. Delivering a report again publishes nothing.
* **Independent:** each queue is retried on its own, so one that is down holds nothing back from the other.
* **Minimal:** payer names, sort codes and account numbers are dropped by the report reader and never reach an event.
* **XML only:** Bacs does not publish a flat-file layout for these reports. Printed or fixed-width versions are refused.

## Configuration

| Name | Meaning |
|---|---|
| `BACS_BUREAU_TOKEN` | Bearer token for the bureau |
| `BACS_BUREAU_URL` | `https` address of its report drop |

With neither set, the Worker reads invented reports marked `source: "fixture"`. With only one set, it refuses to run.

The drop answers `{ "reports": [{ "fileName", "reportType", "xml" }] }` and may list a report more than once. That format belongs to this project, not to Bacs: a bureau with another interface needs its own `BacsBureauPort` (`src/bureau.ts`).
