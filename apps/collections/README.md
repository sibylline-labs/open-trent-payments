# collections

Recovers Direct Debits that came back unpaid, through UK Open Banking. The payer approves one payment by link (pay by bank), or it is collected under a Variable Recurring Payment (VRP) consent they gave earlier.

## How a debt is settled once

1. An `ARUDD` return arrives on the `collection-returns` queue. `PaymentLedger` records the debt, claims it for a link and queues the request to the bank, all in one transaction.
2. The payer approves the link at their bank. That alone moves no money: the ledger still has to submit the order.
3. The order goes to the bank under one idempotency key, however often it is retried.
4. The debt is settled only when the bank reports `ACSC` or `ACCC`. `RJCT` frees it. Any other status holds it.

A debt has at most one live or settled payment, enforced by a unique index. A VRP collection can take a debt over from a link nobody has used, because a withdrawn link is never submitted. It cannot touch a debt that is being paid.

If a bank never answers an order, the ledger stops resending before the bank's 24-hour idempotency window ends. The debt stays `in-progress`, `hera.operations.failed` is logged, and a person has to ask the bank.

## VRP limits

`checkVrpPayment` in `payments-core` tests the consent's state, first and last day, payment limit and every periodic limit. It runs before the first write, so a refusal claims nothing and calls no bank. The bank is asked for the consent's state before each collection. Payments the bank has not answered count as spent.

Consents are opened as commercial VRPs. The standard's sweeping VRPs only move money between a payer's own accounts, so they are refused for a bill.

## Who is asked, and who is not

| `ARUDD` reason | Link | VRP |
|---|---|---|
| `0` refer to payer, `3` account transferred, `5` no account, `B` account closed | yes | yes |
| `1` instruction cancelled, `6` no instruction | yes | no |
| `2` payer deceased, `4` `7` `8` `9` `A` disputed or our error | no | no |

A payer reported as deceased in any `ARUDD`, `ADDACS` or `AUDDIS` report is not asked about any debt.

## Calling it

`CollectionsBinding` (`src/contract.ts`) is the RPC surface for the gateway. The gateway must sign the customer in and check that the reference is theirs. `collectByVrp` also needs a verified mandate, whose `maxPence` caps everything collected under it.

Nothing here presents a Direct Debit again through Bacs. Whatever does must take the debt's claim first, or the payer could pay twice.

## Connecting a bank

`OpenBankingPort` (`src/port.ts`) is everything this Worker asks of a bank. Only an offline bank ships (`src/twin.ts`): a live one needs FCA authorisation or an authorised partner (see [`NOTICE.md`](../../NOTICE.md)). Returns and bank must both be `fixture` or both `live`.
