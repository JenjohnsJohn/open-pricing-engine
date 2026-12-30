import {
  allocate,
  assertWhole,
  divideRounded,
  netOfGross,
  percentOf,
  PricingError,
  roundToStep,
  type BasisPoints,
  type Minor,
} from './money.js';
import { checkHours, inHours, nextOff, nextOn, wallClock, type LocalTime } from './hours.js';
import type {
  BundlePriceRule,
  BundleSlotsRule,
  CartLine,
  CashRounding,
  CartRule,
  CheapestFreeRule,
  GiftFromAmountRule,
  GiftWithRule,
  LineRule,
  NextStep,
  PriceOptions,
  Quote,
  QuoteLine,
  Rule,
  RuleOutcome,
  RuleStatus,
  Slot,
  Target,
} from './types.js';

interface WorkingLine {
  line: CartLine;
  listAmount: Minor;
  /** What the line costs after the rules applied so far. */
  amount: Minor;
  adjustments: { ruleId: string; amount: Minor }[];
  /** Set once an exclusive line rule has applied. */
  closed: boolean;
}

/**
 * Prices a cart.
 *
 * Line rules run first, each on what the earlier ones left of a line; cart
 * rules then run on the lines together and their discount is spread back over
 * the lines, so every line of the quote adds up on its own. Tax is worked out
 * at the end, rounded per line or per rate (`options.taxRounding`). With
 * `options.cashRounding` the quote also carries the total as it is paid in
 * cash; nothing else in it changes. The
 * function has no state and does not read the clock when `options.at` is given.
 */
