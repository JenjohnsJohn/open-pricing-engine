import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  parseRules,
  price,
  RuleFormatError,
  rulesSchema,
  validateRules,
  type CartLine,
  type Rule,
} from '../src/index.js';

const at = new Date('2026-06-15T10:00:00Z');
const issuesOf = (rules: unknown): string[] =>
  validateRules(rules).map((issue) => `${issue.path}: ${issue.message}`);
const said = (name: string, list: 'skus' | 'tags'): string =>
  `"${name}" is also in ${list}, and the exception wins: take it out of one of the two`;
const off = (target: unknown): unknown => ({ id: 'a', kind: 'percentOff', rate: 1000, target });

describe('a name that is listed and excepted', () => {
  describe('in a target', () => {
    test('a sku in skus and exceptSkus is reported at the exception', () => {
      assert.deepEqual(issuesOf([off({ skus: ['coffee', 'cola'], exceptSkus: ['cola'] })]), [
        `rules[0].target.exceptSkus[0]: ${said('cola', 'skus')}`,
      ]);
    });

    test('a tag in tags and exceptTags is reported at the exception', () => {
      assert.deepEqual(issuesOf([off({ tags: ['drinks'], exceptTags: ['deposit', 'drinks'] })]), [
        `rules[0].target.exceptTags[1]: ${said('drinks', 'tags')}`,
      ]);
    });

    test('the path has the place in the exception list, not in the other list', () => {
      const target = { skus: ['a', 'b', 'c'], exceptSkus: ['x', 'y', 'c'] };
      assert.deepEqual(issuesOf([off(target)]), [
        `rules[0].target.exceptSkus[2]: ${said('c', 'skus')}`,
      ]);
    });

    test('every such name is reported, in the order of the exceptions', () => {
      const target = { skus: ['a', 'b', 'c'], exceptSkus: ['c', 'x', 'a'] };
      assert.deepEqual(issuesOf([off(target)]), [
        `rules[0].target.exceptSkus[0]: ${said('c', 'skus')}`,
        `rules[0].target.exceptSkus[2]: ${said('a', 'skus')}`,
      ]);
    });

    test('skus first, then tags, when both pairs have one', () => {
      const target = { skus: ['a'], tags: ['t'], exceptTags: ['t'], exceptSkus: ['a'] };
      assert.deepEqual(issuesOf([off(target)]), [
        `rules[0].target.exceptSkus[0]: ${said('a', 'skus')}`,
        `rules[0].target.exceptTags[0]: ${said('t', 'tags')}`,
      ]);
    });

    test('a name written twice in the exceptions is reported once, at the first', () => {
      assert.deepEqual(issuesOf([off({ skus: ['a'], exceptSkus: ['b', 'a', 'a'] })]), [
        `rules[0].target.exceptSkus[1]: ${said('a', 'skus')}`,
      ]);
    });

    test('a name written twice in the list is reported once', () => {
      assert.deepEqual(issuesOf([off({ tags: ['t', 't'], exceptTags: ['t'] })]), [
        `rules[0].target.exceptTags[0]: ${said('t', 'tags')}`,
      ]);
    });

    test('the rule is named by its place in the list', () => {
      const rules = [
        { id: 'first', kind: 'cartAmountOff', amount: 100 },
        {
          id: 'second',
          kind: 'cartPercentOff',
          rate: 500,
          target: { tags: ['x'], exceptTags: ['x'] },
        },
      ];
      assert.deepEqual(issuesOf(rules), [`rules[1].target.exceptTags[0]: ${said('x', 'tags')}`]);
    });

    test('every rule kind with a target is checked', () => {
      const target = { skus: ['a'], exceptSkus: ['a'] };
      const kinds: Record<string, unknown>[] = [
        { kind: 'percentOff', rate: 1 },
        { kind: 'amountOffUnit', amount: 1 },
        { kind: 'tieredPrice', tiers: [{ minQuantity: 2, unitPrice: 1 }] },
        { kind: 'buyXGetY', buy: 1, free: 1 },
        { kind: 'cheapestFree', groupSize: 2, free: 1 },
        { kind: 'bundlePrice', size: 2, price: 1 },
        { kind: 'cartPercentOff', rate: 1 },
        { kind: 'cartAmountOff', amount: 1 },
      ];
      for (const rule of kinds) {
        assert.deepEqual(
          issuesOf([{ id: 'a', ...rule, target }]),
          [`rules[0].target.exceptSkus[0]: ${said('a', 'skus')}`],
          String(rule['kind']),
        );
      }
    });
  });

  describe('what is not reported', () => {
    test('lists with nothing in common', () => {
      const target = { skus: ['a'], tags: ['t'], exceptSkus: ['b'], exceptTags: ['u'] };
      assert.deepEqual(issuesOf([off(target)]), []);
    });

    test('a sku that is also the name of an excepted tag, and the other way round', () => {
      assert.deepEqual(issuesOf([off({ skus: ['deposit'], exceptTags: ['deposit'] })]), []);
      assert.deepEqual(issuesOf([off({ tags: ['deposit'], exceptSkus: ['deposit'] })]), []);
    });

    test('names that differ in case or by a space', () => {
      assert.deepEqual(issuesOf([off({ skus: ['Cola'], exceptSkus: ['cola'] })]), []);
      assert.deepEqual(issuesOf([off({ tags: ['drinks'], exceptTags: ['drinks '] })]), []);
    });

    test('a name that is part of another', () => {
      assert.deepEqual(issuesOf([off({ skus: ['cola-zero'], exceptSkus: ['cola'] })]), []);
    });

    test('exceptions without the list, and the list without exceptions', () => {
      assert.deepEqual(issuesOf([off({ exceptSkus: ['a'] })]), []);
      assert.deepEqual(issuesOf([off({ skus: ['a'] })]), []);
      assert.deepEqual(issuesOf([off({ skus: ['a'], exceptSkus: [] })]), []);
      assert.deepEqual(issuesOf([off({ skus: [], exceptSkus: ['a'] })]), []);
    });

    test('the same name in the targets of two rules', () => {
      const rules = [
        { id: 'a', kind: 'percentOff', rate: 1000, target: { skus: ['cola'] } },
        { id: 'b', kind: 'percentOff', rate: 500, target: { exceptSkus: ['cola'] } },
      ];
      assert.deepEqual(issuesOf(rules), []);
    });

    test('the same name in two slots of one set', () => {
      const rules = [
        {
          id: 'a',
          kind: 'bundleSlots',
          price: 1,
          slots: [{ skus: ['cola'] }, { tags: ['food'], exceptSkus: ['cola'] }],
        },
      ];
      assert.deepEqual(issuesOf(rules), []);
    });

    test('the target and the gift of one rule', () => {
      const rules = [
        {
          id: 'a',
          kind: 'giftWith',
          buy: 1,
          free: 1,
          target: { skus: ['mug'] },
          gift: { tags: ['gifts'], exceptSkus: ['mug'] },
        },
      ];
      assert.deepEqual(issuesOf(rules), []);
    });
  });

  describe('with other mistakes in the same lists', () => {
    test('an entry that is not a text is reported as that, and only as that', () => {
      assert.deepEqual(issuesOf([off({ skus: ['a', 7], exceptSkus: [7, 'a'] })]), [
        'rules[0].target.skus[1]: must be a text that is not empty',
        'rules[0].target.exceptSkus[0]: must be a text that is not empty',
        `rules[0].target.exceptSkus[1]: ${said('a', 'skus')}`,
      ]);
    });

    test('two empty texts are two empty texts', () => {
      assert.deepEqual(issuesOf([off({ tags: [''], exceptTags: [''] })]), [
        'rules[0].target.tags[0]: must be a text that is not empty',
        'rules[0].target.exceptTags[0]: must be a text that is not empty',
      ]);
    });

    test('a list that is not a list is reported as that', () => {
      assert.deepEqual(issuesOf([off({ skus: 'cola', exceptSkus: ['cola'] })]), [
        'rules[0].target.skus: must be a list of texts',
      ]);
      assert.deepEqual(issuesOf([off({ skus: ['cola'], exceptSkus: 'cola' })]), [
        'rules[0].target.exceptSkus: must be a list of texts',
      ]);
    });

    test('a target that is not an object is reported as that', () => {
      assert.deepEqual(issuesOf([off(['cola'])]), [
        'rules[0].target: must be an object with skus, tags or both',
      ]);
    });

    test('an unknown field next to the pair does not hide it in a target', () => {
      assert.deepEqual(issuesOf([off({ skus: ['a'], exceptSkus: ['a'], notTags: [] })]), [
        'rules[0].target.notTags: is not a known field',
        `rules[0].target.exceptSkus[0]: ${said('a', 'skus')}`,
      ]);
    });

    test('names like the fields of an object are compared as texts', () => {
      const target = { skus: ['constructor'], exceptSkus: ['toString', '__proto__'] };
      assert.deepEqual(issuesOf([off(target)]), []);
      assert.deepEqual(issuesOf([off({ tags: ['__proto__'], exceptTags: ['__proto__'] })]), [
        `rules[0].target.exceptTags[0]: ${said('__proto__', 'tags')}`,
      ]);
    });
  });

  describe('in a gift and a slot', () => {
    const giftWith = (gift: unknown): unknown => ({
      id: 'a',
      kind: 'giftWith',
      buy: 1,
      free: 1,
      gift,
    });
    const set = (...slots: unknown[]): unknown => ({
      id: 'a',
      kind: 'bundleSlots',
      price: 1,
      slots,
    });

    test('the gift of giftWith', () => {
      const gift = { tags: ['gifts'], skus: ['mug'], exceptSkus: ['mug'] };
      assert.deepEqual(issuesOf([giftWith(gift)]), [
        `rules[0].gift.exceptSkus[0]: ${said('mug', 'skus')}`,
      ]);
    });

    test('the gift of giftFromAmount', () => {
      const rule = {
        id: 'a',
        kind: 'giftFromAmount',
        minAmount: 1000,
        free: 1,
        gift: { tags: ['gifts', 'gold'], exceptTags: ['gold'] },
      };
      assert.deepEqual(issuesOf([rule]), [`rules[0].gift.exceptTags[0]: ${said('gold', 'tags')}`]);
    });

    test('a slot, with its place among the slots', () => {
      const slots = [{ skus: ['cola'] }, { tags: ['main'], exceptTags: ['main'], count: 2 }];
      assert.deepEqual(issuesOf([set(...slots)]), [
        `rules[0].slots[1].exceptTags[0]: ${said('main', 'tags')}`,
      ]);
    });

    test('a gift whose only name is excepted still names something, and is reported here', () => {
      assert.deepEqual(issuesOf([giftWith({ skus: ['mug'], exceptSkus: ['mug'] })]), [
        `rules[0].gift.exceptSkus[0]: ${said('mug', 'skus')}`,
      ]);
    });

    test('a gift with another mistake reports that one first and stops there', () => {
      assert.deepEqual(issuesOf([giftWith({ skus: ['mug'], exceptSkus: ['mug'], count: 2 })]), [
        'rules[0].gift.count: is not a known field',
      ]);
    });
  });

  describe('around the check', () => {
    const rules: unknown[] = [off({ skus: ['coffee', 'cola'], exceptSkus: ['cola'] })];

    test('parseRules throws with the issue', () => {
      assert.throws(
        () => parseRules(rules),
        (error: unknown) => {
          assert.ok(error instanceof RuleFormatError);
          assert.deepEqual(error.issues, [
            { path: 'rules[0].target.exceptSkus[0]', message: said('cola', 'skus') },
          ]);
          assert.match(
            error.message,
            /- rules\[0\]\.target\.exceptSkus\[0\]: "cola" is also in skus/,
          );
          return true;
        },
      );
    });

    test('parseRules returns the rules once the name is out of either list', () => {
      const fixed = [off({ skus: ['coffee'], exceptSkus: ['cola'] })];
      assert.equal(parseRules(fixed), fixed);
      const other = [off({ skus: ['coffee', 'cola'], exceptSkus: [] })];
      assert.equal(parseRules(other), other);
    });

    test('price does not make the check: the exception wins there', () => {
      const cart: CartLine[] = [
        { sku: 'coffee', unitPrice: 300, quantity: 1 },
        { sku: 'cola', unitPrice: 200, quantity: 1 },
      ];
      const quote = price(cart, rules as Rule[], { at });
      assert.deepEqual(
        quote.lines.map((line) => line.discount),
        [30, 0],
      );
    });

    test('the schema takes the list and names the check in its description', () => {
      const schema = rulesSchema();
      assert.match(String(schema['description']), /listed and excepted in one target/);
      assert.equal(JSON.stringify(schema).includes('uniqueItems'), false);
    });

    test('the input is not changed', () => {
      const target = { skus: ['a', 'a'], exceptSkus: ['a', 'a'] };
      const before = JSON.stringify(target);
      validateRules([off(target)]);
      assert.equal(JSON.stringify(target), before);
    });

    test('a rule without a target, and a valid rule list, have no issue', () => {
      assert.deepEqual(issuesOf([{ id: 'a', kind: 'percentOff', rate: 1000 }]), []);
      assert.deepEqual(
        issuesOf([off({ tags: ['drinks'], exceptTags: ['deposit'], exceptSkus: ['cola'] })]),
        [],
      );
    });
  });
});
