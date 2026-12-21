import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { price, PricingError, type CartLine, type Quote, type Rule } from '../src/index.js';

const at = new Date('2026-06-15T10:00:00Z');
const coffee: CartLine = { sku: 'coffee', unitPrice: 350, quantity: 2, tags: ['drinks'] };
const cake: CartLine = { sku: 'cake', unitPrice: 420, quantity: 1, tags: ['food'] };

function assertAddsUp(quote: Quote): void {
  for (const line of quote.lines) {
    const adjusted = line.adjustments.reduce((sum, a) => sum + a.amount, 0);
    assert.equal(adjusted, line.discount, `${line.sku}: adjustments`);
    assert.equal(line.net + line.tax, line.gross, `${line.sku}: gross`);
    assert.ok(line.discount <= line.listAmount, `${line.sku}: discount`);
  }
  const sum = (pick: (l: Quote['lines'][number]) => number): number =>
    quote.lines.reduce((total, l) => total + pick(l), 0);
  assert.equal(quote.listTotal, sum((l) => l.listAmount));
  assert.equal(quote.discountTotal, sum((l) => l.discount));
  assert.equal(quote.total, quote.netTotal + quote.taxTotal);
  assert.equal(quote.taxTotal, quote.taxes.reduce((total, t) => total + t.tax, 0));
  const applied = quote.rules.reduce((total, r) => total + r.amount, 0);
  assert.equal(applied, quote.discountTotal);
}

describe('without rules', () => {
  test('an empty cart costs nothing', () => {
    const quote = price([]);
    assert.equal(quote.total, 0);
    assert.deepEqual(quote.lines, []);
    assert.deepEqual(quote.taxes, []);
  });

  test('lines are unit price times quantity', () => {
    const quote = price([coffee, cake]);
    assert.equal(quote.listTotal, 1120);
    assert.equal(quote.discountTotal, 0);
    assert.equal(quote.total, 1120);
    assertAddsUp(quote);
  });
});

