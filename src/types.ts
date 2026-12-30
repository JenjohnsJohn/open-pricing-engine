import type { BasisPoints, Minor, StepRounding } from './money.js';

export interface CartLine {
  sku: string;
  /** Price of one unit, in minor units. */
  unitPrice: Minor;
  quantity: number;
  /** Free-form labels a rule can aim at, for example a category. */
  tags?: readonly string[];
  /** Tax rate of this line. Falls back to `PriceOptions.defaultTaxRate`. */
  taxRate?: BasisPoints;
}

/** Which lines a rule is for. A rule without a target is for every line. */
export interface Target {
  skus?: readonly string[];
  tags?: readonly string[];
  /**
   * Lines the target leaves out although the rest of it matches them ("10 %
   * off everything except gift cards"). A line with one of these skus never
   * matches. A target with nothing but exceptions is for every other line.
   */
  exceptSkus?: readonly string[];
  /** As `exceptSkus`, for tags: a line with one of these tags never matches. */
  exceptTags?: readonly string[];
}

interface RuleBase {
  /** Shows up in the quote next to every amount this rule caused. */
  id: string;
  /** Rules with a higher priority go first. Default 0; equal priorities keep the given order. */
  priority?: number;
  /**
   * An exclusive rule does not combine with other rules of its level: it is
   * left out when an earlier rule already changed the line (or the cart), and
   * once it has applied, later rules of that level are left out.
   */
  exclusive?: boolean;
  /** ISO 8601 instant from which the rule is valid (inclusive). */
  validFrom?: string;
  /** ISO 8601 instant at which the rule ends (exclusive). */
  validUntil?: string;
  /**
   * Times of the week the rule is on, for an offer that comes back ("happy
   * hour, Monday to Friday from 17:00 to 19:00"). The rule applies when the
   * pricing moment is inside one of the windows, read as a clock on the wall
   * in `PriceOptions.timeZone` shows it. Outside of them its outcome is
   * `notValidNow`, as outside `validFrom` / `validUntil`; with both, both
   * have to hold.
   */
  hours?: readonly WeekHours[];
  target?: Target;
  /**
   * The most this rule takes off one cart, at least 1 ("20 % off, at most
   * 50.00" is rate 2000 and maxDiscount 5000). When the rule would take off
   * more, the cap is spread over the lines in proportion to what the rule
   * would have taken off each of them.
   */
  maxDiscount?: Minor;
}

/** One window of `hours`. A window without `days` is for every day. */
export interface WeekHours {
  /** The days the window starts on: 1 is Monday, 7 is Sunday. Default: every day. */
  days?: readonly number[];
  /** When it starts, as `HH:MM` from 00:00 to 23:59; that minute counts. Default: midnight. */
  from?: string;
  /**
   * When it ends, as `HH:MM`; that minute does not count. Default: the end of
   * the day. An end that is not after `from` is on the next day: Friday from
   * 22:00 until 02:00 ends on Saturday morning, and is still Friday's window.
   */
  until?: string;
}

/** A share off the line: 1000 basis points are 10 % off. */
export interface PercentOffRule extends RuleBase {
  kind: 'percentOff';
  rate: BasisPoints;
}

/** A fixed amount off every unit, never below zero. */
export interface AmountOffUnitRule extends RuleBase {
  kind: 'amountOffUnit';
  amount: Minor;
}

/** A unit price that depends on the quantity; the highest tier reached counts. */
export interface TieredPriceRule extends RuleBase {
  kind: 'tieredPrice';
  tiers: readonly { minQuantity: number; unitPrice: Minor }[];
}

/** For every `buy` paid units, `free` more units cost nothing ("3 for 2" is buy 2, free 1). */
export interface BuyXGetYRule extends RuleBase {
  kind: 'buyXGetY';
  buy: number;
  free: number;
  /**
   * The share that comes off the `free` units, 1 to 10000. Default 10000:
   * they cost nothing. With 5000 they cost half ("the second one at half
   * price" is buy 1, free 1, rate 5000).
   */
  rate?: BasisPoints;
}

/**
 * Mix and match: the units of the targeted lines are counted together, and
 * for every `groupSize` of them the `free` cheapest units of all cost nothing
 * ("3 for 2, cheapest free" is groupSize 3, free 1).
 */
export interface CheapestFreeRule extends RuleBase {
  kind: 'cheapestFree';
  groupSize: number;
  free: number;
  /**
   * The share that comes off the `free` units, 1 to 10000. Default 10000.
   * "Take 3, the cheapest at half price" is groupSize 3, free 1, rate 5000.
   */
  rate?: BasisPoints;
}

/**
 * A fixed price for a group: the units of the targeted lines are counted
 * together, and every `size` of them cost `price` together ("any 3 for
 * 10.00" is size 3, price 1000). The dearest units go into the groups; units
 * that do not fill a group keep their price.
 */
export interface BundlePriceRule extends RuleBase {
  kind: 'bundlePrice';
  size: number;
  price: Minor;
}

