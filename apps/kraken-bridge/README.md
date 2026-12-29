# kraken-bridge

Applies Bacs returns to Kraken's Direct Debit Instructions, and serves instalment schedules with the Direct Debit Guarantee in English and Welsh.

`GET /v1/kraken/schedules/:accountId` on the gateway answers one account. The route has no sign-in, so it serves invented accounts only (`A-1A2B3C4D`, `A-5E6F7A8B` and the others in `src/port.ts`).

## Re-presentation rules

A collection returned "refer to payer" is tried again for the same amount with transaction code `18`, five working days after the return, at most twice, and never later than one month after it was first presented. Any other reason, or an instruction that is not active, stops collection and says what has to happen next.

`KrakenSyncStore` keeps every return and works the state out from the whole set, so repeated or reordered queue messages give the same answer.

## Connecting Kraken

`KrakenPort` (`src/port.ts`) is everything this Worker asks of Kraken. Only an offline version ships: a live one needs tenant credentials (see [`NOTICE.md`](../../NOTICE.md)).

## Checking a Bulk Change

```bash
LC_ALL=C sort -t, -k1,1 old.csv > old.sorted.csv
LC_ALL=C sort -t, -k1,1 kraken.csv > kraken.sorted.csv
bun run verify:bulk-change old.sorted.csv kraken.sorted.csv 2027-06-01
```

Each row is `reference,sortCode,accountNumber,status,nextCollectionOn,nextAmountPence`. The date is the first one on which your sponsor bank allows collections under the new instructions. The command compares both books row by row, prints a JSON report without bank details, and exits 0 only when they agree.