export function price(
  lines: readonly CartLine[],
  rules: readonly Rule[] = [],
  options: PriceOptions = {},
): Quote {
  const at = options.at ?? new Date();
  const taxMode = options.taxMode ?? 'exclusive';
  const taxRounding = options.taxRounding ?? 'line';
  const defaultTaxRate = options.defaultTaxRate ?? 0;
  assertWhole(defaultTaxRate, 'defaultTaxRate');
  const cash = options.cashRounding;
  if (cash !== undefined) checkCashRounding(cash);

  const working = lines.map((line): WorkingLine => {
    checkLine(line);
    const listAmount = line.unitPrice * line.quantity;
    if (!Number.isSafeInteger(listAmount)) {
      throw new PricingError(`line ${line.sku}: amount is too large to calculate exactly`);
    }
    return { line, listAmount, amount: listAmount, adjustments: [], closed: false };
  });

  checkRules(rules);
  // The clock on the wall is only read when something asks for it.
  const clock =
    options.timeZone !== undefined || rules.some((rule) => rule.hours !== undefined)
      ? wallClock(options.timeZone ?? 'UTC')
      : undefined;
  if (clock !== undefined && Number.isNaN(at.getTime())) throw new PricingError('at is not a date');
  const local = clock?.(at.getTime());
  const ordered = rules
    .map((rule, index) => ({ rule, index }))
    .sort((a, b) => (b.rule.priority ?? 0) - (a.rule.priority ?? 0) || a.index - b.index)
    .map(({ rule }) => rule);

  const outcomes: RuleOutcome[] = [];
  const record = (rule: Rule, status: RuleStatus, amount = 0): void => {
    outcomes.push({ ruleId: rule.id, status, amount });
  };
  /** A rule that is off at the pricing moment, with the moment it is on from when one comes. */
  const recordOff = (rule: Rule): void => {
    const from = startsAt(rule, at.getTime(), clock);
    outcomes.push({
      ruleId: rule.id,
      status: 'notValidNow',
      amount: 0,
      ...(from === undefined ? {} : { startsAt: new Date(from).toISOString() }),
    });
  };
  /** A rule whose `minAmount` was not reached, with what its lines are short of it. */
  const recordBelow = (rule: Rule, minAmount: Minor, reached: Minor): void => {
    outcomes.push({
      ruleId: rule.id,
      status: 'belowMinimum',
      amount: 0,
      missing: minAmount - reached,
    });
  };

  for (const rule of ordered.filter(isLineRule)) {
    if (!validAt(rule, at, local)) {
      recordOff(rule);
      continue;
    }
    if (rule.kind === 'giftFromAmount') {
      const spent = spentTowards(rule, working);
      if (spent < rule.minAmount) {
        recordBelow(rule, rule.minAmount, spent);
        continue;
      }
    }
    let taken = 0;
    let blocked = false;
    const open: WorkingLine[] = [];
    for (const w of working) {
      if (!changes(rule, w.line)) continue;
      if (w.closed || (rule.exclusive === true && w.adjustments.length > 0)) {
        blocked = true;
        continue;
      }
      open.push(w);
    }
    const discounts =
      rule.kind === 'cheapestFree'
        ? cheapestFree(rule, open)
        : rule.kind === 'bundlePrice'
          ? bundlePrice(rule, open)
          : rule.kind === 'bundleSlots'
            ? bundleSlots(rule, open)
            : rule.kind === 'giftWith'
              ? giftWith(rule, working, open)
              : rule.kind === 'giftFromAmount'
                ? freeUnits(open, rule.free, rule.rate)
                : open.map((w) => lineDiscount(rule, w));
    const offs = capped(
      rule,
      open.map((w, i) => Math.max(0, Math.min(discounts[i] ?? 0, w.amount))),
    );
    open.forEach((w, i) => {
      const off = offs[i] ?? 0;
      if (off === 0) return;
      w.amount -= off;
      w.adjustments.push({ ruleId: rule.id, amount: off });
      w.closed = rule.exclusive === true;
      taken += off;
    });
    const status = taken > 0 ? 'applied' : blocked ? 'blocked' : 'noEffect';
    const next = status === 'blocked' ? undefined : nextStep(rule, working, open);
    if (next === undefined) record(rule, status, taken);
    else outcomes.push({ ruleId: rule.id, status, amount: taken, next });
  }

  let cartChanged = false;
  let cartClosed = false;
  for (const rule of ordered.filter(isCartRule)) {
    if (!validAt(rule, at, local)) {
      recordOff(rule);
      continue;
    }
    if (cartClosed || (rule.exclusive === true && cartChanged)) {
      record(rule, 'blocked');
      continue;
    }
    const eligible = working.filter((w) => matches(rule.target, w.line));
    const base = eligible.reduce((sum, w) => sum + w.amount, 0);
    const minAmount = rule.minAmount ?? 0;
    const units = eligible.reduce((sum, w) => sum + w.line.quantity, 0);
    const unitsShort = (rule.minQuantity ?? 0) - units;
    if (base < minAmount || unitsShort > 0) {
      outcomes.push({
        ruleId: rule.id,
        status: 'belowMinimum',
        amount: 0,
        ...(base < minAmount ? { missing: minAmount - base } : {}),
        ...(unitsShort > 0 ? { next: { units: unitsShort } } : {}),
      });
      continue;
    }
    const off = Math.min(
      rule.kind === 'cartPercentOff' ? percentOf(base, rule.rate) : Math.min(rule.amount, base),
      rule.maxDiscount ?? base,
    );
    if (off <= 0) {
      record(rule, 'noEffect');
      continue;
    }
    const shares = allocate(off, eligible.map((w) => w.amount));
    eligible.forEach((w, i) => {
      const share = shares[i] ?? 0;
      if (share === 0) return;
      w.amount -= share;
      w.adjustments.push({ ruleId: rule.id, amount: share });
    });
    cartChanged = true;
    cartClosed = rule.exclusive === true;
    record(rule, 'applied', off);
  }

  // A rule that is on says until when, whatever it did with this cart.
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  for (const outcome of outcomes) {
    const rule = byId.get(outcome.ruleId);
    if (outcome.status === 'notValidNow' || rule === undefined) continue;
    const until = endsAt(rule, at.getTime(), clock);
    if (until !== undefined) outcome.endsAt = new Date(until).toISOString();
  }

  const taxRates = working.map((w) => w.line.taxRate ?? defaultTaxRate);
  const taxParts =
    taxRounding === 'rate'
      ? taxPerRate(working, taxRates, taxMode)
      : working.map((w, i) => taxOf(w.amount, taxRates[i] ?? 0, taxMode));

  const quoteLines = working.map((w, i): QuoteLine => {
    const tax = taxParts[i] ?? 0;
    const net = taxMode === 'inclusive' ? w.amount - tax : w.amount;
    return {
      sku: w.line.sku,
      quantity: w.line.quantity,
      unitPrice: w.line.unitPrice,
      listAmount: w.listAmount,
      adjustments: w.adjustments,
      discount: w.listAmount - w.amount,
      taxRate: taxRates[i] ?? 0,
      net,
      tax,
      gross: net + tax,
    };
  });

  const byRate = new Map<number, { rate: number; net: Minor; tax: Minor }>();
  for (const l of quoteLines) {
    const entry = byRate.get(l.taxRate) ?? { rate: l.taxRate, net: 0, tax: 0 };
    entry.net += l.net;
    entry.tax += l.tax;
    byRate.set(l.taxRate, entry);
  }

  const sum = (pick: (l: QuoteLine) => Minor): Minor =>
    quoteLines.reduce((total, l) => total + pick(l), 0);

  const quote: Quote = {
    lines: quoteLines,
    rules: outcomes,
    listTotal: sum((l) => l.listAmount),
    discountTotal: sum((l) => l.discount),
    netTotal: sum((l) => l.net),
    taxTotal: sum((l) => l.tax),
    total: sum((l) => l.gross),
    taxes: [...byRate.values()].sort((a, b) => a.rate - b.rate),
  };
  if (cash !== undefined) {
    quote.payable = roundToStep(quote.total, cash.step, cash.mode);
    quote.rounding = quote.payable - quote.total;
  }
  return quote;
}

