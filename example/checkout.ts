// A small café order, priced with eight rules. Run with: npm run example
import { price, refund, type CartLine, type Rule } from '../src/index.js';

const cart: CartLine[] = [
  { sku: 'espresso', unitPrice: 280, quantity: 3, tags: ['drinks'], taxRate: 1900 },
  { sku: 'croissant', unitPrice: 320, quantity: 2, tags: ['food'], taxRate: 700 },
  { sku: 'beans-250g', unitPrice: 1190, quantity: 5, tags: ['retail'], taxRate: 700 },
  { sku: 'mug', unitPrice: 900, quantity: 1, tags: ['merch'], taxRate: 1900 },
  { sku: 'cookie', unitPrice: 250, quantity: 1, tags: ['food'], taxRate: 700 },
];

const rules: Rule[] = [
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
    validFrom: '2026-06-01T00:00:00+02:00',
    validUntil: '2026-09-01T00:00:00+02:00',
  },
  { id: 'over-80-euro', kind: 'cartAmountOff', amount: 1000, minAmount: 8000 },
  { id: 'over-50-euro', kind: 'cartAmountOff', amount: 500, minAmount: 5000 },
];

// Prices on a café menu contain tax, so the tax part is worked out of them.
const quote = price(cart, rules, { at: new Date('2026-12-21T09:00:00+01:00'), taxMode: 'inclusive' });

const euro = (minor: number): string => `${(minor / 100).toFixed(2)} EUR`;

for (const line of quote.lines) {
  console.log(`${line.quantity} x ${line.sku.padEnd(12)} ${euro(line.listAmount).padStart(10)}`);
  for (const adjustment of line.adjustments) {
    console.log(`      ${adjustment.ruleId.padEnd(18)} -${euro(adjustment.amount)}`);
  }
}
console.log(`\nTotal ${euro(quote.total)} (discounts ${euro(quote.discountTotal)})`);
for (const tax of quote.taxes) {
  console.log(`  contains ${tax.rate / 100} % tax: ${euro(tax.tax)} on ${euro(tax.net)}`);
}
// Paid in cash where the smallest coin is five cents: the same lines and tax, and a rounded
// amount to pay.
const cash = price(cart, rules, {
  at: new Date('2026-12-21T09:00:00+01:00'),
  taxMode: 'inclusive',
  cashRounding: { step: 5 },
});
if (cash.payable !== undefined && cash.rounding !== undefined) {
  console.log(`  in cash: ${euro(cash.payable)} (rounding ${euro(cash.rounding)})`);
}
console.log('\nRules:');
for (const outcome of quote.rules) {
  // A rule below its minimum says how much is missing: "19.63 EUR more and you save 10.00 EUR".
  const missing = outcome.missing === undefined ? '' : ` (${euro(outcome.missing)} missing)`;
  // A rule that counts units says how many more bring its next step: "1 more and one is free".
  const next = outcome.next;
  const more = next === undefined ? '' : ` (next step: ${next.units} more ${next.sku ?? 'units'})`;
  console.log(`  ${outcome.ruleId.padEnd(18)} ${outcome.status}${missing}${more}`);
}

// Two bags of beans come back. They are refunded at what they cost in this quote.
const back = refund(quote, [{ line: 2, quantity: 2 }]);
console.log(`\nRefund for 2 x beans-250g: ${euro(back.total)}`);
for (const tax of back.taxes) {
  console.log(`  contains ${tax.rate / 100} % tax: ${euro(tax.tax)} on ${euro(tax.net)}`);
}
