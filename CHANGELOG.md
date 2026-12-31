# Changelog

## 0.23.0 – 2026-12-31

- `refund` takes options: `refund(quote, returned, { cashRounding, refundedBefore })`. With
  `cashRounding` the refund also says what is `payable` in cash and the `rounding`, as a quote
  does. `refundedBefore` is the sum of the `total`s of the earlier refunds of the quote.
- The amount in cash is the rounded sum of the refunds after this one, less the rounded sum
  before it. The payouts of an order therefore add up to the rounded sum of its refunds, and to
  `quote.payable` once everything is back – however the returns are split. Rounded one by one
  with `roundToStep`, three refunds of an order of 11.22 that was paid as 11.20 came to 11.25.
- One payout can differ from its own `total` by almost a step, and a very small one can be 0.
  `payable` is never negative and always a multiple of the step.
- `refundedBefore` is checked with or without `cashRounding`: it has to be a whole number of at
  least 0, and together with the refund it must not be more than `quote.total`; otherwise a
  `PricingError`. A wrong `cashRounding` throws as it does in `price`.
- A call without options answers as before: no `payable`, no `rounding`, same lines and totals.
- New type `RefundOptions`; `Refund` has the two optional fields.

## 0.22.0 – 2026-12-30

- `RuleOutcome.endsAt`: a rule that is on says from when it is off, as an ISO 8601 instant in
  UTC. For a rule with `hours` it is the end of the window the pricing moment is in, to the
  minute, read in the option `timeZone`; for a rule with a `validUntil` it is that; with both it
  is the one that comes first. That is enough for "happy hour until 19:00" and "offer ends on
  Sunday" without reading the rule a second time in the shop.
- Windows that touch or overlap are one stretch: 17:00 to 19:00 and 19:00 to 21:00 end at 21:00.
- Every outcome that is not `notValidNow` carries it – `applied`, `noEffect`, `belowMinimum` and
  `blocked` – since it is about the rule's dates and hours, not about the cart. A rule without
  `hours` and `validUntil` has none, and neither has one without a `validUntil` whose hours cover
  the whole week.
- When the clocks change, the answer is the first minute at which the rule would not apply: a
  window over the skipped hour ends an hour of real time earlier, one over the hour that comes
  twice an hour later.
- Nothing else in a quote changes: statuses, amounts, lines and totals are as before. Code that
  compares a whole outcome of a rule with `hours` or a `validUntil` with `deepEqual` sees the new
  field.
- The example prints it: `happy-hour  applied (until Mon 19:00)`.

## 0.21.0 – 2026-12-30

- `RuleOutcome.startsAt`: a rule that is `notValidNow` says from when it is on, as an ISO 8601
  instant in UTC (`2026-12-21T16:00:00.000Z`). For a rule outside its `hours` it is the start of
  the next window, to the minute, read in the option `timeZone`; for a rule whose dates have not
  begun it is `validFrom`; with both it is the first moment both hold. That is enough for "happy
  hour from 17:00" without reading the rule's windows a second time in the shop.
- A rule that has ended has no `startsAt`, and neither has one whose hours do not come again
  before its `validUntil`.
- When the clocks change, the answer is the first minute at which the rule would apply: a window
  that starts in the skipped hour starts when the hour is over, one that lies inside it comes a
  week later, and in the hour that comes twice the first time counts.
- Nothing else in a quote changes: statuses, amounts, lines and totals are as before. Code that
  compares a whole `notValidNow` outcome with `deepEqual` sees the new field.
- The example prints it: `happy-hour  notValidNow (on from Mon 17:00)`.

## 0.20.0 – 2026-12-26

- `validateRules` reports a sku that is in `skus` and in `exceptSkus` of one target, and a tag
  that is in `tags` and in `exceptTags`: the exception wins, so the listed name never matches a
  line and one of the two entries is a mistake. The issue is at the exception
  (`rules[0].target.exceptSkus[1]`), once for every name, and names the other list. A `gift` and
  the slots of `bundleSlots` are checked the same way.
