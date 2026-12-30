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
// kind, mixed, with priorities, exclusive rules, caps and rates, targets that
// leave lines out, minimum quantities, dates and hours, under every tax mode.
// The other test files say what one rule does; this one says what holds for
// any quote, whatever the rules were.

const at = new Date('2026-06-15T10:00:00Z');
const rounds = 600;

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
// At the pricing moment it is Monday in all of them, between 06:00 and 19:00.
const timeZones = ['UTC', 'Europe/Berlin', 'America/New_York', 'Asia/Tokyo'];

type Times = Pick<Rule, 'validFrom' | 'validUntil' | 'hours'>;

/** Dates and hours the pricing moment is inside of, in every zone of `timeZones`. */
const timesOn: Times[] = [
  { validFrom: '2026-06-01T00:00:00Z' },
  { validFrom: '2026-06-15T10:00:00Z', validUntil: '2026-06-15T10:00:01Z' },
  { hours: [{ days: [1], from: '05:30', until: '19:30' }] },
  // Sunday's window: it starts at 23:00 and ends on Monday evening.
  { hours: [{ days: [7], from: '23:00', until: '20:00' }] },
  { validUntil: '2027-01-01T00:00:00Z', hours: [{ from: '06:00' }, { days: [3] }] },
  // The dates end at 11:00 UTC; in Tokyo, where it is 19:00, the window ends half an hour before.
  { validUntil: '2026-06-15T11:00:00Z', hours: [{ days: [1], from: '05:30', until: '19:30' }] },
];

/** Dates and hours the pricing moment is outside of, in every zone of `timeZones`. */
const timesOff: Times[] = [
  { validFrom: '2026-06-15T10:00:01Z' },
  { validUntil: '2026-06-15T10:00:00Z' },
  { hours: [{ days: [2, 3] }] },
  // Monday's window, but it starts at 20:00.
  { hours: [{ days: [1], from: '20:00', until: '05:00' }] },
  { validFrom: '2026-06-01T00:00:00Z', hours: [{ days: [6, 7], from: '09:00', until: '18:00' }] },
  // The dates begin at 12:00 UTC, inside Monday's window in every zone.
  { validFrom: '2026-06-15T12:00:00Z', hours: [{ days: [1, 2] }] },
  // Tuesday's hour comes before the dates begin: the first one that counts is Thursday's.
  { validFrom: '2026-06-17T00:00:00Z', hours: [{ days: [2, 4], from: '12:00', until: '13:00' }] },
  // Over at 12:00 UTC, before Wednesday comes: it does not start again.
  { validUntil: '2026-06-15T12:00:00Z', hours: [{ days: [3] }] },
];

