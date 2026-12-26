import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { rulesSchema, validateRules, type JsonSchema, type Rule } from '../src/index.js';

// The tests run from dist/test, the schema file is in the repository root.
const file = new URL('../../schema/rules.schema.json', import.meta.url);

const annotations = new Set(['$schema', '$id', 'title', 'description']);

/**
 * Says whether a value fits a schema, for the keywords `rulesSchema` writes.
 * A keyword it does not know is an error, so a new keyword in the schema
 * cannot go untested.
 */
function fits(schema: JsonSchema, value: unknown): boolean {
  return Object.entries(schema).every(([keyword, arg]) => {
    if (annotations.has(keyword)) return true;
    switch (keyword) {
      case 'type':
        return hasType(arg as string, value);
      case 'const':
        return value === arg;
      case 'minimum':
        return typeof value !== 'number' || value >= (arg as number);
      case 'maximum':
        return typeof value !== 'number' || value <= (arg as number);
      case 'minLength':
        return typeof value !== 'string' || value.length >= (arg as number);
      case 'pattern':
        return typeof value !== 'string' || new RegExp(arg as string).test(value);
      case 'minProperties':
        return !isRecord(value) || Object.keys(value).length >= (arg as number);
      case 'minItems':
        return !Array.isArray(value) || value.length >= (arg as number);
      case 'items':
        return !Array.isArray(value) || value.every((item) => fits(arg as JsonSchema, item));
      case 'required':
        return !isRecord(value) || (arg as string[]).every((key) => Object.hasOwn(value, key));
      case 'properties':
        return (
          !isRecord(value) ||
          Object.entries(arg as Record<string, JsonSchema>).every(
            ([key, sub]) => !Object.hasOwn(value, key) || fits(sub, value[key]),
          )
        );
      case 'additionalProperties': {
        assert.equal(arg, false);
        const known = Object.keys(schema['properties'] ?? {});
        return !isRecord(value) || Object.keys(value).every((key) => known.includes(key));
      }
      case 'anyOf':
        return (arg as JsonSchema[]).some((sub) => fits(sub, value));
      case 'oneOf':
        return (arg as JsonSchema[]).filter((sub) => fits(sub, value)).length === 1;
      default:
        throw new Error(`the test does not know the keyword ${keyword}`);
    }
  });
}