/**
 * What a line rule takes off each line once its `maxDiscount` is respected.
 *
 * Below the cap nothing changes. Above it, the cap is split over the lines
 * by what the rule would have taken off each of them, so a line never gets
 * more off than without the cap and the parts add up to the cap exactly.
 */
function capped(rule: LineRule, offs: Minor[]): Minor[] {
  const cap = rule.maxDiscount;
  if (cap === undefined) return offs;
  const total = offs.reduce((sum, off) => sum + off, 0);
  if (total <= cap) return offs;
  if (!Number.isSafeInteger(total * cap)) {
    throw new PricingError(`rule ${rule.id}: amount is too large to calculate exactly`);
  }
  return allocate(cap, offs);
}

type TaxMode = NonNullable<PriceOptions['taxMode']>;

/** The tax on an amount, or the tax contained in it when prices are inclusive. */
function taxOf(amount: Minor, rate: number, mode: TaxMode): Minor {
  return mode === 'inclusive' ? amount - netOfGross(amount, rate) : percentOf(amount, rate);
}

/**
 * Tax rounded once per rate: the lines of a rate are added up, the tax of
 * that sum is rounded, and the result is split over the lines by their
 * amounts so that each line still carries its own part.
 */
function taxPerRate(
  working: readonly WorkingLine[],
  rates: readonly number[],
  mode: TaxMode,
): Minor[] {
  const groups = new Map<number, number[]>();
  rates.forEach((rate, i) => {
    const group = groups.get(rate);
    if (group === undefined) groups.set(rate, [i]);
    else group.push(i);
  });
  const parts = working.map(() => 0);
  for (const [rate, indexes] of groups) {
    const amounts = indexes.map((i) => working[i]?.amount ?? 0);
    const base = amounts.reduce((sum, amount) => sum + amount, 0);
    if (!Number.isSafeInteger(base)) {
      throw new PricingError('cart amount is too large to calculate exactly');
    }
    const shares = allocate(taxOf(base, rate, mode), amounts);
    indexes.forEach((index, k) => {
      parts[index] = shares[k] ?? 0;
    });
  }
  return parts;
}

/**
 * What a mix-and-match rule takes off each of the given lines.
 *
 * The lines' units are counted together. The free units are the cheapest of
 * all of them, by what a unit costs after the earlier rules; lines with the
 * same unit amount give theirs in cart order.
 */
function cheapestFree(rule: CheapestFreeRule, lines: readonly WorkingLine[]): Minor[] {
  const units = lines.reduce((sum, w) => sum + w.line.quantity, 0);
  return freeUnits(lines, Math.floor(units / rule.groupSize) * rule.free, rule.rate);
}

/**
 * What a gift rule takes off each of the gift lines.
 *
 * The units that earn the gift are counted over all lines the target matches
 * and the gift does not, whatever other rules did to them: the rule does not
 * change those lines, so an exclusive rule on them is no reason to leave them
 * out. The free units are the cheapest of the gift lines.
 */
function giftWith(
  rule: GiftWithRule,
  all: readonly WorkingLine[],
  gifts: readonly WorkingLine[],
): Minor[] {
  const bought = earning(rule, all).reduce((sum, w) => sum + w.line.quantity, 0);
  return freeUnits(gifts, Math.floor(bought / rule.buy) * rule.free, rule.rate);
}

/**
 * What the lines that earn a `giftFromAmount` gift cost right now: after the
 * line rules that ran before this one, before any cart rule.
 */