- `parseRules` throws for such a rule list, since it throws for every issue. A list that 0.19.0
  took and that has such a pair is turned down now; take the name out of one of the two lists.
- `price` is unchanged: it does not make the check, and the exception wins there as before. The
  JSON Schema is unchanged in what it takes – a schema cannot compare two lists – and says so
  in its description.

## 0.19.0 – 2026-12-26

- `exceptSkus` and `exceptTags` on a target: lines the rule leaves out although the rest of the
  target matches them. "10 % off everything except gift cards and the deposit" is
  `{ kind: 'percentOff', rate: 1000, target: { exceptTags: ['voucher', 'deposit'] } }`. An
  exception wins over `skus` and `tags`; a target with nothing but exceptions is for every other
  line.
- A line that is left out does not count towards `minAmount` or `minQuantity`, gets no share of
  a cart discount and is not counted or picked by the rules that count units together.
- The `gift` of `giftWith` and `giftFromAmount` and the slots of `bundleSlots` take the two
  fields as well. Exceptions alone do not name a gift or a slot: at least one sku or tag is
  still needed.
- `validateRules` and the JSON Schema know both fields wherever `skus` and `tags` are. `price`
  throws a `PricingError` for an exception list that is not a list.
- Rules without the two fields are priced as before.

## 0.18.0 – 2026-12-25

- `minQuantity` on the two cart rules, `cartPercentOff` and `cartAmountOff`: the units the
  targeted lines need together before the rule applies. "Any six bottles, 10 % off" is
  `{ kind: 'cartPercentOff', rate: 1000, minQuantity: 6, target: { tags: ['wine'] } }`. Units
  count whatever they cost, also the ones an earlier rule made free. With `minAmount` too, both
  have to be reached.
- A rule that is short of its `minQuantity` reports `belowMinimum` with `next: { units }`, the
  units that are missing. Short of its `minAmount` it reports `missing`, as before; short of
  both, both fields.
- `validateRules` and the JSON Schema know the field on these two kinds and report it on the
  others. `price` throws a `PricingError` for a value that is not a whole number of at least 1.
- Rules without `minQuantity` are priced as before. Code that reads `next` only on `applied`
  and `noEffect` outcomes sees it on `belowMinimum` now, for rules that use the new field.

## 0.17.0 – 2026-12-25

- `rate` on the four rules with `free` units – `buyXGetY`, `cheapestFree`, `giftWith` and
  `giftFromAmount`: the share that comes off those units, in basis points from 1 to 10000. "The
  second one at half price" is `{ kind: 'buyXGetY', buy: 1, free: 1, rate: 5000 }`, "take three,
  the cheapest at half price" is `{ kind: 'cheapestFree', groupSize: 3, free: 1, rate: 5000 }`,
  and a gift rule with a rate gives the gift at a reduced price.
- The units are picked as before and `next` counts the same steps. The amount is the picked
  units' part of the line, then the rate of it, each rounded half up.
- Without `rate` the units cost nothing, as before, and a rate of 10000 gives the same quote.
- `validateRules` and the JSON Schema know the field on these four kinds and report it on the
  others. `price` throws a `PricingError` for a rate that is not a whole number from 1 to 10000.

## 0.16.0 – 2026-12-24

