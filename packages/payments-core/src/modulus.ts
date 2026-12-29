import { Result } from "effect";
import { type BacsError, bacsError } from "./errors.ts";

export type ModulusMethod = "MOD10" | "MOD11" | "DBLAL";

export interface ModulusWeightRow {
  readonly start: string;
  readonly end: string;
  readonly method: ModulusMethod;
  /** Weights for the six sort code digits (u-z) then the eight account digits (a-h). */
  readonly weights: ReadonlyArray<number>;
  readonly exception: number | null;
}

/**
 * The modulus data Vocalink publishes as `VALACDOS.txt` and `SCSUBTAB.txt`
 * (https://www.vocalink.com/tools/modulus-checking/). It is copyright and revised
 * several times a year, so this package parses it and does not ship it.
 */
export interface ModulusTable {
  readonly rows: ReadonlyArray<ModulusWeightRow>;
  readonly substitutions: ReadonlyMap<string, string>;
}

/**
 * `valid` means a possible account number, not an open account. `uncheckable` is
 * its own status: with a partial or stale table it must not read as a pass.
 */
export type ModulusCheck =
  | { readonly status: "valid" }
  | { readonly status: "invalid" }
  | { readonly status: "uncheckable"; readonly reason: "sort-code-not-in-table" | "foreign-currency-account" };

const VALID: ModulusCheck = { status: "valid" };
const INVALID: ModulusCheck = { status: "invalid" };

const ROW = /^(\d{6}) (\d{6}) (MOD10|MOD11|DBLAL)((?: +-?\d{1,3}){14})(?: +(\d{1,2}))? *$/;
const HIGHEST_EXCEPTION = 14;

export function parseModulusTable(valacdos: string, scsubtab: string): Result.Result<ModulusTable, BacsError> {
  return Result.gen(function* () {
    const rows: ModulusWeightRow[] = [];
    for (const [index, line] of valacdos.split(/\r?\n/).entries()) {
      if (line.trim() === "") continue;
      const match = ROW.exec(line);
      const exception = match?.[5] === undefined ? null : Number(match[5]);
      if (!match || (exception !== null && (exception < 1 || exception > HIGHEST_EXCEPTION))) {
        return yield* Result.fail(bacsError("weight-table-format", "Unreadable modulus weight row", index + 1));
      }
      rows.push({
        start: match[1]!,
        end: match[2]!,
        method: match[3] as ModulusMethod,
        weights: match[4]!.trim().split(/ +/).map(Number),
        exception,
      });
    }
    if (rows.length === 0) {
      return yield* Result.fail(bacsError("weight-table-format", "The modulus weight table has no rows"));
    }

    const substitutions = new Map<string, string>();
    for (const [index, line] of scsubtab.split(/\r?\n/).entries()) {
      if (line.trim() === "") continue;
      const match = /^(\d{6}) +(\d{6}) *$/.exec(line);
      if (!match) {
        return yield* Result.fail(bacsError("weight-table-format", "Unreadable sort code substitution", index + 1));
      }
      substitutions.set(match[1]!, match[2]!);
    }
    return { rows, substitutions };
  });
}

/** Strips the usual separators from a sort code and requires six digits. */
export function normaliseSortCode(text: string): Result.Result<string, BacsError> {
  const digits = text.replace(/[ -]/g, "");
  return /^\d{6}$/.test(digits)
    ? Result.succeed(digits)
    : Result.fail(bacsError("sort-code-format", "Expected a six digit sort code"));
}

export function normaliseAccountNumber(text: string): Result.Result<string, BacsError> {
  const digits = text.replace(/[ -]/g, "");
  return /^\d{8}$/.test(digits)
    ? Result.succeed(digits)
    : Result.fail(bacsError("account-number-format", "Expected an eight digit account number"));
}