function spentTowards(rule: GiftFromAmountRule, all: readonly WorkingLine[]): Minor {
  const spent = earning(rule, all).reduce((sum, w) => sum + w.amount, 0);
  if (!Number.isSafeInteger(spent)) {
    throw new PricingError(`rule ${rule.id}: amount is too large to calculate exactly`);
  }
  return spent;
}

/**
 * How many more units bring a counting rule to its next step, or `undefined`
 * for a rule that does not count units or has no further step.
 *
 * `cheapestFree`, `bundlePrice` and `giftWith` count their lines together, so
 * a unit on any of them moves the count. `buyXGetY` and `tieredPrice` count
 * every line on its own; the answer is the line with the shortest way, the
 * first in cart order when two are equally near.
 */
function nextStep(
  rule: LineRule,
  all: readonly WorkingLine[],
  open: readonly WorkingLine[],
): NextStep | undefined {
  const together = (lines: readonly WorkingLine[], step: number): NextStep => {
    const units = lines.reduce((sum, w) => sum + w.line.quantity, 0);
    return { units: step - (units % step) };
  };
  const nearest = (toNext: (quantity: number) => number | undefined): NextStep | undefined => {
    let best: NextStep | undefined;
    for (const w of open) {
      const units = toNext(w.line.quantity);
      if (units !== undefined && (best === undefined || units < best.units)) {
        best = { units, sku: w.line.sku };
      }
    }
    return best;
  };
  switch (rule.kind) {
    case 'cheapestFree':
      return together(open, rule.groupSize);
    case 'bundlePrice':
      return together(open, rule.size);
    case 'giftWith': {
      // A gift that is earned and not in the cart: what is missing is the
      // gift, and more bought units would not change that.
      const bought = earning(rule, all).reduce((sum, w) => sum + w.line.quantity, 0);
      const gifts = open.reduce((sum, w) => sum + w.line.quantity, 0);
      if (Math.floor(bought / rule.buy) * rule.free > gifts) return undefined;
      return { units: rule.buy - (bought % rule.buy) };
    }
    case 'buyXGetY': {
      const group = rule.buy + rule.free;
      return nearest((quantity) => group - (quantity % group));
    }
    case 'tieredPrice':
      return nearest((quantity) => {
        let from: number | undefined;
        for (const tier of rule.tiers) {
          if (tier.minQuantity > quantity && (from === undefined || tier.minQuantity < from)) {
            from = tier.minQuantity;
          }
        }
        return from === undefined ? undefined : from - quantity;
      });
    default:
      return undefined;
  }
}

type GiftRule = GiftWithRule | GiftFromAmountRule;

function isGiftRule(rule: LineRule): rule is GiftRule {
  return rule.kind === 'giftWith' || rule.kind === 'giftFromAmount';
}

/** The lines that earn a gift: the target matches them and the gift does not. */
function earning(rule: GiftRule, all: readonly WorkingLine[]): WorkingLine[] {
  return all.filter((w) => matches(rule.target, w.line) && !matches(rule.gift, w.line));
}

/**
 * What it takes off each line when `count` units of the lines cost nothing,
 * or with a `rate` that share less ("the second one at half price").
 *
 * The cheapest units go first, by what a unit costs after the earlier rules;
 * lines with the same unit amount give theirs in cart order. With more free
 * units than there are units, every line is free.
 */
function freeUnits(lines: readonly WorkingLine[], count: number, rate?: BasisPoints): Minor[] {
  let left = count;
  const free = lines.map(() => 0);
  const cheapestFirst = lines
    .map((w, index) => ({ w, index }))
    // a.amount / a.quantity < b.amount / b.quantity, without dividing.
    .sort(
      (a, b) =>
        a.w.amount * b.w.line.quantity - b.w.amount * a.w.line.quantity || a.index - b.index,
    );
  for (const { w, index } of cheapestFirst) {
    if (left === 0) break;
    const take = Math.min(left, w.line.quantity);
    free[index] = take;
    left -= take;
  }
  return lines.map((w, i) => {
    const freeCount = free[i] ?? 0;
    return freeCount === 0 ? 0 : shareOfUnits(w, freeCount, rate);
  });
}

/**
 * What comes off a line when `units` of its units are free, or reduced by
 * `rate`. The units' part of the line is rounded first and the share of it
 * second, so a rate of 100 % gives what the rule gave before it had a rate.
 */
