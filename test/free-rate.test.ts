import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  price,
  PricingError,
  refund,
  validateRules,
  type CartLine,
  type Quote,
  type Rule,
} from '../src/index.js';

const at = new Date('2026-06-15T10:00:00Z');
const coffee: CartLine = { sku: 'coffee', unitPrice: 350, quantity: 2, tags: ['drinks'] };
const tea: CartLine = { sku: 'tea', unitPrice: 300, quantity: 1, tags: ['drinks'] };
const cake: CartLine = { sku: 'cake', unitPrice: 420, quantity: 1, tags: ['food'] };
const beans: CartLine = { sku: 'beans', unitPrice: 1190, quantity: 2, tags: ['retail'] };
const mug: CartLine = { sku: 'mug', unitPrice: 900, quantity: 1, tags: ['merch'] };

function assertAddsUp(quote: Quote): void {
  for (const line of quote.lines) {
    const adjusted = line.adjustments.reduce((sum, a) => sum + a.amount, 0);
    assert.equal(adjusted, line.discount, `${line.sku}: adjustments`);
    assert.equal(line.net + line.tax, line.gross, `${line.sku}: gross`);
    assert.ok(line.discount <= line.listAmount, `${line.sku}: discount`);
  }
  const sum = (pick: (l: Quote['lines'][number]) => number): number =>
    quote.lines.reduce((total, l) => total + pick(l), 0);
  assert.equal(quote.discountTotal, sum((l) => l.discount));
  assert.equal(quote.total, quote.netTotal + quote.taxTotal);
  const applied = quote.rules.reduce((total, r) => total + r.amount, 0);
  assert.equal(applied, quote.discountTotal);
}

const discounts = (quote: Quote): number[] => quote.lines.map((l) => l.discount);

