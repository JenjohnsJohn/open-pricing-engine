import assert from 'node:assert/strict';
import { test } from 'node:test';

import { allocate, netOfGross, percentOf } from '../src/index.js';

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
