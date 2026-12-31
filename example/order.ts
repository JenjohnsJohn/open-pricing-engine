// A small café order and the ten rules of the shop. `receipt` prices the order at a moment and
// gives the text a till would show; checkout.ts prints it, test/example.test.ts holds the text.
import { price, refund, type CartLine, type Refund, type Rule } from '../src/index.js';

export const cart: CartLine[] = [
  { sku: 'espresso', unitPrice: 280, quantity: 3, tags: ['drinks'], taxRate: 1900 },
  { sku: 'croissant', unitPrice: 320, quantity: 2, tags: ['food'], taxRate: 700 },
  { sku: 'beans-250g', unitPrice: 1190, quantity: 5, tags: ['retail'], taxRate: 700 },
  { sku: 'mug', unitPrice: 900, quantity: 1, tags: ['merch'], taxRate: 1900 },
  { sku: 'cookie', unitPrice: 250, quantity: 1, tags: ['food'], taxRate: 700 },
  { sku: 'muffin', unitPrice: 300, quantity: 2, tags: ['food'], taxRate: 700 },
  // Paid for like anything else, but no offer of the shop is for it (see `exceptGiftCards`).
  { sku: 'gift-card', unitPrice: 2000, quantity: 1, tags: ['voucher'], taxRate: 0 },
];

// Everything except gift cards: they get no share of an offer and do not count towards a minimum.
const exceptGiftCards = { exceptTags: ['voucher'] };