function makeCart(random: (below: number) => number): CartLine[] {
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
function makeTags(random: (below: number) => number): string[] {
  const first = random(tags.length);
  const second = (first + 1 + random(tags.length - 1)) % tags.length;
  const two = random(4) === 0;
  return [first, ...(two ? [second] : [])].map((i) => tags[i] ?? 'food');
}

/** A target that names a sku or a tag. One in three also leaves lines out. */
function makeTarget(random: (below: number) => number): Target {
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
function makeRuleTarget(random: (below: number) => number): Target {
  switch (random(10)) {
    case 0:
      return { exceptSkus: [skus[random(skus.length)] ?? 'mug'] };
    case 1:
      return { exceptTags: [tags[random(tags.length)] ?? 'food'] };
    default:
      return makeTarget(random);
  }
}

function makeRule(random: (below: number) => number, index: number): Rule {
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

function makeOptions(random: (below: number) => number): PriceOptions {
  return {
    at,
    taxMode: random(2) === 0 ? 'exclusive' : 'inclusive',
    taxRounding: random(2) === 0 ? 'line' : 'rate',
    defaultTaxRate: taxRates[random(3)] ?? 0,
    ...(random(3) === 0 ? { cashRounding: { step: random(2) === 0 ? 5 : 10 } } : {}),
    // Without a zone the hours of a rule are read in UTC.
    ...(random(3) === 0 ? {} : { timeZone: timeZones[random(timeZones.length)] ?? 'UTC' }),
  };
}

interface Case {
  cart: CartLine[];
  rules: Rule[];
  options: PriceOptions;
  /** The ids of the rules that got dates or hours the pricing moment is outside of. */
  off: string[];
}

function cases(seed: number): Case[] {
  const random = generator(seed);
  return Array.from({ length: rounds }, () => {
    const off: string[] = [];
    const cart = makeCart(random);
    const rules = Array.from({ length: random(6) }, (_, i): Rule => {
      const rule = makeRule(random, i);
      // One rule in eight is not on at the moment, one in eight says when it is on and is.
      switch (random(8)) {
        case 0:
          off.push(rule.id);
          return { ...rule, ...timesOff[random(timesOff.length)] };
        case 1:
          return { ...rule, ...timesOn[random(timesOn.length)] };
        default:
          return rule;
      }
    });
    return { cart, rules, options: makeOptions(random), off };
  });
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

// The README's words for a target, written a second time here and not taken
// from the engine: an exception wins, then a line needs one of the names, and
// a target without names is for every line that is left.
function takes(target: Target | undefined, line: CartLine): boolean {
  if (target === undefined) return true;
  const onLine = line.tags ?? [];
  if ((target.exceptSkus ?? []).includes(line.sku)) return false;
  if ((target.exceptTags ?? []).some((tag) => onLine.includes(tag))) return false;
  if (target.skus === undefined && target.tags === undefined) return true;
  if ((target.skus ?? []).includes(line.sku)) return true;
  return (target.tags ?? []).some((tag) => onLine.includes(tag));
}

/** The lines a rule may take something off: the gift of a gift rule, the slots of a set. */
function mayChange(rule: Rule, line: CartLine): boolean {
  if (rule.kind === 'giftWith' || rule.kind === 'giftFromAmount') return takes(rule.gift, line);
  if (rule.kind === 'bundleSlots') {
    return takes(rule.target, line) && rule.slots.some((slot) => takes(slot, line));
  }
  return takes(rule.target, line);
}

const hasExceptions = (target: Target | undefined): boolean =>
  target?.exceptSkus !== undefined || target?.exceptTags !== undefined;

const withoutExceptions = (target: Target | undefined): Target | undefined =>
  target === undefined
    ? undefined
    : {
        ...(target.skus === undefined ? {} : { skus: target.skus }),
        ...(target.tags === undefined ? {} : { tags: target.tags }),
      };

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
    assert.deepEqual(
      [...statuses].sort(),
      ['applied', 'belowMinimum', 'blocked', 'noEffect', 'notValidNow'],
    );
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

  test('a rule outside its dates or hours is notValidNow, and the quote is as without it', () => {
    let offRules = 0;
    let onRules = 0;
    for (const c of all) {
      const quote = price(c.cart, c.rules, c.options);
      const where = show(c);
      for (const outcome of quote.rules) {
        const off = c.off.includes(outcome.ruleId);
        assert.equal(outcome.status === 'notValidNow', off, `${outcome.ruleId}: ${where}`);
      }
      const timed = c.rules.filter(
        (r) => r.validFrom !== undefined || r.validUntil !== undefined || r.hours !== undefined,
      );
      onRules += timed.length - c.off.length;
      if (c.off.length === 0) continue;
      offRules += c.off.length;
      const rest = price(
        c.cart,
        c.rules.filter((rule) => !c.off.includes(rule.id)),
        c.options,
      );
      assert.deepEqual(
        { ...quote, rules: quote.rules.filter((o) => o.status !== 'notValidNow') },
        rest,
        where,
      );
    }
    assert.ok(offRules > 60, `${offRules} rules that are not on`);
    assert.ok(onRules > 60, `${onRules} rules with dates or hours that are on`);
  });

  test('a rule takes nothing off a line its target leaves out', () => {
    let fromRulesWithExceptions = 0;
    let leftOut = 0;
    for (const c of all) {
      const quote = price(c.cart, c.rules, c.options);
      quote.lines.forEach((line, i) => {
        const cartLine = c.cart[i];
        assert.ok(cartLine !== undefined, show(c));
        for (const adjustment of line.adjustments) {
          const rule = c.rules.find((r) => r.id === adjustment.ruleId);
          assert.ok(rule !== undefined, show(c));
          assert.ok(mayChange(rule, cartLine), `${rule.id} on ${line.sku}: ${show(c)}`);
          const targets = [rule.target, 'gift' in rule ? rule.gift : undefined];
          if (targets.some(hasExceptions)) fromRulesWithExceptions++;
        }
        // Lines only the exception keeps a rule away from: without it the target takes them.
        leftOut += c.rules.filter(
          (rule) =>
            !c.off.includes(rule.id) &&
            hasExceptions(rule.target) &&
            !takes(rule.target, cartLine) &&
            takes(withoutExceptions(rule.target), cartLine),
        ).length;
      });
    }
    assert.ok(fromRulesWithExceptions > 100, `${fromRulesWithExceptions} amounts`);
    assert.ok(leftOut > 100, `${leftOut} lines an exception left out`);
  });

  test('a cart rule applies from its minimum amount and its minimum quantity on', () => {
    let shortOfUnits = 0;
    let shortOfBoth = 0;
    let reached = 0;
    for (const c of all) {
      const quote = price(c.cart, c.rules, c.options);
      quote.rules.forEach((outcome, position) => {
        const rule = c.rules.find((r) => r.id === outcome.ruleId);
        if (rule?.kind !== 'cartPercentOff' && rule?.kind !== 'cartAmountOff') return;
        if (outcome.status === 'notValidNow' || outcome.status === 'blocked') return;
        const where = `${rule.id}: ${show(c)}`;
        // What the rule found: its lines as the rules tried before it left them.
        const before = new Set(quote.rules.slice(0, position).map((o) => o.ruleId));
        let amount = 0;
        let units = 0;
        quote.lines.forEach((line, i) => {
          const cartLine = c.cart[i];
          if (cartLine === undefined || !takes(rule.target, cartLine)) return;
          units += line.quantity;
          amount +=
            line.listAmount -
            sumOf(line.adjustments.filter((a) => before.has(a.ruleId)).map((a) => a.amount));
        });
        const missing = (rule.minAmount ?? 0) - amount;
        const unitsShort = (rule.minQuantity ?? 0) - units;
        const below = missing > 0 || unitsShort > 0;
        assert.equal(outcome.status === 'belowMinimum', below, where);
        if (!below) {
          assert.ok(!('missing' in outcome) && !('next' in outcome), where);
          if (rule.minQuantity !== undefined && outcome.status === 'applied') reached++;
          return;
        }
        assert.equal(outcome.amount, 0, where);
        assert.equal(outcome.missing, missing > 0 ? missing : undefined, where);
        assert.deepEqual(outcome.next, unitsShort > 0 ? { units: unitsShort } : undefined, where);
        if (unitsShort > 0) shortOfUnits++;
        if (unitsShort > 0 && missing > 0) shortOfBoth++;
      });
    }
    assert.ok(shortOfUnits > 10, `${shortOfUnits} rules short of their units`);
    assert.ok(shortOfBoth > 2, `${shortOfBoth} rules short of units and amount`);
    assert.ok(reached > 20, `${reached} rules applied with a minimum quantity`);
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

  test('startsAt and endsAt are the moments the rule turns when the cart is priced again', () => {
    // The quote's own answer, handed back to the engine as the pricing moment.
    const on = (c: Case, ruleId: string, moment: number): boolean => {
      const again = price(c.cart, c.rules, { ...c.options, at: new Date(moment) });
      return again.rules.find((o) => o.ruleId === ruleId)?.status !== 'notValidNow';
    };
    const now = at.getTime();
    let starts = 0;
    let ends = 0;
    let neither = 0;
    for (const c of all) {
      const quote = price(c.cart, c.rules, c.options);
      for (const outcome of quote.rules) {
        const where = `${outcome.ruleId}: ${show(c)}`;
        const rule = c.rules.find((r) => r.id === outcome.ruleId);
        const off = outcome.status === 'notValidNow';
        // A rule that is off can only say when it starts, one that is on when it ends.
        assert.equal(off ? outcome.endsAt : outcome.startsAt, undefined, where);
        const turn = off ? outcome.startsAt : outcome.endsAt;
        if (turn === undefined) {
          // Without an end there is nothing to say for a rule that is on; a
          // rule that is off and does not say when it starts has ended.
          if (off) assert.notEqual(rule?.validUntil, undefined, where);
          else if (rule?.hours === undefined) assert.equal(rule?.validUntil, undefined, where);
          neither++;
          continue;
        }
        const moment = Date.parse(turn);
        assert.equal(new Date(moment).toISOString(), turn, where);
        assert.ok(moment > now, where);
        // At the moment itself the rule has turned, a millisecond before it has not.
        assert.equal(on(c, outcome.ruleId, moment), off, where);
        assert.equal(on(c, outcome.ruleId, moment - 1), !off, where);
        // And it did not turn on the way there: eight moments in between.
        for (let step = 1; step <= 8; step++) {
          const between = now + Math.floor(((moment - now) * step) / 9);
          assert.equal(on(c, outcome.ruleId, between), !off, `${between} ${where}`);
        }
        if (off) starts++;
        else ends++;
      }
    }
    assert.ok(starts > 40, `${starts} rules that say when they start`);
    assert.ok(ends > 40, `${ends} rules that say when they end`);
    assert.ok(neither > 600, `${neither} rules that say neither`);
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
