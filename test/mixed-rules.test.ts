import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  netOfGross,
  parseRules,
  percentOf,
  price,
  refund,
  validateRules,
  type CartLine,
  type PriceOptions,
  type Quote,
  type Rule,
  type Target,
} from '../src/index.js';

// Carts and rule sets made by a small generator with a fixed seed: every rule
// kind, mixed, with priorities, exclusive rules, caps and rates, under every
// tax mode. The other test files say what one rule does; this one says what
// holds for any quote, whatever the rules were.

const at = new Date('2026-06-15T10:00:00Z');
const rounds = 400;

/** mulberry32: 32-bit steps with `Math.imul`, so no product leaves the safe integers. */
function generator(start: number): (below: number) => number {
  let state = start >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * below);
  };
}

const skus = ['espresso', 'latte', 'muffin', 'bagel', 'beans', 'mug'];
const tags = ['drinks', 'food', 'retail'];
const taxRates = [0, 700, 1900];

function makeCart(random: (below: number) => number): CartLine[] {
  return Array.from({ length: 1 + random(6) }, () => {
    const line: CartLine = {
      sku: skus[random(skus.length)] ?? 'espresso',
      unitPrice: 50 + 5 * random(400),
      quantity: 1 + random(7),
      tags: [tags[random(tags.length)] ?? 'food'],
    };
    // Some lines leave the rate to `defaultTaxRate`.
    return random(4) === 0 ? line : { ...line, taxRate: taxRates[random(3)] ?? 0 };
  });
}

function makeTarget(random: (below: number) => number): Target {
  return random(2) === 0
    ? { skus: [skus[random(skus.length)] ?? 'mug'] }
    : { tags: [tags[random(tags.length)] ?? 'food'] };
}

function makeRule(random: (below: number) => number, index: number): Rule {
  const base = {
    id: `rule-${index}`,
    ...(random(3) === 0 ? { priority: random(4) } : {}),
    ...(random(6) === 0 ? { exclusive: true } : {}),
    ...(random(4) === 0 ? { maxDiscount: 1 + random(900) } : {}),
  };
  const targeted = { ...base, ...(random(4) === 0 ? {} : { target: makeTarget(random) }) };
  const rate = random(2) === 0 ? {} : { rate: 500 * (1 + random(20)) };
  const minAmount = random(2) === 0 ? {} : { minAmount: 500 * random(12) };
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
          { tags: ['food'] },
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
      return { ...base, kind: 'cartPercentOff', rate: 250 * (1 + random(40)), ...minAmount };
    default:
      return { ...base, kind: 'cartAmountOff', amount: 50 * (1 + random(40)), ...minAmount };
  }
}

function makeOptions(random: (below: number) => number): PriceOptions {
  return {
    at,
    taxMode: random(2) === 0 ? 'exclusive' : 'inclusive',
    taxRounding: random(2) === 0 ? 'line' : 'rate',
    defaultTaxRate: taxRates[random(3)] ?? 0,
    ...(random(3) === 0 ? { cashRounding: { step: random(2) === 0 ? 5 : 10 } } : {}),
  };
}

interface Case {
  cart: CartLine[];
  rules: Rule[];
  options: PriceOptions;
}

function cases(seed: number): Case[] {
  const random = generator(seed);
  return Array.from({ length: rounds }, () => ({
    cart: makeCart(random),
    rules: Array.from({ length: random(6) }, (_, i) => makeRule(random, i)),
    options: makeOptions(random),
  }));
}

/** The case as one line, so a failing round can be pasted into a test. */
const show = (c: Case): string =>
  JSON.stringify({ ...c, options: { ...c.options, at: undefined } });

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

const sumOf = (amounts: readonly number[]): number => amounts.reduce((sum, a) => sum + a, 0);

