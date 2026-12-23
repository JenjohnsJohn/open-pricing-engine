import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  price,
  PricingError,
  refund,
  type CartLine,
  type Quote,
  type Refund,
  type Rule,
} from '../src/index.js';

const at = new Date('2026-06-15T10:00:00Z');

function assertRefundAddsUp(result: Refund): void {
  for (const line of result.lines) {
    assert.equal(line.net + line.tax, line.gross, `${line.sku}: gross`);
    assert.ok(line.net >= 0 && line.tax >= 0, `${line.sku}: not negative`);
  }
  const sum = (pick: (l: Refund['lines'][number]) => number): number =>
    result.lines.reduce((total, l) => total + pick(l), 0);
  assert.equal(result.netTotal, sum((l) => l.net));
  assert.equal(result.taxTotal, sum((l) => l.tax));
  assert.equal(result.total, result.netTotal + result.taxTotal);
  assert.equal(result.taxes.reduce((total, t) => total + t.tax, 0), result.taxTotal);
  assert.equal(result.taxes.reduce((total, t) => total + t.net, 0), result.netTotal);
}

/** Every unit of every line, in one call. */
function everything(quote: Quote): Refund {
  return refund(
    quote,
    quote.lines.map((l, line) => ({ line, quantity: l.quantity })),
  );
}

