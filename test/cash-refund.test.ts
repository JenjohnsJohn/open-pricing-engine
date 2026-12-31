import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  price,
  PricingError,
  refund,
  roundToStep,
  type CartLine,
  type Quote,
  type Rule,
  type StepRounding,
} from '../src/index.js';
import { generator, makeCart, makeRule } from './carts.js';

const at = new Date('2026-06-15T10:00:00Z');
const coffee: CartLine = { sku: 'coffee', unitPrice: 349, quantity: 2, tags: ['drinks'] };
const cake: CartLine = { sku: 'cake', unitPrice: 424, quantity: 1, tags: ['food'] };
const modes: StepRounding[] = ['nearest', 'down', 'up'];

/** Every unit of the quote as a return of its own, in the order of the lines. */
function units(quote: Quote): { line: number; returnedBefore: number }[] {
  return quote.lines.flatMap((l, line) =>
    Array.from({ length: l.quantity }, (_, returnedBefore) => ({ line, returnedBefore })),
  );
}

/** The units in an order the seed picks; the units of one line stay in theirs. */
function shuffledUnits(quote: Quote, seed: number): { line: number; returnedBefore: number }[] {
  const random = generator(seed);
  const left = quote.lines.map((l) => l.quantity);
  const done = quote.lines.map(() => 0);
  const order: { line: number; returnedBefore: number }[] = [];
  for (let n = units(quote).length; n > 0; n -= 1) {
    const open = left.flatMap((count, line) => (count > 0 ? [line] : []));
    const line = open[random(open.length)] ?? 0;
    order.push({ line, returnedBefore: done[line] ?? 0 });
    left[line] = (left[line] ?? 0) - 1;
    done[line] = (done[line] ?? 0) + 1;
  }
  return order;
}

