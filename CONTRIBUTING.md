# Contributing

Thanks for looking. This is a small engine with a narrow job, so a few rules keep it that way.

## Setup

```sh
npm install
npm test          # type-check, build, run the tests
npm run lint      # Biome, lint rules only
npm run example   # price the café order in example/order.ts
```

Node 22 or newer. There are no runtime dependencies and none should be added; the development
dependencies are TypeScript, the Node types and Biome.

CI runs the linter and the tests on every pull request. The linter is Biome with its recommended
rules: one pinned package instead of a tree of plugins. `biome.jsonc` lists the one rule that is
off and why. If a rule is in the way of correct code, change the config in the same pull request
and say why, rather than silencing it on one line. The formatter is off; please keep to the style
of the file you edit (two spaces, single quotes, 100 columns).

## What a change needs

- **Tests.** Every rule kind and option has tests in `test/`. A fix comes with a test that fails
  without it.
- **Whole numbers only.** Amounts are minor units and rates are basis points. No floats, no
  fractions of a cent; divide with `divideRounded` or split with `allocate` from `src/money.ts`.
- **Quotes that add up.** `assertAddsUp` in `test/engine.test.ts` states what must hold for every
  quote: adjustments sum to the line's discount, net plus tax is gross, the rule outcomes sum to
  the discount total. Call it in new engine tests.
- **Any cart, any rules.** `test/mixed-rules.test.ts` prices carts from a generator with a fixed
  seed under every rule kind at once and checks what holds for any quote. A new rule kind goes
  into the generator in `test/carts.ts` (`makeRule`), a new option into `makeOptions` of the test
  file; the first test there fails until every kind is reached. A test there that counts what it
  saw (`leftOut > 100`) fails when a change to the generator stops producing the case, not when
  the engine is wrong: look at the generator first.
- **The nights the clocks change.** `test/clock-change-carts.test.ts` prices carts of the same
  generator within five hours of a change of the clocks, in five time zones, and compares
  `notValidNow`, `startsAt` and `endsAt` with a clock of its own: a table of each zone's offsets
  in 2026, not the runtime's time zone data. A change to `src/hours.ts` or to the dates of a rule
  has to keep it green; a zone or a year it does not know is a row in its table.
- **No state and no clock.** `price` is a function of its arguments. Tests pass `options.at`.
- **Refunds that add up.** `refund` reads a quote and nothing else. Whatever changes a quote line
  has to leave this true: the refunds of all units of a line are the line's net and tax
  (`test/refund.test.ts`). The same holds for the coins: with `cashRounding` and
  `refundedBefore`, the payouts of an order are the rounded sum of its refunds
  (`test/cash-refund.test.ts`).
- **A CHANGELOG entry** for anything a user of the package can see.

## Adding a rule kind

1. The type in `src/types.ts`, added to `LineRule` or `CartRule`.
2. The calculation in `src/engine.ts`, and the check in `checkRules`.
3. A row in the table in `src/validate.ts` – the compiler asks for it – so `validateRules` knows
   the fields. Then `npm run schema`: the JSON Schema is written from that table, and a test
   fails while `schema/rules.schema.json` is behind.
4. Tests, a row in the README table, a CHANGELOG entry.

A rule should explain itself in the quote: an adjustment on each line it changed and one outcome.
If a rule needs a business decision with more than one common reading (which units are free, where
rounding happens), write the choice into the README section "Decisions".

## What stays out

- Coupon codes, customer groups, usage limits: deciding which rules are on offer happens before
  `price` is called.
- Currency conversion and formatting.
- Country-specific tax logic beyond rates, inclusive / exclusive prices and where rounding happens.

## Reporting a wrong price

The most useful report is the call itself: lines, rules, options (with `at`), the quote you got
and the amount you expected. Rules and carts are plain data, so they paste well into an issue.
Please leave out real customer or order data.

The issue form "A wrong price" asks for exactly these. For a promotion that no rule kind can
describe there is a second form, "An offer the rules cannot express": the offer in the words a
customer reads, and one cart with what it should cost.
