import assert from 'node:assert/strict';
import { test } from 'node:test';

import { allocate, netOfGross, percentOf, PricingError, roundToStep } from '../src/index.js';

test('percentOf rounds half up', () => {
  assert.equal(percentOf(1000, 1900), 190);
  assert.equal(percentOf(5, 1000), 1); // 0.5 -> 1
  assert.equal(percentOf(4, 1000), 0); // 0.4 -> 0
  assert.equal(percentOf(999, 750), 75); // 74.925 -> 75
  assert.equal(percentOf(0, 1900), 0);
});

test('netOfGross takes the tax out of a gross amount', () => {
  assert.equal(netOfGross(1190, 1900), 1000);
  assert.equal(netOfGross(1000, 1900), 840); // 840.34 -> 840
  assert.equal(netOfGross(1000, 0), 1000);
});

test('allocate always adds up to the total', () => {
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocate(10, [1, 3]), [3, 7]); // 2.5 and 7.5: the earlier part gets the unit
  assert.deepEqual(allocate(1, [5, 5]), [1, 0]);
  assert.deepEqual(allocate(0, [2, 3]), [0, 0]);
  assert.deepEqual(allocate(7, [0, 0]), [0, 0]);
  for (let total = 0; total < 200; total += 7) {
    const parts = allocate(total, [3, 0, 11, 5, 1]);
    assert.equal(parts.reduce((a, b) => a + b, 0), total);
    assert.equal(parts[1], 0);
  }
});

test('roundToStep takes the nearest multiple of the step', () => {
  // Five cents: 1 and 2 go down, 3 and 4 go up.
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((cents) => roundToStep(1230 + cents, 5)),
    [1230, 1230, 1230, 1235, 1235, 1235, 1235, 1235, 1240, 1240, 1240],
  );
  assert.equal(roundToStep(2, 5), 0);
  assert.equal(roundToStep(3, 5), 5);
});

test('roundToStep goes up when both multiples are equally far', () => {
  assert.equal(roundToStep(1235, 10), 1240);
  assert.equal(roundToStep(1234, 10), 1230);
  assert.equal(roundToStep(50, 100), 100);
  assert.equal(roundToStep(49, 100), 0);
});

test('roundToStep down and up never cross the amount', () => {
  assert.equal(roundToStep(1239, 5, 'down'), 1235);
  assert.equal(roundToStep(1231, 5, 'up'), 1235);
  assert.equal(roundToStep(1235, 5, 'down'), 1235);
  assert.equal(roundToStep(1235, 5, 'up'), 1235);
  for (let amount = 0; amount < 60; amount += 1) {
    for (const step of [1, 2, 5, 10, 25]) {
      const down = roundToStep(amount, step, 'down');
      const up = roundToStep(amount, step, 'up');
      const nearest = roundToStep(amount, step);
      assert.equal(down % step, 0);
      assert.equal(up % step, 0);
      assert.ok(down <= amount && amount <= up && up - down <= step);
      assert.ok(nearest === down || nearest === up);
      assert.ok(Math.abs(nearest - amount) <= Math.min(amount - down, up - amount));
    }
  }
});

test('roundToStep with step 1 changes nothing', () => {
  assert.equal(roundToStep(1234, 1), 1234);
  assert.equal(roundToStep(0, 5), 0);
});

test('roundToStep refuses numbers it cannot round', () => {
  assert.throws(() => roundToStep(1234, 0), PricingError);
  assert.throws(() => roundToStep(1234, -5), PricingError);
  assert.throws(() => roundToStep(1234, 2.5), PricingError);
  assert.throws(() => roundToStep(12.5, 5), PricingError);
  assert.throws(() => roundToStep(-10, 5), PricingError);
  assert.throws(() => roundToStep(Number.NaN, 5), PricingError);
  assert.throws(() => roundToStep(Number.MAX_SAFE_INTEGER, 1000, 'up'), /too large/);
});