- A rule can have `hours`: the times of the week it is on, for an offer that comes back ("happy
  hour, Monday to Friday from 17:00 to 19:00" is `{ days: [1, 2, 3, 4, 5], from: '17:00',
  until: '19:00' }`). Days are 1 (Monday) to 7 (Sunday); `from` counts, `until` does not. A window
  without `days` is for every day, without `from` it starts at midnight, without `until` it runs
  to the end of the day. An `until` that is not after `from` is on the next day, and the window
  belongs to the day it starts on.
- Option `timeZone` (an IANA name, default `UTC`): the zone the hours are read in. The runtime's
  time zone data is used, so daylight saving time is followed. A name the runtime does not know
  throws a `PricingError`.
- Outside its hours a rule reports `notValidNow`, as outside `validFrom` / `validUntil`. With
  both, both have to hold.
- `validateRules` and the JSON Schema know the field. `price` throws a `PricingError` for hours
  it cannot read. New type `WeekHours`. Rules without `hours` are priced as before.

## 0.15.0 – 2026-12-24

- Option `cashRounding: { step, mode? }` for a payment in cash where the smallest coin is larger
  than the smallest unit. The quote then also has `payable`, the total as a multiple of `step`
  (11.22 is 11.20 at step 5), and `rounding`, the difference `payable - total`. `mode` is
  `'nearest'` (default; halfway goes up), `'down'` or `'up'`.
- Lines, tax, rule outcomes and `total` are the same with and without the option; the rounding
  belongs to no line and no tax rate. Without the option a quote has neither field.
- `roundToStep(amount, step, mode?)` is exported for amounts that do not come from a quote, such
  as a refund paid out in cash.
- New types: `CashRounding`, `StepRounding`. A step that is not a whole number of at least 1, or
  an unknown mode, throws a `PricingError`.

## 0.14.0 – 2026-12-24

- A slot of `bundleSlots` can have a `count`: the units of the slot that one set takes ("one main
  and two sides for 10.00" is `{ tags: ['side'], count: 2 }`). The units can come from different
  lines, the dearest of the slot first, and the slot holds a set for every full `count` of its
  units. A set is still only made while its units cost more than the price. Without `count` a
  slot takes one unit, as before.
- `validateRules` and the JSON Schema know the field: a whole number of at least 1, on a slot
  only. `price` throws a `PricingError` for anything else.
- New type `Slot` (a `Target` with `count`); `BundleSlotsRule.slots` is a list of them. Rules
  written for 0.13.0 are priced as before.

## 0.13.0 – 2026-12-23

- `refund(quote, returned)`: what a customer gets back for returned units of a priced cart. A
  unit comes back at what it cost in the quote – the net and tax of its line after every rule,
  divided evenly over the line's units. The result has the lines, the totals and tax per rate.
- `returnedBefore` on a returned line says how many of its units were refunded earlier. With it
  the refunds of a line add up to exactly what the line cost, however the returns are split, and
  returning everything gives back `quote.total`.
- `refund` does not take offers back; for that, price the cart that is kept and refund the
  difference. The README section "Refunds" has both.
- New types: `ReturnedUnits`, `Refund`, `RefundLine`. `price` and the rule format are unchanged.

## 0.12.0 – 2026-12-23

- A rule outcome can carry `next`: how many more units bring the rule's next step, for "one more
  and one is free". It is there for the rules that count units, when the rule ran (`applied` or
  `noEffect`): the next tier of `tieredPrice`, the next free units of `buyXGetY` and
  `cheapestFree`, the next group of `bundlePrice`, the next gift of `giftWith`.
- `tieredPrice` and `buyXGetY` count every line on its own: `next` is `{ units, sku }` for the
  line that is nearest, the first of the cart when two are equally near. The rules that count
  their lines together report `{ units }`.
- No `next` on the last tier, for a `giftWith` rule whose earned gifts are not all in the cart
  (the gift is what is missing there), and for `bundleSlots`.
- Code that compares a whole outcome with `{ ruleId, status, amount }` sees the new field on
  these rules. Nothing else in a quote changes.

## 0.11.0 – 2026-12-23

- A rule outcome with the status `belowMinimum` now carries `missing`: what the lines the rule
  counts are short of its `minAmount`. A checkout can say "4.20 more and you save 5.00" without
  doing the rule's sum again. It is there for `cartPercentOff`, `cartAmountOff` and
  `giftFromAmount`, and it is the difference at the moment the rule ran, after the rules before
  it. Other outcomes do not have the field.

## 0.10.0 – 2026-12-22

- `maxDiscount` on every rule: the most the rule takes off one cart ("20 % off, at most 50.00").
  When a line rule would take off more, the cap is split over the lines by what the rule would
  have taken off each of them, and the parts add up to the cap exactly. On a cart rule it is an
  upper limit next to `amount` or `rate`. The outcome stays `applied` with the capped amount.
- `validateRules` and the JSON Schema know the field: a whole number of at least 1.

## 0.9.0 – 2026-12-21

- `bundleSlots`: a set with slots for a fixed price. One unit from every slot costs `price`
  together ("one main, one side and one drink for 10.00"). The dearest units of each slot go into
  the sets; sets are made from the top and stop at the first one that would cost more than its
  units do. A line fills the first slot that matches it.
- `validateRules` and the JSON Schema know the new kind: at least two slots, each naming a sku or
  a tag.

## 0.8.0 – 2026-12-21

- `rulesSchema()` returns the rule list as a JSON Schema (draft 2020-12), for editors, forms and
  services in other languages. It is built from the table `validateRules` checks with, so the two
  agree on every field: types, ranges, required and unknown fields.
- The same schema is in the package as `schema/rules.schema.json` (also importable as
  `open-pricing-engine/rules.schema.json`). `npm run schema` writes it; a test fails when it is
  behind the table.
- Not in the schema, and still checked by `validateRules`: ids used twice, an end before the
  start, `cheapestFree.free` against `groupSize`, and whether a date can be read.

## 0.7.0 – 2026-12-21

- `giftFromAmount`: a gift from an amount on. When the targeted lines together cost at least
  `minAmount`, `free` units on the `gift` lines cost nothing ("spend 30.00 on beans, get a mug
  free"). The amount is what the lines cost when the rule runs; the gift is earned once; while
  the amount is not reached the rule reports `belowMinimum`.
- `validateRules` knows the new kind.

## 0.6.0 – 2026-12-21

- `giftWith`: a gift with a purchase. For every `buy` units on the targeted lines, `free` units on
  the `gift` lines cost nothing ("buy 2 bags of beans, get a mug free"). The gift has to be a line
  of the cart; the cheapest gift units are the free ones, and a line that can be the gift never
  counts as bought.
- `validateRules` knows the new kind and reports a `gift` that names no sku and no tag.

## 0.5.0 – 2026-12-21

- `bundlePrice`: a fixed price for a group. The units of the targeted lines are counted together
  and every `size` of them cost `price` together ("any 3 for 10.00"). The dearest units fill the
  groups; units left over keep their price, and a group never costs more than its units did.

## 0.4.0 – 2026-12-21

- `validateRules(input)` checks a rule list that came from JSON and returns every problem with
  its path (`rules[1].tiers[0].minQuantity`): wrong types, missing fields, numbers out of range,
  dates, ids used twice, and fields the rule kind does not have. It never throws.
- `parseRules(input)` returns the rules or throws a `RuleFormatError` (a `PricingError`) that
  lists all problems and carries them as `issues`.

## 0.3.0 – 2026-12-21

- `cheapestFree`: a mix-and-match rule. The units of the targeted lines are counted together and
  for every `groupSize` units the `free` cheapest units of all cost nothing ("3 for 2, cheapest
  free"). It runs with the line rules, so priority and `exclusive` work as for any of them.

## 0.2.0 – 2026-12-21

- `taxRounding: 'rate'` rounds tax once per rate instead of once per line. The tax of a rate is
  then exactly the rate applied to the total of its lines; it is split back over the lines, so
  every line still has its own net, tax and gross. The default, `'line'`, is unchanged.

## 0.1.0 – 2026-12-21

- First version: `price(lines, rules, options)` with `percentOff`, `amountOffUnit`,
  `tieredPrice`, `buyXGetY`, `cartPercentOff` and `cartAmountOff`; targets by sku or tag,
  priority, exclusive rules, validity dates; tax exclusive or inclusive; a quote that lists the
  adjustments per line and one outcome per rule.
