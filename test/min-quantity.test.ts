import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  price,
  PricingError,
  rulesSchema,
  validateRules,
  type CartLine,
  type Quote,
  type Rule,
} from '../src/index.js';

const at = new Date('2026-06-15T10:00:00Z');
const red: CartLine = { sku: 'red', unitPrice: 900, quantity: 2, tags: ['wine'] };
const white: CartLine = { sku: 'white', unitPrice: 750, quantity: 3, tags: ['wine'] };
const rose: CartLine = { sku: 'rose', unitPrice: 800, quantity: 1, tags: ['wine'] };
const glass: CartLine = { sku: 'glass', unitPrice: 400, quantity: 4, tags: ['glasses'] };

/** "Any six bottles, 10 % off the wine." */
const six: Rule = {
  id: 'six-bottles',
  kind: 'cartPercentOff',
  rate: 1000,
  minQuantity: 6,
  target: { tags: ['wine'] },
};

function assertAddsUp(quote: Quote): void {
  for (const line of quote.lines) {
    const adjusted = line.adjustments.reduce((sum, a) => sum + a.amount, 0);
    assert.equal(adjusted, line.discount, `${line.sku}: adjustments`);
    assert.equal(line.net + line.tax, line.gross, `${line.sku}: gross`);
  }
  const discount = quote.lines.reduce((total, l) => total + l.discount, 0);
  assert.equal(quote.discountTotal, discount);
  assert.equal(quote.total, quote.netTotal + quote.taxTotal);
  assert.equal(
    quote.rules.reduce((total, r) => total + r.amount, 0),
    quote.discountTotal,
  );
}

const discounts = (quote: Quote): number[] => quote.lines.map((l) => l.discount);

