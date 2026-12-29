# `web`

The bilingual portal: English for Severn Trent, Welsh for Hafren Dyfrdwy. It is a [TanStack Start](https://tanstack.com/start) app inside a Hera Worker. It stores nothing and takes no payments.

| Path | What it does |
|---|---|
| `/` | Checks bank details as you type, works out when a debit can be taken, tries to recover an unpaid one, and shows a payment plan from the gateway |
| `/wire` | Shows Standard 18, AUDDIS, ADDACS, ARUDD and DDICA files field by field, and lets you tamper with them |
| `/lab` | Runs the `payment-twins` proofs in the browser with `HeraDst.run`, on the correct ledger or a broken one |
| `/architecture` | Draws and checks the repository's `pragma.ts` files with `@sibylline-labs/pragma/browser` |
| `/cost` | Estimates the hosting cost at the tender's size, beside the tender's value |

Add `?lang=cy-GB` to any path for Welsh.

```bash
bun run --cwd apps/web dev     # the whole estate, on local workerd
bun run --cwd apps/web build
bun test apps/web
```

## What must stay true

- **It calls only the gateway.** `src/bff.ts` holds the one call. A failure is shown as a failure, never replaced with sample data.
- **The rules come from the packages.** `src/domain` calls `payments-core` and `payment-twins`. It has no copy of a scheme rule.
- **A bank check that can't be made is not a pass.** The modulus weight table is Vocalink's copyright, so only the rows for its published test cases are here.
- **Both languages are complete.** `src/i18n/cy.ts` fails to compile when a line is missing. `src/i18n/terms.ts` holds the Welsh for text that packages supply, and a test checks it.
- **Text meets WCAG 2.2 AA.** `test/contrast.test.ts` works out every colour pair in `src/styles/app.css`, and `test/pages.test.tsx` runs axe on every page in both languages.
- **The cost is an estimate.** `src/domain/cost.ts` states its volumes and prices. Update them together with `/cost`.

`src/routeTree.gen.ts` is written by the dev server and the build. Commit it, but don't edit it.