describe('line rules', () => {
  test('percentOff takes a share off the targeted lines only', () => {
    const rules: Rule[] = [
      { id: 'drinks-10', kind: 'percentOff', rate: 1000, target: { tags: ['drinks'] } },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.deepEqual(quote.lines[0]?.adjustments, [{ ruleId: 'drinks-10', amount: 70 }]);
    assert.deepEqual(quote.lines[1]?.adjustments, []);
    assert.equal(quote.total, 1050);
    assert.deepEqual(quote.rules, [{ ruleId: 'drinks-10', status: 'applied', amount: 70 }]);
    assertAddsUp(quote);
  });

  test('a target matches by sku or by tag', () => {
    const rules: Rule[] = [
      { id: 'r', kind: 'amountOffUnit', amount: 50, target: { skus: ['cake'], tags: ['drinks'] } },
    ];
    const quote = price([coffee, cake, { sku: 'mug', unitPrice: 900, quantity: 1 }], rules, { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [100, 50, 0]);
  });

  test('amountOffUnit never takes a line below zero', () => {
    const rules: Rule[] = [{ id: 'big', kind: 'amountOffUnit', amount: 500 }];
    const quote = price([coffee], rules, { at });
    assert.equal(quote.lines[0]?.discount, 700);
    assert.equal(quote.total, 0);
    assertAddsUp(quote);
  });

  test('tieredPrice uses the highest tier the quantity reaches', () => {
    const tiers: Rule = {
      id: 'volume',
      kind: 'tieredPrice',
      tiers: [
        { minQuantity: 10, unitPrice: 300 },
        { minQuantity: 5, unitPrice: 320 },
      ],
    };
    const of = (quantity: number): number =>
      price([{ ...coffee, quantity }], [tiers], { at }).total;
    assert.equal(of(4), 4 * 350);
    assert.equal(of(5), 5 * 320);
    assert.equal(of(9), 9 * 320);
    assert.equal(of(10), 10 * 300);
  });

  test('a tier never makes a line dearer', () => {
    const rules: Rule[] = [
      { id: 'half', kind: 'percentOff', rate: 5000, priority: 1 },
      { id: 'volume', kind: 'tieredPrice', tiers: [{ minQuantity: 1, unitPrice: 300 }] },
    ];
    const quote = price([coffee], rules, { at });
    assert.equal(quote.total, 350);
    assert.deepEqual(quote.rules[1], { ruleId: 'volume', status: 'noEffect', amount: 0 });
  });

  test('buyXGetY gives whole groups only', () => {
    const threeForTwo: Rule = { id: '3for2', kind: 'buyXGetY', buy: 2, free: 1 };
    const of = (quantity: number): number =>
      price([{ ...coffee, quantity }], [threeForTwo], { at }).total;
    assert.equal(of(2), 700);
    assert.equal(of(3), 700);
    assert.equal(of(5), 1400);
    assert.equal(of(6), 1400);
  });

  test('rules combine in priority order, each on what the earlier ones left', () => {
    const rules: Rule[] = [
      { id: 'minus-50', kind: 'amountOffUnit', amount: 50 },
      { id: 'ten', kind: 'percentOff', rate: 1000, priority: 10 },
    ];
    const quote = price([coffee], rules, { at });
    // 700 - 10 % = 630, then 2 x 50 off = 530
    assert.deepEqual(quote.lines[0]?.adjustments, [
      { ruleId: 'ten', amount: 70 },
      { ruleId: 'minus-50', amount: 100 },
    ]);
    assert.equal(quote.total, 530);
    assert.deepEqual(quote.rules.map((r) => r.ruleId), ['ten', 'minus-50']);
    assertAddsUp(quote);
  });

  test('an exclusive rule closes the line for later rules', () => {
    const rules: Rule[] = [
      { id: 'staff', kind: 'percentOff', rate: 3000, exclusive: true, priority: 5 },
      { id: 'ten', kind: 'percentOff', rate: 1000 },
    ];
    const quote = price([coffee], rules, { at });
    assert.equal(quote.total, 490);
    assert.deepEqual(quote.rules, [
      { ruleId: 'staff', status: 'applied', amount: 210 },
      { ruleId: 'ten', status: 'blocked', amount: 0 },
    ]);
  });

  test('an exclusive rule is left out on a line that is already reduced', () => {
    const rules: Rule[] = [
      { id: 'ten', kind: 'percentOff', rate: 1000, target: { skus: ['coffee'] } },
      { id: 'staff', kind: 'percentOff', rate: 3000, exclusive: true },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [70, 126]);
    assert.equal(quote.rules[1]?.status, 'applied');
  });
});

describe('validity', () => {
  const rule: Rule = {
    id: 'june',
    kind: 'percentOff',
    rate: 1000,
    validFrom: '2026-06-01T00:00:00Z',
    validUntil: '2026-07-01T00:00:00Z',
  };
  const totalAt = (iso: string): number => price([cake], [rule], { at: new Date(iso) }).total;

  test('the start counts, the end does not', () => {
    assert.equal(totalAt('2026-05-31T23:59:59Z'), 420);
    assert.equal(totalAt('2026-06-01T00:00:00Z'), 378);
    assert.equal(totalAt('2026-06-30T23:59:59Z'), 378);
    assert.equal(totalAt('2026-07-01T00:00:00Z'), 420);
  });

  test('a rule outside its dates is reported', () => {
    const quote = price([cake], [rule], { at: new Date('2026-08-01T00:00:00Z') });
    assert.deepEqual(quote.rules, [{ ruleId: 'june', status: 'notValidNow', amount: 0 }]);
  });
});

describe('cart rules', () => {
  test('run after line rules and are spread over the lines', () => {
    const rules: Rule[] = [
      { id: 'welcome', kind: 'cartAmountOff', amount: 100, priority: 99 },
      { id: 'drinks-10', kind: 'percentOff', rate: 1000, target: { tags: ['drinks'] } },
    ];
    const quote = price([coffee, cake], rules, { at });
    // lines after the line rule: 630 and 420; 100 is split 60 : 40
    assert.deepEqual(quote.lines[0]?.adjustments, [
      { ruleId: 'drinks-10', amount: 70 },
      { ruleId: 'welcome', amount: 60 },
    ]);
    assert.deepEqual(quote.lines[1]?.adjustments, [{ ruleId: 'welcome', amount: 40 }]);
    assert.equal(quote.total, 950);
    assertAddsUp(quote);
  });

  test('a split that does not divide evenly still adds up', () => {
    const lines: CartLine[] = [
      { sku: 'a', unitPrice: 333, quantity: 1 },
      { sku: 'b', unitPrice: 333, quantity: 1 },
      { sku: 'c', unitPrice: 334, quantity: 1 },
    ];
    const quote = price(lines, [{ id: 'off', kind: 'cartAmountOff', amount: 100 }], { at });
    assert.equal(quote.discountTotal, 100);
    assert.deepEqual(quote.lines.map((l) => l.discount), [33, 33, 34]);
    assertAddsUp(quote);
  });

  test('minAmount is compared with the amount after line rules', () => {
    const rules: Rule[] = [
      { id: 'half', kind: 'percentOff', rate: 5000 },
      { id: 'over-10', kind: 'cartPercentOff', rate: 1000, minAmount: 1000 },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.equal(quote.rules[1]?.status, 'belowMinimum');
    assert.equal(quote.total, 560);
  });

  test('a target limits both the minimum and the lines that get the discount', () => {
    const rules: Rule[] = [
      { id: 'food', kind: 'cartAmountOff', amount: 500, minAmount: 400, target: { tags: ['food'] } },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [0, 420]);
    assert.deepEqual(quote.rules, [{ ruleId: 'food', status: 'applied', amount: 420 }]);
    assertAddsUp(quote);
  });

  test('an exclusive cart rule blocks the cart rules after it', () => {
    const rules: Rule[] = [
      { id: 'voucher', kind: 'cartAmountOff', amount: 200, exclusive: true, priority: 1 },
      { id: 'five', kind: 'cartPercentOff', rate: 500 },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.equal(quote.total, 920);
    assert.equal(quote.rules[1]?.status, 'blocked');
  });
});

describe('tax', () => {
  const lines: CartLine[] = [
    { sku: 'book', unitPrice: 1000, quantity: 1, taxRate: 700 },
    { sku: 'pen', unitPrice: 199, quantity: 3 },
  ];

  test('exclusive: tax is added per line, after discounts', () => {
    const rules: Rule[] = [{ id: 'ten', kind: 'percentOff', rate: 1000 }];
    const quote = price(lines, rules, { at, defaultTaxRate: 1900 });
    // book 900 + 63; pens 597 - 60 = 537 + 102 (102.03)
    assert.deepEqual(quote.lines.map((l) => [l.net, l.tax, l.gross]), [
      [900, 63, 963],
      [537, 102, 639],
    ]);
    assert.deepEqual(quote.taxes, [
      { rate: 700, net: 900, tax: 63 },
      { rate: 1900, net: 537, tax: 102 },
    ]);
    assert.equal(quote.total, 1602);
    assertAddsUp(quote);
  });

  test('inclusive: the total is the discounted price and tax is taken out of it', () => {
    const quote = price(lines, [], { at, taxMode: 'inclusive', defaultTaxRate: 1900 });
    assert.equal(quote.total, 1597);
    // 1000 / 1.07 = 934.58 -> 935; 597 / 1.19 = 501.68 -> 502
    assert.deepEqual(quote.lines.map((l) => [l.net, l.tax]), [
      [935, 65],
      [502, 95],
    ]);
    assertAddsUp(quote);
  });
});

describe('invalid input', () => {
  const bad = (lines: CartLine[], rules: Rule[] = []): void => {
    assert.throws(() => price(lines, rules, { at }), PricingError);
  };

  test('lines', () => {
    bad([{ sku: '', unitPrice: 100, quantity: 1 }]);
    bad([{ sku: 'a', unitPrice: 9.99, quantity: 1 }]);
    bad([{ sku: 'a', unitPrice: -1, quantity: 1 }]);
    bad([{ sku: 'a', unitPrice: 100, quantity: 0 }]);
    bad([{ sku: 'a', unitPrice: 100, quantity: 1.5 }]);
    bad([{ sku: 'a', unitPrice: Number.MAX_SAFE_INTEGER, quantity: 2 }]);
  });

  test('rules', () => {
    bad([], [{ id: '', kind: 'percentOff', rate: 100 }]);
    bad([], [{ id: 'a', kind: 'percentOff', rate: 10_001 }]);
    bad([], [{ id: 'a', kind: 'percentOff', rate: 12.5 }]);
    bad([], [{ id: 'a', kind: 'buyXGetY', buy: 0, free: 1 }]);
    bad([], [{ id: 'a', kind: 'tieredPrice', tiers: [{ minQuantity: 0, unitPrice: 1 }] }]);
    bad([], [{ id: 'a', kind: 'cartAmountOff', amount: 1, validFrom: 'next week' }]);
    bad([], [
      { id: 'a', kind: 'percentOff', rate: 100 },
      { id: 'a', kind: 'amountOffUnit', amount: 1 },
    ]);
  });
});
