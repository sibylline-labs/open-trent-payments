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

## The books

Every movement of money is one row in an append-only journal: whole pence out of one account and into another, so debits always equal credits. The database refuses a change, a deletion, a fraction of a penny or a second match for the same item. Severn Trent Water (`990001`) and Hafren Dyfrdwy (`990002`) each have a ledger, and so a set of books, of their own.

| What happens | Debit | Credit |
|---|---|---|
| Bacs takes a collection file, recorded as its total | `bacs-clearing` | `receivable` |
| `ARUDD`: a collection comes back unpaid | `receivable` | `bacs-clearing` |
| `DDICA`: a payer is refunded under the Guarantee | `indemnity` | `indemnity-due` |
| The payer's bank says a payment settled | `open-banking-clearing` | `receivable` |
| Cash arrives on our own statement | `bank` | the clearing account that was waiting for it |
| Cash arrives that nothing explains | `bank` | `suspense` |
| Finance staff set that cash against a debt | `suspense` | `receivable` |

Open banking cash is matched to one payment with the same reference and amount, the oldest first. If the cash arrives before the news of its payment, it waits in suspense and is matched when the news comes. Sending unexplained cash back clears it too.

A movement is posted on the day the ledger hears of it, so a finished day never changes. `reconciliation` answers any day's opening and closing balance for each account and what is in suspense. A day is `reconciled` when both clearing accounts are at zero and suspense is empty. At 06:00 UTC each ledger logs how the day before closed, in totals only: `collections.day_reconciled`, or `collections.day_open` for a person to look at.

Cash in suspense is never set against a customer's debt automatically. A customer who pays by bank transfer shows as owing until finance staff call `allocateSuspense` with one item and one debt. In one transaction it withdraws an unused link, takes the debt's claim, marks the debt settled and posts the entry. It is refused when:

- the debt is being paid, or is paid;
- the two amounts differ: an item settles one whole debt, never part of one or several;
- the item is already accounted for, or is money that went out;
- a payment of the same reference and amount is waiting for its bank's answer, because the item may be that payment's cash.

## Calling it

`CollectionsBinding` (`src/contract.ts`) is the RPC surface for the gateway. The gateway must sign the customer in and check that the reference is theirs. `collectByVrp` also needs a verified mandate, whose `maxPence` caps everything collected under it.

`recordCollectionFile`, `recordStatement`, `allocateSuspense` and `reconciliation` are for finance staff and systems. The gateway must check that before it calls them. Each file and statement line carries an id: repeating it changes nothing, and using it for something else is refused. Nothing here submits a file or reads a bank statement by itself.

Nothing here presents a Direct Debit again through Bacs. Whatever does must take the debt's claim first, or the payer could pay twice.

## Connecting a bank

`OpenBankingPort` (`src/port.ts`) is everything this Worker asks of a bank. Only an offline bank ships (`src/twin.ts`): a live one needs FCA authorisation or an authorised partner (see [`NOTICE.md`](../../NOTICE.md)). Returns and bank must both be `fixture` or both `live`.

## Proofs

`bun test` runs the real Worker and ledger through 250 simulated days of late, repeated and reordered messages, lost answers, rejected payments and bank transfers set against debts (`test/simulation.ts`), and compares every account with a separate count of what happened. `packages/payment-twins` proves the same rules on small models that also run in a browser, 1,000 seeds each, and shows that known mistakes are caught.

`bun run --cwd apps/collections dst:attest` runs the real ledger over 1,000 seeds and writes `dst/attestation.json`, which answers the `value-conservation` obligation Pragma derives for this Worker. The file names the commit it was made at, so it is not checked in: commit first, then make it.