function shareOfUnits(w: WorkingLine, units: number, rate: BasisPoints | undefined): Minor {
  const amount = divideRounded(w.amount * units, w.line.quantity);
  return rate === undefined ? amount : percentOf(amount, rate);
}

/**
 * What a fixed-price bundle takes off each of the given lines.
 *
 * The lines' units are counted together and the dearest ones fill the
 * groups, by what a unit costs after the earlier rules; lines with the same
 * unit amount give theirs in cart order. The difference between what the
 * grouped units cost and the bundle price is spread over their lines by
 * amount. Groups that would cost more than their units do now change nothing.
 */
function bundlePrice(rule: BundlePriceRule, lines: readonly WorkingLine[]): Minor[] {
  const units = lines.reduce((sum, w) => sum + w.line.quantity, 0);
  const groups = Math.floor(units / rule.size);
  const target = groups * rule.price;
  if (!Number.isSafeInteger(target)) {
    throw new PricingError(`rule ${rule.id}: amount is too large to calculate exactly`);
  }
  let left = groups * rule.size;
  const grouped = lines.map(() => 0);
  const dearestFirst = lines
    .map((w, index) => ({ w, index }))
    // a.amount / a.quantity > b.amount / b.quantity, without dividing.
    .sort(
      (a, b) =>
        b.w.amount * a.w.line.quantity - a.w.amount * b.w.line.quantity || a.index - b.index,
    );
  for (const { w, index } of dearestFirst) {
    if (left === 0) break;
    const take = Math.min(left, w.line.quantity);
    grouped[index] = take;
    left -= take;
  }
  const amounts = lines.map((w, i) => {
    const count = grouped[i] ?? 0;
    return count === 0 ? 0 : divideRounded(w.amount * count, w.line.quantity);
  });
  const off = amounts.reduce((sum, amount) => sum + amount, 0) - target;
  return off <= 0 ? lines.map(() => 0) : allocate(off, amounts);
}

/**
 * What a set with slots takes off each of the given lines.
 *
 * A line fills the first slot that matches it. In every slot the dearest
 * units come first, by what a unit costs after the earlier rules; lines with
 * the same unit amount give theirs in cart order. Sets are made from the top:
 * the first takes the dearest units of every slot - one, or as many as the
 * slot's `count` says - the next the dearest that are left. So each set is
 * worth no more than the one before, and the sets stop at the first one whose
 * units cost `price` or less - a rule never raises a price. The difference
 * between what the units in sets cost and the price of the sets is spread
 * over their lines by amount.
 */
function bundleSlots(rule: BundleSlotsRule, lines: readonly WorkingLine[]): Minor[] {
  const none = lines.map(() => 0);
  const slots = rule.slots.map((): { w: WorkingLine; index: number }[] => []);
  lines.forEach((w, index) => {
    const slot = rule.slots.findIndex((target) => matches(target, w.line));
    slots[slot]?.push({ w, index });
  });
  if (slots.some((slot) => slot.length === 0)) return none;
  for (const slot of slots) {
    // a.amount / a.quantity > b.amount / b.quantity, without dividing.
    slot.sort(
      (a, b) =>
        b.w.amount * a.w.line.quantity - a.w.amount * b.w.line.quantity || a.index - b.index,
    );
  }

  // Walk down all slots at once. While every slot takes its units from one
  // line, the next set is worth the same as the last one, so whole runs are
  // taken; a set that takes units from two lines of a slot is made on its own.
  const counts = rule.slots.map((slot) => slot.count ?? 1);
  const inSets = lines.map(() => 0);
  /** Per slot: the line the next unit comes from, and how many of its units are gone. */
  const position = slots.map(() => 0);
  const used = slots.map(() => 0);
  let sets = 0;
  for (;;) {
    const taken = slots.map((slot, i) =>
      nextUnits(slot, position[i] ?? 0, used[i] ?? 0, counts[i] ?? 1),
    );
    if (taken.some((units) => units === undefined)) break;
    const set = taken as SetUnits[];
    if (!costsMoreThan(set.flatMap((units) => units.parts), rule.price)) break;
    const run = Math.min(
      ...set.map((units, i) => {
        const only = units.parts.length === 1 ? units.parts[0] : undefined;
        if (only === undefined) return 1;
        return Math.floor((only.w.line.quantity - (used[i] ?? 0)) / (counts[i] ?? 1));
      }),
    );
    sets += run;
    set.forEach((units, i) => {
      const only = units.parts.length === 1 ? units.parts[0] : undefined;
      if (only === undefined) {
        // Units of two or more lines: `run` is 1 here.
        for (const part of units.parts) {
          inSets[part.index] = (inSets[part.index] ?? 0) + part.units;
        }
        position[i] = units.position;
        used[i] = units.used;
        return;
      }
      const more = run * (counts[i] ?? 1);
      inSets[only.index] = (inSets[only.index] ?? 0) + more;
      used[i] = (used[i] ?? 0) + more;
      if (used[i] === only.w.line.quantity) {
        position[i] = (position[i] ?? 0) + 1;
        used[i] = 0;
      }
    });
  }
  if (sets === 0) return none;

  const target = sets * rule.price;
  if (!Number.isSafeInteger(target)) {
    throw new PricingError(`rule ${rule.id}: amount is too large to calculate exactly`);
  }
  const amounts = lines.map((w, i) => {
    const count = inSets[i] ?? 0;
    return count === 0 ? 0 : divideRounded(w.amount * count, w.line.quantity);
  });
  const off = amounts.reduce((sum, amount) => sum + amount, 0) - target;
  return off <= 0 ? none : allocate(off, amounts);
}

