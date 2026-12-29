export type Pence = number & { readonly __brand: "Pence" };

export function pence(value: number): Pence {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Expected non-negative safe integer pence, got ${value}`);
  }
  return value as Pence;
}

export function addPence(a: Pence, b: Pence): Pence {
  return pence(a + b);
}

export function formatGbp(amount: Pence): string {
  const digits = String(amount).padStart(3, "0");
  const whole = Number.parseInt(digits.slice(0, -2), 10);
  const rem = digits.slice(-2);
  return `£${whole.toLocaleString("en-GB")}.${rem}`;
}
