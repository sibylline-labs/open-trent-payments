# Gateway

The public front door. It serves the Direct Debit schedule, takes signed collection requests, and runs an MCP server for agents. It keeps no data: every answer comes from another Worker or from the request itself.

## Routes

| Route | Needs |
|---|---|
| `GET /v1/kraken/schedules/:accountId` | nothing; invented accounts only |
| `POST /v1/oauth/token` | a client id and secret |
| `POST /v1/collections` | an access token and the same signer's Mandate |
| `POST /mcp` | depends on the tool |

## Access tokens

Send `grant_type=client_credentials`, `client_id` and `client_secret` as a form or as JSON. A token lasts an hour. By itself it allows nothing: it has to come with a mandate from the same signer, so that neither is any use stolen alone. Changing a client's secret does not end the tokens it already has. To do that at once, change its `clientId` or take its signer out of `MANDATE_SIGNERS`.

## Mandates

Collecting money and reading the books both need a [Mandate](https://docs.sibylline.group/mandate/) too, signed with a passkey the gateway knows. There are two kinds:

```text
mandate:utility:dd_collect?max_pence=5000&reference=STW-0004417201&service_user_number=990001
mandate:utility:dd_reconcile?service_user_number=990001
```

A customer signs the first. It covers one Direct Debit reference, and `max_pence` caps everything collected under it, not each payment. Finance staff sign the second, to read one brand's books.

The mandate names a second key, held by the customer's agent, which signs every request. The customer can pass that key a narrower mandate, but never a wider one.

```ts
import { signHttpRequest } from "@sibylline-labs/mandate";

const body = JSON.stringify({
  serviceUserNumber: "990001",
  reference: "STW-0004417201",
  payment: { debtId, consentId, amountPence: 4875 }, // £48.75
});
const request = new Request(`${gateway}/v1/collections`, { method: "POST", body });
const { headers } = await signHttpRequest(request, mandate, agentKey);
await fetch(request.url, { method: "POST", body, headers: { ...headers, authorization: `Bearer ${accessToken}` } });
```

Leave out `payment` to be told which debts and VRP consents there are. Nothing is collected then.

A missing or invalid access token answers 401. The gateway then answers 403, and does not call the collections Worker, unless all of these hold:

- the passkey is listed in `MANDATE_SIGNERS` for the token's own client, and signed for that signer's own site;
- every link of the mandate is genuine, no wider than the one before, and in date;
- the request's method, address and body are the ones signed, less than a minute ago;
- the brand, the reference and the amount are within both the mandate and the signer's entry in `MANDATE_SIGNERS`.

`reason` says which one failed. The gateway then reads the customer's debts, and refuses a debt that is not theirs (404) or is for another amount (409). The [collections Worker](../collections/README.md) holds the total to the cap, and refuses what would pass it with a 403.

Everything delegated from one mandate shares its cap. Ten agents with £50 each from a £50 mandate can collect £50 between them. An agent's own lower cap also counts what the others have collected, so to give two agents separate budgets, sign two mandates.

Three limits to know about:

- A mandate's `max_uses` is not counted. To end a mandate early, take the signer out of `MANDATE_SIGNERS`.
- A captured request can be sent again for about a minute and a half. A debt is still paid once: a repeat answers where it stands.
- A reference that holds a space or `&` cannot be named in a mandate, though Bacs allows both.

## MCP

`/mcp` is a Streamable HTTP server without sessions. It speaks MCP `2026-07-28`, and answers clients of `2025-03-26`, `2025-06-18` and `2025-11-25`. It refuses requests that carry an `Origin`, so a web page cannot call it.

| Tool | Does | Needs |
|---|---|---|
| `dd_lookup_schedule` | one account's instalments and Guarantee notices | nothing; invented accounts only |
| `dd_validate_bank_details` | the published modulus check on a sort code and account | nothing |
| `dd_inspect_standard18` | checks a Bacs file's layout, contra and totals | nothing |
| `dd_initiate_with_mandate` | the same as `POST /v1/collections` | an access token, and the HTTP request signed with the customer's Mandate |
| `dd_reconciliation_summary` | one brand's books at the end of a day | an access token, and the HTTP request signed with a finance Mandate |

A file's own totals show only a careless change, because whoever alters an amount can alter the totals too. So `dd_inspect_standard18` also answers the file's `sha256`. Keep it when the file is approved and pass it as `approvedSha256` before the file is sent: any change in between answers `altered`.

## Settings

| Name | Holds |
|---|---|
| `SESSION_SIGNING_KEY` | a secret: the keys that sign access tokens, as `v1:<hex>`, a P-256 private key in PKCS#8 DER. To rotate, add a `v2:` entry and drop `v1:` an hour later. Unset or malformed answers 503 |
| `MANDATE_SIGNERS` | a secret: a JSON list of `{ clientId, secretSha256, memberId, publicKey: { x, y }, rpId, origin, scopes }`. `scopes` are the most that one mandate from that passkey may allow, written as above. They do not limit how many mandates it signs. Use random client secrets of 32 characters or more. Unset or malformed answers 503 |
| `MODULUS_DATA` | a KV namespace with Vocalink's [`VALACDOS.txt` and `SCSUBTAB.txt`](https://www.vocalink.com/tools/modulus-checking/) under those names. They are copyright, so they are not here. Without them the answer is `uncheckable`, never `valid` |

A Worker secret holds 5 KB, which is about 10 signers. A service with real customers needs a store for them instead.

This prints a new signing key:

```bash
bun -e 'const { privateKey } = require("node:crypto").generateKeyPairSync("ec", { namedCurve: "P-256" }); process.stdout.write("v1:" + privateKey.export({ type: "pkcs8", format: "der" }).toString("hex"))'
```

## Proofs

[`packages/threat-sim`](../../packages/threat-sim) attacks this Worker and the collections ledger in CI.
