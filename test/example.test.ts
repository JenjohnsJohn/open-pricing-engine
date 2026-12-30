import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { cart, receipt, rules } from '../example/order.js';
import { parseRules, price, validateRules } from '../src/index.js';

// The text `npm run example` prints. A change to the engine that moves a cent of the example
// shows up here, and the example cannot stop working without a test failing.
const morning = [
  '3 x espresso       8.40 EUR',
  '      3-for-2-espresso   -2.80 EUR',
  '      breakfast          -0.42 EUR',
  '      over-50-euro       -0.40 EUR',
  '2 x croissant      6.40 EUR',
  '      breakfast          -0.71 EUR',
  '      over-50-euro       -0.44 EUR',
  '5 x beans-250g    59.50 EUR',
  '      beans-volume       -10.00 EUR',
  '      over-50-euro       -3.81 EUR',
  '1 x mug            9.00 EUR',
  '      mug-with-beans     -9.00 EUR',
  '1 x cookie         2.50 EUR',
  '      cookie-from-10     -2.50 EUR',
  '2 x muffin         6.00 EUR',
  '      muffin-2nd-half    -1.50 EUR',
  '      over-50-euro       -0.35 EUR',
  '1 x gift-card     20.00 EUR',
  '',
  'Total 79.87 EUR (discounts 31.93 EUR)',
  '  contains 0 % tax: 0.00 EUR on 20.00 EUR',
  '  contains 7 % tax: 3.60 EUR on 51.49 EUR',
  '  contains 19 % tax: 0.76 EUR on 4.02 EUR',
  '  in cash: 79.85 EUR (rounding -0.02 EUR)',
  '',
  'Rules:',
  '  3-for-2-espresso   applied (next step: 3 more espresso)',
  '  beans-volume       applied',
  '  breakfast          applied',
  '  muffin-2nd-half    applied (next step: 2 more muffin)',
  '  mug-with-beans     applied (next step: 5 more units)',
  '  cookie-from-10     applied',
  '  summer-2026        notValidNow',
  '  happy-hour         notValidNow (on from Mon 17:00)',
  '  over-80-euro       belowMinimum (15.13 EUR missing)',
  '  over-50-euro       applied',
  '',
  'Refund for 2 x beans-250g: 18.28 EUR',
  '  contains 7 % tax: 1.20 EUR on 17.08 EUR',
].join('\n');

const happyHour = [
  '3 x espresso       8.40 EUR',
  '      3-for-2-espresso   -2.80 EUR',
  '      breakfast          -0.42 EUR',
  '      happy-hour         -1.04 EUR',
  '      over-50-euro       -0.32 EUR',
  '2 x croissant      6.40 EUR',
  '      breakfast          -0.71 EUR',
  '      over-50-euro       -0.45 EUR',
  '5 x beans-250g    59.50 EUR',
  '      beans-volume       -10.00 EUR',
  '      over-50-euro       -3.88 EUR',
  '1 x mug            9.00 EUR',
  '      mug-with-beans     -9.00 EUR',
  '1 x cookie         2.50 EUR',
  '      cookie-from-10     -2.50 EUR',
  '2 x muffin         6.00 EUR',
  '      muffin-2nd-half    -1.50 EUR',
  '      over-50-euro       -0.35 EUR',
  '1 x gift-card     20.00 EUR',
  '',
  'Total 78.83 EUR (discounts 32.97 EUR)',
  '  contains 0 % tax: 0.00 EUR on 20.00 EUR',
  '  contains 7 % tax: 3.59 EUR on 51.42 EUR',
  '  contains 19 % tax: 0.61 EUR on 3.21 EUR',
  '  in cash: 78.85 EUR (rounding 0.02 EUR)',
  '',
  'Rules:',
  '  3-for-2-espresso   applied (next step: 3 more espresso)',
  '  beans-volume       applied',
  '  breakfast          applied',
  '  muffin-2nd-half    applied (next step: 2 more muffin)',
  '  mug-with-beans     applied (next step: 5 more units)',
  '  cookie-from-10     applied',
  '  summer-2026        notValidNow',
  '  happy-hour         applied (until Mon 19:00)',
  '  over-80-euro       belowMinimum (16.17 EUR missing)',
  '  over-50-euro       applied',
  '',
  'Refund for 2 x beans-250g: 18.25 EUR',
  '  contains 7 % tax: 1.19 EUR on 17.06 EUR',
].join('\n');

const options = { taxMode: 'inclusive', timeZone: 'Europe/Berlin' } as const;

const statusOf = (at: string): string | undefined =>
  price(cart, rules, { ...options, at: new Date(at) }).rules.find(
    (outcome) => outcome.ruleId === 'happy-hour',
  )?.status;

