import {
  allocate,
  assertWhole,
  divideRounded,
  netOfGross,
  percentOf,
  PricingError,
  type Minor,
} from './money.js';
import type {
  BundlePriceRule,
  CartLine,
  CartRule,
  CheapestFreeRule,
  GiftFromAmountRule,
  GiftWithRule,
  LineRule,
  PriceOptions,
  Quote,
  QuoteLine,
  Rule,
  RuleOutcome,
  RuleStatus,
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
 * at the end, rounded per line or per rate (`options.taxRounding`). The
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

  const working = lines.map((line): WorkingLine => {
    checkLine(line);
    const listAmount = line.unitPrice * line.quantity;
    if (!Number.isSafeInteger(listAmount)) {
      throw new PricingError(`line ${line.sku}: amount is too large to calculate exactly`);
    }
    return { line, listAmount, amount: listAmount, adjustments: [], closed: false };
  });

  checkRules(rules);
  const ordered = rules
    .map((rule, index) => ({ rule, index }))
    .sort((a, b) => (b.rule.priority ?? 0) - (a.rule.priority ?? 0) || a.index - b.index)
    .map(({ rule }) => rule);

  const outcomes: RuleOutcome[] = [];
  const record = (rule: Rule, status: RuleStatus, amount = 0): void => {
    outcomes.push({ ruleId: rule.id, status, amount });
  };

  for (const rule of ordered.filter(isLineRule)) {
    if (!validAt(rule, at)) {
      record(rule, 'notValidNow');
      continue;
    }
    if (rule.kind === 'giftFromAmount' && spentTowards(rule, working) < rule.minAmount) {
      record(rule, 'belowMinimum');
      continue;
    }
    let taken = 0;
    let blocked = false;
    const open: WorkingLine[] = [];
    // A gift rule changes its gift lines; the lines it counts stay as they are.
    const changes = isGiftRule(rule) ? rule.gift : rule.target;
    for (const w of working) {
      if (!matches(changes, w.line)) continue;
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
          : rule.kind === 'giftWith'
            ? giftWith(rule, working, open)
            : rule.kind === 'giftFromAmount'
              ? freeUnits(open, rule.free)
              : open.map((w) => lineDiscount(rule, w));
    open.forEach((w, i) => {
      const off = Math.min(discounts[i] ?? 0, w.amount);
      if (off <= 0) return;
      w.amount -= off;
      w.adjustments.push({ ruleId: rule.id, amount: off });
      w.closed = rule.exclusive === true;
      taken += off;
    });
    record(rule, taken > 0 ? 'applied' : blocked ? 'blocked' : 'noEffect', taken);
  }

  let cartChanged = false;
  let cartClosed = false;
  for (const rule of ordered.filter(isCartRule)) {
    if (!validAt(rule, at)) {
      record(rule, 'notValidNow');
      continue;
    }
    if (cartClosed || (rule.exclusive === true && cartChanged)) {
      record(rule, 'blocked');
      continue;
    }
    const eligible = working.filter((w) => matches(rule.target, w.line));
    const base = eligible.reduce((sum, w) => sum + w.amount, 0);
    if (base < (rule.minAmount ?? 0)) {
      record(rule, 'belowMinimum');
      continue;
    }
    const off =
      rule.kind === 'cartPercentOff' ? percentOf(base, rule.rate) : Math.min(rule.amount, base);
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

  return {
    lines: quoteLines,
    rules: outcomes,
    listTotal: sum((l) => l.listAmount),
    discountTotal: sum((l) => l.discount),
    netTotal: sum((l) => l.net),
    taxTotal: sum((l) => l.tax),
    total: sum((l) => l.gross),
    taxes: [...byRate.values()].sort((a, b) => a.rate - b.rate),
  };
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
  return freeUnits(lines, Math.floor(units / rule.groupSize) * rule.free);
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
  return freeUnits(gifts, Math.floor(bought / rule.buy) * rule.free);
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

type GiftRule = GiftWithRule | GiftFromAmountRule;

function isGiftRule(rule: LineRule): rule is GiftRule {
  return rule.kind === 'giftWith' || rule.kind === 'giftFromAmount';
}

/** The lines that earn a gift: the target matches them and the gift does not. */
function earning(rule: GiftRule, all: readonly WorkingLine[]): WorkingLine[] {
  return all.filter((w) => matches(rule.target, w.line) && !matches(rule.gift, w.line));
}

/**
 * What it takes off each line when `count` units of the lines cost nothing.
 *
 * The cheapest units go first, by what a unit costs after the earlier rules;
 * lines with the same unit amount give theirs in cart order. With more free
 * units than there are units, every line is free.
 */
function freeUnits(lines: readonly WorkingLine[], count: number): Minor[] {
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
    return freeCount === 0 ? 0 : divideRounded(w.amount * freeCount, w.line.quantity);
  });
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

function lineDiscount(
  rule: Exclude<LineRule, CheapestFreeRule | BundlePriceRule | GiftRule>,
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
      return freeUnits === 0 ? 0 : divideRounded(w.amount * freeUnits, quantity);
    }
  }
}

function isLineRule(rule: Rule): rule is LineRule {
  return rule.kind !== 'cartPercentOff' && rule.kind !== 'cartAmountOff';
}

function isCartRule(rule: Rule): rule is CartRule {
  return !isLineRule(rule);
}

function matches(target: Target | undefined, line: CartLine): boolean {
  if (target === undefined) return true;
  const { skus, tags } = target;
  if (skus === undefined && tags === undefined) return true;
  if (skus?.includes(line.sku) === true) return true;
  return tags?.some((tag) => line.tags?.includes(tag) === true) === true;
}

function validAt(rule: Rule, at: Date): boolean {
  const time = at.getTime();
  if (rule.validFrom !== undefined && time < Date.parse(rule.validFrom)) return false;
  if (rule.validUntil !== undefined && time >= Date.parse(rule.validUntil)) return false;
  return true;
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
        break;
      case 'cheapestFree':
        assertWhole(rule.groupSize, `${name}: groupSize`, 2);
        assertWhole(rule.free, `${name}: free`, 1);
        if (rule.free >= rule.groupSize) {
          throw new PricingError(`${name}: free must be less than groupSize`);
        }
        break;
      case 'bundlePrice':
        assertWhole(rule.size, `${name}: size`, 2);
        assertWhole(rule.price, `${name}: price`);
        break;
      case 'giftWith':
      case 'giftFromAmount': {
        if (rule.kind === 'giftWith') assertWhole(rule.buy, `${name}: buy`, 1);
        else assertWhole(rule.minAmount, `${name}: minAmount`, 1);
        assertWhole(rule.free, `${name}: free`, 1);
        // Rules can come from JSON, where the type does not make `gift` required.
        const gift = rule.gift as Target | undefined;
        if ((gift?.skus?.length ?? 0) === 0 && (gift?.tags?.length ?? 0) === 0) {
          throw new PricingError(`${name}: gift needs at least one sku or tag`);
        }
        break;
      }
      default: {
        const unknown: never = rule;
        throw new PricingError(`unknown rule kind: ${JSON.stringify(unknown)}`);
      }
    }
    if (rule.kind === 'cartPercentOff' || rule.kind === 'cartAmountOff') {
      if (rule.minAmount !== undefined) assertWhole(rule.minAmount, `${name}: minAmount`);
    }
  }
}