describe('a rate on the free units', () => {
  describe('buyXGetY', () => {
    const secondHalf: Rule = { id: 'half', kind: 'buyXGetY', buy: 1, free: 1, rate: 5000 };

    test('the second one at half price', () => {
      const quote = price([coffee, cake], [{ ...secondHalf, target: { skus: ['coffee'] } }], { at });
      assert.deepEqual(discounts(quote), [175, 0]);
      assert.deepEqual(quote.lines[0]?.adjustments, [{ ruleId: 'half', amount: 175 }]);
      assert.equal(quote.total, 945);
      assertAddsUp(quote);
    });

    test('every full group gives its unit, the rest pays in full', () => {
      // Five coffees: two pairs, so two units at half price; the fifth is alone.
      const quote = price([{ ...coffee, quantity: 5 }], [secondHalf], { at });
      assert.deepEqual(discounts(quote), [350]);
      assert.equal(quote.total, 1400);
      assertAddsUp(quote);
    });

    test('one unit earns nothing', () => {
      const quote = price([tea], [secondHalf], { at });
      assert.deepEqual(discounts(quote), [0]);
      assert.deepEqual(quote.rules, [
        { ruleId: 'half', status: 'noEffect', amount: 0, next: { units: 1, sku: 'tea' } },
      ]);
    });

    test('the next step is counted as without a rate', () => {
      const quote = price([coffee], [secondHalf], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'half', status: 'applied', amount: 175, next: { units: 2, sku: 'coffee' } },
      ]);
    });

    test('half a cent goes up', () => {
      // One of two units at 3.33 is 3.33; half of it is 1.665.
      const quote = price([{ sku: 'bun', unitPrice: 333, quantity: 2 }], [secondHalf], { at });
      assert.deepEqual(discounts(quote), [167]);
      assertAddsUp(quote);
    });

    test('works on what the rules before it left', () => {
      const rules: Rule[] = [{ id: 'ten', kind: 'percentOff', rate: 1000 }, secondHalf];
      // 7.00 - 0.70 = 6.30; one of the two units is 3.15, half of it 1.575.
      const quote = price([coffee], rules, { at });
      assert.deepEqual(quote.lines[0]?.adjustments, [
        { ruleId: 'ten', amount: 70 },
        { ruleId: 'half', amount: 158 },
      ]);
      assertAddsUp(quote);
    });

    test('the part of the units is rounded first, then the rate of it', () => {
      const rules: Rule[] = [
        { id: 'ten', kind: 'percentOff', rate: 1000 },
        { id: 'third', kind: 'buyXGetY', buy: 2, free: 1, rate: 9000 },
      ];
      // 9.99 - 1.00 = 8.99; one of three units is 2.9967, so 3.00; 90 % of that is 2.70.
      const quote = price([{ sku: 'bun', unitPrice: 333, quantity: 3 }], rules, { at });
      assert.deepEqual(quote.lines[0]?.adjustments, [
        { ruleId: 'ten', amount: 100 },
        { ruleId: 'third', amount: 270 },
      ]);
      assertAddsUp(quote);
    });

    test('a third off the third one', () => {
      const rule: Rule = { id: 'third', kind: 'buyXGetY', buy: 2, free: 1, rate: 3333 };
      // 9.99 * 0.3333 = 3.329667
      const quote = price([{ sku: 'shirt', unitPrice: 999, quantity: 3 }], [rule], { at });
      assert.deepEqual(discounts(quote), [333]);
    });
  });

  describe('cheapestFree', () => {
    const cheapestHalf: Rule = { id: 'mix', kind: 'cheapestFree', groupSize: 3, free: 1, rate: 5000 };

    test('take three, the cheapest at half price', () => {
      // 2 coffee at 3.50 and 1 cake at 4.20: the cheapest unit is a coffee.
      const quote = price([coffee, cake], [cheapestHalf], { at });
      assert.deepEqual(discounts(quote), [175, 0]);
      assert.deepEqual(quote.rules, [
        { ruleId: 'mix', status: 'applied', amount: 175, next: { units: 3 } },
      ]);
      assertAddsUp(quote);
    });

    test('the same units are picked as without a rate', () => {
      // Six units: 3.00, 3.50, 3.50, 4.20, 4.20, 4.20. Two are reduced: 3.00 and one 3.50.
      const quote = price([{ ...cake, quantity: 3 }, coffee, tea], [cheapestHalf], { at });
      assert.deepEqual(discounts(quote), [0, 175, 150]);
      assertAddsUp(quote);
    });
  });

  describe('gifts', () => {
    test('giftWith: the gift at half price', () => {
      const rule: Rule = {
        id: 'mug',
        kind: 'giftWith',
        buy: 2,
        free: 1,
        rate: 5000,
        target: { skus: ['beans'] },
        gift: { skus: ['mug'] },
      };
      const quote = price([beans, mug], [rule], { at });
      assert.deepEqual(discounts(quote), [0, 450]);
      assert.deepEqual(quote.rules, [
        { ruleId: 'mug', status: 'applied', amount: 450, next: { units: 2 } },
      ]);
      assertAddsUp(quote);
    });

    test('giftWith: only the earned units of the gift line are reduced', () => {
      const rule: Rule = {
        id: 'mug',
        kind: 'giftWith',
        buy: 2,
        free: 1,
        rate: 2500,
        target: { skus: ['beans'] },
        gift: { skus: ['mug'] },
      };
      // Three mugs in the cart, one earned: a quarter off one of them.
      const quote = price([beans, { ...mug, quantity: 3 }], [rule], { at });
      assert.deepEqual(discounts(quote), [0, 225]);
    });

    const fromAmount: Rule = {
      id: 'mug-from-20',
      kind: 'giftFromAmount',
      minAmount: 2000,
      free: 1,
      rate: 5000,
      target: { skus: ['beans'] },
      gift: { skus: ['mug'] },
    };

    test('giftFromAmount: the gift at half price once the amount is reached', () => {
      const quote = price([beans, mug], [fromAmount], { at });
      assert.deepEqual(discounts(quote), [0, 450]);
      assertAddsUp(quote);
    });

    test('giftFromAmount: below the amount nothing changes', () => {
      const quote = price([{ ...beans, quantity: 1 }, mug], [fromAmount], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'mug-from-20', status: 'belowMinimum', amount: 0, missing: 810 },
      ]);
      assert.equal(quote.discountTotal, 0);
    });
  });

  describe('next to the other fields', () => {
    test('a rate of 100 % is the rule without a rate', () => {
      const carts: CartLine[][] = [
        [coffee, cake],
        [{ ...coffee, quantity: 7 }, tea, { ...cake, quantity: 2 }],
        [{ sku: 'bun', unitPrice: 333, quantity: 5 }, beans, mug],
      ];
      const plain: Rule[] = [
        { id: 'a', kind: 'buyXGetY', buy: 2, free: 1, target: { tags: ['drinks'] } },
        { id: 'b', kind: 'cheapestFree', groupSize: 2, free: 1, target: { tags: ['food'] } },
        { id: 'c', kind: 'giftWith', buy: 2, free: 1, target: { skus: ['beans'] }, gift: { skus: ['mug'] } },
        { id: 'd', kind: 'giftFromAmount', minAmount: 500, free: 1, gift: { skus: ['bun'] } },
      ];
      const full = plain.map((rule) => ({ ...rule, rate: 10_000 }) as Rule);
      for (const cart of carts) {
        assert.deepEqual(price(cart, full, { at }), price(cart, plain, { at }));
      }
    });

    test('a higher rate never takes off less', () => {
      const cart: CartLine[] = [
        { sku: 'a', unitPrice: 333, quantity: 5 },
        { sku: 'b', unitPrice: 1, quantity: 3 },
        { sku: 'c', unitPrice: 4999, quantity: 2 },
      ];
      for (const kind of ['buyXGetY', 'cheapestFree'] as const) {
        let before = 0;
        for (const rate of [1, 50, 1250, 3333, 5000, 9999, 10_000]) {
          const rule: Rule =
            kind === 'buyXGetY'
              ? { id: 'r', kind, buy: 1, free: 1, rate }
              : { id: 'r', kind, groupSize: 2, free: 1, rate };
          const quote = price(cart, [rule], { at, taxMode: 'inclusive', defaultTaxRate: 1900 });
          assertAddsUp(quote);
          assert.ok(quote.discountTotal >= before, `${kind} at ${rate}`);
          before = quote.discountTotal;
        }
      }
    });

    test('a rate so small that it rounds to nothing reports noEffect', () => {
      const rule: Rule = { id: 'r', kind: 'buyXGetY', buy: 1, free: 1, rate: 1 };
      const quote = price([coffee], [rule], { at });
      // 3.50 * 0.0001 = 0.035 cents
      assert.deepEqual(quote.rules, [
        { ruleId: 'r', status: 'noEffect', amount: 0, next: { units: 2, sku: 'coffee' } },
      ]);
    });

    test('maxDiscount caps what the rate left', () => {
      const rule: Rule = { id: 'r', kind: 'buyXGetY', buy: 1, free: 1, rate: 5000, maxDiscount: 300 };
      const quote = price([{ ...coffee, quantity: 4 }], [rule], { at });
      assert.deepEqual(discounts(quote), [300]);
      assert.deepEqual(discounts(price([coffee], [rule], { at })), [175]);
    });

    test('an exclusive rule with a rate closes the line', () => {
      const rules: Rule[] = [
        { id: 'half', kind: 'buyXGetY', buy: 1, free: 1, rate: 5000, exclusive: true },
        { id: 'ten', kind: 'percentOff', rate: 1000 },
      ];
      const quote = price([coffee], rules, { at });
      assert.deepEqual(quote.lines[0]?.adjustments, [{ ruleId: 'half', amount: 175 }]);
      assert.equal(quote.rules[1]?.status, 'blocked');
    });

    test('tax is worked out of the reduced line', () => {
      const rule: Rule = { id: 'half', kind: 'buyXGetY', buy: 1, free: 1, rate: 5000 };
      const quote = price([{ ...coffee, taxRate: 1900 }], [rule], { at, taxMode: 'inclusive' });
      // 5.25 contain 0.84 tax at 19 %.
      assert.equal(quote.total, 525);
      assert.equal(quote.taxTotal, 84);
      assertAddsUp(quote);
    });

    test('a refund gives a unit its even share of the line', () => {
      const rule: Rule = { id: 'half', kind: 'buyXGetY', buy: 1, free: 1, rate: 5000 };
      const quote = price([{ ...coffee, quantity: 4 }], [rule], { at });
      assert.equal(quote.total, 1050);
      assert.equal(refund(quote, [{ line: 0, quantity: 4 }]).total, 1050);
      assert.equal(refund(quote, [{ line: 0, quantity: 2 }]).total, 525);
    });
  });

  describe('a rate that cannot be used', () => {
    const withRate = (rate: unknown): Rule[] =>
      [
        { id: 'a', kind: 'buyXGetY', buy: 1, free: 1, rate },
        { id: 'b', kind: 'cheapestFree', groupSize: 2, free: 1, rate },
        { id: 'c', kind: 'giftWith', buy: 1, free: 1, gift: { skus: ['mug'] }, rate },
        { id: 'd', kind: 'giftFromAmount', minAmount: 1, free: 1, gift: { skus: ['mug'] }, rate },
      ] as Rule[];

    for (const rate of [0, -5000, 0.5, 10_001, Number.NaN, '5000']) {
      test(`price throws for ${JSON.stringify(rate)} on every kind`, () => {
        for (const rule of withRate(rate)) {
          assert.throws(() => price([coffee], [rule], { at }), PricingError, rule.kind);
        }
      });
    }

    test('price names the rule and the field', () => {
      const [rule] = withRate(0);
      assert.throws(
        () => price([coffee], rule === undefined ? [] : [rule], { at }),
        /rule a: rate must be a whole number of at least 1, got 0/,
      );
      const [tooMuch] = withRate(10_001);
      assert.throws(
        () => price([coffee], tooMuch === undefined ? [] : [tooMuch], { at }),
        /rule a: rate is more than 100 %/,
      );
    });

    test('validateRules takes 1 to 10000 on the four kinds', () => {
      assert.deepEqual(validateRules(withRate(1)), []);
      assert.deepEqual(validateRules(withRate(10_000)), []);
    });

    test('validateRules reports the place', () => {
      assert.deepEqual(validateRules(withRate(0)), [
        { path: 'rules[0].rate', message: 'must be a whole number of at least 1' },
        { path: 'rules[1].rate', message: 'must be a whole number of at least 1' },
        { path: 'rules[2].rate', message: 'must be a whole number of at least 1' },
        { path: 'rules[3].rate', message: 'must be a whole number of at least 1' },
      ]);
      assert.deepEqual(validateRules(withRate(10_001).slice(0, 1)), [
        { path: 'rules[0].rate', message: 'must be at most 10000' },
      ]);
    });

    test('the kinds without free units do not take the field', () => {
      const rules = [
        { id: 'a', kind: 'bundlePrice', size: 3, price: 1000, rate: 5000 },
        { id: 'b', kind: 'amountOffUnit', amount: 50, rate: 5000 },
      ];
      assert.deepEqual(validateRules(rules), [
        { path: 'rules[0].rate', message: 'is not a known field' },
        { path: 'rules[1].rate', message: 'is not a known field' },
      ]);
    });
  });
});