describe('the example', () => {
  test('a Monday morning', () => {
    assert.equal(receipt(new Date('2026-12-21T09:00:00+01:00')), morning);
  });

  test('the same order in the happy hour', () => {
    assert.equal(receipt(new Date('2026-12-21T17:30:00+01:00')), happyHour);
  });

  test('the moment is what counts, not how it is written', () => {
    assert.equal(receipt(new Date('2026-12-21T16:30:00Z')), happyHour);
  });

  test('the happy hour starts at 17:00 and is over at 19:00, Berlin time', () => {
    assert.equal(statusOf('2026-12-21T16:59:00+01:00'), 'notValidNow');
    assert.equal(statusOf('2026-12-21T17:00:00+01:00'), 'applied');
    assert.equal(statusOf('2026-12-21T18:59:00+01:00'), 'applied');
    assert.equal(statusOf('2026-12-21T19:00:00+01:00'), 'notValidNow');
  });

  test('in the morning the happy hour says that it starts at 17:00, as the README shows', () => {
    const quote = price(cart, rules, { ...options, at: new Date('2026-12-21T09:00:00+01:00') });
    assert.deepEqual(
      quote.rules.find((outcome) => outcome.ruleId === 'happy-hour'),
      {
        ruleId: 'happy-hour',
        status: 'notValidNow',
        amount: 0,
        startsAt: '2026-12-21T16:00:00.000Z',
      },
    );
  });

  test('in the happy hour it says that it is over at 19:00, as the README shows', () => {
    const quote = price(cart, rules, { ...options, at: new Date('2026-12-21T17:30:00+01:00') });
    assert.deepEqual(
      quote.rules.find((outcome) => outcome.ruleId === 'happy-hour'),
      {
        ruleId: 'happy-hour',
        status: 'applied',
        amount: 104,
        endsAt: '2026-12-21T18:00:00.000Z',
      },
    );
  });

  test('in summer the summer offer says when it ends', () => {
    const quote = price(cart, rules, { ...options, at: new Date('2026-07-06T12:00:00Z') });
    const summer = quote.rules.find((outcome) => outcome.ruleId === 'summer-2026');
    assert.equal(summer?.status, 'applied');
    assert.equal(summer?.endsAt, '2026-08-31T22:00:00.000Z');
  });

  test('no happy hour on a Saturday', () => {
    assert.equal(statusOf('2026-12-26T17:30:00+01:00'), 'notValidNow');
  });

  test('in summer the shop clock is two hours ahead of UTC', () => {
    assert.equal(statusOf('2026-07-06T15:30:00Z'), 'applied');
    assert.equal(statusOf('2026-07-06T17:30:00Z'), 'notValidNow');
  });

  test('the gift card gets no discount and counts towards no minimum', () => {
    const withoutCard = cart.filter((line) => line.sku !== 'gift-card');
    assert.equal(withoutCard.length, cart.length - 1);
    // A winter morning, the happy hour, and a summer day with 10 % off everything else.
    const moments = [
      '2026-12-21T09:00:00+01:00',
      '2026-12-21T17:30:00+01:00',
      '2026-07-06T10:00:00Z',
    ];
    for (const at of moments) {
      const quote = price(cart, rules, { ...options, at: new Date(at) });
      const without = price(withoutCard, rules, { ...options, at: new Date(at) });
      const card = quote.lines.find((line) => line.sku === 'gift-card');
      assert.deepEqual(card?.adjustments, []);
      assert.equal(card?.gross, 2000);
      // Every other line and every rule is as in the order without the card.
      assert.deepEqual(
        quote.lines.filter((line) => line.sku !== 'gift-card'),
        without.lines,
      );
      assert.deepEqual(quote.rules, without.rules);
      assert.equal(quote.total, without.total + 2000);
    }
  });

  test('with the gift card counted, the order would be over 80.00', () => {
    // The same rule with a target that leaves nothing out.
    const counted = rules.map((rule) =>
      rule.id === 'over-80-euro' ? { ...rule, target: {} } : rule,
    );
    const quote = price(cart, counted, { ...options, at: new Date('2026-12-21T09:00:00+01:00') });
    assert.equal(quote.rules.find((o) => o.ruleId === 'over-80-euro')?.status, 'applied');
  });

  test('the rules pass validateRules and survive a trip through JSON', () => {
    assert.deepEqual(validateRules(rules), []);
    assert.deepEqual(parseRules(JSON.parse(JSON.stringify(rules))), rules);
  });

  test('every rule id is on the receipt once', () => {
    const listed = morning.slice(morning.indexOf('Rules:')).split('\n').slice(1, rules.length + 1);
    assert.deepEqual(
      listed.map((line) => line.trim().split(' ')[0]),
      rules.map((rule) => rule.id),
    );
  });

  test('the lines of the receipt add up to its total', () => {
    for (const at of ['2026-12-21T09:00:00+01:00', '2026-12-21T17:30:00+01:00']) {
      const quote = price(cart, rules, { ...options, at: new Date(at) });
      const gross = quote.lines.reduce((sum, line) => sum + line.gross, 0);
      assert.equal(gross, quote.total);
      assert.equal(quote.listTotal - quote.discountTotal, quote.total);
    }
  });
});
