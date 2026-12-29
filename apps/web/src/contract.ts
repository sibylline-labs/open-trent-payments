/** What this site reads from the gateway's schedule answer. The gateway may send more. */
import * as Schema from "effect/Schema";
import type { Pence } from "@open-trent-payments/payments-core";

/** A Kraken account number, such as `A-1A2B3C4D`. */
export const AccountId = Schema.String.check(Schema.isPattern(/^A-[0-9A-F]{8}$/));

const PenceAmount = Schema.declare(
  (value: unknown): value is Pence => Number.isSafeInteger(value) && (value as number) >= 0,
  { expected: "non-negative whole pence" },
);

export const INSTALMENT_STATES = ["scheduled", "collected", "unpaid", "refunded"] as const;
export const INSTRUCTION_STATES = ["active", "suspended", "cancelled", "rejected"] as const;

export const Schedule = Schema.Struct({
  source: Schema.Literals(["live", "fixture"]),
  accountId: AccountId,
  serviceUserName: Schema.String,
  serviceUserNumber: Schema.String,
  instruction: Schema.Struct({ status: Schema.Literals(INSTRUCTION_STATES), reference: Schema.String }),
  instalments: Schema.Array(
    Schema.Struct({ dueOn: Schema.String, amountPence: PenceAmount, status: Schema.Literals(INSTALMENT_STATES) }),
  ),
  notices: Schema.Array(
    Schema.Struct({ locale: Schema.Literals(["en-GB", "cy-GB"]), title: Schema.String, paragraphs: Schema.Array(Schema.String) }),
  ),
});
export type Schedule = typeof Schedule.Type;