function hasType(type: string, value: unknown): boolean {
  switch (type) {
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isRecord(value);
    default:
      throw new Error(`the test does not know the type ${type}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const everyKind: Rule[] = [
  {
    id: 'a',
    kind: 'percentOff',
    rate: 1000,
    priority: -1,
    exclusive: true,
    validFrom: '2026-01-01T00:00:00Z',
    validUntil: '2027-01-01T00:00:00Z',
    hours: [{ days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' }, { days: [7] }, { from: '23:59' }],
    target: { skus: ['coffee'], tags: ['drinks'] },
    maxDiscount: 5000,
  },
  { id: 'b', kind: 'amountOffUnit', amount: 50 },
  { id: 'c', kind: 'tieredPrice', tiers: [{ minQuantity: 10, unitPrice: 300 }] },
  { id: 'd', kind: 'buyXGetY', buy: 2, free: 1 },
  { id: 'e', kind: 'cheapestFree', groupSize: 3, free: 1 },
  { id: 'f', kind: 'bundlePrice', size: 3, price: 1000 },
  {
    id: 'k',
    kind: 'bundleSlots',
    slots: [{ tags: ['main'] }, { skus: ['fries'], tags: ['side'], count: 2 }],
    price: 1000,
  },
  { id: 'g', kind: 'giftWith', buy: 2, free: 1, gift: { skus: ['mug'], tags: ['gifts'] } },
  { id: 'h', kind: 'giftFromAmount', minAmount: 3000, free: 1, gift: { tags: ['gifts'] } },
  { id: 'i', kind: 'cartPercentOff', rate: 500, minAmount: 2000 },
  { id: 'j', kind: 'cartAmountOff', amount: 300, minAmount: 0 },
];

/** Rule lists with one mistake each that both the schema and `validateRules` have to find. */
const mistakes: Record<string, unknown> = {
  'not a list': { id: 'a', kind: 'percentOff', rate: 1000 },
  'a rule that is not an object': ['percentOff'],
  'no id': [{ kind: 'percentOff', rate: 1000 }],
  'an empty id': [{ id: '', kind: 'percentOff', rate: 1000 }],
  'no kind': [{ id: 'a', rate: 1000 }],
  'an unknown kind': [{ id: 'a', kind: 'halfPrice', rate: 5000 }],
  'a missing field': [{ id: 'a', kind: 'percentOff' }],
  'a field of another kind': [{ id: 'a', kind: 'percentOff', rate: 1000, amount: 50 }],
  'a mistyped optional field': [{ id: 'a', kind: 'cartPercentOff', rate: 500, minAmout: 2000 }],
  'a rate above 100 %': [{ id: 'a', kind: 'percentOff', rate: 10_001 }],
  'a negative amount': [{ id: 'a', kind: 'amountOffUnit', amount: -1 }],
  'half a cent': [{ id: 'a', kind: 'amountOffUnit', amount: 0.5 }],
  'a number as text': [{ id: 'a', kind: 'amountOffUnit', amount: '50' }],
  'a number too large to be exact': [{ id: 'a', kind: 'amountOffUnit', amount: 2 ** 53 }],
  'a priority with a fraction': [{ id: 'a', kind: 'percentOff', rate: 1000, priority: 1.5 }],
  'exclusive as text': [{ id: 'a', kind: 'percentOff', rate: 1000, exclusive: 'yes' }],
  'a date that is not text': [{ id: 'a', kind: 'percentOff', rate: 1000, validFrom: 20260101 }],
  'an empty date': [{ id: 'a', kind: 'percentOff', rate: 1000, validUntil: '' }],
  'hours that are not a list': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: { days: [1] } }],
  'hours without a window': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: [] }],
  'a window that says nothing': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: [{}] }],
  'a window with an unknown field': [
    { id: 'a', kind: 'percentOff', rate: 1000, hours: [{ day: [1] }] },
  ],
  'a day 0': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: [{ days: [0] }] }],
  'a day 8': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: [{ days: [8] }] }],
  'no day in days': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: [{ days: [] }] }],
  'a day by its name': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: [{ days: ['Mon'] }] }],
  'a time with one digit': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: [{ from: '9:00' }] }],
  'the time 24:00': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: [{ until: '24:00' }] }],
  'a time with seconds': [
    { id: 'a', kind: 'percentOff', rate: 1000, hours: [{ from: '17:00:00' }] },
  ],
  'a time as a number': [{ id: 'a', kind: 'percentOff', rate: 1000, hours: [{ from: 1700 }] }],
  'a target that is a list': [{ id: 'a', kind: 'percentOff', rate: 1000, target: ['coffee'] }],
  'a target with an unknown field': [
    { id: 'a', kind: 'percentOff', rate: 1000, target: { sku: ['coffee'] } },
  ],
  'a sku that is not text': [{ id: 'a', kind: 'percentOff', rate: 1000, target: { skus: [7] } }],
  'an empty tag': [{ id: 'a', kind: 'percentOff', rate: 1000, target: { tags: [''] } }],
  'no tiers': [{ id: 'a', kind: 'tieredPrice', tiers: [] }],
  'a tier without a price': [{ id: 'a', kind: 'tieredPrice', tiers: [{ minQuantity: 2 }] }],
  'a tier from zero units': [
    { id: 'a', kind: 'tieredPrice', tiers: [{ minQuantity: 0, unitPrice: 300 }] },
  ],
  'a tier with an unknown field': [
    { id: 'a', kind: 'tieredPrice', tiers: [{ minQuantity: 2, unitPrice: 300, from: 2 }] },
  ],
  'a group of one': [{ id: 'a', kind: 'cheapestFree', groupSize: 1, free: 1 }],
  'a bundle of one': [{ id: 'a', kind: 'bundlePrice', size: 1, price: 100 }],
  'buy nothing': [{ id: 'a', kind: 'buyXGetY', buy: 0, free: 1 }],
  'free units with nothing off': [{ id: 'a', kind: 'buyXGetY', buy: 1, free: 1, rate: 0 }],
  'more than all off the free units': [
    { id: 'a', kind: 'cheapestFree', groupSize: 3, free: 1, rate: 10_001 },
  ],
  'a gift rate as text': [
    { id: 'a', kind: 'giftWith', buy: 2, free: 1, rate: '5000', gift: { skus: ['mug'] } },
  ],
  'a rate on a bundle': [{ id: 'a', kind: 'bundlePrice', size: 3, price: 1000, rate: 5000 }],
  'a gift that names nothing': [{ id: 'a', kind: 'giftWith', buy: 2, free: 1, gift: {} }],
  'a gift with empty lists': [
    { id: 'a', kind: 'giftWith', buy: 2, free: 1, gift: { skus: [], tags: [] } },
  ],
  'a set with one slot': [
    { id: 'a', kind: 'bundleSlots', slots: [{ tags: ['main'] }], price: 1000 },
  ],
  'slots that are not a list': [
    { id: 'a', kind: 'bundleSlots', slots: { tags: ['main'] }, price: 1000 },
  ],
  'a slot that names nothing': [
    { id: 'a', kind: 'bundleSlots', slots: [{ tags: ['main'] }, { tags: [] }], price: 1000 },
  ],
  'a slot with an unknown field': [
    { id: 'a', kind: 'bundleSlots', slots: [{ tags: ['main'] }, { tag: ['side'] }], price: 1000 },
  ],
  'a slot that takes no unit': [
    {
      id: 'a',
      kind: 'bundleSlots',
      slots: [{ tags: ['main'] }, { tags: ['side'], count: 0 }],
      price: 1000,
    },
  ],
  'a slot with a count as text': [
    {
      id: 'a',
      kind: 'bundleSlots',
      slots: [{ tags: ['main'] }, { tags: ['side'], count: '2' }],
      price: 1000,
    },
  ],
  'a slot with nothing but a count': [
    { id: 'a', kind: 'bundleSlots', slots: [{ tags: ['main'] }, { count: 2 }], price: 1000 },
  ],
  'a count on a gift': [
    { id: 'a', kind: 'giftWith', buy: 2, free: 1, gift: { skus: ['mug'], count: 2 } },
  ],
  'a count on a target': [
    { id: 'a', kind: 'percentOff', rate: 1000, target: { tags: ['side'], count: 2 } },
  ],
  'a set without a price': [
    { id: 'a', kind: 'bundleSlots', slots: [{ tags: ['main'] }, { tags: ['side'] }] },
  ],
  'no gift': [{ id: 'a', kind: 'giftFromAmount', minAmount: 3000, free: 1 }],
  'a cap of zero': [{ id: 'a', kind: 'percentOff', rate: 1000, maxDiscount: 0 }],
  'a cap on a cart rule that is text': [
    { id: 'a', kind: 'cartAmountOff', amount: 500, maxDiscount: '200' },
  ],
  'a gift from an amount of zero': [
    { id: 'a', kind: 'giftFromAmount', minAmount: 0, free: 1, gift: { skus: ['mug'] } },
  ],
};

describe('rulesSchema', () => {
  test('schema/rules.schema.json is what rulesSchema returns', () => {
    const written: unknown = JSON.parse(readFileSync(file, 'utf8'));
    // Fails after a change to the table in src/validate.ts: run `npm run schema`.
    assert.deepEqual(written, JSON.parse(JSON.stringify(rulesSchema())));
  });

  test('is a new object on every call', () => {
    assert.notEqual(rulesSchema(), rulesSchema());
    assert.deepEqual(rulesSchema(), rulesSchema());
  });

  test('has one branch per rule kind, closed to unknown fields', () => {
    const { items } = rulesSchema() as { items: { oneOf: JsonSchema[] } };
    const kinds = items.oneOf.map((branch) => branch['title']);
    assert.deepEqual([...kinds].sort(), everyKind.map((rule) => rule.kind).sort());
    for (const branch of items.oneOf) {
      const { properties, required } = branch as {
        properties: Record<string, JsonSchema>;
        required: string[];
      };
      assert.deepEqual(properties['kind'], { const: branch['title'] });
      assert.equal(branch['additionalProperties'], false);
      assert.deepEqual(required.slice(0, 2), ['id', 'kind']);
    }
  });

  test('takes one rule of every kind, as validateRules does', () => {
    assert.deepEqual(validateRules(everyKind), []);
    assert.equal(fits(rulesSchema(), everyKind), true);
    assert.equal(fits(rulesSchema(), []), true);
  });

  for (const [name, input] of Object.entries(mistakes)) {
    test(`turns down ${name}, as validateRules does`, () => {
      assert.notDeepEqual(validateRules(input), []);
      assert.equal(fits(rulesSchema(), input), false);
    });
  }

  test('a gift needs one name, a sku or a tag', () => {
    const withGift = (gift: unknown): unknown[] => [
      { id: 'a', kind: 'giftWith', buy: 2, free: 1, gift },
    ];
    for (const gift of [{ skus: ['mug'] }, { tags: ['gifts'] }, { skus: [], tags: ['gifts'] }]) {
      assert.deepEqual(validateRules(withGift(gift)), []);
      assert.equal(fits(rulesSchema(), withGift(gift)), true);
    }
  });

  test('takes a rate on the rules with free units', () => {
    const rated: unknown[] = [
      { id: 'a', kind: 'buyXGetY', buy: 1, free: 1, rate: 5000 },
      { id: 'b', kind: 'cheapestFree', groupSize: 3, free: 1, rate: 1 },
      { id: 'c', kind: 'giftWith', buy: 2, free: 1, rate: 10_000, gift: { skus: ['mug'] } },
      { id: 'd', kind: 'giftFromAmount', minAmount: 3000, free: 1, rate: 2500, gift: { tags: ['gifts'] } },
    ];
    assert.deepEqual(validateRules(rated), []);
    assert.equal(fits(rulesSchema(), rated), true);
  });

  test('leaves the checks that compare two values to validateRules', () => {
    const acrossFields: unknown[][] = [
      [
        { id: 'a', kind: 'percentOff', rate: 1000 },
        { id: 'a', kind: 'percentOff', rate: 500 },
      ],
      [
        {
          id: 'a',
          kind: 'percentOff',
          rate: 1000,
          validFrom: '2027-01-01T00:00:00Z',
          validUntil: '2026-01-01T00:00:00Z',
        },
      ],
      [{ id: 'a', kind: 'cheapestFree', groupSize: 3, free: 3 }],
      [{ id: 'a', kind: 'percentOff', rate: 1000, validFrom: 'next week' }],
      [{ id: 'a', kind: 'percentOff', rate: 1000, target: { skus: ['x'], exceptSkus: ['x'] } }],
    ];
    for (const input of acrossFields) {
      assert.equal(validateRules(input).length, 1);
      assert.equal(fits(rulesSchema(), input), true);
    }
  });
});