/** Units of one line that go into a set. */
interface SetPart {
  w: WorkingLine;
  index: number;
  units: number;
}

/** The units one slot gives to the next set, and where the slot stands after it. */
interface SetUnits {
  parts: SetPart[];
  position: number;
  used: number;
}

/**
 * The next `count` units of a slot whose lines are sorted dearest first,
 * starting at line `position` with `used` of its units gone. `undefined`
 * when the slot has fewer units left than that.
 */
function nextUnits(
  slot: readonly { w: WorkingLine; index: number }[],
  position: number,
  used: number,
  count: number,
): SetUnits | undefined {
  const parts: SetPart[] = [];
  let left = count;
  while (left > 0) {
    const entry = slot[position];
    if (entry === undefined) return undefined;
    const units = Math.min(left, entry.w.line.quantity - used);
    parts.push({ w: entry.w, index: entry.index, units });
    left -= units;
    used += units;
    if (used === entry.w.line.quantity) {
      position += 1;
      used = 0;
    }
  }
  return { parts, position, used };
}

/**
 * Whether the given units together cost more than `price`. A unit costs
 * `amount / quantity` of its line, which need not be a whole number after
 * earlier rules, so the fractions are added exactly instead of rounded.
 */
function costsMoreThan(parts: readonly SetPart[], price: Minor): boolean {
  let numerator = 0n;
  let denominator = 1n;
  for (const { w, units } of parts) {
    const quantity = BigInt(w.line.quantity);
    numerator = numerator * quantity + BigInt(w.amount) * BigInt(units) * denominator;
    denominator *= quantity;
  }
  return numerator > BigInt(price) * denominator;
}

function lineDiscount(
  rule: Exclude<LineRule, CheapestFreeRule | BundlePriceRule | BundleSlotsRule | GiftRule>,
  w: WorkingLine,
): Minor {
  const quantity = w.line.quantity;
  switch (rule.kind) {
    case 'percentOff':
      return percentOf(w.amount, rule.rate);
    case 'amountOffUnit':
      return rule.amount * quantity;
    case 'tieredPrice': {
      let unitPrice: Minor | undefined;
      let reached = -1;
      for (const tier of rule.tiers) {
        if (tier.minQuantity <= quantity && tier.minQuantity > reached) {
          reached = tier.minQuantity;
          unitPrice = tier.unitPrice;
        }
      }
      // A tier is a ceiling: it never makes a line dearer than it already is.
      return unitPrice === undefined ? 0 : w.amount - unitPrice * quantity;
    }
    case 'buyXGetY': {
      const freeUnits = Math.floor(quantity / (rule.buy + rule.free)) * rule.free;
      return freeUnits === 0 ? 0 : shareOfUnits(w, freeUnits, rule.rate);
    }
  }
}

function isLineRule(rule: Rule): rule is LineRule {
  return rule.kind !== 'cartPercentOff' && rule.kind !== 'cartAmountOff';
}

function isCartRule(rule: Rule): rule is CartRule {
  return !isLineRule(rule);
}

/**
 * Whether a line rule can change this line. A gift rule changes its gift
 * lines, and the lines it counts stay as they are; a set with slots changes
 * the lines that fill a slot.
 */
