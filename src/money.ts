/**
 * Amounts are whole numbers of the currency's smallest unit (cents for EUR).
 * Nothing in this package uses fractions of a unit, so sums always match.
 */
export type Minor = number;

/** Ten thousand basis points are 100 %. 1900 is 19 %, 750 is 7.5 %. */
export type BasisPoints = number;

const FULL = 10_000;

export class PricingError extends Error {
  override name = 'PricingError';
}

export function assertWhole(value: number, what: string, min = 0): void {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new PricingError(`${what} must be a whole number of at least ${min}, got ${value}`);
  }
}

/** `numerator / denominator`, rounded half up. Both must be whole and not negative. */
export function divideRounded(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator)) {
    throw new PricingError('amount is too large to calculate exactly');
  }
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

/** The given share of an amount, rounded half up. */
export function percentOf(amount: Minor, rate: BasisPoints): Minor {
  return divideRounded(amount * rate, FULL);
}

/** The net part of an amount that already contains tax at `rate`. */
export function netOfGross(gross: Minor, rate: BasisPoints): Minor {
  return divideRounded(gross * FULL, FULL + rate);
}

/**
 * Splits `total` over the weights so that the parts add up to exactly `total`.
 * Every part is first rounded down; the units left over go to the parts that
 * lost the largest fraction, earlier parts first when two lost the same.
 */
export function allocate(total: Minor, weights: readonly number[]): Minor[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) {
    return weights.map(() => 0);
  }
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  const lost = weights.map((w, i) => ({ i, rest: (total * w) % sum }));
  lost.sort((a, b) => b.rest - a.rest || a.i - b.i);
  let left = total - parts.reduce((a, b) => a + b, 0);
  for (const { i } of lost) {
    if (left === 0) break;
    parts[i] = (parts[i] ?? 0) + 1;
    left -= 1;
  }
  return parts;
}
