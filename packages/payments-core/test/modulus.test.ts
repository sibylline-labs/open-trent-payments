import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import { checkModulus, parseModulusTable } from "../src/index.ts";
import { PUBLISHED_VECTORS, VECTOR_SUBSTITUTIONS, VECTOR_WEIGHT_ROWS } from "./fixtures/modulus-vectors.ts";

const table = Result.getOrThrow(parseModulusTable(VECTOR_WEIGHT_ROWS, VECTOR_SUBSTITUTIONS));

describe("UK modulus checking", () => {
  // admits: algorithmic: the publisher's own cases cover both methods and all fourteen exceptions
  test.each([...PUBLISHED_VECTORS])("published case %i: %s %s is %s", (_, sortCode, account, flag) => {
    const { status } = Result.getOrThrow(checkModulus(table, sortCode, account));
    expect(status === "invalid" ? "N" : "Y").toBe(flag);
  });

  // admits: algorithmic: an account no rule covers must not read as a pass
  test("reports accounts the table cannot check as uncheckable", () => {
    expect(Result.getOrThrow(checkModulus(table, "00-00-01", "12345678"))).toEqual({
      status: "uncheckable",
      reason: "sort-code-not-in-table",
    });
    expect(Result.getOrThrow(checkModulus(table, "20-09-15", "41011166"))).toEqual({
      status: "uncheckable",
      reason: "foreign-currency-account",
    });
  });

  // admits: boundary-io: a truncated download must fail, since a dropped row turns checked accounts uncheckable
  test("refuses a weight table with an unreadable row", () => {
    const truncated = VECTOR_WEIGHT_ROWS.trimEnd().slice(0, -20);
    expect(Result.isFailure(parseModulusTable(truncated, VECTOR_SUBSTITUTIONS))).toBe(true);
  });
});