function changes(rule: LineRule, line: CartLine): boolean {
  if (isGiftRule(rule)) return matches(rule.gift, line);
  if (rule.kind === 'bundleSlots') {
    return matches(rule.target, line) && rule.slots.some((slot) => matches(slot, line));
  }
  return matches(rule.target, line);
}

function names(target: Target | undefined): boolean {
  return (target?.skus?.length ?? 0) > 0 || (target?.tags?.length ?? 0) > 0;
}

function matches(target: Target | undefined, line: CartLine): boolean {
  if (target === undefined) return true;
  const { skus, tags, exceptSkus, exceptTags } = target;
  // An exception wins over everything else the target says.
  if (exceptSkus?.includes(line.sku) === true) return false;
  if (exceptTags?.some((tag) => line.tags?.includes(tag) === true) === true) return false;
  if (skus === undefined && tags === undefined) return true;
  if (skus?.includes(line.sku) === true) return true;
  return tags?.some((tag) => line.tags?.includes(tag) === true) === true;
}

function validAt(rule: Rule, at: Date, local: LocalTime | undefined): boolean {
  const time = at.getTime();
  if (rule.validFrom !== undefined && time < Date.parse(rule.validFrom)) return false;
  if (rule.validUntil !== undefined && time >= Date.parse(rule.validUntil)) return false;
  if (rule.hours !== undefined && local !== undefined && !inHours(rule.hours, local)) return false;
  return true;
}

/**
 * The first moment from which a rule that is off at `time` is on: the start
 * of its dates, or of the first window of its `hours` inside them. `undefined`
 * for a rule that has ended, or whose hours do not come again before it ends.
 */
function startsAt(
  rule: Rule,
  time: number,
  clock: ((ms: number) => LocalTime) | undefined,
): number | undefined {
  const until = rule.validUntil === undefined ? Infinity : Date.parse(rule.validUntil);
  const from = rule.validFrom === undefined ? -Infinity : Date.parse(rule.validFrom);
  // Over for good: nothing to look for.
  if (time >= until) return undefined;
  const earliest = Math.max(time, from);
  if (rule.hours === undefined || clock === undefined) {
    return earliest < until ? earliest : undefined;
  }
  // The start of the dates is the answer when the hours are on at that very moment.
  const first =
    earliest > time && inHours(rule.hours, clock(earliest))
      ? earliest
      : nextOn(rule.hours, earliest, clock);
  return first !== undefined && first < until ? first : undefined;
}

/**
 * The first moment from which a rule that is on at `time` is off: the end of
 * the window of its `hours` it is in, or its `validUntil` when that comes
 * first. `undefined` for a rule with neither, and for one without a
 * `validUntil` whose hours never stop.
 */
function endsAt(
  rule: Rule,
  time: number,
  clock: ((ms: number) => LocalTime) | undefined,
): number | undefined {
  const until = rule.validUntil === undefined ? undefined : Date.parse(rule.validUntil);
  if (rule.hours === undefined || clock === undefined) return until;
  const off = nextOff(rule.hours, time, clock);
  if (off === undefined) return until;
  return until === undefined ? off : Math.min(off, until);
}

function checkCashRounding(cash: CashRounding): void {
  assertWhole(cash.step, 'cashRounding.step', 1);
  const mode: unknown = cash.mode;
  if (mode !== undefined && mode !== 'nearest' && mode !== 'down' && mode !== 'up') {
    throw new PricingError(`cashRounding.mode must be nearest, down or up, got ${String(mode)}`);
  }
}

/** The `rate` of a rule that has `free` units: 1 to 10000, since 0 would be a rule that does nothing. */
function checkFreeRate(rate: BasisPoints | undefined, name: string): void {
  if (rate === undefined) return;
  assertWhole(rate, `${name}: rate`, 1);
  if (rate > 10_000) throw new PricingError(`${name}: rate is more than 100 %`);
}

/**
 * The exceptions of a target, a gift or a slot have to be lists. Rules can
 * come from JSON, and a text in their place would be searched letter by
 * letter: `exceptSkus: 'mug'` would leave out a sku `m`.
 */
function checkExceptions(target: Target | undefined, name: string): void {
  for (const key of ['exceptSkus', 'exceptTags'] as const) {
    const list: unknown = target?.[key];
    if (list !== undefined && !Array.isArray(list)) {
      throw new PricingError(`${name}: ${key} must be a list`);
    }
  }
}