describe('any cart with any rules', () => {
  const all = cases(20261225);

  test('the generator reaches every rule kind, status and option', () => {
    const kinds = new Set<string>();
    const statuses = new Set<string>();
    let capped = 0;
    let discounted = 0;
    for (const c of all) {
      for (const rule of c.rules) kinds.add(rule.kind);
      const quote = price(c.cart, c.rules, c.options);
      for (const outcome of quote.rules) statuses.add(outcome.status);
      if (quote.discountTotal > 0) discounted++;
      capped += c.rules.filter(
        (rule) => quote.rules.find((o) => o.ruleId === rule.id)?.amount === rule.maxDiscount,
      ).length;
    }
    assert.equal(kinds.size, 11);
    assert.deepEqual([...statuses].sort(), ['applied', 'belowMinimum', 'blocked', 'noEffect']);
    // Not a test of the engine: it keeps the rounds from turning into carts no rule touches.
    assert.ok(discounted > rounds / 2, `${discounted} of ${rounds} carts got a discount`);
    assert.ok(capped > 10, `${capped} rules reached their cap`);
  });

  test('the amounts of a quote add up', () => {
    for (const c of all) {
      const quote = price(c.cart, c.rules, c.options);
      const where = show(c);
      assert.equal(quote.lines.length, c.cart.length, where);
      for (const line of quote.lines) {
        assert.equal(sumOf(line.adjustments.map((a) => a.amount)), line.discount, where);
        assert.equal(line.listAmount, line.unitPrice * line.quantity, where);
        assert.equal(line.net + line.tax, line.gross, where);
        assert.ok(line.discount >= 0 && line.discount <= line.listAmount, where);
        assert.ok(line.net >= 0 && line.tax >= 0, where);
        assert.ok(line.adjustments.every((a) => a.amount > 0), where);
      }
      assert.equal(quote.listTotal, sumOf(quote.lines.map((l) => l.listAmount)), where);
      assert.equal(quote.discountTotal, sumOf(quote.lines.map((l) => l.discount)), where);
      assert.equal(quote.netTotal, sumOf(quote.lines.map((l) => l.net)), where);
      assert.equal(quote.taxTotal, sumOf(quote.lines.map((l) => l.tax)), where);
      assert.equal(quote.total, quote.netTotal + quote.taxTotal, where);
      assert.equal(sumOf(quote.taxes.map((t) => t.tax)), quote.taxTotal, where);
      assert.equal(sumOf(quote.taxes.map((t) => t.net)), quote.netTotal, where);
      if (c.options.taxMode === 'inclusive') {
        // Prices contain the tax, so what is paid is the list minus the discounts.
        assert.equal(quote.total, quote.listTotal - quote.discountTotal, where);
      } else {
        assert.equal(quote.netTotal, quote.listTotal - quote.discountTotal, where);
      }
    }
  });

  test('every rule has one outcome, and it is what the lines say', () => {
    for (const c of all) {
      const quote = price(c.cart, c.rules, c.options);
      const where = show(c);
      const ids = c.rules.map((r) => r.id).sort();
      assert.deepEqual(quote.rules.map((o) => o.ruleId).sort(), ids, where);
      assert.equal(sumOf(quote.rules.map((o) => o.amount)), quote.discountTotal, where);
      for (const outcome of quote.rules) {
        const onLines = sumOf(
          quote.lines
            .flatMap((l) => l.adjustments)
            .filter((a) => a.ruleId === outcome.ruleId)
            .map((a) => a.amount),
        );
        assert.equal(onLines, outcome.amount, `${outcome.ruleId}: ${where}`);
        const applied = outcome.status === 'applied';
        assert.equal(applied, outcome.amount > 0, `${outcome.ruleId}: ${where}`);
        const cap = c.rules.find((r) => r.id === outcome.ruleId)?.maxDiscount;
        if (cap !== undefined) assert.ok(outcome.amount <= cap, `${outcome.ruleId}: ${where}`);
      }
    }
  });

  test('an exclusive rule does not combine with another rule of its level', () => {
    let lineLevel = 0;
    let cartLevel = 0;
    for (const c of all) {
      const quote = price(c.cart, c.rules, c.options);
      const cartRules = c.rules.filter(
        (r) => r.kind === 'cartPercentOff' || r.kind === 'cartAmountOff',
      );
      const isCart = (id: string): boolean => cartRules.some((r) => r.id === id);
      const exclusive = new Set(c.rules.filter((r) => r.exclusive === true).map((r) => r.id));
      // Line rules: alone on every line they changed.
      for (const line of quote.lines) {
        const fromLineRules = line.adjustments.filter((a) => !isCart(a.ruleId));
        if (!fromLineRules.some((a) => exclusive.has(a.ruleId))) continue;
        lineLevel++;
        assert.equal(fromLineRules.length, 1, `${line.sku}: ${show(c)}`);
      }
      // Cart rules: alone in the cart.
      const applied = quote.rules.filter((o) => o.status === 'applied' && isCart(o.ruleId));
      if (applied.some((o) => exclusive.has(o.ruleId))) {
        cartLevel++;
        assert.equal(applied.length, 1, show(c));
      }
    }
    assert.ok(lineLevel > 50, `${lineLevel} lines with an exclusive line rule`);
    assert.ok(cartLevel > 10, `${cartLevel} carts with an exclusive cart rule`);
  });

  test('with tax rounded per line, a line needs nothing but itself', () => {
    for (const c of all) {
      if (c.options.taxRounding !== 'line') continue;
      const quote = price(c.cart, c.rules, c.options);
      for (const line of quote.lines) {
        const amount = line.listAmount - line.discount;
        if (c.options.taxMode === 'inclusive') {
          assert.equal(line.gross, amount, show(c));
          assert.equal(line.net, netOfGross(amount, line.taxRate), show(c));
        } else {
          assert.equal(line.net, amount, show(c));
          assert.equal(line.tax, percentOf(amount, line.taxRate), show(c));
        }
      }
    }
  });

  test('a quote has cash amounts with the option and only then', () => {
    for (const c of all) {
      const quote = price(c.cart, c.rules, c.options);
      const step = c.options.cashRounding?.step;
      if (step === undefined) {
        assert.ok(!('payable' in quote) && !('rounding' in quote), show(c));
        continue;
      }
      assert.equal(quote.payable, quote.total + (quote.rounding ?? Number.NaN), show(c));
      assert.equal((quote.payable ?? Number.NaN) % step, 0, show(c));
      assert.ok(Math.abs(quote.rounding ?? Number.NaN) * 2 <= step, show(c));
    }
  });

  test('pricing changes neither the cart nor the rules, and twice gives the same quote', () => {
    for (const c of all) {
      const frozen = deepFreeze(structuredClone({ cart: c.cart, rules: c.rules }));
      const first = price(frozen.cart, frozen.rules, c.options);
      assert.deepEqual(price(frozen.cart, frozen.rules, c.options), first, show(c));
      assert.deepEqual(price(c.cart, c.rules, c.options), first, show(c));
    }
  });

  test('the rules pass validateRules, and price the same after a trip through JSON', () => {
    for (const c of all) {
      assert.deepEqual(validateRules(c.rules), [], show(c));
      const parsed = parseRules(JSON.parse(JSON.stringify(c.rules)));
      const quote = price(c.cart, c.rules, c.options);
      assert.deepEqual(price(c.cart, parsed, c.options), quote, show(c));
    }
  });

  test('rules that are not valid now change nothing', () => {
    for (const c of all) {
      const over = c.rules.map((rule) => ({ ...rule, validUntil: '2026-01-01T00:00:00Z' }));
      const quote: Quote = price(c.cart, over, c.options);
      const plain = price(c.cart, [], c.options);
      assert.deepEqual(quote.lines, plain.lines, show(c));
      assert.equal(quote.total, plain.total, show(c));
      assert.ok(quote.rules.every((o) => o.status === 'notValidNow' && o.amount === 0), show(c));
    }
  });

  test('returning every unit, in two parts per line, gives back the total', () => {
    const random = generator(7);
    for (const c of all) {
      const quote = price(c.cart, c.rules, c.options);
      const cut = quote.lines.map((line) => random(line.quantity + 1));
      const first = refund(
        quote,
        quote.lines.flatMap((_, i) => {
          const quantity = cut[i] ?? 0;
          return quantity > 0 ? [{ line: i, quantity }] : [];
        }),
      );
      const second = refund(
        quote,
        quote.lines.flatMap((line, i) =>
          line.quantity > (cut[i] ?? 0)
            ? [{ line: i, quantity: line.quantity - (cut[i] ?? 0), returnedBefore: cut[i] ?? 0 }]
            : [],
        ),
      );
      assert.equal(first.total + second.total, quote.total, show(c));
      assert.equal(first.netTotal + second.netTotal, quote.netTotal, show(c));
      assert.equal(first.taxTotal + second.taxTotal, quote.taxTotal, show(c));
      for (const part of [first, second]) {
        const whole = part.lines.every(
          (l) => l.net >= 0 && l.tax >= 0 && l.net + l.tax === l.gross,
        );
        assert.ok(whole, show(c));
        assert.equal(sumOf(part.taxes.map((t) => t.tax)), part.taxTotal, show(c));
      }
    }
  });
});
