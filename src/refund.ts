import { assertWhole, divideRounded, PricingError } from './money.js';
import type { BasisPoints, Minor } from './money.js';
import type { Quote, QuoteLine } from './types.js';

/** Units of one quote line that come back. */
export interface ReturnedUnits {
  /** Position of the line in `quote.lines`, from 0. A sku can be on two lines. */
  line: number;
  /** Units coming back now, at least 1. */
  quantity: number;
  /**
   * Units of this line that were refunded before, default 0. With it, the
   * refunds of a line add up to exactly what the line cost, however the
   * returns are split.
   */
  returnedBefore?: number;
}

export interface RefundLine {
  line: number;
  sku: string;
  quantity: number;
  taxRate: BasisPoints;
  net: Minor;
  tax: Minor;
  gross: Minor;
}

export interface Refund {
  /** One entry per returned line, in the order of the quote. */
  lines: RefundLine[];
  netTotal: Minor;
  taxTotal: Minor;
  /** What the customer gets back. */
  total: Minor;
  /** Tax per rate, lowest rate first; rates with nothing to refund are not listed. */
  taxes: { rate: BasisPoints; net: Minor; tax: Minor }[];
}

/** What the first `units` of a line's `quantity` units cost, rounded half up. */
function partOf(amount: Minor, units: number, quantity: number): Minor {
  return divideRounded(amount * units, quantity);
}

function refundLine(
  index: number,
  line: QuoteLine,
  before: number,
  quantity: number,
): RefundLine {
  // Net and tax are each cut at the unit before and at the unit after the
  // return. Both cuts round the same way every time, so the pieces of a line
  // meet without a gap, and the piece that ends at the last unit ends at the
  // line's own amount.
  const piece = (amount: Minor): Minor =>
    partOf(amount, before + quantity, line.quantity) - partOf(amount, before, line.quantity);
  const net = piece(line.net);
  const tax = piece(line.tax);
  const { sku, taxRate } = line;
  return { line: index, sku, quantity, taxRate, net, tax, gross: net + tax };
}

/**
 * What a customer gets back for returned units of a priced cart.
 *
 * A unit is refunded at what it cost in the quote: the line's net and tax,
 * after every rule, divided evenly over the line's units. The offers are not
 * taken back - a unit that was free in a "3 for 2" is refunded at a third of
 * what the three cost, not at nothing. To take an offer back instead, price
 * the cart that is kept and refund the difference of the two totals.
 *
 * Returning every unit of every line gives back `quote.total` exactly, in one
 * call or in several, as long as `returnedBefore` says what was refunded
 * earlier.
 */
export function refund(quote: Quote, returned: readonly ReturnedUnits[]): Refund {
  const seen = new Set<number>();
  const lines: RefundLine[] = [];
  for (const [i, item] of returned.entries()) {
    const what = `returned[${i}]`;
    if (!Number.isSafeInteger(item.line) || item.line < 0 || item.line >= quote.lines.length) {
      throw new PricingError(
        `${what}.line must be a position in quote.lines ` +
          `(0 to ${quote.lines.length - 1}), got ${item.line}`,
      );
    }
    if (seen.has(item.line)) {
      throw new PricingError(`${what}.line: line ${item.line} is returned twice in one call`);
    }
    seen.add(item.line);
    const before = item.returnedBefore ?? 0;
    assertWhole(item.quantity, `${what}.quantity`, 1);
    assertWhole(before, `${what}.returnedBefore`);
    const line = quote.lines[item.line] as QuoteLine;
    if (before + item.quantity > line.quantity) {
      throw new PricingError(
        `${what}: line ${item.line} (${line.sku}) has ${line.quantity} units, ` +
          `${before} returned before and ${item.quantity} now are more than that`,
      );
    }
    lines.push(refundLine(item.line, line, before, item.quantity));
  }
  lines.sort((a, b) => a.line - b.line);

  const byRate = new Map<BasisPoints, { rate: BasisPoints; net: Minor; tax: Minor }>();
  let netTotal = 0;
  let taxTotal = 0;
  for (const line of lines) {
    netTotal += line.net;
    taxTotal += line.tax;
    const entry = byRate.get(line.taxRate) ?? { rate: line.taxRate, net: 0, tax: 0 };
    entry.net += line.net;
    entry.tax += line.tax;
    byRate.set(line.taxRate, entry);
  }
  const taxes = [...byRate.values()]
    .filter((entry) => entry.net !== 0 || entry.tax !== 0)
    .sort((a, b) => a.rate - b.rate);
  return { lines, netTotal, taxTotal, total: netTotal + taxTotal, taxes };
}