/** Applies the published modulus checks, and their fourteen exceptions, to one account. */
export function checkModulus(
  table: ModulusTable,
  sortCodeText: string,
  accountNumberText: string,
): Result.Result<ModulusCheck, BacsError> {
  return Result.gen(function* () {
    const sortCode = yield* normaliseSortCode(sortCodeText);
    const account = yield* normaliseAccountNumber(accountNumberText);
    const [first, second] = table.rows.filter((row) => row.start <= sortCode && sortCode <= row.end);
    if (!first) return { status: "uncheckable", reason: "sort-code-not-in-table" } as const;

    const [a, , c, , , , g, h] = account;
    if (first.exception === 6 && "45678".includes(a!) && g === h) {
      return { status: "uncheckable", reason: "foreign-currency-account" } as const;
    }

    const passes = (row: ModulusWeightRow) => passesRow(row, table.substitutions, sortCode, account);
    if (!second) {
      if (passes(first)) return VALID;
      // Exception 14: an account ending 0, 1 or 9 is retried shifted right with a leading zero.
      const retry = first.exception === 14 && "019".includes(h!);
      return retry && passesRow(first, table.substitutions, sortCode, `0${account.slice(0, 7)}`) ? VALID : INVALID;
    }

    const eitherSuffices = first.exception === 2 || first.exception === 10 || first.exception === 12;
    if (eitherSuffices) return passes(first) || passes(second) ? VALID : INVALID;
    if (second.exception === 3 && (c === "6" || c === "9")) return passes(first) ? VALID : INVALID;
    return passes(first) && passes(second) ? VALID : INVALID;
  });
}

const LLOYDS_EURO_SORT_CODE = "309634";
const EXCEPTION_8_SORT_CODE = "090126";
const EXCEPTION_2_WEIGHTS = [0, 0, 1, 2, 5, 3, 6, 4, 8, 7, 10, 9, 3, 1];
const EXCEPTION_2_WEIGHTS_G9 = [0, 0, 0, 0, 0, 0, 0, 0, 8, 7, 10, 9, 3, 1];

function passesRow(
  row: ModulusWeightRow,
  substitutions: ReadonlyMap<string, string>,
  sortCode: string,
  account: string,
): boolean {
  const g = Number(account[6]);
  const h = Number(account[7]);
  const total = weightedTotal(row, checkedSortCode(row, substitutions, sortCode) + account, weightsFor(row, account));

  if (row.exception === 4) return total % 11 === g * 10 + h;
  if (row.exception === 5) {
    const modulus = row.method === "DBLAL" ? 10 : 11;
    const checkDigit = row.method === "DBLAL" ? h : g;
    const remainder = total % modulus;
    // Under modulus 11 a remainder of 1 needs a check digit of 10, which no digit equals.
    return (remainder === 0 ? 0 : modulus - remainder) === checkDigit;
  }
  return total % (row.method === "MOD11" ? 11 : 10) === 0;
}

function checkedSortCode(
  row: ModulusWeightRow,
  substitutions: ReadonlyMap<string, string>,
  sortCode: string,
): string {
  if (row.exception === 5) return substitutions.get(sortCode) ?? sortCode;
  if (row.exception === 8) return EXCEPTION_8_SORT_CODE;
  if (row.exception === 9) return LLOYDS_EURO_SORT_CODE;
  return sortCode;
}

function weightsFor(row: ModulusWeightRow, account: string): ReadonlyArray<number> {
  const endsInNine = account[6] === "9";
  if (row.exception === 2 && account[0] !== "0") return endsInNine ? EXCEPTION_2_WEIGHTS_G9 : EXCEPTION_2_WEIGHTS;
  const zeroesUToB =
    endsInNine && (row.exception === 7 || (row.exception === 10 && /^[09]9/.test(account)));
  return zeroesUToB ? row.weights.map((weight, index) => (index < 8 ? 0 : weight)) : row.weights;
}

function weightedTotal(row: ModulusWeightRow, digits: string, weights: ReadonlyArray<number>): number {
  let total = row.exception === 1 ? 27 : 0;
  for (const [index, weight] of weights.entries()) {
    const product = Number(digits[index]) * weight;
    total += row.method === "DBLAL" ? digitSum(product) : product;
  }
  return total;
}

function digitSum(value: number): number {
  let sum = 0;
  for (const digit of String(value)) sum += Number(digit);
  return sum;
}