describe('refund', () => {
  test('a unit without rules comes back at its price and its tax', () => {
    const quote = price([{ sku: 'coffee', unitPrice: 350, quantity: 2, taxRate: 1900 }]);
    const result = refund(quote, [{ line: 0, quantity: 1 }]);
    assert.deepEqual(result, {
      lines: [
        { line: 0, sku: 'coffee', quantity: 1, taxRate: 1900, net: 350, tax: 67, gross: 417 },
      ],
      netTotal: 350,
      taxTotal: 67,
      total: 417,
      taxes: [{ rate: 1900, net: 350, tax: 67 }],
    });
  });

  test('nothing returned is a refund of nothing', () => {
    const quote = price([{ sku: 'coffee', unitPrice: 350, quantity: 2 }]);
    assert.deepEqual(refund(quote, []), {
      lines: [],
      netTotal: 0,
      taxTotal: 0,
      total: 0,
      taxes: [],
    });
  });

  test('a unit is refunded at what it cost after the rules, not at its list price', () => {
    const rules: Rule[] = [{ id: '3for2', kind: 'buyXGetY', buy: 2, free: 1 }];
    const quote = price([{ sku: 'coffee', unitPrice: 300, quantity: 3 }], rules, { at });
    assert.equal(quote.total, 600);
    const result = refund(quote, [{ line: 0, quantity: 1 }]);
    assert.equal(result.total, 200);
    assertRefundAddsUp(result);
  });

  test('a cart discount is part of what a unit cost', () => {
    const rules: Rule[] = [{ id: 'off', kind: 'cartAmountOff', amount: 500 }];
    const quote = price(
      [
        { sku: 'beans', unitPrice: 1000, quantity: 2 },
        { sku: 'mug', unitPrice: 500, quantity: 1 },
      ],
      rules,
      { at },
    );
    // 5.00 off 25.00: the beans carry 4.00 of it, so one bag cost 8.00.
    assert.equal(refund(quote, [{ line: 0, quantity: 1 }]).total, 800);
    assert.equal(refund(quote, [{ line: 1, quantity: 1 }]).total, 400);
  });

  test('a line that was free is refunded at nothing and its rate is not listed', () => {
    const rules: Rule[] = [
      {
        id: 'mug',
        kind: 'giftWith',
        buy: 1,
        free: 1,
        target: { skus: ['beans'] },
        gift: { skus: ['mug'] },
      },
    ];
    const quote = price(
      [
        { sku: 'beans', unitPrice: 1000, quantity: 1, taxRate: 700 },
        { sku: 'mug', unitPrice: 500, quantity: 1, taxRate: 1900 },
      ],
      rules,
      { at },
    );
    const result = refund(quote, [{ line: 1, quantity: 1 }]);
    assert.equal(result.total, 0);
    assert.deepEqual(result.lines, [
      { line: 1, sku: 'mug', quantity: 1, taxRate: 1900, net: 0, tax: 0, gross: 0 },
    ]);
    assert.deepEqual(result.taxes, []);
  });

  test('lines come back in the order of the quote, with tax per rate', () => {
    const quote = price(
      [
        { sku: 'espresso', unitPrice: 280, quantity: 2, taxRate: 1900 },
        { sku: 'croissant', unitPrice: 320, quantity: 2, taxRate: 700 },
        { sku: 'water', unitPrice: 200, quantity: 1, taxRate: 1900 },
      ],
      [],
      { taxMode: 'inclusive' },
    );
    const result = refund(quote, [
      { line: 2, quantity: 1 },
      { line: 1, quantity: 1 },
      { line: 0, quantity: 2 },
    ]);
    assert.deepEqual(result.lines.map((l) => l.line), [0, 1, 2]);
    assert.deepEqual(result.taxes.map((t) => t.rate), [700, 1900]);
    assert.equal(result.total, 560 + 320 + 200);
    assertRefundAddsUp(result);
  });

  test('two lines with the same sku are told apart by their position', () => {
    const quote = price([
      { sku: 'coffee', unitPrice: 350, quantity: 1 },
      { sku: 'coffee', unitPrice: 300, quantity: 1 },
    ]);
    assert.equal(refund(quote, [{ line: 1, quantity: 1 }]).total, 300);
  });

  test('a line that does not divide evenly: the parts meet without a gap', () => {
    const rules: Rule[] = [{ id: 'off', kind: 'cartAmountOff', amount: 100 }];
    const quote = price([{ sku: 'tea', unitPrice: 300, quantity: 3 }], rules, { at });
    assert.equal(quote.total, 800);
    const first = refund(quote, [{ line: 0, quantity: 1 }]);
    const second = refund(quote, [{ line: 0, quantity: 1, returnedBefore: 1 }]);
    const third = refund(quote, [{ line: 0, quantity: 1, returnedBefore: 2 }]);
    assert.deepEqual([first.total, second.total, third.total], [267, 266, 267]);
    assert.equal(refund(quote, [{ line: 0, quantity: 2, returnedBefore: 1 }]).total, 533);
  });

  test('without returnedBefore every call starts at the first unit', () => {
    const rules: Rule[] = [{ id: 'off', kind: 'cartAmountOff', amount: 100 }];
    const quote = price([{ sku: 'tea', unitPrice: 300, quantity: 3 }], rules, { at });
    const one = refund(quote, [{ line: 0, quantity: 1 }]).total;
    assert.equal(one * 3, 801); // one cent more than the line cost: what returnedBefore is for
  });

  test('everything returned gives back the total, in one call or unit by unit', () => {
    const cart: CartLine[] = [
      { sku: 'espresso', unitPrice: 280, quantity: 3, tags: ['drinks'], taxRate: 1900 },
      { sku: 'croissant', unitPrice: 320, quantity: 2, tags: ['food'], taxRate: 700 },
      { sku: 'beans', unitPrice: 1190, quantity: 7, tags: ['retail'], taxRate: 700 },
      { sku: 'mug', unitPrice: 905, quantity: 1, tags: ['merch'], taxRate: 1900 },
    ];
    const rules: Rule[] = [
      { id: '3for2', kind: 'buyXGetY', buy: 2, free: 1, target: { skus: ['espresso'] } },
      { id: 'beans', kind: 'percentOff', rate: 1250, target: { tags: ['retail'] } },
      { id: 'mug', kind: 'giftFromAmount', minAmount: 3000, free: 1, gift: { skus: ['mug'] } },
      { id: 'cart', kind: 'cartAmountOff', amount: 333, minAmount: 2000 },
    ];
    for (const taxMode of ['exclusive', 'inclusive'] as const) {
      for (const taxRounding of ['line', 'rate'] as const) {
        const quote = price(cart, rules, { at, taxMode, taxRounding });
        const all = everything(quote);
        assertRefundAddsUp(all);
        assert.equal(all.total, quote.total);
        assert.equal(all.netTotal, quote.netTotal);
        assert.equal(all.taxTotal, quote.taxTotal);
        assert.deepEqual(all.taxes, quote.taxes);

        let net = 0;
        let tax = 0;
        for (const [line, l] of quote.lines.entries()) {
          for (let before = 0; before < l.quantity; before += 1) {
            const one = refund(quote, [{ line, quantity: 1, returnedBefore: before }]);
            assertRefundAddsUp(one);
            net += one.netTotal;
            tax += one.taxTotal;
          }
        }
        assert.equal(net, quote.netTotal, `${taxMode}/${taxRounding}: net`);
        assert.equal(tax, quote.taxTotal, `${taxMode}/${taxRounding}: tax`);
      }
    }
  });

  test('any split of a line adds up to the line', () => {
    const quote = price(
      [{ sku: 'x', unitPrice: 333, quantity: 7, taxRate: 1900 }],
      [{ id: 'off', kind: 'cartAmountOff', amount: 101 }],
      { at },
    );
    const line = quote.lines[0];
    assert.ok(line);
    for (let a = 1; a < 7; a += 1) {
      for (let b = 1; a + b <= 7; b += 1) {
        const parts = [
          refund(quote, [{ line: 0, quantity: a }]),
          refund(quote, [{ line: 0, quantity: b, returnedBefore: a }]),
        ];
        if (a + b < 7) {
          parts.push(refund(quote, [{ line: 0, quantity: 7 - a - b, returnedBefore: a + b }]));
        }
        assert.equal(parts.reduce((t, p) => t + p.netTotal, 0), line.net);
        assert.equal(parts.reduce((t, p) => t + p.taxTotal, 0), line.tax);
      }
    }
  });

  test('a unit of a line never differs by more than a cent from another', () => {
    const quote = price(
      [{ sku: 'x', unitPrice: 199, quantity: 9, taxRate: 700 }],
      [{ id: 'off', kind: 'cartAmountOff', amount: 250 }],
      { at },
    );
    const nets = Array.from(
      { length: 9 },
      (_, before) => refund(quote, [{ line: 0, quantity: 1, returnedBefore: before }]).netTotal,
    );
    assert.ok(Math.max(...nets) - Math.min(...nets) <= 1, nets.join(' '));
  });

  test('the quote is not changed', () => {
    const quote = price([{ sku: 'coffee', unitPrice: 350, quantity: 2, taxRate: 1900 }]);
    const copy = structuredClone(quote);
    refund(quote, [{ line: 0, quantity: 2 }]);
    assert.deepEqual(quote, copy);
  });

  describe('invalid input', () => {
    const quote = price([
      { sku: 'coffee', unitPrice: 350, quantity: 2 },
      { sku: 'cake', unitPrice: 420, quantity: 1 },
    ]);
    const cases: [string, Parameters<typeof refund>[1], RegExp][] = [
      [
        'a position after the last line',
        [{ line: 2, quantity: 1 }],
        /returned\[0\]\.line must be a position in quote\.lines \(0 to 1\), got 2/,
      ],
      ['a negative position', [{ line: -1, quantity: 1 }], /returned\[0\]\.line/],
      ['a fraction as position', [{ line: 0.5, quantity: 1 }], /returned\[0\]\.line/],
      [
        'no units',
        [{ line: 0, quantity: 0 }],
        /returned\[0\]\.quantity must be a whole number of at least 1, got 0/,
      ],
      ['half a unit', [{ line: 0, quantity: 1.5 }], /returned\[0\]\.quantity/],
      [
        'a negative returnedBefore',
        [{ line: 0, quantity: 1, returnedBefore: -1 }],
        /returned\[0\]\.returnedBefore/,
      ],
      [
        'more units than the line has',
        [{ line: 1, quantity: 2 }],
        /returned\[0\]: line 1 \(cake\) has 1 units, 0 returned before and 2 now are more/,
      ],
      [
        'more than is left',
        [{ line: 0, quantity: 2, returnedBefore: 1 }],
        /line 0 \(coffee\) has 2 units, 1 returned before and 2 now/,
      ],
      [
        'the same line twice',
        [
          { line: 0, quantity: 1 },
          { line: 0, quantity: 1 },
        ],
        /returned\[1\]\.line: line 0 is returned twice in one call/,
      ],
    ];
    for (const [name, returned, message] of cases) {
      test(name, () => {
        assert.throws(
          () => refund(quote, returned),
          (error: unknown) => {
            assert.ok(error instanceof PricingError);
            assert.match(error.message, message);
            return true;
          },
        );
      });
    }
  });
});
