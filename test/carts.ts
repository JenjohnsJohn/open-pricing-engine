import type { CartLine, Rule, Target } from '../src/index.js';

// The generator of carts and rules that the tests of "any cart with any rules"
// share: test/mixed-rules.test.ts prices them on a Monday in June,
// test/clock-change-carts.test.ts on the nights the clocks change. A new rule
// kind goes into `makeRule`. The numbers a seed gives are part of those tests:
// a change to the order of the `random` calls here changes every cart.

/** mulberry32: 32-bit steps with `Math.imul`, so no product leaves the safe integers. */
export function generator(start: number): (below: number) => number {
  let state = start >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * below);
  };
}

export const skus = ['espresso', 'latte', 'muffin', 'bagel', 'beans', 'mug'];
export const tags = ['drinks', 'food', 'retail'];
export const taxRates = [0, 700, 1900];

export function makeCart(random: (below: number) => number): CartLine[] {
  return Array.from({ length: 1 + random(6) }, () => {
    const line: CartLine = {
      sku: skus[random(skus.length)] ?? 'espresso',
      unitPrice: 50 + 5 * random(400),
      quantity: 1 + random(7),
      tags: makeTags(random),
    };
    // Some lines leave the rate to `defaultTaxRate`.
    return random(4) === 0 ? line : { ...line, taxRate: taxRates[random(3)] ?? 0 };
  });
}

/** One tag, or two different ones for one line in four. */
export function makeTags(random: (below: number) => number): string[] {
  const first = random(tags.length);
  const second = (first + 1 + random(tags.length - 1)) % tags.length;
  const two = random(4) === 0;
  return [first, ...(two ? [second] : [])].map((i) => tags[i] ?? 'food');
}

/** A target that names a sku or a tag. One in three also leaves lines out. */
export function makeTarget(random: (below: number) => number): Target {
  const sku = skus[random(skus.length)] ?? 'mug';
  const tag = random(tags.length);
  const otherTag = tags[(tag + 1 + random(tags.length - 1)) % tags.length] ?? 'food';
  const bySku = random(2) === 0;
  const named: Target = bySku ? { skus: [sku] } : { tags: [tags[tag] ?? 'food'] };
  if (random(3) !== 0) return named;
  // A sku that is listed, on a line with a tag that is not wanted.
  if (bySku) return { ...named, exceptTags: [otherTag] };
  // Never the listed tag: `validateRules` reports a name that is listed and excepted.
  return random(2) === 0 ? { ...named, exceptSkus: [sku] } : { ...named, exceptTags: [otherTag] };
}

/** As `makeTarget`; one in five has nothing but exceptions and is for every other line. */
export function makeRuleTarget(random: (below: number) => number): Target {
  switch (random(10)) {
    case 0:
      return { exceptSkus: [skus[random(skus.length)] ?? 'mug'] };
    case 1:
      return { exceptTags: [tags[random(tags.length)] ?? 'food'] };
    default:
      return makeTarget(random);
  }
}

export function makeRule(random: (below: number) => number, index: number): Rule {
  const base = {
    id: `rule-${index}`,
    ...(random(3) === 0 ? { priority: random(4) } : {}),
    ...(random(6) === 0 ? { exclusive: true } : {}),
    ...(random(4) === 0 ? { maxDiscount: 1 + random(900) } : {}),
  };
  const targeted = { ...base, ...(random(4) === 0 ? {} : { target: makeRuleTarget(random) }) };
  const rate = random(2) === 0 ? {} : { rate: 500 * (1 + random(20)) };
  // What a cart rule can ask for: an amount, a number of units, both or nothing.
  const minimum = {
    ...(random(2) === 0 ? {} : { minAmount: 500 * random(12) }),
    ...(random(3) === 0 ? { minQuantity: 1 + random(20) } : {}),
  };
  const forCart = { ...base, ...(random(3) === 0 ? { target: makeRuleTarget(random) } : {}) };
  switch (random(11)) {
    case 0:
      return { ...targeted, kind: 'percentOff', rate: 250 * (1 + random(40)) };
    case 1:
      return { ...targeted, kind: 'amountOffUnit', amount: 10 * (1 + random(60)) };
    case 2: {
      const first = 2 + random(3);
      const unit = 100 + 10 * random(120);
      return {
        ...targeted,
        kind: 'tieredPrice',
        tiers: [
          { minQuantity: first, unitPrice: unit },
          { minQuantity: first + 1 + random(4), unitPrice: unit - 10 * (1 + random(9)) },
        ],
      };
    }
    case 3:
      return { ...targeted, kind: 'buyXGetY', buy: 1 + random(3), free: 1 + random(2), ...rate };
    case 4: {
      const free = 1 + random(2);
      return { ...targeted, kind: 'cheapestFree', groupSize: free + 1 + random(3), free, ...rate };
    }
    case 5:
      return {
        ...targeted,
        kind: 'bundlePrice',
        size: 2 + random(3),
        price: 100 * (1 + random(30)),
      };
    case 6:
      return {
        ...base,
        kind: 'bundleSlots',
        slots: [
          { tags: ['drinks'], count: 1 + random(2) },
          {
            tags: ['food'],
            ...(random(3) === 0 ? { exceptSkus: [skus[random(skus.length)] ?? 'mug'] } : {}),
          },
        ],
        price: 100 * (2 + random(20)),
      };
    case 7:
      return {
        ...targeted,
        kind: 'giftWith',
        buy: 1 + random(3),
        gift: makeTarget(random),
        free: 1 + random(2),
        ...rate,
      };
    case 8:
      return {
        ...targeted,
        kind: 'giftFromAmount',
        minAmount: 500 * (1 + random(10)),
        gift: makeTarget(random),
        free: 1 + random(2),
        ...rate,
      };
    case 9:
      return { ...forCart, kind: 'cartPercentOff', rate: 250 * (1 + random(40)), ...minimum };
    default:
      return { ...forCart, kind: 'cartAmountOff', amount: 50 * (1 + random(40)), ...minimum };
  }
}
