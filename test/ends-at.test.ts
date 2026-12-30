import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { price, type CartLine, type Rule, type WeekHours } from '../src/index.js';

const beer: CartLine = { sku: 'beer', unitPrice: 500, quantity: 2 };

const happy = (more: Partial<Rule>): Rule =>
  ({ id: 'happy', kind: 'percentOff', rate: 2000, ...more }) as Rule;

/** The outcome of one rule at a moment (`2026-06-15T17:30`, UTC), in a zone. */
const outcomeAt = (rule: Rule, at: string | number, timeZone?: string) => {
  const moment = new Date(typeof at === 'string' ? `${at}:00Z` : at);
  const options = timeZone === undefined ? { at: moment } : { at: moment, timeZone };
  const outcome = price([beer], [rule], options).rules[0];
  assert.ok(outcome !== undefined);
  return outcome;
};

/** `endsAt` of a rule with these hours, without the seconds: `2026-06-15T19:00`. */
const endsAt = (
  hours: readonly WeekHours[],
  at: string | number,
  timeZone?: string,
  more: Partial<Rule> = {},
): string | undefined => outcomeAt(happy({ hours, ...more }), at, timeZone).endsAt?.slice(0, 16);

const berlin = 'Europe/Berlin';
const weekdayEvening: WeekHours[] = [{ days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' }];

// 2026-06-15 is a Monday, 2026-06-19 a Friday, 2026-06-21 a Sunday.
describe('endsAt of a rule inside its hours', () => {
  test('it is the end of the window the moment is in', () => {
    assert.equal(endsAt(weekdayEvening, '2026-06-15T17:00'), '2026-06-15T19:00');
    assert.equal(endsAt(weekdayEvening, '2026-06-15T18:59'), '2026-06-15T19:00');
    assert.equal(endsAt(weekdayEvening, '2026-06-19T17:30'), '2026-06-19T19:00');
  });

  test('it is a whole instant in UTC, as toISOString writes it', () => {
    const outcome = outcomeAt(happy({ hours: weekdayEvening }), '2026-06-15T17:30');
    assert.deepEqual(outcome, {
      ruleId: 'happy',
      status: 'applied',
      amount: 200,
      endsAt: '2026-06-15T19:00:00.000Z',
    });
  });

  test('seconds of the pricing moment do not move it', () => {
    const at = Date.parse('2026-06-15T18:59:59.999Z');
    assert.equal(endsAt(weekdayEvening, at), '2026-06-15T19:00');
    const start = Date.parse('2026-06-15T17:00:00.001Z');
    assert.equal(endsAt(weekdayEvening, start), '2026-06-15T19:00');
  });

  test('a window without an end ends with its day', () => {
    assert.equal(endsAt([{ days: [1], from: '18:00' }], '2026-06-15T20:00'), '2026-06-16T00:00');
    assert.equal(endsAt([{ days: [7] }], '2026-06-21T10:00'), '2026-06-22T00:00');
  });

  test('a window without a start ends at its end', () => {
    assert.equal(endsAt([{ until: '06:00' }], '2026-06-15T03:00'), '2026-06-15T06:00');
  });

  test('a window over midnight ends on the next day', () => {
    const fridayNight: WeekHours[] = [{ days: [5], from: '22:00', until: '02:00' }];
    assert.equal(endsAt(fridayNight, '2026-06-19T23:00'), '2026-06-20T02:00');
    assert.equal(endsAt(fridayNight, '2026-06-20T01:59'), '2026-06-20T02:00');
    // Sunday's night ends on Monday: over the end of the week.
    const sundayNight: WeekHours[] = [{ days: [7], from: '22:00', until: '02:00' }];
    assert.equal(endsAt(sundayNight, '2026-06-21T23:00'), '2026-06-22T02:00');
  });

  test('a window with the same start and end is 24 hours', () => {
    const fromNoon: WeekHours[] = [{ days: [1], from: '12:00', until: '12:00' }];
    assert.equal(endsAt(fromNoon, '2026-06-15T12:00'), '2026-06-16T12:00');
    assert.equal(endsAt(fromNoon, '2026-06-16T11:59'), '2026-06-16T12:00');
  });

  test('windows that touch are one stretch', () => {
    const two: WeekHours[] = [
      { from: '17:00', until: '19:00' },
      { from: '19:00', until: '21:00' },
    ];
    assert.equal(endsAt(two, '2026-06-15T17:30'), '2026-06-15T21:00');
    assert.equal(endsAt([...two].reverse(), '2026-06-15T17:30'), '2026-06-15T21:00');
  });

  test('windows that overlap are one stretch, and the longer one counts', () => {
    const two: WeekHours[] = [
      { from: '17:00', until: '19:00' },
      { from: '18:00', until: '18:30' },
    ];
    assert.equal(endsAt(two, '2026-06-15T18:10'), '2026-06-15T19:00');
    const chain: WeekHours[] = [
      { from: '17:00', until: '19:00' },
      { from: '18:00', until: '22:00' },
      { from: '21:30', until: '01:00' },
    ];
    assert.equal(endsAt(chain, '2026-06-15T17:05'), '2026-06-16T01:00');
  });

  test('whole days in a row end after the last of them', () => {
    assert.equal(endsAt([{ days: [6, 7] }], '2026-06-20T09:00'), '2026-06-22T00:00');
    assert.equal(endsAt([{ days: [7, 1] }], '2026-06-21T09:00'), '2026-06-23T00:00');
  });

  test('hours that cover the whole week have no end', () => {
    assert.equal(endsAt([{ days: [1, 2, 3, 4, 5, 6, 7] }], '2026-06-15T12:00'), undefined);
    assert.equal(endsAt([{ from: '06:00', until: '06:00' }], '2026-06-15T12:00'), undefined);
    const outcome = outcomeAt(happy({ hours: [{ from: '00:00' }] }), '2026-06-15T12:00');
    assert.equal(Object.hasOwn(outcome, 'endsAt'), false);
  });

  test('the hours are read in the time zone of the option', () => {
    // 19:00 in Berlin is 17:00 UTC in summer and 18:00 UTC in winter.
    assert.equal(endsAt(weekdayEvening, '2026-06-15T15:30', berlin), '2026-06-15T17:00');
    assert.equal(endsAt(weekdayEvening, '2026-12-21T16:30', berlin), '2026-12-21T18:00');
    // 19:00 in Kolkata is 13:30 UTC.
    assert.equal(endsAt(weekdayEvening, '2026-06-15T12:00', 'Asia/Kolkata'), '2026-06-15T13:30');
  });

  test('the rule is off at that moment and on in the minute before', () => {
    const rule = happy({ hours: [{ days: [5], from: '22:00', until: '02:00' }] });
    const until = Date.parse(outcomeAt(rule, '2026-06-19T21:00', berlin).endsAt ?? '');
    assert.equal(outcomeAt(rule, until, berlin).status, 'notValidNow');
    assert.equal(outcomeAt(rule, until - 1, berlin).status, 'applied');
  });
});

describe('endsAt of a rule with dates', () => {
  const validUntil = '2026-09-01T00:00:00+02:00';

  test('without hours it is validUntil, as an instant in UTC', () => {
    const rule = happy({ validUntil });
    assert.equal(outcomeAt(rule, '2026-06-15T12:00').endsAt, '2026-08-31T22:00:00.000Z');
  });

  test('seconds of validUntil are kept', () => {
    const rule = happy({ validUntil: '2026-07-01T08:30:15.250Z' });
    assert.equal(outcomeAt(rule, '2026-06-15T12:00').endsAt, '2026-07-01T08:30:15.250Z');
  });

  test('the time zone of the option does not move it', () => {
    const rule = happy({ validUntil });
    assert.equal(
      outcomeAt(rule, '2026-06-15T12:00', 'Asia/Tokyo').endsAt,
      outcomeAt(rule, '2026-06-15T12:00').endsAt,
    );
  });

  test('a rule with only a validFrom has none', () => {
    const outcome = outcomeAt(happy({ validFrom: '2026-06-01T00:00:00Z' }), '2026-06-15T12:00');
    assert.deepEqual(outcome, { ruleId: 'happy', status: 'applied', amount: 200 });
  });

  test('a rule without dates and hours has none', () => {
    const outcome = outcomeAt(happy({}), '2026-06-15T12:00');
    assert.deepEqual(outcome, { ruleId: 'happy', status: 'applied', amount: 200 });
  });

  test('with hours the end of the window comes first', () => {
    assert.equal(
      endsAt(weekdayEvening, '2026-06-15T17:30', undefined, { validUntil }),
      '2026-06-15T19:00',
    );
  });

  test('a validUntil inside the window comes first', () => {
    const rule = happy({ hours: weekdayEvening, validUntil: '2026-06-15T18:15:30Z' });
    assert.equal(outcomeAt(rule, '2026-06-15T17:30').endsAt, '2026-06-15T18:15:30.000Z');
  });

  test('hours over the whole week end with validUntil', () => {
    const rule = happy({ hours: [{ from: '00:00' }], validUntil });
    assert.equal(outcomeAt(rule, '2026-06-15T12:00').endsAt, '2026-08-31T22:00:00.000Z');
  });
});

describe('endsAt and the status of the rule', () => {
  const at = '2026-06-15T17:30';
  const end = '2026-06-15T19:00:00.000Z';

  test('a rule that is off has none', () => {
    const before = outcomeAt(happy({ hours: weekdayEvening }), '2026-06-15T16:59');
    assert.equal(before.status, 'notValidNow');
    assert.equal(Object.hasOwn(before, 'endsAt'), false);
    const ended = outcomeAt(happy({ validUntil: '2026-06-01T00:00:00Z' }), at);
    assert.equal(ended.status, 'notValidNow');
    assert.equal(Object.hasOwn(ended, 'endsAt'), false);
  });

  test('a rule that matches no line has it', () => {
    const rule = happy({ hours: weekdayEvening, target: { skus: ['wine'] } });
    assert.deepEqual(outcomeAt(rule, at), {
      ruleId: 'happy',
      status: 'noEffect',
      amount: 0,
      endsAt: end,
    });
  });

  test('a cart rule below its minimum has it next to what is missing', () => {
    const rule: Rule = {
      id: 'late',
      kind: 'cartAmountOff',
      amount: 100,
      minAmount: 5000,
      hours: weekdayEvening,
    };
    assert.deepEqual(outcomeAt(rule, at), {
      ruleId: 'late',
      status: 'belowMinimum',
      amount: 0,
      missing: 4000,
      endsAt: end,
    });
  });

  test('a rule that counts units has it next to its next step', () => {
    const rule: Rule = { id: 'three', kind: 'buyXGetY', buy: 2, free: 1, hours: weekdayEvening };
    const outcome = outcomeAt(rule, at);
    assert.deepEqual(outcome.next, { units: 1, sku: 'beer' });
    assert.equal(outcome.endsAt, end);
  });

  test('a blocked rule has it, and every rule has its own', () => {
    const rules: Rule[] = [
      { id: 'first', kind: 'percentOff', rate: 1000, exclusive: true, priority: 1 },
      { id: 'evening', kind: 'percentOff', rate: 2000, hours: weekdayEvening },
      { id: 'june', kind: 'cartAmountOff', amount: 100, validUntil: '2026-07-01T00:00:00Z' },
    ];
    const quote = price([beer], rules, { at: new Date(`${at}:00Z`) });
    assert.deepEqual(quote.rules, [
      { ruleId: 'first', status: 'applied', amount: 100 },
      { ruleId: 'evening', status: 'blocked', amount: 0, endsAt: end },
      { ruleId: 'june', status: 'applied', amount: 100, endsAt: '2026-07-01T00:00:00.000Z' },
    ]);
  });

  test('the amounts of a quote do not change with it', () => {
    const withHours = price([beer], [happy({ hours: weekdayEvening })], {
      at: new Date(`${at}:00Z`),
    });
    const without = price([beer], [happy({})], { at: new Date(`${at}:00Z`) });
    assert.deepEqual({ ...withHours, rules: [] }, { ...without, rules: [] });
  });
});

describe('endsAt when the clocks change', () => {
  // Berlin: on 2026-03-29 the clocks go from 02:00 to 03:00 (01:00 UTC), on 2026-10-25 from
  // 03:00 back to 02:00 (01:00 UTC).
  test('a window that ends in the skipped hour ends when the hour begins', () => {
    const untilHalfPastTwo: WeekHours[] = [{ from: '01:00', until: '02:30' }];
    // 01:30 local is 00:30 UTC; 02:00 never comes, the next minute reads 03:00 and is off.
    assert.equal(endsAt(untilHalfPastTwo, '2026-03-29T00:30', berlin), '2026-03-29T01:00');
    // A week before, 02:30 local is 01:30 UTC.
    assert.equal(endsAt(untilHalfPastTwo, '2026-03-22T00:30', berlin), '2026-03-22T01:30');
  });

  test('a window over the skipped hour is an hour shorter', () => {
    const night: WeekHours[] = [{ from: '00:00', until: '06:00' }];
    assert.equal(endsAt(night, '2026-03-28T23:30', berlin), '2026-03-29T04:00');
    assert.equal(endsAt(night, '2026-03-27T23:30', berlin), '2026-03-28T05:00');
  });

  test('a window over the hour that comes twice is an hour longer', () => {
    const night: WeekHours[] = [{ from: '00:00', until: '06:00' }];
    assert.equal(endsAt(night, '2026-10-24T22:30', berlin), '2026-10-25T05:00');
  });

  test('a window that ends in the hour that comes twice is on again the second time', () => {
    const untilHalfPastTwo: WeekHours[] = [{ from: '01:00', until: '02:30' }];
    // 01:30 local is 2026-10-24T23:30 UTC; 02:30 comes first at 00:30 UTC.
    assert.equal(endsAt(untilHalfPastTwo, '2026-10-24T23:30', berlin), '2026-10-25T00:30');
    // 01:10 UTC is 02:10 for the second time: on again, until 02:30 at 01:30 UTC.
    assert.equal(endsAt(untilHalfPastTwo, '2026-10-25T01:10', berlin), '2026-10-25T01:30');
  });

  test('a change by half an hour', () => {
    // Lord Howe Island: on 2026-10-04 the clocks go from 02:00 to 02:30 (15:30 UTC).
    const untilQuarterPastTwo: WeekHours[] = [{ from: '01:00', until: '02:15' }];
    assert.equal(
      endsAt(untilQuarterPastTwo, '2026-10-03T15:00', 'Australia/Lord_Howe'),
      '2026-10-03T15:30',
    );
  });
});

/** mulberry32, as in mixed-rules.test.ts. */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The second reading: walk the minutes after the pricing moment and take the first one at
// which the rule does not apply. It is slow and knows nothing of weeks or clock changes.
describe('endsAt against a walk through the minutes', () => {
  const random = generator(20261231);
  const whole = (below: number): number => Math.floor(random() * below);
  const time = (): string =>
    `${String(whole(24)).padStart(2, '0')}:${String(whole(4) * 15).padStart(2, '0')}`;
  const window = (): WeekHours => {
    const days = [1, 2, 3, 4, 5, 6, 7].filter(() => random() < 0.5);
    return {
      ...(days.length > 0 ? { days } : {}),
      ...(random() < 0.7 ? { from: time() } : {}),
      ...(random() < 0.7 ? { until: time() } : {}),
    };
  };
  const hoursOf = (): WeekHours[] => {
    const hours = [window(), ...(random() < 0.5 ? [window()] : [])];
    return hours.some((w) => Object.keys(w).length === 0) ? [{ days: [3], from: '09:00' }] : hours;
  };

  /** The first whole minute after `at` at which the rule is off, within `days` days. */
  const walked = (rule: Rule, at: number, timeZone: string, days: number): number | undefined => {
    const first = Math.floor(at / 60_000) * 60_000 + 60_000;
    for (let ms = first; ms < first + days * 86_400_000; ms += 60_000) {
      if (outcomeAt(rule, ms, timeZone).status === 'notValidNow') return ms;
    }
    return undefined;
  };

  const nights: [string, string][] = [
    ['Europe/Berlin', '2026-03-28T18:00:00Z'],
    ['Europe/Berlin', '2026-10-24T18:00:00Z'],
    ['America/New_York', '2026-03-08T00:00:00Z'],
    ['America/New_York', '2026-11-01T00:00:00Z'],
    ['Australia/Lord_Howe', '2026-10-03T08:00:00Z'],
    ['Asia/Kolkata', '2026-06-15T00:00:00Z'],
    ['UTC', '2026-06-15T00:00:00Z'],
  ];

  for (const [timeZone, night] of nights) {
    test(`20 rules around ${night.slice(0, 10)} in ${timeZone}`, () => {
      let named = 0;
      for (let round = 0; round < 20; round += 1) {
        const rule = happy({ hours: hoursOf() });
        // A moment within 16 hours of the start, not on a whole minute.
        const at = Date.parse(night) + whole(16 * 60) * 60_000 + whole(60_000);
        const outcome = outcomeAt(rule, at, timeZone);
        const show = `${JSON.stringify(rule.hours)} at ${new Date(at).toISOString()}`;
        if (outcome.status === 'notValidNow') {
          assert.equal(outcome.endsAt, undefined, show);
          continue;
        }
        // Eight days: a stretch that is longer is on all week.
        const expected = walked(rule, at, timeZone, 8);
        assert.equal(
          outcome.endsAt,
          expected === undefined ? undefined : new Date(expected).toISOString(),
          show,
        );
        if (expected !== undefined) named += 1;
      }
      assert.ok(named >= 4, `only ${named} rules were on and had an end`);
    });
  }
});
