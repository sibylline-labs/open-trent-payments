import { Result } from "effect";
import { type BacsError, bacsError } from "./errors.ts";

export type Pence = number & { readonly __brand: "Pence" };

export function pence(value: number): Pence {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("Expected non-negative safe integer pence");
  }
  return value as Pence;
}

export function addPence(a: Pence, b: Pence): Pence {
  return pence(a + b);
}

/** Totals amounts from outside, where a hostile file can pass the safe integer range. */
export function sumPence(amounts: Iterable<Pence>): Result.Result<Pence, BacsError> {
  let total = 0;
  for (const amount of amounts) total += amount;
  return Number.isSafeInteger(total)
    ? Result.succeed(pence(total))
    : Result.fail(bacsError("amount-out-of-range", "The amounts add up to more than can be held exactly"));
}

/**
 * Reads a pounds amount written with exactly two decimals (`"122.65"`). An
 * integer is refused: some published Bacs report samples use it for pence, and
 * guessing wrong is a hundredfold error.
 */
export function parsePounds(text: string): Result.Result<Pence, BacsError> {
  const match = /^(\d{1,11})\.(\d{2})$/.exec(text);
  if (!match) return Result.fail(bacsError("amount-format", "Expected pounds with two decimals"));
  return Result.succeed(pence(Number(`${match[1]}${match[2]}`)));
}

export function formatGbp(amount: Pence): string {
  const digits = String(amount).padStart(3, "0");
  const whole = Number.parseInt(digits.slice(0, -2), 10);
  const rem = digits.slice(-2);
  return `£${whole.toLocaleString("en-GB")}.${rem}`;
}