export const rules: Rule[] = [
  { id: '3-for-2-espresso', kind: 'buyXGetY', buy: 2, free: 1, target: { skus: ['espresso'] } },
  {
    id: 'beans-volume',
    kind: 'tieredPrice',
    tiers: [
      { minQuantity: 3, unitPrice: 1090 },
      { minQuantity: 5, unitPrice: 990 },
    ],
    target: { tags: ['retail'] },
  },
  {
    id: 'breakfast',
    kind: 'bundleSlots',
    slots: [{ skus: ['espresso'] }, { skus: ['croissant'] }],
    price: 450,
  },
  // The second muffin at half price: `rate` is the share that comes off the free unit.
  {
    id: 'muffin-2nd-half',
    kind: 'buyXGetY',
    buy: 1,
    free: 1,
    rate: 5000,
    target: { skus: ['muffin'] },
  },
  {
    id: 'mug-with-beans',
    kind: 'giftWith',
    buy: 5,
    free: 1,
    target: { skus: ['beans-250g'] },
    gift: { skus: ['mug'] },
  },
  {
    id: 'cookie-from-10',
    kind: 'giftFromAmount',
    minAmount: 1000,
    free: 1,
    target: { tags: ['drinks', 'food'] },
    gift: { skus: ['cookie'] },
  },
  {
    id: 'summer-2026',
    kind: 'percentOff',
    rate: 1000,
    target: exceptGiftCards,
    validFrom: '2026-06-01T00:00:00+02:00',
    validUntil: '2026-09-01T00:00:00+02:00',
  },
  // Monday to Friday from 17:00 to 19:00, as the clock in the shop shows it.
  {
    id: 'happy-hour',
    kind: 'percentOff',
    rate: 2000,
    target: { tags: ['drinks'] },
    hours: [{ days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' }],
  },
  // With the gift card the order would reach 80.00; without it the rule is 15.13 short.
  {
    id: 'over-80-euro',
    kind: 'cartAmountOff',
    amount: 1000,
    minAmount: 8000,
    target: exceptGiftCards,
  },
  {
    id: 'over-50-euro',
    kind: 'cartAmountOff',
    amount: 500,
    minAmount: 5000,
    target: exceptGiftCards,
  },
];

// The shop is in Berlin; the hours of a rule are read in its time zone, not the customer's.
const timeZone = 'Europe/Berlin';

const euro = (minor: number): string => `${(minor / 100).toFixed(2)} EUR`;

/** An instant as the clock in the shop shows it: `Mon 17:00`. */
const shopClock = (instant: string): string => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('hour')}:${part('minute')}`;
};

/** The order priced at `at`, as lines of text. */
export function receipt(at: Date): string {
  const out: string[] = [];
  // Prices on a café menu contain tax, so the tax part is worked out of them.
  const quote = price(cart, rules, { at, taxMode: 'inclusive', timeZone });

  for (const line of quote.lines) {
    out.push(`${line.quantity} x ${line.sku.padEnd(12)} ${euro(line.listAmount).padStart(10)}`);
    for (const adjustment of line.adjustments) {
      out.push(`      ${adjustment.ruleId.padEnd(18)} -${euro(adjustment.amount)}`);
    }
  }
  out.push('');
  out.push(`Total ${euro(quote.total)} (discounts ${euro(quote.discountTotal)})`);
  for (const tax of quote.taxes) {
    out.push(`  contains ${tax.rate / 100} % tax: ${euro(tax.tax)} on ${euro(tax.net)}`);
  }
  // Paid in cash where the smallest coin is five cents: the same lines and tax, and a rounded
  // amount to pay.
  const cash = price(cart, rules, {
    at,
    taxMode: 'inclusive',
    timeZone,
    cashRounding: { step: 5 },
  });
  if (cash.payable !== undefined && cash.rounding !== undefined) {
    out.push(`  in cash: ${euro(cash.payable)} (rounding ${euro(cash.rounding)})`);
  }
  out.push('', 'Rules:');
  for (const outcome of quote.rules) {
    // A rule below its minimum says how much is missing: "19.63 EUR more and you save 10.00 EUR".
    const missing = outcome.missing === undefined ? '' : ` (${euro(outcome.missing)} missing)`;
    // A rule that counts units says how many more bring its next step: "1 more and one is free".
    const next = outcome.next;
    const more =
      next === undefined ? '' : ` (next step: ${next.units} more ${next.sku ?? 'units'})`;
    // A rule that is off says from when it is on: "happy hour from 17:00".
    const from = outcome.startsAt === undefined ? '' : ` (on from ${shopClock(outcome.startsAt)})`;
    // A rule that is on says until when: "happy hour until 19:00".
    const until = outcome.endsAt === undefined ? '' : ` (until ${shopClock(outcome.endsAt)})`;
    out.push(`  ${outcome.ruleId.padEnd(18)} ${outcome.status}${missing}${more}${from}${until}`);
  }

  // Two bags of beans come back. They are refunded at what they cost in this quote, and in cash
  // the customer gets an amount the till has coins for.
  const cashRounding = { step: 5 };
  const beans = refund(quote, [{ line: 2, quantity: 2 }], { cashRounding });
  out.push('');
  out.push(`Refund for 2 x beans-250g: ${euro(beans.total)}`);
  refundDetails(out, beans);

  // Later a third bag comes back. `returnedBefore` says that two of the line are back already,
  // `refundedBefore` what they were refunded at - the total, not the coins. The amount in cash
  // is then what brings the two payouts to the rounded sum of the two refunds.
  const third = refund(quote, [{ line: 2, quantity: 1, returnedBefore: 2 }], {
    cashRounding,
    refundedBefore: beans.total,
  });
  out.push(`Refund for 1 more beans-250g: ${euro(third.total)}`);
  refundDetails(out, third);
  return out.join('\n');
}

/** The tax a refund contains and, when it was asked for, what is handed back in cash. */
function refundDetails(out: string[], back: Refund): void {
  for (const tax of back.taxes) {
    out.push(`  contains ${tax.rate / 100} % tax: ${euro(tax.tax)} on ${euro(tax.net)}`);
  }
  if (back.payable !== undefined && back.rounding !== undefined) {
    out.push(`  in cash: ${euro(back.payable)} (rounding ${euro(back.rounding)})`);
  }
}
