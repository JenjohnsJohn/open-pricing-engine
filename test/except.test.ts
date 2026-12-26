import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  price,
  PricingError,
  refund,
  rulesSchema,
  validateRules,
  type CartLine,
  type Quote,
  type Rule,
  type Target,
} from '../src/index.js';

const at = new Date('2026-06-15T10:00:00Z');
const coffee: CartLine = { sku: 'coffee', unitPrice: 300, quantity: 2, tags: ['drinks'] };
const cake: CartLine = { sku: 'cake', unitPrice: 450, quantity: 1, tags: ['food'] };
const card: CartLine = { sku: 'gift-card', unitPrice: 2500, quantity: 1, tags: ['voucher'] };
/** Two tags: a drink for the shop's categories, a deposit for the offers. */
const deposit: CartLine = {
  sku: 'deposit',
  unitPrice: 25,
  quantity: 2,
  tags: ['drinks', 'deposit'],
};
/** A line without tags. */
const bag: CartLine = { sku: 'bag', unitPrice: 20, quantity: 1 };
const cart = [coffee, cake, card, deposit];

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
const tenOff = (target: Target): Rule => ({ id: 'ten', kind: 'percentOff', rate: 1000, target });

describe('exceptions of a target', () => {
  describe('which lines match', () => {
    test('everything except two tags', () => {
      const quote = price(cart, [tenOff({ exceptTags: ['voucher', 'deposit'] })], { at });
      assert.deepEqual(discounts(quote), [60, 45, 0, 0]);
      assert.deepEqual(quote.rules, [{ ruleId: 'ten', status: 'applied', amount: 105 }]);
      assert.equal(quote.total, 600 + 450 + 2500 + 50 - 105);
      assertAddsUp(quote);
    });

    test('everything except a sku', () => {
      const quote = price(cart, [tenOff({ exceptSkus: ['gift-card'] })], { at });
      assert.deepEqual(discounts(quote), [60, 45, 0, 5]);
      assertAddsUp(quote);
    });

    test('skus and tags left out together', () => {
      const target = { exceptSkus: ['cake'], exceptTags: ['voucher'] };
      const quote = price(cart, [tenOff(target)], { at });
      assert.deepEqual(discounts(quote), [60, 0, 0, 5]);
    });

    test('a tag, except one of its skus', () => {
      const quote = price(cart, [tenOff({ tags: ['drinks'], exceptSkus: ['deposit'] })], { at });
      assert.deepEqual(discounts(quote), [60, 0, 0, 0]);
    });

    test('a tag, except the lines that also have another tag', () => {
      const quote = price(cart, [tenOff({ tags: ['drinks'], exceptTags: ['deposit'] })], { at });
      assert.deepEqual(discounts(quote), [60, 0, 0, 0]);
    });

    test('an exception wins over a sku that is listed', () => {
      const target = { skus: ['coffee', 'cake'], exceptSkus: ['cake'] };
      assert.deepEqual(discounts(price(cart, [tenOff(target)], { at })), [60, 0, 0, 0]);
    });

    test('an exception by tag wins over a sku that is listed', () => {
      const target = { skus: ['coffee', 'deposit'], exceptTags: ['deposit'] };
      assert.deepEqual(discounts(price(cart, [tenOff(target)], { at })), [60, 0, 0, 0]);
    });

    test('an exception by sku wins over a tag the line has', () => {
      const target = { tags: ['food', 'voucher'], exceptSkus: ['gift-card'] };
      assert.deepEqual(discounts(price(cart, [tenOff(target)], { at })), [0, 45, 0, 0]);
    });

    test('a tag that is listed and left out matches nothing by itself', () => {
      const target = { tags: ['drinks', 'food'], exceptTags: ['drinks'] };
      assert.deepEqual(discounts(price(cart, [tenOff(target)], { at })), [0, 45, 0, 0]);
    });

    test('a line without tags is not left out by a tag', () => {
      const quote = price([bag, card], [tenOff({ exceptTags: ['voucher'] })], { at });
      assert.deepEqual(discounts(quote), [2, 0]);
    });

    test('a line without tags is left out by its sku', () => {
      const quote = price([bag, coffee], [tenOff({ exceptSkus: ['bag'] })], { at });
      assert.deepEqual(discounts(quote), [0, 60]);
    });

    test('a sku is compared as a whole, not by its letters', () => {
      const quote = price(cart, [tenOff({ exceptSkus: ['gift', 'card', 'gift-card-50'] })], { at });
      assert.deepEqual(discounts(quote), [60, 45, 250, 5]);
    });

    test('a sku in exceptTags and a tag in exceptSkus leave nothing out', () => {
      const target = { exceptTags: ['gift-card'], exceptSkus: ['voucher'] };
      assert.deepEqual(discounts(price(cart, [tenOff(target)], { at })), [60, 45, 250, 5]);
    });

    test('empty lists leave nothing out', () => {
      const quote = price(cart, [tenOff({ exceptSkus: [], exceptTags: [] })], { at });
      assert.deepEqual(discounts(quote), [60, 45, 250, 5]);
      const food = { tags: ['food'], exceptSkus: [], exceptTags: [] };
      const listed = price(cart, [tenOff(food)], { at });
      assert.deepEqual(discounts(listed), [0, 45, 0, 0]);
    });

    test('an exception nobody has in the cart changes nothing', () => {
      const without = price(cart, [tenOff({ tags: ['drinks'] })], { at });
      const withIt = price(cart, [tenOff({ tags: ['drinks'], exceptSkus: ['tea'] })], { at });
      assert.deepEqual(withIt, without);
    });

    test('when every line is left out the rule has no effect', () => {
      const quote = price([card], [tenOff({ exceptTags: ['voucher'] })], { at });
      assert.deepEqual(quote.rules, [{ ruleId: 'ten', status: 'noEffect', amount: 0 }]);
      assert.equal(quote.total, 2500);
    });

    test('a sku on two lines is left out on both', () => {
      const again: CartLine = { ...card, quantity: 2 };
      const quote = price([card, coffee, again], [tenOff({ exceptSkus: ['gift-card'] })], { at });
      assert.deepEqual(discounts(quote), [0, 60, 0]);
    });
  });

  describe('is the same as listing the other lines', () => {
    // A small generator with a fixed seed: carts of four to seven lines, each
    // with one or two of three tags, and every rule kind that has a target.
    let seed = 20261226;
    const random = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const tagsOf = ['a', 'b', 'c'];
    const kinds: ((target: Target) => Rule)[] = [
      (target) => ({ id: 'r', kind: 'percentOff', rate: 1500, target }),
      (target) => ({ id: 'r', kind: 'amountOffUnit', amount: 40, target }),
      (target) => ({ id: 'r', kind: 'buyXGetY', buy: 2, free: 1, target }),
      (target) => ({ id: 'r', kind: 'cheapestFree', groupSize: 3, free: 1, target }),
      (target) => ({ id: 'r', kind: 'bundlePrice', size: 3, price: 500, target }),
      (target) => ({ id: 'r', kind: 'cartPercentOff', rate: 1000, minQuantity: 4, target }),
      (target) => ({ id: 'r', kind: 'cartAmountOff', amount: 300, minAmount: 1000, target }),
      (target) => ({
        id: 'r',
        kind: 'tieredPrice',
        tiers: [{ minQuantity: 2, unitPrice: 150 }],
        target,
      }),
    ];

    for (let run = 0; run < 40; run++) {
      const lines: CartLine[] = [];
      const count = 4 + random(4);
      for (let i = 0; i < count; i++) {
        const first = tagsOf[random(3)] as string;
        const second = tagsOf[random(3)] as string;
        lines.push({
          sku: `sku-${i}`,
          unitPrice: 100 + random(900),
          quantity: 1 + random(4),
          tags: first === second ? [first] : [first, second],
          taxRate: random(2) === 0 ? 700 : 1900,
        });
      }
      const make = kinds[run % kinds.length] as (target: Target) => Rule;
      const kind = make({}).kind;

      test(`${kind}, cart ${run}: except a tag`, () => {
        const others = lines.filter((l) => l.tags?.includes('a') !== true).map((l) => l.sku);
        const excepted = price(lines, [make({ exceptTags: ['a'] })], { at });
        const listed = price(lines, [make({ skus: others })], { at });
        assert.deepEqual(excepted, listed);
        assertAddsUp(excepted);
      });

      test(`${kind}, cart ${run}: a tag except a sku`, () => {
        const others = lines
          .filter((l) => l.tags?.includes('b') === true && l.sku !== 'sku-1')
          .map((l) => l.sku);
        const excepted = price(lines, [make({ tags: ['b'], exceptSkus: ['sku-1'] })], {
          at,
          taxMode: 'inclusive',
        });
        const listed = price(lines, [make({ skus: others })], { at, taxMode: 'inclusive' });
        assert.deepEqual(excepted, listed);
      });
    }
  });

  describe('rules that count', () => {
    const over30: Rule = {
      id: 'over-30',
      kind: 'cartAmountOff',
      amount: 300,
      minAmount: 3000,
      target: { exceptTags: ['voucher'] },
    };

    test('a line that is left out does not count towards minAmount', () => {
      // 36.00 in the cart, but only 11.00 of it are not a voucher.
      const quote = price(cart, [over30], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'over-30', status: 'belowMinimum', amount: 0, missing: 3000 - 1100 },
      ]);
    });

    test('and gets no share of the discount once the others reach it', () => {
      const machine: CartLine = { sku: 'grinder', unitPrice: 1900, quantity: 1 };
      const quote = price([...cart, machine], [over30], { at });
      // 600, 450, 50 and 1900 are 3000: 60 + 45 + 5 + 190.
      assert.deepEqual(discounts(quote), [60, 45, 0, 5, 190]);
      assert.equal(quote.lines[2]?.gross, 2500);
      assertAddsUp(quote);
    });

    test('its units do not count towards minQuantity', () => {
      const four: Rule = {
        id: 'four',
        kind: 'cartPercentOff',
        rate: 1000,
        minQuantity: 4,
        target: { exceptTags: ['deposit'] },
      };
      const quote = price([coffee, cake, deposit], [four], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'four', status: 'belowMinimum', amount: 0, next: { units: 1 } },
      ]);
      const more = price([{ ...coffee, quantity: 3 }, cake, deposit], [four], { at });
      assert.deepEqual(discounts(more), [90, 45, 0]);
    });

    test('cheapestFree does not count it and never makes it the free unit', () => {
      const mix: Rule = {
        id: 'mix',
        kind: 'cheapestFree',
        groupSize: 3,
        free: 1,
        target: { tags: ['drinks'], exceptTags: ['deposit'] },
      };
      const tea: CartLine = { sku: 'tea', unitPrice: 250, quantity: 1, tags: ['drinks'] };
      // Coffee, coffee, tea: the tea is free. With the deposit counted there
      // would be five units and a 0.25 deposit would be the free one.
      const quote = price([coffee, tea, deposit], [mix], { at });
      assert.deepEqual(discounts(quote), [0, 250, 0]);
      assert.deepEqual(quote.rules, [
        { ruleId: 'mix', status: 'applied', amount: 250, next: { units: 3 } },
      ]);
    });

    test('next counts without it', () => {
      const mix: Rule = {
        id: 'mix',
        kind: 'cheapestFree',
        groupSize: 3,
        free: 1,
        target: { tags: ['drinks'], exceptSkus: ['deposit'] },
      };
      const quote = price([coffee, deposit], [mix], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'mix', status: 'noEffect', amount: 0, next: { units: 1 } },
      ]);
    });

    test('bundlePrice leaves it out of the groups', () => {
      const three: Rule = {
        id: 'three',
        kind: 'bundlePrice',
        size: 3,
        price: 700,
        target: { exceptSkus: ['gift-card'] },
      };
      // Without the exception the card would be in the group and the group
      // would cost 7.00 instead of 25.00 + 4.50 + 3.00.
      const quote = price([coffee, cake, card], [three], { at });
      assert.deepEqual(discounts(quote), [200, 150, 0]);
      assert.equal(quote.total, 2500 + 700);
      assertAddsUp(quote);
    });

    test('tieredPrice and buyXGetY skip the line', () => {
      const rules: Rule[] = [
        {
          id: 'tier',
          kind: 'tieredPrice',
          tiers: [{ minQuantity: 2, unitPrice: 20 }],
          target: { exceptTags: ['deposit'] },
        },
        { id: 'bogo', kind: 'buyXGetY', buy: 1, free: 1, target: { exceptSkus: ['deposit'] } },
      ];
      const quote = price([deposit, { ...bag, quantity: 2 }], rules, { at });
      // The bags fall to the tier's 0.20, which they cost already; then one of
      // the two is free. The deposits stay at 0.25 each.
      assert.deepEqual(discounts(quote), [0, 20]);
    });
  });

  describe('gifts', () => {
    const beans: CartLine = { sku: 'beans', unitPrice: 1190, quantity: 2, tags: ['coffee'] };
    const sample: CartLine = { sku: 'sample', unitPrice: 300, quantity: 2, tags: ['coffee'] };
    const mug: CartLine = { sku: 'mug', unitPrice: 800, quantity: 1, tags: ['gifts'] };
    const goldMug: CartLine = { sku: 'gold-mug', unitPrice: 3000, quantity: 1, tags: ['gifts'] };

    test('units of a line the target leaves out do not earn the gift', () => {
      const rule: Rule = {
        id: 'mug',
        kind: 'giftWith',
        buy: 3,
        free: 1,
        target: { tags: ['coffee'], exceptSkus: ['sample'] },
        gift: { skus: ['mug'] },
      };
      const quote = price([beans, sample, mug], [rule], { at });
      assert.deepEqual(quote.rules, [
        { ruleId: 'mug', status: 'noEffect', amount: 0, next: { units: 1 } },
      ]);
      const enough = price([{ ...beans, quantity: 3 }, sample, mug], [rule], { at });
      assert.deepEqual(discounts(enough), [0, 0, 800]);
    });

    test('a gift can leave a line out', () => {
      const rule: Rule = {
        id: 'mug',
        kind: 'giftWith',
        buy: 2,
        free: 1,
        target: { skus: ['beans'] },
        gift: { tags: ['gifts'], exceptSkus: ['gold-mug'] },
      };
      // Alone in the cart the gold mug is no gift; next to the plain one the
      // plain one is.
      assert.deepEqual(discounts(price([beans, goldMug], [rule], { at })), [0, 0]);
      assert.deepEqual(discounts(price([beans, goldMug, mug], [rule], { at })), [0, 0, 800]);
    });

    test('a line the gift leaves out counts towards buy again', () => {
      const rule: Rule = {
        id: 'coffee-gift',
        kind: 'giftWith',
        buy: 4,
        free: 1,
        target: { tags: ['coffee'] },
        gift: { tags: ['coffee'], exceptSkus: ['beans'] },
      };
      // The samples are the gift and never count; the beans are left out of
      // the gift, so they do. Two bags are not four, four are.
      assert.deepEqual(discounts(price([beans, sample], [rule], { at })), [0, 0]);
      const four = price([{ ...beans, quantity: 4 }, sample], [rule], { at });
      assert.deepEqual(discounts(four), [0, 300]);
    });

    test('giftFromAmount adds up without the lines its target leaves out', () => {
      const rule: Rule = {
        id: 'spend-20',
        kind: 'giftFromAmount',
        minAmount: 2000,
        free: 1,
        target: { exceptTags: ['voucher'] },
        gift: { skus: ['mug'] },
      };
      const short = price([{ ...beans, quantity: 1 }, card, mug], [rule], { at });
      assert.deepEqual(short.rules, [
        { ruleId: 'spend-20', status: 'belowMinimum', amount: 0, missing: 810 },
      ]);
      const reached = price([beans, card, mug], [rule], { at });
      assert.deepEqual(discounts(reached), [0, 0, 800]);
    });
  });

  describe('sets with slots', () => {
    const burger: CartLine = { sku: 'burger', unitPrice: 890, quantity: 1, tags: ['main'] };
    const steak: CartLine = { sku: 'steak', unitPrice: 2400, quantity: 1, tags: ['main'] };
    const fries: CartLine = { sku: 'fries', unitPrice: 350, quantity: 1, tags: ['side'] };
    const cola: CartLine = { sku: 'cola', unitPrice: 280, quantity: 1, tags: ['drink'] };
    const menu = (slots: Target[], target?: Target): Rule => ({
      id: 'menu',
      kind: 'bundleSlots',
      price: 1200,
      slots,
      ...(target === undefined ? {} : { target }),
    });

    test('a slot can leave a line out', () => {
      const rule = menu([
        { tags: ['main'], exceptSkus: ['steak'] },
        { tags: ['side'] },
        { tags: ['drink'] },
      ]);
      // The steak would fill the main slot first, as the dearest main.
      const withSteak = price([steak, fries, cola], [rule], { at });
      assert.deepEqual(discounts(withSteak), [0, 0, 0]);
      const both = price([steak, burger, fries, cola], [rule], { at });
      assert.equal(both.discountTotal, 890 + 350 + 280 - 1200);
      assert.equal(both.lines[0]?.discount, 0);
      assertAddsUp(both);
    });

    test('a line one slot leaves out can fill a later slot', () => {
      const shake: CartLine = {
        sku: 'shake',
        unitPrice: 450,
        quantity: 1,
        tags: ['side', 'drink'],
      };
      const first = menu([{ tags: ['main'] }, { tags: ['side'] }, { tags: ['drink'] }]);
      // Tagged as both, the shake is a side, and the set has no drink.
      assert.equal(price([burger, shake, fries], [first], { at }).discountTotal, 0);
      const second = menu([
        { tags: ['main'] },
        { tags: ['side'], exceptSkus: ['shake'] },
        { tags: ['drink'] },
      ]);
      const quote = price([burger, shake, fries], [second], { at });
      assert.equal(quote.discountTotal, 890 + 450 + 350 - 1200);
      assertAddsUp(quote);
    });

    test('the target of the rule can leave a line out of every slot', () => {
      const slots = [{ tags: ['main'] }, { tags: ['side'] }, { tags: ['drink'] }];
      const quote = price([steak, fries, cola], [menu(slots, { exceptSkus: ['steak'] })], { at });
      assert.equal(quote.discountTotal, 0);
      const open = price([steak, fries, cola], [menu(slots)], { at });
      assert.equal(open.discountTotal, 2400 + 350 + 280 - 1200);
    });
  });

  describe('next to other rules', () => {
    test('an exclusive rule does not close a line it leaves out', () => {
      const rules: Rule[] = [
        {
          id: 'sale',
          kind: 'percentOff',
          rate: 2000,
          exclusive: true,
          target: { exceptSkus: ['cake'] },
        },
        { id: 'cake-day', kind: 'amountOffUnit', amount: 50, target: { skus: ['cake', 'coffee'] } },
      ];
      const quote = price([coffee, cake], rules, { at });
      assert.deepEqual(
        quote.lines.map((l) => l.adjustments),
        [[{ ruleId: 'sale', amount: 120 }], [{ ruleId: 'cake-day', amount: 50 }]],
      );
    });

    test('a cap is spread over the lines that are not left out', () => {
      const rule: Rule = { ...tenOff({ exceptTags: ['voucher'] }), maxDiscount: 55 };
      const quote = price(cart, [rule], { at });
      assert.equal(quote.discountTotal, 55);
      assert.equal(quote.lines[2]?.discount, 0);
      assertAddsUp(quote);
    });

    test('a refund of the line that was left out gives back its list price', () => {
      const rule = tenOff({ exceptTags: ['voucher'] });
      const quote = price(cart, [rule], { at, taxMode: 'inclusive' });
      assert.equal(refund(quote, [{ line: 2, quantity: 1 }]).total, 2500);
    });
  });

  describe('validateRules and the schema', () => {
    const issuesOf = (rules: unknown[]): string[] =>
      validateRules(rules).map((issue) => `${issue.path}: ${issue.message}`);

    test('take the two fields in a target, a gift and a slot', () => {
      const rules: unknown[] = [
        { id: 'a', kind: 'percentOff', rate: 1000, target: { exceptTags: ['voucher'] } },
        { id: 'b', kind: 'cartAmountOff', amount: 100, target: { tags: ['x'], exceptSkus: ['y'] } },
        {
          id: 'c',
          kind: 'giftWith',
          buy: 2,
          free: 1,
          gift: { tags: ['gifts'], exceptSkus: ['gold-mug'], exceptTags: [] },
        },
        {
          id: 'd',
          kind: 'bundleSlots',
          price: 1000,
          slots: [{ tags: ['main'], exceptTags: ['special'], count: 1 }, { skus: ['cola'] }],
        },
      ];
      assert.deepEqual(issuesOf(rules), []);
      assert.doesNotThrow(() => price(cart, rules as Rule[], { at }));
    });

    test('report a list that is not one, and an entry that is not a text', () => {
      const rule = (target: unknown): unknown => ({ id: 'a', kind: 'percentOff', rate: 1, target });
      assert.deepEqual(issuesOf([rule({ exceptSkus: 'gift-card' })]), [
        'rules[0].target.exceptSkus: must be a list of texts',
      ]);
      assert.deepEqual(issuesOf([rule({ exceptTags: ['voucher', 7, ''] })]), [
        'rules[0].target.exceptTags[1]: must be a text that is not empty',
        'rules[0].target.exceptTags[2]: must be a text that is not empty',
      ]);
    });

    test('report other spellings as unknown fields', () => {
      const rule = (target: unknown): unknown => ({ id: 'a', kind: 'percentOff', rate: 1, target });
      for (const key of ['except', 'exceptSku', 'excludeSkus', 'notTags']) {
        assert.deepEqual(issuesOf([rule({ [key]: ['x'] })]), [
          `rules[0].target.${key}: is not a known field`,
        ]);
      }
      assert.deepEqual(
        issuesOf([{ id: 'a', kind: 'percentOff', rate: 1, exceptSkus: ['x'] }]),
        ['rules[0].exceptSkus: is not a known field'],
      );
    });

    test('exceptions alone do not name a gift or a slot', () => {
      assert.deepEqual(
        issuesOf([{ id: 'a', kind: 'giftWith', buy: 1, free: 1, gift: { exceptSkus: ['mug'] } }]),
        ['rules[0].gift: must name at least one sku or tag'],
      );
      assert.deepEqual(
        issuesOf([
          {
            id: 'a',
            kind: 'bundleSlots',
            price: 1,
            slots: [{ tags: ['main'] }, { exceptTags: ['main'] }],
          },
        ]),
        ['rules[0].slots[1]: must name at least one sku or tag'],
      );
    });

    test('the schema has both lists wherever skus and tags are', () => {
      const text = JSON.stringify(rulesSchema());
      const withSkus = text.split('"skus":').length - 1;
      assert.ok(withSkus > 0);
      // Two more for every gift and every slot: their `anyOf` names skus and tags again.
      const named = text.split('"required":["skus"]').length - 1;
      assert.equal(text.split('"exceptSkus":').length - 1, withSkus - named);
      assert.equal(text.split('"exceptTags":').length - 1, withSkus - named);
      assert.equal(text.includes('"required":["exceptSkus"]'), false);
    });
  });

  describe('price checks rules that did not go through validateRules', () => {
    const throws = (rule: unknown, message: RegExp): void => {
      assert.throws(
        () => price(cart, [rule as Rule], { at }),
        (error: unknown) => error instanceof PricingError && message.test(error.message),
      );
    };

    test('a text in place of a list', () => {
      throws(
        { id: 'a', kind: 'percentOff', rate: 1000, target: { exceptSkus: 'gift-card' } },
        /^rule a: target: exceptSkus must be a list$/,
      );
      throws(
        { id: 'a', kind: 'cartPercentOff', rate: 1000, target: { exceptTags: 'voucher' } },
        /^rule a: target: exceptTags must be a list$/,
      );
    });

    test('in a gift and in a slot', () => {
      throws(
        { id: 'a', kind: 'giftWith', buy: 1, free: 1, gift: { skus: ['mug'], exceptTags: 'x' } },
        /^rule a: gift: exceptTags must be a list$/,
      );
      throws(
        {
          id: 'a',
          kind: 'bundleSlots',
          price: 1,
          slots: [{ tags: ['main'] }, { tags: ['side'], exceptSkus: 'fries' }],
        },
        /^rule a: a slot: exceptSkus must be a list$/,
      );
    });

    test('a gift with nothing but exceptions', () => {
      throws(
        { id: 'a', kind: 'giftWith', buy: 1, free: 1, gift: { exceptSkus: ['mug'] } },
        /gift needs at least one sku or tag/,
      );
    });
  });
});