describe('minQuantity on a cart rule', () => {
  describe('cartPercentOff', () => {
    test('six bottles of three kinds reach it', () => {
      const quote = price([red, white, rose], [six], { at });
      // 1800 + 2250 + 800 = 4850, 10 % of it are 485, spread by the amounts.
      assert.deepEqual(quote.rules, [{ ruleId: 'six-bottles', status: 'applied', amount: 485 }]);
      assert.deepEqual(discounts(quote), [180, 225, 80]);
      assert.equal(quote.total, 4365);
      assertAddsUp(quote);
    });

    test('five bottles are one short', () => {
      const quote = price([red, white], [six], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'six-bottles', status: 'belowMinimum', amount: 0, next: { units: 1 } },
      ]);
      assert.deepEqual(discounts(quote), [0, 0]);
      assert.equal(quote.total, 4050);
      assertAddsUp(quote);
    });

    test('more than the minimum is not a second step', () => {
      const quote = price([{ ...white, quantity: 13 }], [six], { at });
      assert.deepEqual(quote.rules, [{ ruleId: 'six-bottles', status: 'applied', amount: 975 }]);
      assertAddsUp(quote);
    });

    test('only the units of the targeted lines count', () => {
      // Five bottles and four glasses are nine units, and five of them count.
      const quote = price([red, white, glass], [six], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'six-bottles', status: 'belowMinimum', amount: 0, next: { units: 1 } },
      ]);
      assert.deepEqual(discounts(quote), [0, 0, 0]);
    });

    test('lines outside the target are not reduced either', () => {
      const quote = price([red, white, rose, glass], [six], { at });
      assert.deepEqual(discounts(quote), [180, 225, 80, 0]);
      assertAddsUp(quote);
    });

    test('without a target every unit of the cart counts', () => {
      const all: Rule = { id: 'ten', kind: 'cartPercentOff', rate: 500, minQuantity: 10 };
      const nine = price([red, white, glass], [all], { at });
      assert.deepEqual(nine.rules, [
        { ruleId: 'ten', status: 'belowMinimum', amount: 0, next: { units: 1 } },
      ]);
      const ten = price([red, white, rose, glass], [all], { at });
      assert.equal(ten.rules[0]?.status, 'applied');
      // 4850 + 1600 = 6450, 5 % of it, rounded half up.
      assert.equal(ten.rules[0]?.amount, 323);
      assertAddsUp(ten);
    });

    test('a cart without a targeted line is short of the whole minimum', () => {
      const quote = price([glass], [six], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'six-bottles', status: 'belowMinimum', amount: 0, next: { units: 6 } },
      ]);
    });

    test('a minimum of one is reached by any targeted line', () => {
      const quote = price([rose], [{ ...six, minQuantity: 1 }], { at });
      assert.deepEqual(quote.rules, [{ ruleId: 'six-bottles', status: 'applied', amount: 80 }]);
    });
  });

  describe('cartAmountOff', () => {
    const crate: Rule = {
      id: 'crate',
      kind: 'cartAmountOff',
      amount: 500,
      minQuantity: 6,
      target: { tags: ['wine'] },
    };

    test('the amount comes off once the units are there', () => {
      const quote = price([red, white, rose], [crate], { at });
      assert.deepEqual(quote.rules, [{ ruleId: 'crate', status: 'applied', amount: 500 }]);
      assert.equal(quote.discountTotal, 500);
      assertAddsUp(quote);
    });

    test('and not before', () => {
      const quote = price([red, rose], [crate], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'crate', status: 'belowMinimum', amount: 0, next: { units: 3 } },
      ]);
      assert.equal(quote.discountTotal, 0);
    });

    test('twelve units give the amount once, not twice', () => {
      const quote = price([{ ...red, quantity: 12 }], [crate], { at });
      assert.equal(quote.discountTotal, 500);
    });
  });

  describe('together with minAmount', () => {
    const both: Rule = { ...six, id: 'both', minAmount: 5000 };

    test('both reached: the rule applies', () => {
      const quote = price([{ ...red, quantity: 3 }, white], [both], { at });
      // 2700 + 2250 = 4950 is short; one more red makes 5850.
      assert.equal(quote.rules[0]?.status, 'belowMinimum');
      const more = price([{ ...red, quantity: 4 }, white], [both], { at });
      assert.deepEqual(more.rules, [{ ruleId: 'both', status: 'applied', amount: 585 }]);
      assertAddsUp(more);
    });

    test('units reached, amount not: only `missing`', () => {
      const quote = price([{ ...red, quantity: 3 }, white], [both], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'both', status: 'belowMinimum', amount: 0, missing: 50 },
      ]);
    });

    test('amount reached, units not: only `next`', () => {
      const dear: CartLine = { sku: 'vintage', unitPrice: 6000, quantity: 1, tags: ['wine'] };
      const quote = price([dear], [both], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'both', status: 'belowMinimum', amount: 0, next: { units: 5 } },
      ]);
    });

    test('neither reached: both fields', () => {
      const quote = price([red], [both], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'both', status: 'belowMinimum', amount: 0, missing: 3200, next: { units: 4 } },
      ]);
    });
  });

  describe('with other rules', () => {
    test('units an earlier rule made free still count', () => {
      const rules: Rule[] = [
        { id: '3for2', kind: 'buyXGetY', buy: 2, free: 1, target: { skus: ['white'] } },
        six,
      ];
      const quote = price([{ ...white, quantity: 6 }], rules, { at });
      // Two of the six are free: 3000 are left, and 10 % of that come off.
      assert.deepEqual(quote.rules, [
        { ruleId: '3for2', status: 'applied', amount: 1500, next: { units: 3, sku: 'white' } },
        { ruleId: 'six-bottles', status: 'applied', amount: 300 },
      ]);
      assert.equal(quote.total, 2700);
      assertAddsUp(quote);
    });

    test('a rule that is short does not close the cart for the next one', () => {
      const rules: Rule[] = [
        { ...six, exclusive: true },
        { id: 'five-off', kind: 'cartAmountOff', amount: 500 },
      ];
      const quote = price([red, white], rules, { at });
      assert.deepEqual(
        quote.rules.map((r) => r.status),
        ['belowMinimum', 'applied'],
      );
      assert.equal(quote.discountTotal, 500);
    });

    test('outside its dates the rule says so, not how many units are missing', () => {
      const quote = price([red], [{ ...six, validUntil: '2026-01-01T00:00:00Z' }], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'six-bottles', status: 'notValidNow', amount: 0 },
      ]);
    });

    test('blocked by an exclusive rule before it, whatever the units', () => {
      const rules: Rule[] = [
        { id: 'first', kind: 'cartAmountOff', amount: 100, exclusive: true },
        six,
      ];
      const quote = price([red], rules, { at });
      assert.deepEqual(quote.rules[1], { ruleId: 'six-bottles', status: 'blocked', amount: 0 });
    });

    test('maxDiscount still caps the rule', () => {
      const quote = price([red, white, rose], [{ ...six, maxDiscount: 300 }], { at });
      assert.deepEqual(quote.rules, [{ ruleId: 'six-bottles', status: 'applied', amount: 300 }]);
      assertAddsUp(quote);
    });
  });

  describe('rules without it', () => {
    test('are priced as before', () => {
      const plain: Rule = { id: 'plain', kind: 'cartPercentOff', rate: 1000, minAmount: 5000 };
      const quote = price([red, white], [plain], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'plain', status: 'belowMinimum', amount: 0, missing: 950 },
      ]);
      const none: Rule = { id: 'none', kind: 'cartAmountOff', amount: 100 };
      assert.deepEqual(price([rose], [none], { at }).rules, [
        { ruleId: 'none', status: 'applied', amount: 100 },
      ]);
    });
  });

  describe('input', () => {
    test('price refuses a minimum that is not a whole number of at least 1', () => {
      for (const minQuantity of [0, -1, 2.5, Number.NaN]) {
        assert.throws(
          () => price([red], [{ ...six, minQuantity } as Rule], { at }),
          PricingError,
          String(minQuantity),
        );
      }
      assert.throws(
        () => price([red], [{ ...six, minQuantity: '6' } as unknown as Rule], { at }),
        PricingError,
      );
    });

    test('validateRules knows the field on both cart rules', () => {
      assert.deepEqual(
        validateRules([
          six,
          { id: 'b', kind: 'cartAmountOff', amount: 500, minQuantity: 1, minAmount: 0 },
        ]),
        [],
      );
    });

    test('validateRules reports a wrong value with its place', () => {
      for (const minQuantity of [0, -3, 1.5, '6', null]) {
        assert.deepEqual(
          validateRules([{ ...six, minQuantity }]).map((issue) => issue.path),
          ['rules[0].minQuantity'],
          String(minQuantity),
        );
      }
    });

    test('validateRules reports the field on a line rule', () => {
      const issues = validateRules([{ id: 'a', kind: 'percentOff', rate: 1000, minQuantity: 6 }]);
      assert.deepEqual(
        issues.map((issue) => issue.path),
        ['rules[0].minQuantity'],
      );
    });

    test('the JSON Schema has the field on the two cart rules only', () => {
      const text = JSON.stringify(rulesSchema());
      const count = text.split('"minQuantity":{"type":"integer","minimum":1').length - 1;
      // Two cart rules, and the tiers of tieredPrice have a field of this name.
      assert.equal(count, 3);
    });

    test('rules with the field survive JSON', () => {
      const copy = JSON.parse(JSON.stringify([six])) as Rule[];
      assert.deepEqual(validateRules(copy), []);
      assert.deepEqual(price([red, white, rose], copy, { at }), price([red, white, rose], [six], { at }));
    });
  });
});
