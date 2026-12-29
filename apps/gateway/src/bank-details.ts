/** Whether a sort code and account number could belong to a real account. */
import * as Effect from "effect/Effect";
import { Result } from "effect";
import * as Schema from "effect/Schema";
import { fn as heraFn, HeraError } from "@sibylline-labs/hera/core";
import { checkModulus, type ModulusTable, parseModulusTable } from "@open-trent-payments/payments-core";
import type { GatewayEnv } from "./env.ts";

export const BankDetails = Schema.Struct({
  sortCode: Schema.String.check(Schema.isMaxLength(12)).annotate({ description: "Six digits, with or without hyphens" }),
  accountNumber: Schema.String.check(Schema.isMaxLength(12)).annotate({ description: "Eight digits" }),
});

const NO_TABLE: ModulusTable = { rows: [], substitutions: new Map() };
const HOUR_SECONDS = 3600;

const readFile = (data: Pick<KVNamespace, "get">, name: string) =>
  Effect.tryPromise({
    try: () => data.get(name, { type: "text", cacheTtl: HOUR_SECONDS }),
    catch: () => HeraError.serviceUnavailable("The modulus table could not be read"),
  });

/** `null` when nobody has supplied the table. A table that is there but unreadable is a 503. */
const readTable = heraFn("Gateway.readModulusTable")(function* ({ MODULUS_DATA: data }: GatewayEnv) {
  if (data === undefined) return null;
  const weights = yield* readFile(data, "VALACDOS.txt");
  const substitutions = yield* readFile(data, "SCSUBTAB.txt");
  if (weights === null || substitutions === null) return null;
  return yield* Result.match(parseModulusTable(weights, substitutions), {
    onSuccess: (table) => Effect.succeed(table),
    onFailure: () => Effect.fail(HeraError.serviceUnavailable("The modulus table is not in the published format")),
  });
});

/** Without the table the answer is `uncheckable`, never `valid`. The details are not repeated in it. */
export const validateBankDetails = heraFn("Gateway.validateBankDetails")(function* (env: GatewayEnv, { sortCode, accountNumber }: typeof BankDetails.Type) {
  const table = yield* readTable(env);
  return Result.match(checkModulus(table ?? NO_TABLE, sortCode, accountNumber), {
    onFailure: ({ code }) => ({ status: "invalid", reason: code }),
    onSuccess: (check) => {
      if (check.status === "invalid") return { status: "invalid", reason: "modulus-check" };
      if (check.status === "uncheckable" && table === null) return { status: "uncheckable", reason: "no-modulus-table" };
      return check;
    },
  });
});
