import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  parseRules,
  price,
  PricingError,
  RuleFormatError,
  validateRules,
  type Rule,
} from '../src/index.js';

const paths = (input: unknown): string[] => validateRules(input).map((issue) => issue.path);

describe('validateRules', () => {
  test('accepts one rule of every kind with every optional field', () => {
    const rules: Rule[] = [
      {
        id: 'a',
        kind: 'percentOff',
        rate: 1000,
        priority: -1,
        exclusive: true,
        validFrom: '2026-01-01T00:00:00Z',
        validUntil: '2027-01-01T00:00:00Z',
        hours: [{ days: [1, 5], from: '17:00', until: '19:00' }],
        target: { skus: ['coffee'], tags: ['drinks'] },
        maxDiscount: 5000,
      },
      { id: 'b', kind: 'amountOffUnit', amount: 50 },
      { id: 'c', kind: 'tieredPrice', tiers: [{ minQuantity: 10, unitPrice: 300 }] },
      { id: 'd', kind: 'buyXGetY', buy: 2, free: 1 },
      { id: 'e', kind: 'cheapestFree', groupSize: 3, free: 1 },
      { id: 'f', kind: 'cartPercentOff', rate: 500, minAmount: 2000 },
      { id: 'g', kind: 'cartAmountOff', amount: 300, minAmount: 0 },
      { id: 'h', kind: 'bundlePrice', size: 3, price: 1000 },
      { id: 'i', kind: 'giftWith', buy: 2, free: 1, gift: { skus: ['mug'], tags: ['gifts'] } },
      { id: 'j', kind: 'giftFromAmount', minAmount: 3000, free: 1, gift: { skus: ['mug'] } },
      { id: 'k', kind: 'bundleSlots', slots: [{ tags: ['main'] }, { skus: ['fries'] }], price: 1000 },
    ];
    assert.deepEqual(validateRules(rules), []);
    assert.deepEqual(validateRules([]), []);
  });

  test('accepts what JSON.parse gives for a rule file', () => {
    const json = '[{"id":"spring","kind":"percentOff","rate":1500,"target":{"tags":["drinks"]}}]';
    const rules = parseRules(JSON.parse(json));
    const quote = price([{ sku: 'tea', unitPrice: 200, quantity: 1, tags: ['drinks'] }], rules);
    assert.equal(quote.total, 170);
  });

  test('something that is not a list', () => {
    for (const input of [undefined, null, 'rules', 3, { id: 'a' }]) {
      assert.deepEqual(validateRules(input), [
        { path: 'rules', message: 'must be a list of rules' },
      ]);
    }
  });

  test('an entry that is not an object', () => {
    assert.deepEqual(paths([null, 'x', [], 4]), ['rules[0]', 'rules[1]', 'rules[2]', 'rules[3]']);
  });

  test('missing id, kind and fields of the kind', () => {
    assert.deepEqual(paths([{}]), ['rules[0].id', 'rules[0].kind']);
    assert.deepEqual(validateRules([{ id: 'a', kind: 'buyXGetY', buy: 2 }]), [
      { path: 'rules[0].free', message: 'is missing' },
    ]);
    assert.deepEqual(paths([{ id: 'a', kind: 'tieredPrice' }]), ['rules[0].tiers']);
  });

  test('an unknown kind is named once, its other fields are left alone', () => {
    const issues = validateRules([{ id: 'a', kind: 'halfPrice', rate: 5000 }]);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.path, 'rules[0].kind');
    assert.match(issues[0].message, /percentOff, amountOffUnit/);
    assert.deepEqual(paths([{ id: 'a', kind: 7 }]), ['rules[0].kind', 'rules[0].kind']);
  });

  test('a kind that is a property of every object is not a kind', () => {
    assert.deepEqual(paths([{ id: 'a', kind: 'toString' }]), ['rules[0].kind']);
  });

  test('a mistyped optional field is reported instead of dropped', () => {
    const rule = { id: 'a', kind: 'cartAmountOff', amount: 500, minAmout: 5000 };
    assert.deepEqual(validateRules([rule]), [
      { path: 'rules[0].minAmout', message: 'is not a known field' },
    ]);
    // A field of another kind is not known either.
    assert.deepEqual(paths([{ id: 'a', kind: 'percentOff', rate: 100, minAmount: 1 }]), [
      'rules[0].minAmount',
    ]);
  });

  test('numbers: text, fractions, negatives and rates above 100 %', () => {
    assert.deepEqual(paths([{ id: 'a', kind: 'percentOff', rate: '10' }]), ['rules[0].rate']);
    assert.deepEqual(paths([{ id: 'a', kind: 'amountOffUnit', amount: 0.5 }]), ['rules[0].amount']);
    assert.deepEqual(paths([{ id: 'a', kind: 'cartAmountOff', amount: -1 }]), ['rules[0].amount']);
    assert.deepEqual(validateRules([{ id: 'a', kind: 'cartPercentOff', rate: 10_001 }]), [
      { path: 'rules[0].rate', message: 'must be at most 10000' },
    ]);
    assert.deepEqual(paths([{ id: 'a', kind: 'buyXGetY', buy: 0, free: 0 }]), [
      'rules[0].buy',
      'rules[0].free',
    ]);
    assert.deepEqual(paths([{ id: 'a', kind: 'percentOff', rate: 1, priority: 1.5 }]), [
      'rules[0].priority',
    ]);
  });

  test('tiers', () => {
    assert.deepEqual(paths([{ id: 'a', kind: 'tieredPrice', tiers: [] }]), ['rules[0].tiers']);
    const tiers = [{ minQuantity: 0, unitPrice: 300 }, { minQuantity: 5 }, 3, { minQuantity: 9, unitPrice: 1, x: 1 }];
    assert.deepEqual(paths([{ id: 'a', kind: 'tieredPrice', tiers }]), [
      'rules[0].tiers[0].minQuantity',
      'rules[0].tiers[1].unitPrice',
      'rules[0].tiers[2]',
      'rules[0].tiers[3].x',
    ]);
  });

  test('target', () => {
    const rule = (target: unknown): unknown => ({ id: 'a', kind: 'percentOff', rate: 1, target });
    assert.deepEqual(paths([rule('coffee')]), ['rules[0].target']);
    assert.deepEqual(paths([rule({ skus: 'coffee' })]), ['rules[0].target.skus']);
    assert.deepEqual(paths([rule({ tags: ['drinks', 3, ''] })]), [
      'rules[0].target.tags[1]',
      'rules[0].target.tags[2]',
    ]);
    assert.deepEqual(paths([rule({ sku: ['coffee'] })]), ['rules[0].target.sku']);
    assert.deepEqual(paths([rule({})]), []);
  });

  test('dates', () => {
    const rule = (extra: object): unknown => ({ id: 'a', kind: 'percentOff', rate: 1, ...extra });
    assert.deepEqual(paths([rule({ validFrom: 'next week' })]), ['rules[0].validFrom']);
    assert.deepEqual(paths([rule({ validUntil: 20270101 })]), ['rules[0].validUntil']);
    const turned = { validFrom: '2027-01-01T00:00:00Z', validUntil: '2026-01-01T00:00:00Z' };
    assert.deepEqual(validateRules([rule(turned)]), [
      { path: 'rules[0].validUntil', message: 'must be later than validFrom' },
    ]);
    const same = { validFrom: '2026-01-01T00:00:00Z', validUntil: '2026-01-01T00:00:00Z' };
    assert.deepEqual(paths([rule(same)]), ['rules[0].validUntil']);
    // A date that is not one is reported once, not again as "not later".
    assert.deepEqual(paths([rule({ validFrom: 'x', validUntil: '2026-01-01T00:00:00Z' })]), [
      'rules[0].validFrom',
    ]);
  });

  test('an id used twice points at the first use', () => {
    const rules = [
      { id: 'a', kind: 'percentOff', rate: 1 },
      { id: 'b', kind: 'percentOff', rate: 1 },
      { id: 'a', kind: 'amountOffUnit', amount: 1 },
    ];
    assert.deepEqual(validateRules(rules), [
      { path: 'rules[2].id', message: '"a" is already used by rules[0]' },
    ]);
    assert.deepEqual(paths([{ id: '', kind: 'percentOff', rate: 1 }]), ['rules[0].id']);
  });

  test('cheapestFree: free must be less than groupSize', () => {
    assert.deepEqual(validateRules([{ id: 'a', kind: 'cheapestFree', groupSize: 3, free: 3 }]), [
      { path: 'rules[0].free', message: 'must be less than groupSize' },
    ]);
    // A groupSize that is already wrong is reported alone.
    assert.deepEqual(paths([{ id: 'a', kind: 'cheapestFree', groupSize: 1, free: 1 }]), [
      'rules[0].groupSize',
    ]);
  });

  test('bundlePrice: size and price are checked', () => {
    assert.deepEqual(paths([{ id: 'a', kind: 'bundlePrice', size: 1, price: -5 }]), [
      'rules[0].size',
      'rules[0].price',
    ]);
    assert.deepEqual(paths([{ id: 'a', kind: 'bundlePrice', size: 3 }]), ['rules[0].price']);
    assert.deepEqual(paths([{ id: 'a', kind: 'bundlePrice', size: 3, price: 1000, free: 1 }]), [
      'rules[0].free',
    ]);
  });

  test('giftWith: buy, free and the gift are checked', () => {
    const mug = { skus: ['mug'] };
    assert.deepEqual(paths([{ id: 'a', kind: 'giftWith', buy: 0, free: 0, gift: mug }]), [
      'rules[0].buy',
      'rules[0].free',
    ]);
    assert.deepEqual(paths([{ id: 'a', kind: 'giftWith', buy: 2, free: 1 }]), ['rules[0].gift']);
    // A gift that names nothing would make every line a gift.
    for (const gift of [{}, { skus: [] }, { skus: [], tags: [] }]) {
      assert.deepEqual(validateRules([{ id: 'a', kind: 'giftWith', buy: 2, free: 1, gift }]), [
        { path: 'rules[0].gift', message: 'must name at least one sku or tag' },
      ]);
    }
    // A gift that is wrong in itself is reported once, where it is wrong.
    assert.deepEqual(paths([{ id: 'a', kind: 'giftWith', buy: 2, free: 1, gift: 'mug' }]), [
      'rules[0].gift',
    ]);
    assert.deepEqual(
      paths([{ id: 'a', kind: 'giftWith', buy: 2, free: 1, gift: { skus: [''], sku: 'mug' } }]),
      ['rules[0].gift.skus[0]', 'rules[0].gift.sku'],
    );
  });

  test('bundleSlots: the slots and the price are checked', () => {
    const main = { tags: ['main'] };
    assert.deepEqual(paths([{ id: 'a', kind: 'bundleSlots' }]), ['rules[0].slots', 'rules[0].price']);
    for (const slots of [[], [main], main, 'main']) {
      assert.deepEqual(validateRules([{ id: 'a', kind: 'bundleSlots', slots, price: 1000 }]), [
        { path: 'rules[0].slots', message: 'must be a list with at least two slots' },
      ]);
    }
    // A slot that names nothing would take every line.
    assert.deepEqual(
      validateRules([{ id: 'a', kind: 'bundleSlots', slots: [main, {}, { skus: [] }], price: 1000 }]),
      [
        { path: 'rules[0].slots[1]', message: 'must name at least one sku or tag' },
        { path: 'rules[0].slots[2]', message: 'must name at least one sku or tag' },
      ],
    );
    assert.deepEqual(
      paths([{ id: 'a', kind: 'bundleSlots', slots: [main, 'side', { tag: ['x'] }], price: -1 }]),
      ['rules[0].slots[1]', 'rules[0].slots[2].tag', 'rules[0].price'],
    );
    // What validateRules takes, price takes.
    const rules = parseRules([{ id: 'a', kind: 'bundleSlots', slots: [main, { tags: ['side'] }], price: 1000 }]);
    assert.equal(price([{ sku: 'tea', unitPrice: 200, quantity: 1 }], rules).total, 200);
  });

  test('bundleSlots: a slot can have a count', () => {
    const withCount = (count: unknown): unknown[] => [
      { id: 'a', kind: 'bundleSlots', slots: [{ tags: ['main'] }, { tags: ['side'], count }], price: 1000 },
    ];
    assert.deepEqual(validateRules(withCount(2)), []);
    assert.deepEqual(validateRules(withCount(1)), []);
    for (const count of [0, -2, 1.5, '2', null]) {
      assert.deepEqual(validateRules(withCount(count)), [
        { path: 'rules[0].slots[1].count', message: 'must be a whole number of at least 1' },
      ]);
    }
    // The count does not name anything: the slot still needs a sku or a tag.
    assert.deepEqual(
      validateRules([{ id: 'a', kind: 'bundleSlots', slots: [{ tags: ['main'] }, { count: 2 }], price: 1000 }]),
      [{ path: 'rules[0].slots[1]', message: 'must name at least one sku or tag' }],
    );
    // Only a slot has one.
    assert.deepEqual(
      paths([
        { id: 'a', kind: 'giftWith', buy: 2, free: 1, gift: { skus: ['mug'], count: 2 } },
        { id: 'b', kind: 'percentOff', rate: 1000, target: { tags: ['side'], count: 2 } },
      ]),
      ['rules[0].gift.count', 'rules[1].target.count'],
    );
    // What validateRules takes, price takes.
    const rules = parseRules(withCount(2));
    const cart = [
      { sku: 'burger', unitPrice: 800, quantity: 1, tags: ['main'] },
      { sku: 'fries', unitPrice: 300, quantity: 2, tags: ['side'] },
    ];
    assert.equal(price(cart, rules).total, 1000);
  });

  test('giftFromAmount: the amount, free and the gift are checked', () => {
    const mug = { skus: ['mug'] };
    assert.deepEqual(paths([{ id: 'a', kind: 'giftFromAmount', minAmount: 0, free: 0, gift: mug }]), [
      'rules[0].minAmount',
      'rules[0].free',
    ]);
    assert.deepEqual(paths([{ id: 'a', kind: 'giftFromAmount', free: 1 }]), [
      'rules[0].minAmount',
      'rules[0].gift',
    ]);
    assert.deepEqual(
      validateRules([{ id: 'a', kind: 'giftFromAmount', minAmount: 3000, free: 1, gift: {} }]),
      [{ path: 'rules[0].gift', message: 'must name at least one sku or tag' }],
    );
    // `buy` belongs to giftWith; here it is a field the kind does not have.
    assert.deepEqual(
      paths([{ id: 'a', kind: 'giftFromAmount', minAmount: 3000, buy: 2, free: 1, gift: mug }]),
      ['rules[0].buy'],
    );
  });

  test('maxDiscount: a whole number of at least 1, on every kind', () => {
    const capped = (maxDiscount: unknown): unknown[] => [
      { id: 'a', kind: 'percentOff', rate: 2000, maxDiscount },
      { id: 'b', kind: 'cartAmountOff', amount: 500, maxDiscount },
      { id: 'c', kind: 'giftWith', buy: 2, free: 1, gift: { skus: ['mug'] }, maxDiscount },
    ];
    const all = ['rules[0].maxDiscount', 'rules[1].maxDiscount', 'rules[2].maxDiscount'];
    assert.deepEqual(paths(capped(5000)), []);
    assert.deepEqual(paths(capped(1)), []);
    for (const wrong of [0, -1, 2.5, '5000', null]) assert.deepEqual(paths(capped(wrong)), all);
    assert.deepEqual(validateRules([{ id: 'a', kind: 'percentOff', rate: 2000, maxDiscount: 0 }]), [
      { path: 'rules[0].maxDiscount', message: 'must be a whole number of at least 1' },
    ]);
    // The mistyped name is reported, not dropped: without the cap the offer has no limit.
    assert.deepEqual(paths([{ id: 'a', kind: 'percentOff', rate: 2000, maxDiscout: 5000 }]), [
      'rules[0].maxDiscout',
    ]);
  });

  test('all problems of a list come back together, in order', () => {
    const rules = [
      { id: 'a', kind: 'percentOff', rate: 20_000 },
      { kind: 'buyXGetY', buy: 2, free: 1 },
      { id: 'c', kind: 'cartAmountOff', amount: 100, exclusive: 'yes' },
    ];
    assert.deepEqual(paths(rules), ['rules[0].rate', 'rules[1].id', 'rules[2].exclusive']);
  });

  test('a field set to undefined counts as left out', () => {
    assert.deepEqual(paths([{ id: 'a', kind: 'percentOff', rate: 1, target: undefined }]), []);
    assert.deepEqual(paths([{ id: 'a', kind: 'percentOff', rate: undefined }]), ['rules[0].rate']);
  });

  test('what it accepts, price accepts', () => {
    const rules: unknown = [
      { id: 'a', kind: 'tieredPrice', tiers: [{ minQuantity: 2, unitPrice: 300 }] },
      { id: 'b', kind: 'cheapestFree', groupSize: 2, free: 1, target: { tags: ['drinks'] } },
      { id: 'c', kind: 'cartAmountOff', amount: 100, minAmount: 100 },
      { id: 'd', kind: 'giftFromAmount', minAmount: 500, free: 1, gift: { skus: ['mug'] } },
    ];
    assert.deepEqual(validateRules(rules), []);
    const lines = [{ sku: 'coffee', unitPrice: 350, quantity: 2, tags: ['drinks'] }];
    assert.doesNotThrow(() => price(lines, rules as Rule[]));
  });
});

describe('parseRules', () => {
  test('returns the same list when nothing is wrong', () => {
    const input: unknown = [{ id: 'a', kind: 'percentOff', rate: 1000 }];
    assert.equal(parseRules(input), input);
  });

  test('throws one error that lists every problem', () => {
    const input = [{ id: 'a', kind: 'percentOff' }, { id: 'a', kind: 'buyXGetY', buy: 1, free: 0 }];
    assert.throws(
      () => parseRules(input),
      (error: unknown) => {
        assert.ok(error instanceof RuleFormatError);
        assert.ok(error instanceof PricingError);
        assert.equal(error.name, 'RuleFormatError');
        assert.deepEqual(
          error.issues.map((issue) => issue.path),
          ['rules[0].rate', 'rules[1].free', 'rules[1].id'],
        );
        assert.equal(
          error.message,
          'the rules are not usable:\n' +
            '- rules[0].rate: is missing\n' +
            '- rules[1].free: must be a whole number of at least 1\n' +
            '- rules[1].id: "a" is already used by rules[0]',
        );
        return true;
      },
    );
  });
});
