# collections

Recovers Direct Debits that came back unpaid, through UK Open Banking. The payer approves one payment by link (pay by bank), or it is collected under a Variable Recurring Payment (VRP) consent they gave earlier.

## How a debt is settled once

1. An `ARUDD` return arrives on the `collection-returns` queue. `PaymentLedger` records the debt, claims it for a link and queues the request to the bank, all in one transaction.
2. The payer approves the link at their bank. That alone moves no money: the ledger still has to submit the order.
3. The ledger checks once more that the payment may still be made, then sends the order. Every retry carries the same idempotency key, so the bank pays once.
4. The debt is settled only when the bank reports `ACSC` or `ACCC`. `RJCT` frees it. Any other status holds it.

A debt has at most one live or settled payment, enforced by a unique index. A VRP collection can take a debt over from a link nobody has used, because a withdrawn link is never submitted. It cannot touch a debt that is being paid.

If a bank does not answer an order, the ledger resends it for 23 hours, then stops, because a bank only has to recognise a repeat for 24. The debt stays `in-progress`, `hera.operations.failed` is logged, and a person has to ask the bank.

## VRP limits

`checkVrpPayment` in `payments-core` tests the consent's state, first and last day, payment limit and every periodic limit. It runs before the debt is claimed and again before the order is first sent. A refusal leaves the debt as it was and sends no order. Before each collection the ledger reads the consent's state from the bank and records it. Payments the bank has not answered count as spent.

Consents are opened as commercial VRPs. The standard's sweeping VRPs only move money between a payer's own accounts, so they are refused for a bill.

## Who is asked, and who is not

| `ARUDD` reason | Link | VRP |
|---|---|---|
| `0` refer to payer, `3` account transferred, `5` no account, `B` account closed | yes | yes |
| `1` instruction cancelled, `6` no instruction | yes | no |
| `2` payer deceased, `4` `7` `8` `9` `A` disputed or our error | no | no |

Once an `ARUDD`, `ADDACS` or `AUDDIS` report says the payer has died, nothing more is asked for under that reference, its links are withdrawn and its VRP consents are ended at the bank.

A payment that is no longer allowed is dropped if the ledger has never tried to send it. Once tried, it may have reached the bank, so the ledger keeps following it up with the same key. A payment the payer approved by link, or one under a consent that still stands, can therefore still go through after the ledger hears of a death or a cancelled instruction.

A collection that is presented again and returned again never makes a second debt. Bacs does not say which collection it was, so it counts against every debt of the same reference and amount from the 31 days before. It can only narrow what is allowed, never widen it.

## Calling it

`CollectionsBinding` (`src/contract.ts`) is the RPC surface for the gateway. The gateway must sign the customer in and check that the reference is theirs. `collectByVrp` also needs a verified mandate, whose `maxPence` caps everything collected under it.

Nothing here presents a Direct Debit again through Bacs. Whatever does must take the debt's claim first, or the payer could pay twice.

## Connecting a bank

`OpenBankingPort` (`src/port.ts`) is everything this Worker asks of a bank. Only an offline bank ships (`src/twin.ts`): a live one needs FCA authorisation or an authorised partner (see [`NOTICE.md`](../../NOTICE.md)). Returns and bank must both be `fixture` or both `live`.