function checkLine(line: CartLine): void {
  if (line.sku === '') throw new PricingError('a line needs a sku');
  assertWhole(line.unitPrice, `line ${line.sku}: unitPrice`);
  assertWhole(line.quantity, `line ${line.sku}: quantity`, 1);
  if (line.taxRate !== undefined) assertWhole(line.taxRate, `line ${line.sku}: taxRate`);
}

function checkRules(rules: readonly Rule[]): void {
  const seen = new Set<string>();
  for (const rule of rules) {
    const name = `rule ${rule.id}`;
    if (rule.id === '') throw new PricingError('a rule needs an id');
    if (seen.has(rule.id)) throw new PricingError(`${name}: the id is used twice`);
    seen.add(rule.id);
    for (const key of ['validFrom', 'validUntil'] as const) {
      const value = rule[key];
      if (value !== undefined && Number.isNaN(Date.parse(value))) {
        throw new PricingError(`${name}: ${key} is not a date: ${value}`);
      }
    }
    if (rule.maxDiscount !== undefined) assertWhole(rule.maxDiscount, `${name}: maxDiscount`, 1);
    if (rule.hours !== undefined) checkHours(rule.hours, name);
    checkExceptions(rule.target, `${name}: target`);
    switch (rule.kind) {
      case 'percentOff':
      case 'cartPercentOff':
        assertWhole(rule.rate, `${name}: rate`);
        if (rule.rate > 10_000) throw new PricingError(`${name}: rate is more than 100 %`);
        break;
      case 'amountOffUnit':
      case 'cartAmountOff':
        assertWhole(rule.amount, `${name}: amount`);
        break;
      case 'tieredPrice':
        for (const tier of rule.tiers) {
          assertWhole(tier.minQuantity, `${name}: minQuantity`, 1);
          assertWhole(tier.unitPrice, `${name}: unitPrice`);
        }
        break;
      case 'buyXGetY':
        assertWhole(rule.buy, `${name}: buy`, 1);
        assertWhole(rule.free, `${name}: free`, 1);
        checkFreeRate(rule.rate, name);
        break;
      case 'cheapestFree':
        assertWhole(rule.groupSize, `${name}: groupSize`, 2);
        assertWhole(rule.free, `${name}: free`, 1);
        if (rule.free >= rule.groupSize) {
          throw new PricingError(`${name}: free must be less than groupSize`);
        }
        checkFreeRate(rule.rate, name);
        break;
      case 'bundlePrice':
        assertWhole(rule.size, `${name}: size`, 2);
        assertWhole(rule.price, `${name}: price`);
        break;
      case 'bundleSlots': {
        // Rules can come from JSON, where the type does not make `slots` a list.
        const slots = rule.slots as readonly (Target | undefined)[] | undefined;
        if (!Array.isArray(slots) || slots.length < 2) {
          throw new PricingError(`${name}: slots needs at least two slots`);
        }
        if (!slots.every(names)) {
          throw new PricingError(`${name}: every slot needs at least one sku or tag`);
        }
        for (const slot of slots as readonly Slot[]) {
          if (slot.count !== undefined) assertWhole(slot.count, `${name}: count of a slot`, 1);
          checkExceptions(slot, `${name}: a slot`);
        }
        assertWhole(rule.price, `${name}: price`);
        break;
      }
      case 'giftWith':
      case 'giftFromAmount': {
        if (rule.kind === 'giftWith') assertWhole(rule.buy, `${name}: buy`, 1);
        else assertWhole(rule.minAmount, `${name}: minAmount`, 1);
        assertWhole(rule.free, `${name}: free`, 1);
        // Rules can come from JSON, where the type does not make `gift` required.
        if (!names(rule.gift)) {
          throw new PricingError(`${name}: gift needs at least one sku or tag`);
        }
        checkExceptions(rule.gift, `${name}: gift`);
        checkFreeRate(rule.rate, name);
        break;
      }
      default: {
        const unknown: never = rule;
        throw new PricingError(`unknown rule kind: ${JSON.stringify(unknown)}`);
      }
    }
    if (rule.kind === 'cartPercentOff' || rule.kind === 'cartAmountOff') {
      if (rule.minAmount !== undefined) assertWhole(rule.minAmount, `${name}: minAmount`);
      if (rule.minQuantity !== undefined) assertWhole(rule.minQuantity, `${name}: minQuantity`, 1);
    }
  }
}
