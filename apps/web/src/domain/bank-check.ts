import { Result } from "effect";
import { type BacsErrorCode, checkModulus, parseModulusTable } from "@open-trent-payments/payments-core";
import { VECTOR_SUBSTITUTIONS, VECTOR_WEIGHT_ROWS } from "../../../../packages/payments-core/test/fixtures/modulus-vectors.ts";

/**
 * Only the weight rows the published test cases need. The full table is Vocalink's copyright, so an
 * account at any other sort code is reported as one this page cannot check, never as a pass.
 */
const TABLE = Result.getOrThrow(parseModulusTable(VECTOR_WEIGHT_ROWS, VECTOR_SUBSTITUTIONS));

export type BankCheck = "valid" | "invalid" | "sort-code-not-in-table" | "foreign-currency-account" | BacsErrorCode;

export function checkBankDetails(sortCode: string, accountNumber: string): BankCheck {
  return Result.match(checkModulus(TABLE, sortCode, accountNumber), {
    onFailure: ({ code }) => code,
    onSuccess: (check) => (check.status === "uncheckable" ? check.reason : check.status),
  });
}

/** Published test accounts: none of them belongs to anyone. */
export const EXAMPLES = {
  valid: { sortCode: "10-79-99", accountNumber: "88837491" },
  invalid: { sortCode: "10-79-99", accountNumber: "88837493" },
} as const;
