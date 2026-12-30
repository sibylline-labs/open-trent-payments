# Threat simulation

Attacks the real gateway and payment ledger, held in memory, and fails CI if anything gets through.

```bash
bun run threat-sim
```

| Scenario | What it tries |
|---|---|
| `forged-mandate` | invented, altered, copied, expired and replayed mandates, over REST and MCP. None may reach the ledger |
| `tokenless-mandate` | a good mandate with no access token, a forged or altered one, or another signer's. None may reach the ledger |
| `cap-escape` | bills over the cap, a cap spent twice through two agents, a large bill declared as a small one, and a neighbour's bill |
| `books-snoop` | reading a brand's books without a finance mandate, and collecting with one |
| `false-credit` | recording cash or setting it against a debt without the right finance mandate, one bank transfer used for two debts, and paying a debt twice, by transfer and by bank |
| `file-tamper` | amounts, payers and records changed in a Bacs Standard 18 file after it was approved |
| `duplicate-drain` | one debt asked for ten times at once, replayed, returned twice, and under a second consent |
| `float-salami` | fractions of a penny on the wire, in a mandate and in the source |
| `boundary-erosion` | loosening the boundaries declared in `pragma.ts` |

Each scenario also has controls: honest requests that must succeed. Without them, a gateway that refused everything would pass.

An attack names the exact refusal it expects, so being stopped by the wrong check is a failure too. Where money could move, the last check is the bank's own record of what it was asked to pay.

## Adding an attack

Add a line to a scenario, or a new `Scenario` to `SCENARIOS` in [`src/index.ts`](src/index.ts). Then break the guard it is meant to test and check that the run fails.

This package imports no `node:*` or `cloudflare:*` module. [`scripts/threat-sim.ts`](../../scripts/threat-sim.ts) supplies the Workers, `ast-grep` and the files.
