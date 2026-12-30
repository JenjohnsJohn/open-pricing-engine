import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  price,
  PricingError,
  validateRules,
  type CartLine,
  type Rule,
  type WeekHours,
} from '../src/index.js';

const beer: CartLine = { sku: 'beer', unitPrice: 500, quantity: 2, tags: ['drinks'] };

const withHours = (hours: readonly WeekHours[], more: Partial<Rule> = {}): Rule =>
  ({ id: 'happy', kind: 'percentOff', rate: 2000, hours, ...more }) as Rule;

/** The status of a rule with these hours at a moment; UTC unless a zone is given. */
const statusAt = (hours: readonly WeekHours[], at: string, timeZone?: string): string => {
  const options = timeZone === undefined ? { at: new Date(at) } : { at: new Date(at), timeZone };
  const quote = price([beer], [withHours(hours)], options);
  return quote.rules[0]?.status ?? '';
};

// 2026-06-15 is a Monday, 2026-06-19 a Friday, 2026-06-21 a Sunday.
describe('hours', () => {
  const weekdayEvening: WeekHours[] = [{ days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' }];

  test('a rule applies inside its window', () => {
    const quote = price([beer], [withHours(weekdayEvening)], {
      at: new Date('2026-06-15T17:30:00Z'),
    });
    assert.deepEqual(quote.rules, [
      { ruleId: 'happy', status: 'applied', amount: 200, endsAt: '2026-06-15T19:00:00.000Z' },
    ]);
    assert.equal(quote.total, 800);
  });

  test('outside of it the rule is reported as notValidNow and takes nothing off', () => {
    const quote = price([beer], [withHours(weekdayEvening)], {
      at: new Date('2026-06-15T16:59:00Z'),
    });
    assert.deepEqual(quote.rules, [
      { ruleId: 'happy', status: 'notValidNow', amount: 0, startsAt: '2026-06-15T17:00:00.000Z' },
    ]);
    assert.equal(quote.total, 1000);
  });

  test('the first minute counts, the last one does not', () => {
    assert.equal(statusAt(weekdayEvening, '2026-06-15T17:00:00Z'), 'applied');
    assert.equal(statusAt(weekdayEvening, '2026-06-15T18:59:59Z'), 'applied');
    assert.equal(statusAt(weekdayEvening, '2026-06-15T19:00:00Z'), 'notValidNow');
  });

  test('the day has to be one of the days', () => {
    assert.equal(statusAt(weekdayEvening, '2026-06-19T17:30:00Z'), 'applied'); // Friday
    assert.equal(statusAt(weekdayEvening, '2026-06-20T17:30:00Z'), 'notValidNow'); // Saturday
    assert.equal(statusAt(weekdayEvening, '2026-06-21T17:30:00Z'), 'notValidNow'); // Sunday
  });

  test('7 is Sunday and 1 is Monday', () => {
    assert.equal(statusAt([{ days: [7] }], '2026-06-21T12:00:00Z'), 'applied');
    assert.equal(statusAt([{ days: [7] }], '2026-06-22T00:00:00Z'), 'notValidNow');
    assert.equal(statusAt([{ days: [1] }], '2026-06-22T00:00:00Z'), 'applied');
    assert.equal(statusAt([{ days: [1] }], '2026-06-21T23:59:00Z'), 'notValidNow');
  });

  test('a window without days is for every day', () => {
    const lunch: WeekHours[] = [{ from: '12:00', until: '14:00' }];
    for (let day = 15; day <= 21; day++) {
      assert.equal(statusAt(lunch, `2026-06-${day}T13:00:00Z`), 'applied');
      assert.equal(statusAt(lunch, `2026-06-${day}T14:00:00Z`), 'notValidNow');
    }
  });

  test('without from a window starts at midnight, without until it runs to the end of the day', () => {
    assert.equal(statusAt([{ until: '06:00' }], '2026-06-15T00:00:00Z'), 'applied');
    assert.equal(statusAt([{ until: '06:00' }], '2026-06-15T06:00:00Z'), 'notValidNow');
    assert.equal(statusAt([{ from: '22:00' }], '2026-06-15T23:59:59Z'), 'applied');
    assert.equal(statusAt([{ from: '22:00' }], '2026-06-16T00:00:00Z'), 'notValidNow');
    assert.equal(statusAt([{ from: '22:00' }], '2026-06-15T21:59:00Z'), 'notValidNow');
  });

  test('a window that ends before it starts runs into the next day and stays the first day\'s', () => {
    const fridayNight: WeekHours[] = [{ days: [5], from: '22:00', until: '02:00' }];
    assert.equal(statusAt(fridayNight, '2026-06-19T21:59:00Z'), 'notValidNow');
    assert.equal(statusAt(fridayNight, '2026-06-19T22:00:00Z'), 'applied');
    assert.equal(statusAt(fridayNight, '2026-06-20T01:59:00Z'), 'applied'); // Saturday morning
    assert.equal(statusAt(fridayNight, '2026-06-20T02:00:00Z'), 'notValidNow');
    assert.equal(statusAt(fridayNight, '2026-06-20T22:30:00Z'), 'notValidNow'); // Saturday night
    assert.equal(statusAt(fridayNight, '2026-06-19T01:00:00Z'), 'notValidNow'); // Friday morning
  });

  test('a Sunday night window reaches into Monday', () => {
    const sundayNight: WeekHours[] = [{ days: [7], from: '23:00', until: '01:00' }];
    assert.equal(statusAt(sundayNight, '2026-06-22T00:30:00Z'), 'applied');
    assert.equal(statusAt(sundayNight, '2026-06-21T00:30:00Z'), 'notValidNow');
  });

  test('until midnight is the end of the day', () => {
    const evening: WeekHours[] = [{ days: [1], from: '18:00', until: '00:00' }];
    assert.equal(statusAt(evening, '2026-06-15T23:59:00Z'), 'applied');
    assert.equal(statusAt(evening, '2026-06-16T00:00:00Z'), 'notValidNow');
  });

  test('the same start and end is a full day from that time', () => {
    const fromSix: WeekHours[] = [{ days: [1], from: '06:00', until: '06:00' }];
    assert.equal(statusAt(fromSix, '2026-06-15T05:59:00Z'), 'notValidNow');
    assert.equal(statusAt(fromSix, '2026-06-15T06:00:00Z'), 'applied');
    assert.equal(statusAt(fromSix, '2026-06-16T05:59:00Z'), 'applied');
    assert.equal(statusAt(fromSix, '2026-06-16T06:00:00Z'), 'notValidNow');
  });

  test('one window that fits is enough', () => {
    const two: WeekHours[] = [
      { days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' },
      { days: [6, 7], from: '15:00', until: '18:00' },
    ];
    assert.equal(statusAt(two, '2026-06-20T15:30:00Z'), 'applied');
    assert.equal(statusAt(two, '2026-06-20T18:30:00Z'), 'notValidNow');
    assert.equal(statusAt(two, '2026-06-15T18:30:00Z'), 'applied');
  });

  test('the hours are read in the time zone of the options', () => {
    // 15:30 UTC is 17:30 in Berlin in summer and 16:30 in winter.
    assert.equal(statusAt(weekdayEvening, '2026-06-15T15:30:00Z', 'Europe/Berlin'), 'applied');
    assert.equal(statusAt(weekdayEvening, '2026-06-15T15:30:00Z'), 'notValidNow');
    assert.equal(statusAt(weekdayEvening, '2026-12-14T15:30:00Z', 'Europe/Berlin'), 'notValidNow');
    assert.equal(statusAt(weekdayEvening, '2026-12-14T16:30:00Z', 'Europe/Berlin'), 'applied');
  });

  test('the day is the day in that time zone', () => {
    // Sunday 23:30 UTC is Monday 08:30 in Tokyo and Sunday 16:30 in Los Angeles.
    const monday: WeekHours[] = [{ days: [1] }];
    assert.equal(statusAt(monday, '2026-06-21T23:30:00Z', 'Asia/Tokyo'), 'applied');
    assert.equal(statusAt(monday, '2026-06-21T23:30:00Z', 'UTC'), 'notValidNow');
    assert.equal(statusAt(monday, '2026-06-22T05:00:00Z', 'America/Los_Angeles'), 'notValidNow');
  });

  test('hours and dates both have to hold', () => {
    const june = { validFrom: '2026-06-01T00:00:00Z', validUntil: '2026-07-01T00:00:00Z' };
    const rule = withHours(weekdayEvening, june);
    const status = (at: string): string =>
      price([beer], [rule], { at: new Date(at) }).rules[0]?.status ?? '';
    assert.equal(status('2026-06-15T17:30:00Z'), 'applied');
    assert.equal(status('2026-06-15T12:00:00Z'), 'notValidNow');
    assert.equal(status('2026-07-06T17:30:00Z'), 'notValidNow'); // a Monday in July
  });

  test('a cart rule has hours too', () => {
    const rule: Rule = { id: 'late', kind: 'cartAmountOff', amount: 100, hours: [{ from: '22:00' }] };
    const late = price([beer], [rule], { at: new Date('2026-06-15T22:10:00Z') });
    const early = price([beer], [rule], { at: new Date('2026-06-15T20:10:00Z') });
    assert.equal(late.total, 900);
    assert.deepEqual(early.rules, [
      { ruleId: 'late', status: 'notValidNow', amount: 0, startsAt: '2026-06-15T22:00:00.000Z' },
    ]);
  });

  test('a rule without hours does not care about the time zone', () => {
    const rule: Rule = { id: 'always', kind: 'percentOff', rate: 1000 };
    const at = new Date('2026-06-15T03:00:00Z');
    assert.deepEqual(price([beer], [rule], { at, timeZone: 'Asia/Tokyo' }), price([beer], [rule], { at }));
  });

  test('a rule that is off does not block or close anything', () => {
    const rules: Rule[] = [
      withHours(weekdayEvening, { exclusive: true }),
      { id: 'always', kind: 'percentOff', rate: 1000 },
    ];
    const quote = price([beer], rules, { at: new Date('2026-06-15T12:00:00Z') });
    assert.deepEqual(quote.rules.map((r) => r.status), ['notValidNow', 'applied']);
    assert.equal(quote.total, 900);
  });

  test('a time zone the runtime does not know throws, with and without hours', () => {
    const at = new Date('2026-06-15T12:00:00Z');
    assert.throws(() => price([beer], [withHours(weekdayEvening)], { at, timeZone: 'Berlin' }), PricingError);
    assert.throws(() => price([beer], [], { at, timeZone: 'Mars/Olympus' }), /timeZone/);
  });

  test('hours that cannot be read throw', () => {
    const at = new Date('2026-06-15T12:00:00Z');
    const bad: unknown[] = [
      [],
      'evenings',
      [null],
      [{ days: [] }],
      [{ days: [0] }],
      [{ days: [8] }],
      [{ days: [1.5] }],
      [{ days: 1 }],
      [{ from: '9:00' }],
      [{ from: '24:00' }],
      [{ until: '18:60' }],
      [{ from: 1700 }],
    ];
    for (const hours of bad) {
      assert.throws(
        () => price([beer], [withHours(hours as WeekHours[])], { at }),
        PricingError,
        JSON.stringify(hours),
      );
    }
  });
});

describe('validateRules and hours', () => {
  const issues = (hours: unknown): { path: string; message: string }[] =>
    validateRules([{ id: 'a', kind: 'percentOff', rate: 1000, hours }]);

  test('takes windows with days, times or both', () => {
    assert.deepEqual(issues([{ days: [1, 7] }, { from: '00:00' }, { until: '23:59' }]), []);
    assert.deepEqual(issues([{ days: [5], from: '22:00', until: '02:00' }]), []);
  });

  test('says where a mistake is', () => {
    assert.deepEqual(issues([{ days: [1, 8], from: '5pm' }]), [
      { path: 'rules[0].hours[0].days[1]', message: 'must be at most 7' },
      { path: 'rules[0].hours[0].from', message: 'must be a time of day as HH:MM, from 00:00 to 23:59' },
    ]);
    assert.deepEqual(issues([]), [
      { path: 'rules[0].hours', message: 'must be a list with at least one window' },
    ]);
    assert.deepEqual(issues([{ days: [1] }, {}]), [
      { path: 'rules[0].hours[1]', message: 'must have days, from or until' },
    ]);
    assert.deepEqual(issues([{ weekdays: [1] }]), [
      { path: 'rules[0].hours[0].weekdays', message: 'is not a known field' },
    ]);
  });
});