describe('refund with cashRounding', () => {
  test('without the option a refund has neither payable nor rounding', () => {
    const quote = price([coffee, cake]);
    const back = refund(quote, [{ line: 0, quantity: 1 }]);
    assert.equal('payable' in back, false);
    assert.equal('rounding' in back, false);
    assert.deepEqual(refund(quote, [{ line: 0, quantity: 1 }], {}), back);
    assert.deepEqual(refund(quote, [{ line: 0, quantity: 1 }], { refundedBefore: 349 }), back);
  });

  test('the first refund of an order is its total as a multiple of the step', () => {
    const quote = price([coffee, cake], [], { cashRounding: { step: 5 } });
    const back = refund(quote, [{ line: 0, quantity: 1 }], { cashRounding: { step: 5 } });
    assert.equal(back.total, 349);
    assert.equal(back.payable, 350);
    assert.equal(back.rounding, 1);
  });

  test('lines, tax and total are those of the refund without the option', () => {
    const quote = price([coffee, cake], [], { defaultTaxRate: 1900 });
    const returned = [
      { line: 0, quantity: 1, returnedBefore: 1 },
      { line: 1, quantity: 1 },
    ];
    const plain = refund(quote, returned);
    const cash = refund(quote, returned, { cashRounding: { step: 5 }, refundedBefore: 415 });
    const { payable, rounding, ...rest } = cash;
    assert.deepEqual(rest, plain);
    assert.equal(payable, roundToStep(415 + plain.total, 5) - 415);
    assert.equal(rounding, (payable ?? 0) - plain.total);
  });

  test('a later refund is paid from where the earlier ones stopped', () => {
    // 3.49, 3.49 and 4.24 come back one after the other; 11.22 was paid as 11.20.
    const quote = price([coffee, cake], [], { cashRounding: { step: 5 } });
    const cashRounding = { step: 5 };
    const first = refund(quote, [{ line: 0, quantity: 1 }], { cashRounding });
    const second = refund(quote, [{ line: 0, quantity: 1, returnedBefore: 1 }], {
      cashRounding,
      refundedBefore: first.total,
    });
    const third = refund(quote, [{ line: 1, quantity: 1 }], {
      cashRounding,
      refundedBefore: first.total + second.total,
    });
    assert.deepEqual(
      [first.payable, second.payable, third.payable],
      [350, 350, 420], // 3.49 → 3.50, 6.98 → 7.00, 11.22 → 11.20
    );
    assert.deepEqual([first.rounding, second.rounding, third.rounding], [1, 1, -4]);
    assert.equal(350 + 350 + 420, quote.payable);
    // Each rounded on its own, the three would come to 11.25: five cents more than was paid.
    assert.equal(roundToStep(349, 5) + roundToStep(349, 5) + roundToStep(424, 5), 1125);
  });

  test('everything in one call is what was paid in cash', () => {
    for (const mode of modes) {
      for (const step of [1, 2, 5, 10, 25, 100]) {
        const cashRounding = { step, mode };
        const quote = price([coffee, cake], [], { defaultTaxRate: 700, cashRounding });
        const all = refund(
          quote,
          quote.lines.map((l, line) => ({ line, quantity: l.quantity })),
          { cashRounding },
        );
        assert.equal(all.payable, quote.payable, `${mode} ${step}`);
        assert.equal(all.rounding, quote.rounding, `${mode} ${step}`);
      }
    }
  });

  test('a refund of nothing pays out nothing', () => {
    const quote = price([coffee, cake]);
    for (const refundedBefore of [0, 349, 698, 1122]) {
      const back = refund(quote, [], { cashRounding: { step: 5 }, refundedBefore });
      assert.equal(back.payable, 0);
      assert.equal(back.rounding, 0);
    }
  });

  test('a small refund can pay out nothing, and the next one makes up for it', () => {
    const gum: CartLine = { sku: 'gum', unitPrice: 3, quantity: 2 };
    const quote = price([gum], [], { cashRounding: { step: 5 } });
    assert.equal(quote.payable, 5);
    const cashRounding = { step: 5 };
    const first = refund(quote, [{ line: 0, quantity: 1 }], { cashRounding });
    const second = refund(quote, [{ line: 0, quantity: 1, returnedBefore: 1 }], {
      cashRounding,
      refundedBefore: 3,
    });
    assert.deepEqual([first.payable, first.rounding], [5, 2]);
    assert.deepEqual([second.payable, second.rounding], [0, -3]);
  });

  test('generated carts, unit by unit in any order: the payouts add up to what was paid', () => {
    const random = generator(20261231);
    let refunds = 0;
    for (let cart = 0; cart < 300; cart += 1) {
      const lines = makeCart(random);
      const rules: Rule[] = Array.from({ length: random(4) }, (_, i) => makeRule(random, i));
      const step = [2, 5, 10, 25, 50, 100][random(6)] ?? 5;
      const mode = modes[random(3)] ?? 'nearest';
      const cashRounding = { step, mode };
      const quote = price(lines, rules, {
        at,
        defaultTaxRate: 1900,
        taxMode: random(2) === 0 ? 'inclusive' : 'exclusive',
        cashRounding,
      });
      let refundedBefore = 0;
      let paidOut = 0;
      for (const { line, returnedBefore } of shuffledUnits(quote, cart)) {
        const back = refund(quote, [{ line, quantity: 1, returnedBefore }], {
          cashRounding,
          refundedBefore,
        });
        const what = `cart ${cart}, line ${line}, unit ${returnedBefore}`;
        assert.ok((back.payable ?? -1) >= 0, `${what}: not negative`);
        assert.equal((back.payable ?? 1) % step, 0, `${what}: a multiple of the step`);
        assert.equal(back.rounding, (back.payable ?? 0) - back.total, what);
        assert.ok(Math.abs(back.rounding ?? step) < step, `${what}: less than a step`);
        refundedBefore += back.total;
        paidOut += back.payable ?? 0;
        // After every refund: what was handed out is the rounded sum of the refunds.
        assert.equal(paidOut, roundToStep(refundedBefore, step, mode), what);
        refunds += 1;
      }
      assert.equal(refundedBefore, quote.total, `cart ${cart}: total`);
      assert.equal(paidOut, quote.payable, `cart ${cart}: payable`);
    }
    assert.ok(refunds > 3000, `${refunds} refunds`);
  });

  test('refundedBefore that cannot be right throws, with or without cashRounding', () => {
    const quote = price([coffee, cake]);
    const one = [{ line: 1, quantity: 1 }];
    for (const refundedBefore of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      for (const options of [{ refundedBefore }, { refundedBefore, cashRounding: { step: 5 } }]) {
        assert.throws(
          () => refund(quote, one, options),
          (error: unknown) => error instanceof PricingError && /refundedBefore/.test(error.message),
        );
      }
    }
    // 6.98 refunded before and the cake's 4.24 are the whole order; one cent more is not.
    assert.equal(refund(quote, one, { refundedBefore: 698 }).total, 424);
    const tooMuch = [{ refundedBefore: 699 }, { refundedBefore: 699, cashRounding: { step: 5 } }];
    for (const options of tooMuch) {
      assert.throws(
        () => refund(quote, one, options),
        (error: unknown) =>
          error instanceof PricingError &&
          error.message ===
            "refundedBefore: 699 refunded before and 424 now are more than the quote's total of 1122",
      );
    }
    assert.throws(() => refund(quote, [], { refundedBefore: 1123 }), PricingError);
    assert.equal(refund(quote, [], { refundedBefore: 1122 }).total, 0);
  });

  test('a step or mode that cannot be used throws as it does in price', () => {
    const quote = price([coffee]);
    for (const step of [0, -5, 2.5, Number.NaN]) {
      assert.throws(
        () => refund(quote, [], { cashRounding: { step } }),
        (error: unknown) =>
          error instanceof PricingError && /cashRounding\.step/.test(error.message),
      );
    }
    assert.throws(
      // @ts-expect-error a mode from JSON that the types do not know
      () => refund(quote, [], { cashRounding: { step: 5, mode: 'even' } }),
      (error: unknown) => error instanceof PricingError && /cashRounding\.mode/.test(error.message),
    );
  });

  test('the options are checked before the returned units', () => {
    const quote = price([coffee]);
    assert.throws(
      () => refund(quote, [{ line: 7, quantity: 1 }], { cashRounding: { step: 0 } }),
      (error: unknown) => error instanceof PricingError && /cashRounding\.step/.test(error.message),
    );
  });

  test('the quote and the options are not changed', () => {
    const quote = price([coffee, cake], [], { cashRounding: { step: 5 } });
    const copy = structuredClone(quote);
    const options = { cashRounding: { step: 5 }, refundedBefore: 349 };
    refund(quote, [{ line: 1, quantity: 1 }], options);
    assert.deepEqual(quote, copy);
    assert.deepEqual(options, { cashRounding: { step: 5 }, refundedBefore: 349 });
  });
});
