# open-pricing-engine

[![CI](https://github.com/JenjohnsJohn/open-pricing-engine/actions/workflows/ci.yml/badge.svg)](https://github.com/JenjohnsJohn/open-pricing-engine/actions/workflows/ci.yml)

Prices a cart from declarative rules – discounts, quantity tiers, "3 for 2", cart offers and tax –
and says for every cent which rule it came from. Refunds of returned units are worked out from the
same quote. TypeScript, no runtime dependencies, no state.

> Status: not published to npm. The rule format may still change.

## Why

Pricing code tends to grow inside a checkout until nobody can say why an order cost what it did.
This engine keeps it in one pure function:

- **Rules are data.** A rule is a plain object, so it can live in a database or a JSON file and be
  edited without a release.
- **Whole numbers only.** Amounts are minor units (cents) and rates are basis points, so there is
  no floating-point drift and the lines always add up to the total.
- **Every amount has a reason.** Each line of the result lists the rules that changed it, and each
  rule reports whether it applied, was blocked, was outside its dates or missed its minimum.
- **The same input gives the same quote.** The pricing moment is an argument, so a quote can be
  reproduced later and tested without mocking a clock.

## Example

```ts
import { price, type CartLine, type Rule } from 'open-pricing-engine';

const cart: CartLine[] = [
  { sku: 'espresso', unitPrice: 280, quantity: 3, tags: ['drinks'], taxRate: 1900 },
  { sku: 'beans-250g', unitPrice: 1190, quantity: 5, tags: ['retail'], taxRate: 700 },
];

const rules: Rule[] = [
  { id: '3-for-2-espresso', kind: 'buyXGetY', buy: 2, free: 1, target: { skus: ['espresso'] } },
  { id: 'over-50-euro', kind: 'cartAmountOff', amount: 500, minAmount: 5000 },
];

const quote = price(cart, rules, { taxMode: 'inclusive' });

quote.total;                 // 6010
quote.lines[0].adjustments;  // [{ ruleId: '3-for-2-espresso', amount: 280 },
                             //  { ruleId: 'over-50-euro', amount: 43 }]
quote.rules;                 // [{ ruleId: '3-for-2-espresso', status: 'applied', amount: 280,
                             //    next: { units: 3, sku: 'espresso' } },
                             //  { ruleId: 'over-50-euro', status: 'applied', amount: 500 }]
```

The other 457 of the 500 are on the beans. `next` says that three more espressi bring the next
free one – more under [Close to an offer](#close-to-an-offer).

A longer order is in [`example/order.ts`](example/order.ts): seven lines and ten rules, among them
a bundle, a gift, a second muffin at half price, a happy hour and a gift card that the offers for
"everything" leave out. `npm run example` prices it
twice, on a Monday at 09:00 and at 17:30, and prints both receipts with the tax they contain, the
amount in cash, what every rule did and two refunds that are paid back in cash:

```sh
npm install
npm run example
```

```text
3 x espresso       8.40 EUR
      3-for-2-espresso   -2.80 EUR
      breakfast          -0.42 EUR
      happy-hour         -1.04 EUR
      over-50-euro       -0.32 EUR
...
Total 78.83 EUR (discounts 32.97 EUR)
  contains 0 % tax: 0.00 EUR on 20.00 EUR
  contains 7 % tax: 3.59 EUR on 51.42 EUR
  contains 19 % tax: 0.61 EUR on 3.21 EUR
  in cash: 78.85 EUR (rounding 0.02 EUR)
...
Refund for 2 x beans-250g: 18.25 EUR
  contains 7 % tax: 1.19 EUR on 17.06 EUR
  in cash: 18.25 EUR (rounding 0.00 EUR)
Refund for 1 more beans-250g: 9.12 EUR
  contains 7 % tax: 0.60 EUR on 8.52 EUR
  in cash: 9.10 EUR (rounding -0.02 EUR)
```

The second refund is given the total of the first as `refundedBefore`, so the two amounts in cash
are the rounded sum of the two refunds: 27.35 for 27.37 (see [Refunds](#refunds)).

The whole text of both receipts is in [`test/example.test.ts`](test/example.test.ts), so the
example is tested like the rest. The lines above are checked against it as well.

## Rules

| `kind` | What it does | Fields |
| --- | --- | --- |
| `percentOff` | A share off each targeted line | `rate` (basis points) |
| `amountOffUnit` | A fixed amount off every unit, never below zero | `amount` |
| `tieredPrice` | A unit price by quantity; the highest tier reached counts | `tiers: [{ minQuantity, unitPrice }]` |
| `buyXGetY` | For every `buy` paid units, `free` more cost nothing – or less, with a `rate` | `buy`, `free`, `rate?` |
| `cheapestFree` | Mix and match: for every `groupSize` units on the targeted lines together, the `free` cheapest units cost nothing | `groupSize`, `free`, `rate?` |
| `bundlePrice` | A fixed price for a group: every `size` units on the targeted lines together cost `price` | `size`, `price` |
| `bundleSlots` | A set with slots: one unit from every slot – or `count` units – costs `price` together | `slots: [{ skus?, tags?, count? }, …]`, `price` |
| `giftWith` | A gift with a purchase: for every `buy` units on the targeted lines, `free` units on the `gift` lines cost nothing | `buy`, `gift: { skus?, tags? }`, `free`, `rate?` |
| `giftFromAmount` | A gift from an amount on: when the targeted lines together cost at least `minAmount`, `free` units on the `gift` lines cost nothing | `minAmount`, `gift: { skus?, tags? }`, `free`, `rate?` |
| `cartPercentOff` | A share off the targeted lines together, from an amount or a number of units on | `rate`, `minAmount?`, `minQuantity?` |
| `cartAmountOff` | A fixed amount off the targeted lines together, from an amount or a number of units on | `amount`, `minAmount?`, `minQuantity?` |

Every rule also takes:

- `id` – required and unique; it is how the quote refers to the rule.
- `target` – `{ skus?, tags?, exceptSkus?, exceptTags? }`; a line matches when its sku is listed
  or it has one of the tags, unless it is one of the exceptions (see
  [Lines a rule leaves out](#lines-a-rule-leaves-out)). Without a target the rule is for every
  line.
- `priority` – higher goes first; equal priorities keep the order of the array.
- `exclusive` – the rule does not combine with others of its level (see below).
- `validFrom` / `validUntil` – ISO 8601 instants; the start counts, the end does not.
- `hours` – the times of the week the rule is on (see [Hours of the week](#hours-of-the-week)).
- `maxDiscount` – the most the rule takes off one cart, in minor units ("20 % off, at most 50.00";
  see [A cap on a rule](#a-cap-on-a-rule)).

## Rules from JSON

Rules are plain data, so they usually come from a file, a database or an admin form – places the
TypeScript types do not reach. `validateRules` checks such input and returns every problem with
the place it is in; `parseRules` returns the rules or throws one error that lists them all.

```ts
import { parseRules, validateRules } from 'open-pricing-engine';

validateRules([
  { id: 'spring', kind: 'percentOff', rate: 15000 },
  { id: 'spring', kind: 'cartAmountOff', amount: 500, minAmout: 5000 },
]);
// [
//   { path: 'rules[0].rate', message: 'must be at most 10000' },
//   { path: 'rules[1].minAmout', message: 'is not a known field' },
//   { path: 'rules[1].id', message: '"spring" is already used by rules[0]' },
// ]

const rules = parseRules(JSON.parse(text)); // Rule[], or a RuleFormatError with `.issues`
```

It reports wrong types, missing fields, numbers out of range, dates that are not dates, an end
before the start, ids used twice, a sku or a tag that one target lists and excepts, and fields
the rule kind does not have. `price` runs its own checks as before and stops at the first
problem; `validateRules` is for showing all of them to whoever edits the rules.

### A JSON Schema for the rules

`validateRules` runs where the package runs. For the places it does not – an editor that completes
and underlines a rules file, an admin form, a service in another language – the same checks exist
as a JSON Schema (draft 2020-12): `rulesSchema()` returns it, and `schema/rules.schema.json` is the
same thing as a file. Both come from the one table `validateRules` checks with, and a test fails
when the file is behind.

```ts
import { rulesSchema } from 'open-pricing-engine';

const schema = rulesSchema(); // hand it to any JSON Schema validator or form generator
```

In VS Code, a rules file gets completion and underlined mistakes with this in the settings:

```json
{
  "json.schemas": [
    {
      "fileMatch": ["rules.json"],
      "url": "https://raw.githubusercontent.com/JenjohnsJohn/open-pricing-engine/main/schema/rules.schema.json"
    }
  ]
}
```

The schema takes everything `validateRules` takes, and finds the same mistakes in a single field:
types, ranges, missing fields, unknown fields, a gift or a slot that names nothing. Five checks
are not in it, because a schema cannot compare two values or read a date the way the engine does:
an id used twice, an end before the start, a `cheapestFree` whose `free` is not less than
`groupSize`, a sku or a tag that one target lists and excepts, and a date that cannot be read. So
the schema is for early feedback, and `parseRules` still stands in front of `price`.

## How a cart is priced

1. Each line starts at `unitPrice * quantity`.
2. **Line rules** run in priority order. A rule works on what the earlier rules left of the line,
   so 10 % off after 1.00 off is 10 % of the reduced amount.
3. **Cart rules** run afterwards, on the amounts the line rules left. `minAmount` is compared with
   the sum of the targeted lines, `minQuantity` with their units ("any six bottles, 10 % off");
   with both, both have to be reached. The discount is spread over those lines in proportion to
   their amounts; leftover cents go to the lines that lost the largest fraction, so the parts add
   up to the discount exactly.
4. **Tax** is worked out per line from its discounted amount. With `taxMode: 'exclusive'` (default)
   prices are net and tax is added; with `'inclusive'` prices contain tax and the net part is taken
   out. Rounding is half up, per line – or once per rate with `taxRounding: 'rate'` (see
   [Tax rounding](#tax-rounding)).

`cheapestFree` is a line rule that looks at several lines at once: it counts the units of all
targeted lines, and the free units are the cheapest of the whole count, by what a unit costs
after the earlier rules. With six units and "3 for 2" the two cheapest of the six are free, not
the cheapest of each three; that is the reading that gives away least. Units that cost the same
are taken in cart order.

`bundlePrice` counts the same way and gives every full group of `size` units one price ("any 3
for 10.00"). The dearest units fill the groups, so the units left over are the cheapest ones and
keep their price. What the grouped units cost before, minus the bundle price, is the discount; it
is spread over their lines by amount. A group that would cost more than its units do now changes
nothing: a rule never raises a price.

`bundleSlots` is the menu deal ("one main, one side and one drink for 10.00"):

```ts
{
  id: 'menu',
  kind: 'bundleSlots',
  slots: [{ tags: ['main'] }, { tags: ['side'] }, { tags: ['drink'] }],
  price: 1000,
}
```

A slot says which lines can fill it, the way a target does, and has to name at least one sku or
tag. A set is one unit from every slot, so the slot with the fewest units decides how many sets a
cart can hold. In each slot the dearest units go into the sets and the cheapest are left over. The
sets are made from the top – the dearest unit of every slot first – and stop at the first set
whose units cost the price or less, so a second, cheaper lunch in the same cart is not made dearer
to fill a set. The discount is what the units in sets cost before, minus the price of the sets,
spread over their lines by amount. A line that matches two slots fills the first of them (see
[Decisions](#decisions)). With a `target`, only lines it matches can fill a slot.

A slot takes more than one unit per set with `count` ("one main and two sides for 10.00"):

```ts
{
  id: 'plate',
  kind: 'bundleSlots',
  slots: [{ tags: ['main'] }, { tags: ['side'], count: 2 }],
  price: 1000,
}
```

The two sides need not be the same: a burger at 8.00 with fries at 3.00 and slaw at 2.00 is one
set, and the 3.00 it saves are spread over the three lines. The slot holds a set for every full
`count` of its units, so five sides are two sets and one side is left over. The rest is as
before: the dearest units of the slot go first, across its lines, and the sets stop at the first
one whose units cost the price or less. Without `count` a slot takes one unit.

`giftWith` is a line rule with two sets of lines ("buy 2 bags of beans, get a mug free"):

```ts
{
  id: 'mug',
  kind: 'giftWith',
  buy: 2,
  free: 1,
  target: { skus: ['beans'] },
  gift: { skus: ['mug'] },
}
```

`target` says which units are bought and `gift` which lines can be free. The bought units are
counted together; every full `buy` earns `free` gift units, the cheapest gift units first, and
never more than the cart holds. The rule changes the gift lines only, so the adjustment is on the
mug and the beans keep their price. The gift has to be a line of the cart – the engine prices
carts, it does not fill them (see [Decisions](#decisions)). A line that `gift` matches never
counts as bought, so "buy any 2, get a mug free" is not earned by the mugs themselves.

`giftFromAmount` is the same gift, earned by an amount instead of a count ("spend 30.00 on beans,
get a mug free"):

```ts
{
  id: 'mug-from-30',
  kind: 'giftFromAmount',
  minAmount: 3000,
  free: 1,
  target: { skus: ['beans'] },
  gift: { skus: ['mug'] },
}
```

The amount is what the targeted lines cost at the moment the rule runs: after the line rules
before it, before any cart rule. Give the rule a higher `priority` to compare list prices
instead. The gift is earned once, however far the amount is passed. While the amount is not
reached the rule reports `belowMinimum`, so an app can tell "spend a little more" from "add the
mug" (`noEffect`), and `missing` says how much more (see
[Close to an offer](#close-to-an-offer)). Gift lines never count towards the amount.

Exclusive rules: an exclusive line rule is left out on a line that an earlier rule already
reduced, and once it has applied to a line, later line rules skip that line. Cart rules have the
same relation to each other. Line rules and cart rules do not block one another. For `giftWith`
and `giftFromAmount` this is about the gift lines: an exclusive rule on the bought lines does not
stop the gift, since the gift rule takes nothing off them. For `bundleSlots` it is about the lines
that fill a slot: a line an exclusive rule closed cannot go into a set.

### Half price instead of free

The four rules with `free` units take a `rate`: the share that comes off those units, in basis
points. Without it they cost nothing, which is a rate of 10000.

```ts
const rules: Rule[] = [
  // The second one at half price.
  { id: 'second-half', kind: 'buyXGetY', buy: 1, free: 1, rate: 5000 },
  // Take three pastries, the cheapest at half price.
  {
    id: 'pastries',
    kind: 'cheapestFree',
    groupSize: 3,
    free: 1,
    rate: 5000,
    target: { tags: ['pastry'] },
  },
  // Two bags of beans, and a mug is 25 % off.
  {
    id: 'mug',
    kind: 'giftWith',
    buy: 2,
    free: 1,
    rate: 2500,
    target: { skus: ['beans'] },
    gift: { skus: ['mug'] },
  },
];

price([{ sku: 'coffee', unitPrice: 350, quantity: 2 }], rules).lines[0]?.adjustments;
// [{ ruleId: 'second-half', amount: 175 }]
```

Nothing else about the rule changes. The same units are picked as without a rate – the cheapest
of a `cheapestFree` count, the cheapest gift units – and `next` counts the same steps. The amount
is the picked units' part of the line as the rules before left it, then the rate of that, each
rounded half up; a rate of 10000 gives exactly what the rule gives without one. `rate` is a
whole number from 1 to 10000. The other kinds do not take the field: a share off whole lines is
`percentOff`, and a group at a reduced price is `bundlePrice`.

### Lines a rule leaves out

"10 % off everything" rarely means everything: not the gift cards, not the bottle deposit. A
target can say so without listing every other product:

```ts
const rules: Rule[] = [
  {
    id: 'ten-off',
    kind: 'percentOff',
    rate: 1000,
    target: { exceptTags: ['voucher', 'deposit'] },
  },
];
const quote = price(
  [
    { sku: 'coffee', unitPrice: 300, quantity: 2, tags: ['drinks'] },
    { sku: 'cake', unitPrice: 450, quantity: 1, tags: ['food'] },
    { sku: 'gift-card', unitPrice: 2500, quantity: 1, tags: ['voucher'] },
    { sku: 'deposit', unitPrice: 25, quantity: 2, tags: ['drinks', 'deposit'] },
  ],
  rules,
);

quote.lines.map((line) => line.discount); // [60, 45, 0, 0]
quote.total;                              // 3495
```

`exceptSkus` and `exceptTags` take lines out of what the rest of the target matches: a line with
one of these skus, or with one of these tags, is not a line of the rule. An exception wins over
`skus` and `tags`, so `{ tags: ['drinks'], exceptTags: ['deposit'] }` is "the drinks, without
their deposit", and a target with nothing but exceptions is for every other line.

A line that is left out is not there for the rule at all. It does not count towards a
`minAmount` or a `minQuantity`, gets no share of a cart discount, is not counted by `cheapestFree`
or `bundlePrice` and cannot be their free or grouped unit, and an `exclusive` rule does not close
it for later rules. The `gift` of a gift rule and the slots of `bundleSlots` take the same two
fields ("any mug from the gift shelf, not the gold one"); they still have to name at least one sku
or tag.

A sku in `skus` and in `exceptSkus` of the same target is a mistake in one of the two lists – the
exception wins, so the listed sku never gets the offer – and the same goes for a tag in `tags` and
in `exceptTags`. `validateRules` reports it at the exception:

```ts
validateRules([
  {
    id: 'drinks',
    kind: 'percentOff',
    rate: 1000,
    target: { skus: ['coffee', 'cola'], exceptSkus: ['cola'] },
  },
]);
// [
//   {
//     path: 'rules[0].target.exceptSkus[0]',
//     message: '"cola" is also in skus, and the exception wins: take it out of one of the two',
//   },
// ]
```

It compares names within one list pair only: `{ skus: ['cola'], exceptTags: ['deposit'] }` is
fine, since whether the cola carries that tag is a fact about the cart. `price` does not make the
check; there the exception wins without a word, as before.

### A cap on a rule

`maxDiscount` limits what one rule takes off one cart:

```ts
{ id: 'welcome', kind: 'percentOff', rate: 2000, maxDiscount: 5000 } // 20 % off, at most 50.00
```

Below the cap the rule works as without it. Above it, a line rule splits the cap over the lines
by what it would have taken off each of them – the same largest-remainder split the cart
discounts use – so no line gets more off than without the cap, and the parts add up to the cap to
the cent. A laptop at 900.00 and a phone at 300.00 with the rule above would get 180.00 and 60.00
off; with the cap they get 37.50 and 12.50. The outcome stays `applied` and its `amount` is what
was taken off, so a capped rule shows as an amount equal to its `maxDiscount`.

The cap works on every kind: on `giftWith` it limits what a gift may be worth, on `bundleSlots`
how much a cart can save through sets, on a cart rule it is one more upper limit next to `amount`
or `rate`. It says nothing about when a rule applies – `minAmount`, dates and `exclusive` work as
before, and the rules after a capped one work on what it left.

### Hours of the week

`validFrom` and `validUntil` say when an offer starts and ends. `hours` is for the offer that
comes back every week:

```ts
{
  id: 'happy-hour',
  kind: 'percentOff',
  rate: 2000,
  target: { tags: ['drinks'] },
  hours: [
    { days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' }, // Monday to Friday
    { days: [6], from: '15:00', until: '18:00' },             // Saturday
  ],
}
```

The rule is on when the pricing moment is inside one of the windows. Days are numbers, 1 for
Monday to 7 for Sunday; times are `HH:MM` from 00:00 to 23:59. `from` counts and `until` does not,
so 17:00 to 19:00 is on at 18:59 and off at 19:00. A window can leave things out:

| Window | Is on |
| --- | --- |
| `{ days: [7] }` | all of Sunday |
| `{ from: '12:00', until: '14:00' }` | every day at lunch |
| `{ days: [1], from: '18:00' }` | Monday from 18:00 to the end of the day |
| `{ until: '06:00' }` | every day from midnight to 06:00 |
| `{ days: [5], from: '22:00', until: '02:00' }` | Friday 22:00 to Saturday 02:00 |

The last one ends before it starts, so its end is on the next day. Such a window belongs to the
day it starts on: Friday's night is on at 01:00 on Saturday and off at 01:00 on Friday. A window
with the same `from` and `until` is 24 hours from that time.

The hours are read as a clock on the wall shows them, in the time zone of the option `timeZone`
– an IANA name such as `Europe/Berlin`; without the option it is UTC. A shop passes its own zone,
not the customer's:

```ts
price(lines, rules, { at: new Date(), timeZone: 'Europe/Berlin' });
```

Outside its hours a rule reports `notValidNow` and takes nothing off, exactly as outside its
dates; a rule with dates and hours needs both. Nothing else changes for it: an `exclusive` rule
that is off blocks nothing.

A rule that is off also says from when it is on, as `startsAt`. Here `lines` and `rules` are
the order and the rules of [`example/order.ts`](example/order.ts):

```ts
const quote = price(lines, rules, {
  at: new Date('2026-12-21T09:00:00+01:00'), // a Monday morning
  timeZone: 'Europe/Berlin',
});
quote.rules.find((outcome) => outcome.ruleId === 'happy-hour');
// { ruleId: 'happy-hour', status: 'notValidNow', amount: 0, startsAt: '2026-12-21T16:00:00.000Z' }
```

That is 17:00 in Berlin, written as an instant in UTC, so the shop can show "happy hour from
17:00" in whatever zone and words it likes ([`example/order.ts`](example/order.ts) prints
`on from Mon 17:00`). For a rule outside its hours it is the start of the next window, to the
minute; for a rule whose dates have not begun it is `validFrom`; with both it is the first moment
both hold. A rule that has ended has no `startsAt`, and neither has one whose hours do not come
again before its `validUntil`. It says when the rule is on, not what it will take off then:
price the cart at that moment for the amounts.

A rule that is on says until when, as `endsAt`:

```ts
const quote = price(lines, rules, {
  at: new Date('2026-12-21T17:30:00+01:00'), // the same Monday, in the happy hour
  timeZone: 'Europe/Berlin',
});
quote.rules.find((outcome) => outcome.ruleId === 'happy-hour');
// { ruleId: 'happy-hour', status: 'applied', amount: 104, endsAt: '2026-12-21T18:00:00.000Z' }
```

That is 19:00 in Berlin, enough for "happy hour until 19:00" (the example prints
`until Mon 19:00`). For a rule with `hours` it is the end of the window the pricing moment is in,
to the minute; two windows that touch or overlap are one stretch, so 17:00 to 19:00 and 19:00 to
21:00 end at 21:00. For a rule with a `validUntil` it is that, and with both it is the one that
comes first. Every rule that is not `notValidNow` carries it, also one that is `blocked` or has
`noEffect` on this cart: it is about the rule's dates and hours, not about the cart. A rule
without `hours` and `validUntil` has no `endsAt`, and neither has one whose hours cover the whole
week and that has no `validUntil`.

## Options

```ts
price(lines, rules, {
  at: new Date('2026-12-21T09:00:00+01:00'), // the pricing moment; default: now
  timeZone: 'Europe/Berlin',                 // where the `hours` of a rule are read; default 'UTC'
  taxMode: 'inclusive',                      // 'exclusive' (default) | 'inclusive'
  taxRounding: 'rate',                       // 'line' (default) | 'rate'
  defaultTaxRate: 1900,                      // for lines without a taxRate; default 0
  cashRounding: { step: 5 },                 // adds `payable` and `rounding`; default: none
});
```

### Tax rounding

Three rolls at 0.99 net with 19 % tax:

| `taxRounding` | How | Tax |
| --- | --- | --- |
| `'line'` | 0.99 × 19 % = 0.1881 → 0.19, three times | 0.57 |
| `'rate'` | 2.97 × 19 % = 0.5643 → 0.56, once | 0.56 |

With `'rate'` the lines of each tax rate are added up, the tax of that sum is rounded once, and
the result is split over the lines in proportion to their amounts (the same largest-remainder
split the cart discounts use). So `taxes` shows exactly the rate applied to its total, and every
line still carries its own net, tax and gross. With `taxMode: 'inclusive'` the total does not
change between the two; only the split into net and tax does.

Which one fits depends on where the numbers go: a document that prints one tax amount per rate
reads naturally with `'rate'`, while `'line'` keeps every line independent of the rest of the
cart, which is simpler when single lines are refunded later. What a tax authority expects is
outside this package.

### Cash rounding

Where the smallest coin is five cents, a total of 11.22 is paid as 11.20 in cash and as 11.22 by
card. `cashRounding` puts both into one quote:

```ts
const quote = price(lines, rules, { cashRounding: { step: 5 } });
quote.total;     // 1122 – the lines and their tax, as without the option
quote.payable;   // 1120 – what the till asks for
quote.rounding;  // -2   – payable - total, for its own row on the receipt
```

`step` is the smallest amount that can be paid, in minor units. `mode` is `'nearest'` (default),
`'down'` or `'up'`; with `'nearest'` an amount exactly between two multiples goes up, which can
only happen with an even step (85 becomes 90 at step 10).

The rounding is taken from the finished total and touches nothing else: no line, no tax amount and
no rule outcome changes, and the invariants below hold for `total` as before. It is a difference
between what is owed and what the coins allow, so it has no tax rate. Price the cart without the
option, or ignore the two fields, when the customer pays by card after all.

`roundToStep(amount, step, mode?)` is the same rounding on its own, for an amount that does not
come from a quote. A refund paid out in cash has its own option, so that several refunds of one
order add up to what was paid: see [Refunds](#refunds).

## The quote

```ts
interface Quote {
  lines: QuoteLine[];      // sku, quantity, unitPrice, listAmount, adjustments, discount,
                           // taxRate, net, tax, gross
  rules: RuleOutcome[];    // one per rule: applied | notValidNow | noEffect | belowMinimum | blocked
                           // with its amount; below a `minAmount` also `missing`,
                           // for a rule that counts units also `next`,
                           // for a rule that is off also `startsAt`,
                           // for a rule that is on and has an end also `endsAt`
  listTotal: number;
  discountTotal: number;
  netTotal: number;
  taxTotal: number;
  total: number;           // what the customer pays
  taxes: { rate: number; net: number; tax: number }[];
  payable?: number;        // only with `cashRounding`: the total as it is paid in cash
  rounding?: number;       // only with `cashRounding`: payable - total
}
```

These always hold, and the tests check them on every priced cart:

- a line's adjustments add up to its `discount`, and `net + tax = gross`;
- the amounts of all rule outcomes add up to `discountTotal`;
- `total = netTotal + taxTotal`, and `taxes` adds up to `taxTotal`.

[`test/mixed-rules.test.ts`](test/mixed-rules.test.ts) checks them, and a few more, on 600 carts
from a generator with a fixed seed: every rule kind mixed, with priorities, exclusive rules, caps
and rates, targets with exceptions, minimum quantities, dates and hours, under both tax modes
and both ways of rounding tax. Among the others: a rule's amount is what its adjustments on the
lines add up to and never more than its `maxDiscount`, an exclusive rule is alone among the
rules of its level, pricing changes neither the cart nor the rules, and returning every unit of
a quote in two parts gives back its total. Three of them compare the engine with a second, short
reading of the rules that is written in the test: a rule takes nothing off a line its target
leaves out, a cart rule is `belowMinimum` exactly when its lines are short of the amount or the
units (with the `missing` and `next` that say by how much), and a rule outside its dates or
hours is `notValidNow` and leaves the quote as it is without that rule. One more hands the
quote's own answer back to the engine: priced again at a rule's `startsAt` or `endsAt` the rule
has turned, a millisecond earlier it has not, and neither at eight moments on the way there.

### Close to an offer

A rule that did not reach its `minAmount` reports `belowMinimum` and how much is missing:

```ts
const rules: Rule[] = [{ id: 'over-30', kind: 'cartAmountOff', amount: 500, minAmount: 3000 }];
const quote = price([{ sku: 'beans', unitPrice: 1190, quantity: 2 }], rules);

quote.rules; // [{ ruleId: 'over-30', status: 'belowMinimum', amount: 0, missing: 620 }]
```

That is the number behind "6.20 more and you save 5.00". `cartPercentOff`, `cartAmountOff` and
`giftFromAmount` report it; no other status carries the field. `missing` is counted the way the
rule counts: over the lines it targets (for a gift rule without the gift lines), at the moment the
rule ran. So it comes after the rules before it – with 10 % off the beans, the cart above is at
21.42 and 8.58 are missing. For the same reason it is not a promise about a certain item: a
product at 6.20 that another rule lowers leaves the cart short again. To know whether an item
closes the gap, price the cart with it.

The rules that count units say how many more bring their next step:

```ts
const rules: Rule[] = [
  { id: '3for2', kind: 'buyXGetY', buy: 2, free: 1 },
  { id: 'mix', kind: 'cheapestFree', groupSize: 4, free: 1, target: { tags: ['drinks'] } },
];
const quote = price(
  [
    { sku: 'coffee', unitPrice: 350, quantity: 2, tags: ['drinks'] },
    { sku: 'tea', unitPrice: 300, quantity: 1, tags: ['drinks'] },
  ],
  rules,
);

quote.rules;
// [{ ruleId: '3for2', status: 'noEffect', amount: 0, next: { units: 1, sku: 'coffee' } },
//  { ruleId: 'mix', status: 'noEffect', amount: 0, next: { units: 1 } }]
```

"One more coffee and one is free", "one more drink and the cheapest is free". The step is the
next tier of `tieredPrice`, the next free units of `buyXGetY` and `cheapestFree`, the next group of
`bundlePrice` and the next gift of `giftWith`. An outcome has `next` when the rule ran (`applied`
or `noEffect`), so a rule that already gave something points at its following step.

- `tieredPrice` and `buyXGetY` count every line on its own. `next` is the line with the shortest
  way and names it in `sku`; of two lines equally near, the first of the cart. A line on the last
  tier has no next step.
- `cheapestFree`, `bundlePrice` and `giftWith` count their lines together, so there is no `sku`: a
  unit on any line the rule counts moves it. For `giftWith` those are the bought lines.
- A `giftWith` rule whose earned gifts are not all in the cart has no `next`. What is missing
  there is the gift, and "buy two more" would be the wrong thing to say.
- Lines an exclusive rule closed are not counted, as the rule does not count them either.
- `bundleSlots` has no `next`: what a set is short of is a slot, not a number of units.

Like `missing`, it is a count and not a promise. A tier or a group applies only while it makes
the line cheaper, and a `maxDiscount` may be used up. Price the cart with the units added to
show what they save.

A cart rule with a `minQuantity` counts units too, and says how many are missing:

```ts
const rules: Rule[] = [
  {
    id: 'six-bottles',
    kind: 'cartPercentOff',
    rate: 1000,
    minQuantity: 6,
    target: { tags: ['wine'] },
  },
];
const quote = price(
  [
    { sku: 'red', unitPrice: 900, quantity: 2, tags: ['wine'] },
    { sku: 'white', unitPrice: 750, quantity: 3, tags: ['wine'] },
  ],
  rules,
);

quote.rules; // [{ ruleId: 'six-bottles', status: 'belowMinimum', amount: 0, next: { units: 1 } }]
```

"One more bottle and you save 10 %." The units are those of the lines the rule targets, counted
together and whatever they cost: a bottle that a "3 for 2" made free is still a bottle. Here
`next` comes with `belowMinimum`, and it has no `sku`. A rule with `minAmount` and `minQuantity`
that is short of both reports `missing` and `next`; short of one, only that one. Once the minimum
is reached there is no further step: twelve bottles get the same 10 % as six.

Invalid input (fractions of a cent, a quantity below one, a rate above 100 %, a date that does not
parse, the same rule id twice) throws a `PricingError` instead of producing a quote.

A quote is plain data. Stored with the order, it is all that [`refund`](#refunds) needs later.

## Refunds

`refund` says what a customer gets back for returned units of a priced cart:

```ts
import { price, refund, type Rule } from 'open-pricing-engine';

const rules: Rule[] = [
  { id: '3-for-2', kind: 'buyXGetY', buy: 2, free: 1, target: { skus: ['espresso'] } },
  { id: 'over-20', kind: 'cartAmountOff', amount: 200, minAmount: 2000 },
];
const quote = price(
  [
    { sku: 'espresso', unitPrice: 280, quantity: 3, taxRate: 1900 },
    { sku: 'beans-250g', unitPrice: 1190, quantity: 2, taxRate: 700 },
  ],
  rules,
  { taxMode: 'inclusive' },
);                             // total 2740

const back = refund(quote, [
  { line: 0, quantity: 1 },    // one espresso
  { line: 1, quantity: 1 },    // one bag of beans
]);

back.total;   // 1284
back.lines;   // [{ line: 0, sku: 'espresso', quantity: 1, taxRate: 1900,
              //    net: 146, tax: 28, gross: 174 },
              //  { line: 1, sku: 'beans-250g', quantity: 1, taxRate: 700,
              //    net: 1037, tax: 73, gross: 1110 }]
back.taxes;   // [{ rate: 700, net: 1037, tax: 73 }, { rate: 1900, net: 146, tax: 28 }]
```

A unit comes back at what it cost in the quote: the net and the tax of its line, after every rule,
divided evenly over the units of the line. The three espressi cost 5.22 together, so one of them
is 1.74 – not the 2.80 of the menu, and not nothing because one of the three was free. `line` is
the position in `quote.lines`, since a sku can be on two lines.

Amounts that do not divide evenly are the reason for `returnedBefore`. When units of a line were
refunded earlier, say how many:

```ts
refund(quote, [{ line: 0, quantity: 1 }]).lines[0];                    // net 146, tax 28
refund(quote, [{ line: 0, quantity: 1, returnedBefore: 1 }]).lines[0]; // net 147, tax 27
refund(quote, [{ line: 0, quantity: 1, returnedBefore: 2 }]).lines[0]; // net 146, tax 28
```

The three add up to the line's net of 4.39 and its tax of 0.83. Without `returnedBefore` every
call would start at the first unit, and three returns of one unit would give back 4.38 net. With
it, the refunds of a line add up to exactly what the line cost, however the returns are split,
and returning everything gives back `quote.total`. The tests check that for both tax modes and
both ways of rounding tax.

An order that was paid in cash is paid back in cash, and the coins have to add up as well. The
coffees and the cake below cost 11.22 and were paid as 11.20. Rounded one by one, the three
refunds would be 3.50, 3.50 and 4.25 – five cents more than the customer paid. With
`cashRounding` and the total of the earlier refunds, each refund says what is handed back:

```ts
const cashRounding = { step: 5 };
const quote = price(
  [
    { sku: 'coffee', unitPrice: 349, quantity: 2 },
    { sku: 'cake', unitPrice: 424, quantity: 1 },
  ],
  [],
  { cashRounding },
);                             // total 1122, payable 1120

const first = refund(quote, [{ line: 0, quantity: 1 }], { cashRounding });
// total 349, payable 350, rounding 1
const second = refund(quote, [{ line: 0, quantity: 1, returnedBefore: 1 }], {
  cashRounding,
  refundedBefore: 349,         // first.total
});
// total 349, payable 350, rounding 1
const third = refund(quote, [{ line: 1, quantity: 1 }], {
  cashRounding,
  refundedBefore: 698,         // first.total + second.total
});
// total 424, payable 420, rounding -4
```

`payable` is what the refunds of the order come to in cash after this one, less what they came to
before it: 3.50, then 7.00 for 6.98, then 11.20 for 11.22. So the payouts of an order are always
the rounded sum of its refunds, and `quote.payable` once everything is back. One payout can
differ from its own total by almost a step, and a very small one can be nothing (3 cents after 3
cents, at step 5, are paid as 5 and 0). `refundedBefore` is the sum of the earlier `total`s, not
of what was handed out; like `returnedBefore` it comes from the order. More than the quote's
total throws. Lines, tax and `total` are the same with and without the option, so the books do
not see the coins.

`refund` reads the quote and nothing else, so keep the quote with the order – the rules of that
day may be gone when the parcel comes back. More units than a line has, a line twice in one call
or a position the quote does not have throw a `PricingError`.

What it does not do is take an offer back. The customer above who returns one espresso keeps two,
and two cost 5.60 on the menu; a shop that wants the "3 for 2" undone prices the cart that is kept
and refunds the difference of the two totals:

```ts
const kept = price(keptLines, rules, { at: orderedAt, taxMode: 'inclusive' });
const back = quote.total - kept.total;   // 0 here: two espressi and the beans cost 27.40 as well
```

Which of the two is right is a question for the shop's terms, not for the engine (see
[Decisions](#decisions)).

## Decisions

- **Tax is rounded per line unless asked otherwise.** Per line is the default because a line's
  tax then depends on nothing but that line, which is what a refund of a single line needs.
  `taxRounding: 'rate'` rounds once per rate instead and still writes the result back to the
  lines, so the invariants above hold in both modes.
- **A tier is a ceiling.** `tieredPrice` never raises a line that another rule already brought
  below the tier price.
- **Cart discounts are written back to the lines.** There is no separate "order discount" row:
  tax per rate and partial refunds both need to know which line a discount belongs to.
- **A gift is a line of the cart.** `giftWith` and `giftFromAmount` make a gift line free; they
  never add one. A quote with a line the customer did not put there would have to invent a
  quantity, a tax rate and stock. When the gift is missing the rule reports `noEffect`, which is
  what an app needs to offer it ("add a mug, it is free with your beans").
- **A gift from an amount is earned once.** "Spend 30.00, get a mug" does not become two mugs at
  60.00. An offer that repeats is a count of units and belongs to `giftWith`; for steps by
  amount, write one rule per step.
- **A line fills one slot, the first that matches.** A shake tagged as side and as drink is a side
  when the side slot comes first. Trying every way to spread such lines over the slots could find
  one more set now and then, but nobody could predict the quote from the rule. To let a line fill
  either slot, decide its slot before pricing and tag it accordingly.
- **A rate goes on the units that would be free.** "The cheapest at half price" reduces the
  cheapest unit of the count and "the second at half price" one unit of the line, so a rule with a
  rate never gives more than the same rule without one. An offer that reduces the dearest unit
  instead is not covered.
- **A cap is per rule and per cart, never per line or unit.** "At most 50.00 off" is a promise
  about the order, so `maxDiscount` counts everything the rule takes off in one call of `price`.
  A limit per unit is already there: `amountOffUnit` and `tieredPrice` say what one unit gets.
- **A refund is a share of what was paid.** `refund` gives a returned unit its even share of the
  line, offers included, and does not ask whether the cart that is kept would still have earned
  them. That answer never needs the rules again, never turns negative and adds up to the total.
  Undoing an offer is a second pricing of the kept cart, which `price` already does; the engine
  does not pick between the two.
- **Cash refunds are rounded as a running sum.** A refund in cash is the rounded sum of the
  refunds so far, less the rounded sum before it – the way the units of a line are cut. Rounding
  each refund on its own is closer to its own amount, but three returns could then pay out more
  than the customer paid, or less. The price is that one payout can be off by almost a step.
- **Hours are wall-clock time in one zone per call.** A happy hour is a promise about the clock
  in the shop, so `hours` are not instants and carry no offset; the zone comes with the call and
  the runtime's time zone data follows daylight saving time. The default is UTC, not the zone of
  the machine, because a quote must not depend on where the server happens to run.
- **A night belongs to the day it starts on.** "Friday 22:00 to 02:00" is what a rule sheet says,
  so the engine reads it that way and no rule has to be split at midnight.
- **No currency field.** The engine never converts or formats; it works in the minor units of
  whatever one currency the cart is in.
- **A number of units is a condition of a cart rule, not a rule kind.** "Any six bottles, 10 %
  off" needs the units of several lines counted together and a share off all of them. The rules
  that count units together (`cheapestFree`, `bundlePrice`) give a price for a group, and
  `tieredPrice` counts every line on its own, so neither says it. `minQuantity` sits next to
  `minAmount` because it is the same question – is the cart big enough? – asked in units.
- **An exception wins.** A line that `exceptSkus` or `exceptTags` names is out, whatever `skus`
  and `tags` say. The other order – a listed sku beats an exception – would make "the drinks
  without the deposit, but with this one deposit" possible, and would make every exception
  depend on a second list. Exceptions are for the things that must never get the offer, so the
  short list is the one that decides.
- **An unknown field is an error.** A mistyped `minAmount` would otherwise be dropped silently
  and the offer would apply to every cart. `validateRules` reports fields a rule kind does not
  have instead of ignoring them.

## Limits

- One currency per cart; currencies without two decimals work as long as amounts are given in
  their smallest unit.
- No customer-specific rules, usage limits per customer or coupon codes: decide which rules are
  on offer before calling `price`, and pass only those.
- A target names lines by sku and tag, and leaves them out the same way. "Everything that is not
  reduced already" or "every line under 5.00" is not a target; tag such lines before pricing, or
  use `exclusive` for the first of the two.
- `maxDiscount` is a limit for one rule in one cart. A limit over several rules together ("no
  more than 30 % off in total") or over several orders of a customer is not covered.
- `giftFromAmount` compares amounts as the cart is priced: net amounts when prices are net,
  gross amounts with `taxMode: 'inclusive'`. It does not convert between the two.
- `bundleSlots` takes a fixed number of units per slot. "One main and up to two sides", or a
  set whose price depends on what fills it, is not covered. Two slots with the same target are
  not one slot with `count: 2`: every matching line fills the first of them.
- `refund` knows the units of a line as equal: it cannot say which of three espressi was the free
  one. It also does not remember earlier refunds; `returnedBefore` comes from the order.
- `cashRounding` rounds one total. It does not know how a customer pays. Refunds in cash add up
  to the rounded payment when each call of `refund` gets `cashRounding` and `refundedBefore`;
  refunds rounded on their own with `roundToStep` can differ from it by a few cents, and so can
  refunds made with another step or mode than the payment. Whether cash is rounded at all, and
  to which side, is a rule of the country, not of this package.
- `hours` know the week, not the calendar: no public holidays, no "first Monday of the month", no
  exceptions for single dates. Use `validFrom` / `validUntil` for a date, or pass only the rules
  that are on. When the clocks change, a local time that is skipped never comes and one that
  comes twice is on both times: a window from 02:00 to 03:00 is not on at all on the night the
  clocks go forward in Berlin, and on for two hours on the night they go back
  (`test/clock-change.test.ts`). `startsAt` follows that: a window that starts in the skipped
  hour starts when the hour is over, and one that lies inside it is named a week later. It looks
  15 days ahead, which is enough for every window of a week. `endsAt` follows it too: a window
  over the skipped hour ends an hour of real time earlier, one over the hour that comes twice an
  hour later (`test/ends-at.test.ts`). Whole carts are priced on those nights as well, in five
  time zones, against a table of offsets that is written out in the test
  (`test/clock-change-carts.test.ts`).
- Tax rules are not legal advice: rates and rounding requirements differ by country.

## Roadmap

Nothing is planned right now. A wrong price or an offer the rules cannot express is worth an
issue – the call that shows it is the most useful report.

## Development

```sh
npm install
npm test        # type-check, build, run the tests (Node's own test runner)
npm run lint    # Biome, lint rules only
npm run schema  # write schema/rules.schema.json again after changing a rule kind
```

Node 22 or newer. Issues and pull requests are welcome.

The values printed in the first block of [Example](#example) and under
[Rules from JSON](#rules-from-json), [Half price instead of free](#half-price-instead-of-free),
[Lines a rule leaves out](#lines-a-rule-leaves-out), [A cap on a rule](#a-cap-on-a-rule),
[Hours of the week](#hours-of-the-week), [Tax rounding](#tax-rounding),
[Cash rounding](#cash-rounding), [Close to an offer](#close-to-an-offer) and [Refunds](#refunds)
are read from this file by [`test/readme.test.ts`](test/readme.test.ts) and compared with what
the engine answers, and the receipt under [Example](#example) by
[`test/example.test.ts`](test/example.test.ts). The same file holds the examples in the prose of
[How a cart is priced](#how-a-cart-is-priced) – "3 for 2" over six units, the burger with fries
and slaw, the mug – against the engine, with carts of its own where the text names no prices.
The block under [The quote](#the-quote) is compared with `src/types.ts`: the fields of a quote,
of a line and of a rule outcome, and the statuses, are the ones the types have, and a priced
quote has them. The long paragraph below that block describes `test/mixed-rules.test.ts` and is
not checked against it; the schema block is not checked yet either.

## Licence

MIT