/**
 * A set with slots for a fixed price: one unit from every slot costs `price`
 * together ("one main, one side and one drink for 10.00" is three slots and
 * price 1000). A slot is a target that names skus, tags or both; a line
 * belongs to the first slot that matches it. With a `target`, only lines it
 * matches can fill a slot. The dearest units of each slot go into the sets,
 * and a set is only made while it costs less than its units do. A slot with a
 * `count` takes that many units per set ("one main and two sides").
 */
export interface BundleSlotsRule extends RuleBase {
  kind: 'bundleSlots';
  /** At least two slots; each needs at least one sku or tag. */
  slots: readonly Slot[];
  price: Minor;
}

/** One slot of a set: the lines that can fill it, and how many of their units a set takes. */
export interface Slot extends Target {
  /**
   * Units of this slot in one set, at least 1. Default 1. The units need not
   * be of one line: "two sides" can be fries and a salad.
   */
  count?: number;
}

/**
 * A gift with a purchase: for every `buy` units on the targeted lines, `free`
 * units on the `gift` lines cost nothing ("buy 2 bags of beans, get a mug
 * free" is buy 2, free 1, with the beans as `target` and the mug as `gift`).
 * The gift has to be a line of the cart; the rule does not add one. A line
 * that `gift` matches never counts towards `buy`.
 */
export interface GiftWithRule extends RuleBase {
  kind: 'giftWith';
  buy: number;
  /** The lines that can be the gift. Needs at least one sku or tag. */
  gift: Target;
  free: number;
  /**
   * The share that comes off the `free` gift units, 1 to 10000. Default
   * 10000: the gift costs nothing. With 5000 it costs half.
   */
  rate?: BasisPoints;
}

/**
 * A gift from an amount on: when the targeted lines together cost at least
 * `minAmount`, `free` units on the `gift` lines cost nothing ("spend 30.00 on
 * beans, get a mug free"). The amount is what those lines cost when the rule
 * runs, after the line rules before it and before any cart rule. The gift is
 * earned once, not once per `minAmount`. As with `giftWith`, the gift has to
 * be a line of the cart, and a line that `gift` matches never counts towards
 * the amount.
 */
export interface GiftFromAmountRule extends RuleBase {
  kind: 'giftFromAmount';
  minAmount: Minor;
  /** The lines that can be the gift. Needs at least one sku or tag. */
  gift: Target;
  free: number;
  /**
   * The share that comes off the `free` gift units, 1 to 10000. Default
   * 10000: the gift costs nothing. With 5000 it costs half.
   */
  rate?: BasisPoints;
}

/** What a cart rule can ask of the lines it targets before it applies. */
interface CartMinimum {
  /** What the targeted lines cost together when the rule runs, at least. */
  minAmount?: Minor;
  /**
   * The units on the targeted lines together, at least 1 ("any six bottles,
   * 10 % off" is minQuantity 6 with the bottles as `target`). Units are
   * counted whatever they cost, also the ones an earlier rule made free.
   * With `minAmount` too, both have to be reached.
   */
  minQuantity?: number;
}

/** A share off the targeted lines together, from a minimum amount or a number of units on. */
export interface CartPercentOffRule extends RuleBase, CartMinimum {
  kind: 'cartPercentOff';
  rate: BasisPoints;
}

/** A fixed amount off the targeted lines together, spread over them by their amounts. */
export interface CartAmountOffRule extends RuleBase, CartMinimum {
  kind: 'cartAmountOff';
  amount: Minor;
}

export type LineRule =
  | PercentOffRule
  | AmountOffUnitRule
  | TieredPriceRule
  | BuyXGetYRule
  | CheapestFreeRule
  | BundlePriceRule
  | BundleSlotsRule
  | GiftWithRule
  | GiftFromAmountRule;
export type CartRule = CartPercentOffRule | CartAmountOffRule;
export type Rule = LineRule | CartRule;

export interface PriceOptions {
  /** The moment the cart is priced at; decides which rules are valid. Default: now. */
  at?: Date;
  /**
   * The time zone the `hours` of a rule are read in: an IANA name such as
   * `Europe/Berlin`. Default `UTC`. It changes nothing for `validFrom` and
   * `validUntil`, which are instants.
   */
  timeZone?: string;
  /**
   * `exclusive`: prices are net and tax is added. `inclusive`: prices already
   * contain tax and the tax part is worked out of them. Default `exclusive`.
   */
  taxMode?: 'exclusive' | 'inclusive';
  /**
   * Where tax is rounded. `line`: each line's tax is rounded on its own.
   * `rate`: the lines of a rate are added up, their tax is rounded once and
   * then split over the lines, so the tax of a rate is exactly the rate
   * applied to its total. The two can differ by a few cents. Default `line`.
   */
  taxRounding?: 'line' | 'rate';
  /** Tax rate for lines that carry none. Default 0. */
  defaultTaxRate?: BasisPoints;
  /**
   * For a payment in cash where the smallest coin is larger than the smallest
   * unit: the quote also says what is `payable`, the total as a multiple of
   * `step` (5 for five cents). Lines, tax and `total` stay as they are.
   */
  cashRounding?: CashRounding;
}

