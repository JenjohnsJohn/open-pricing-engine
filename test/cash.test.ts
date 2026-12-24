import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { price, PricingError, refund, type CartLine, type Rule } from '../src/index.js';

const at = new Date('2026-06-15T10:00:00Z');
const coffee: CartLine = { sku: 'coffee', unitPrice: 349, quantity: 2, tags: ['drinks'] };
const cake: CartLine = { sku: 'cake', unitPrice: 424, quantity: 1, tags: ['food'] };

describe('cashRounding', () => {
  test('without the option a quote has neither payable nor rounding', () => {
    const quote = price([coffee, cake]);
    assert.equal(quote.total, 1122);
    assert.equal('payable' in quote, false);
    assert.equal('rounding' in quote, false);
  });

  test('payable is the total as a multiple of the step', () => {
    const quote = price([coffee, cake], [], { cashRounding: { step: 5 } });
    assert.equal(quote.total, 1122);
    assert.equal(quote.payable, 1120);
    assert.equal(quote.rounding, -2);
  });

  test('rounding is positive when the customer pays more', () => {
    const quote = price([coffee, { ...cake, unitPrice: 425 }], [], { cashRounding: { step: 5 } });
    assert.equal(quote.total, 1123);
    assert.equal(quote.payable, 1125);
    assert.equal(quote.rounding, 2);
  });

  test('a total on the step keeps a rounding of 0', () => {
    const quote = price([{ ...coffee, unitPrice: 350 }], [], { cashRounding: { step: 5 } });
    assert.equal(quote.payable, 700);
    assert.equal(quote.rounding, 0);
  });

  test('down and up are in favour of one side', () => {
    const up = price([coffee, cake], [], { cashRounding: { step: 5, mode: 'up' } });
    assert.equal(up.payable, 1125);
    assert.equal(up.rounding, 3);
    const down = price([coffee, { ...cake, unitPrice: 426 }], [], {
      cashRounding: { step: 5, mode: 'down' },
    });
    assert.equal(down.total, 1124);
    assert.equal(down.payable, 1120);
    assert.equal(down.rounding, -4);
  });

  test('half a step goes up with nearest', () => {
    const quote = price([{ sku: 'stamp', unitPrice: 85, quantity: 1 }], [], {
      cashRounding: { step: 10 },
    });
    assert.equal(quote.payable, 90);
  });

  test('lines, tax and totals are the same with and without the option', () => {
    const rules: Rule[] = [
      { id: 'ten', kind: 'percentOff', rate: 1000, target: { tags: ['drinks'] } },
      { id: 'cart', kind: 'cartAmountOff', amount: 100, minAmount: 500 },
    ];
    for (const taxMode of ['exclusive', 'inclusive'] as const) {
      for (const taxRounding of ['line', 'rate'] as const) {
        const options = { at, taxMode, taxRounding, defaultTaxRate: 770 };
        const plain = price([coffee, cake], rules, options);
        const cash = price([coffee, cake], rules, { ...options, cashRounding: { step: 5 } });
        const { payable, rounding, ...rest } = cash;
        assert.deepEqual(rest, plain);
        assert.equal(payable, plain.total + (rounding ?? Number.NaN));
        assert.equal((payable ?? Number.NaN) % 5, 0);
        assert.ok(Math.abs(rounding ?? Number.NaN) <= 2);
        assert.equal(cash.total, cash.netTotal + cash.taxTotal);
      }
    }
  });

  test('the rounding is taken after tax, not before', () => {
    // 3.33 net + 19 % = 3.96 → 3.95. Rounding the net first would give 3.35 + 0.64 = 3.99.
    const quote = price([{ sku: 'tea', unitPrice: 333, quantity: 1, taxRate: 1900 }], [], {
      cashRounding: { step: 5 },
    });
    assert.equal(quote.total, 396);
    assert.equal(quote.taxTotal, 63);
    assert.equal(quote.payable, 395);
  });

  test('an empty cart and a free cart are payable with 0', () => {
    assert.equal(price([], [], { cashRounding: { step: 5 } }).payable, 0);
    const free = price([coffee], [{ id: 'all', kind: 'percentOff', rate: 10_000 }], {
      at,
      cashRounding: { step: 5 },
    });
    assert.equal(free.payable, 0);
    assert.equal(free.rounding, 0);
  });

  test('a small total can round to nothing, and up keeps it payable', () => {
    const gum: CartLine = { sku: 'gum', unitPrice: 2, quantity: 1 };
    assert.equal(price([gum], [], { cashRounding: { step: 5 } }).payable, 0);
    assert.equal(price([gum], [], { cashRounding: { step: 5, mode: 'up' } }).payable, 5);
  });

  test('step 1 is allowed and changes nothing', () => {
    const quote = price([coffee, cake], [], { cashRounding: { step: 1 } });
    assert.equal(quote.payable, 1122);
    assert.equal(quote.rounding, 0);
  });

  test('refund reads a quote with cash rounding like any other', () => {
    const quote = price([coffee, cake], [], { defaultTaxRate: 1900, cashRounding: { step: 5 } });
    const all = refund(quote, [
      { line: 0, quantity: 2 },
      { line: 1, quantity: 1 },
    ]);
    assert.equal(all.total, quote.total);
  });

  test('a step or mode that cannot be used throws', () => {
    for (const step of [0, -5, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => price([coffee], [], { cashRounding: { step } }),
        (error: unknown) =>
          error instanceof PricingError && /cashRounding\.step/.test(error.message),
      );
    }
    assert.throws(
      // @ts-expect-error a mode from JSON that the types do not know
      () => price([coffee], [], { cashRounding: { step: 5, mode: 'even' } }),
      (error: unknown) => error instanceof PricingError && /cashRounding\.mode/.test(error.message),
    );
    assert.throws(
      // @ts-expect-error a step from JSON that is not a number
      () => price([coffee], [], { cashRounding: { step: '5' } }),
      PricingError,
    );
  });

  test('a wrong step is reported for an empty cart too', () => {
    assert.throws(() => price([], [], { cashRounding: { step: 0 } }), PricingError);
  });
});