export interface CashRounding {
  /** The smallest amount that can be paid, in minor units, at least 1. */
  step: number;
  /** Default `nearest`: the closer multiple, the upper one when both are equally far. */
  mode?: StepRounding;
}

export interface Adjustment {
  ruleId: string;
  /** What the rule took off this line, always more than zero. */
  amount: Minor;
}

export interface QuoteLine {
  sku: string;
  quantity: number;
  unitPrice: Minor;
  /** `unitPrice * quantity`, before any rule. */
  listAmount: Minor;
  adjustments: Adjustment[];
  discount: Minor;
  taxRate: BasisPoints;
  net: Minor;
  tax: Minor;
  gross: Minor;
}

export type RuleStatus =
  /** The rule took something off; `amount` says how much in total. */
  | 'applied'
  /** The pricing moment is outside `validFrom` / `validUntil`, or outside the rule's `hours`. */
  | 'notValidNow'
  /** No line matches the target, or the rule would not lower any matching line. */
  | 'noEffect'
  /**
   * A cart rule or a `giftFromAmount` rule whose `minAmount` was not reached,
   * or a cart rule whose `minQuantity` was not.
   */
  | 'belowMinimum'
  /** Left out because of an exclusive rule. */
  | 'blocked';

/** How far a rule that counts units is from its next step. */
export interface NextStep {
  /** Units to add until the rule's next step, at least 1. */
  units: number;
  /**
   * The line to add them to, for the rules that count every line on its own
   * (`tieredPrice`, `buyXGetY`): the line with the shortest way, the first in
   * cart order when two are equally near. Not set for the rules that count
   * their lines together, where a unit on any counted line moves the count.
   */
  sku?: string;
}

export interface RuleOutcome {
  ruleId: string;
  status: RuleStatus;
  amount: Minor;
  /**
   * Only with `belowMinimum`, when the amount was not reached: what the lines
   * the rule counts are short of its `minAmount`, at least 1. A cart rule that
   * is only short of its `minQuantity` has `next` instead, and one that is
   * short of both has both. It is the difference at the moment the rule ran,
   * so after the rules before it. That is enough for "4.20 more and you save
   * 5.00"; whether a certain item closes the gap is answered by pricing the
   * cart with it, since other rules may lower that item too.
   */
  missing?: Minor;
  /**
   * Only with `notValidNow`: the moment from which the rule is on, as an ISO
   * 8601 instant in UTC (`2026-12-21T16:00:00.000Z`). For a rule whose dates
   * have not begun it is `validFrom`; for a rule outside its `hours` it is
   * the start of the next window, to the minute, read in
   * `PriceOptions.timeZone`; with both it is the first moment both hold. Not
   * set for a rule that has ended, or whose hours do not come again before
   * its `validUntil`.
   *
   * It says when the rule is on, not that it will take something off then:
   * the cart is priced again at that moment.
   */
  startsAt?: string;
  /**
   * With every status but `notValidNow`: the moment from which the rule is
   * off, as an ISO 8601 instant in UTC. For a rule with `hours` it is the end
   * of the window the pricing moment is in, to the minute, read in
   * `PriceOptions.timeZone`; windows that touch or overlap count as one. For
   * a rule with a `validUntil` it is that; with both it is the one that comes
   * first. Not set for a rule that has neither, and for one without a
   * `validUntil` whose hours cover the whole week.
   *
   * It is about the rule's dates and hours only: a rule that is `blocked` or
   * has `noEffect` on this cart carries it too.
   */
  endsAt?: string;
  /**
   * Only with `applied` and `noEffect`, and only for the rules that count
   * units: how many more units bring the next step. That is the next tier of
   * `tieredPrice`, the next free units of `buyXGetY` and `cheapestFree`, the
   * next group of `bundlePrice` and the next gift of `giftWith`. A
   * `tieredPrice` line that is on the last tier has no next step.
   *
   * Also with `belowMinimum` for a cart rule that did not reach its
   * `minQuantity`: the units its lines are short of it.
   *
   * It is a count, not a promise of a lower price: a tier or a group only
   * applies while it makes the line cheaper, a gift has to be a line of the
   * cart, and a `maxDiscount` may already be used up. Price the cart with the
   * units added to see what they change.
   */
  next?: NextStep;
}

export interface Quote {
  lines: QuoteLine[];
  /** One entry per rule, in the order the rules were tried. */
  rules: RuleOutcome[];
  listTotal: Minor;
  discountTotal: Minor;
  netTotal: Minor;
  taxTotal: Minor;
  /** What the customer pays. */
  total: Minor;
  /** Tax per rate, lowest rate first; rates with no lines are not listed. */
  taxes: { rate: BasisPoints; net: Minor; tax: Minor }[];
  /**
   * Only with the option `cashRounding`: what is paid in cash, `total` as a
   * multiple of the step.
   */
  payable?: Minor;
  /**
   * Only with the option `cashRounding`: `payable - total`. Negative when the
   * customer pays less than `total`, 0 when `total` is a multiple of the step
   * already. It belongs to no line and no tax rate.
   */
  rounding?: Minor;
}
