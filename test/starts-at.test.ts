import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { price, type CartLine, type Rule, type WeekHours } from '../src/index.js';

const beer: CartLine = { sku: 'beer', unitPrice: 500, quantity: 2 };

const happy = (more: Partial<Rule>): Rule =>
  ({ id: 'happy', kind: 'percentOff', rate: 2000, ...more }) as Rule;

/** The outcome of one rule at a moment (`2026-06-15T16:59`, UTC), in a zone. */
const outcomeAt = (rule: Rule, at: string | number, timeZone?: string) => {
  const moment = new Date(typeof at === 'string' ? `${at}:00Z` : at);
  const options = timeZone === undefined ? { at: moment } : { at: moment, timeZone };
  const outcome = price([beer], [rule], options).rules[0];
  assert.ok(outcome !== undefined);
  return outcome;
};

/** `startsAt` of a rule with these hours, without the seconds: `2026-06-15T17:00`. */
const startsAt = (
  hours: readonly WeekHours[],
  at: string | number,
  timeZone?: string,
  more: Partial<Rule> = {},
): string | undefined => outcomeAt(happy({ hours, ...more }), at, timeZone).startsAt?.slice(0, 16);

const berlin = 'Europe/Berlin';
const weekdayEvening: WeekHours[] = [{ days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' }];

// 2026-06-15 is a Monday, 2026-06-19 a Friday, 2026-06-21 a Sunday.
describe('startsAt of a rule outside its hours', () => {
  test('before the window it is the start of the window on that day', () => {
    assert.equal(startsAt(weekdayEvening, '2026-06-15T16:59'), '2026-06-15T17:00');
    assert.equal(startsAt(weekdayEvening, '2026-06-15T00:00'), '2026-06-15T17:00');
  });

  test('after the window it is the start on the next day that has one', () => {
    assert.equal(startsAt(weekdayEvening, '2026-06-15T19:00'), '2026-06-16T17:00');
    assert.equal(startsAt(weekdayEvening, '2026-06-19T19:00'), '2026-06-22T17:00'); // Friday
    assert.equal(startsAt(weekdayEvening, '2026-06-21T12:00'), '2026-06-22T17:00'); // Sunday
  });

  test('it is a whole instant in UTC, as toISOString writes it', () => {
    const outcome = outcomeAt(happy({ hours: weekdayEvening }), '2026-06-15T16:59');
    assert.deepEqual(outcome, {
      ruleId: 'happy',
      status: 'notValidNow',
      amount: 0,
      startsAt: '2026-06-15T17:00:00.000Z',
    });
  });

  test('seconds of the pricing moment do not move it', () => {
    const at = Date.parse('2026-06-15T16:59:59.999Z');
    assert.equal(startsAt(weekdayEvening, at), '2026-06-15T17:00');
    const after = Date.parse('2026-06-15T19:00:00.001Z');
    assert.equal(startsAt(weekdayEvening, after), '2026-06-16T17:00');
  });

  test('the nearest of several windows counts, in whatever order they are written', () => {
    const two: WeekHours[] = [
      { days: [6], from: '15:00', until: '18:00' },
      { days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' },
    ];
    assert.equal(startsAt(two, '2026-06-19T19:30'), '2026-06-20T15:00');
    assert.equal(startsAt([...two].reverse(), '2026-06-19T19:30'), '2026-06-20T15:00');
    assert.equal(startsAt(two, '2026-06-20T18:00'), '2026-06-22T17:00');
  });

  test('a window without from starts at midnight, one without days on the next day', () => {
    assert.equal(startsAt([{ days: [7] }], '2026-06-15T10:00'), '2026-06-21T00:00');
    assert.equal(startsAt([{ until: '06:00' }], '2026-06-15T06:00'), '2026-06-16T00:00');
    const lunch: WeekHours[] = [{ from: '12:00', until: '14:00' }];
    assert.equal(startsAt(lunch, '2026-06-15T14:00'), '2026-06-16T12:00');
  });

  test('a night that ends on the next day starts on its own day', () => {
    const fridayNight: WeekHours[] = [{ days: [5], from: '22:00', until: '02:00' }];
    assert.equal(startsAt(fridayNight, '2026-06-20T02:00'), '2026-06-26T22:00');
    assert.equal(startsAt(fridayNight, '2026-06-19T01:00'), '2026-06-19T22:00');
  });

  test('a window that is a week away is found', () => {
    const mondayNoon: WeekHours[] = [{ days: [1], from: '12:00', until: '12:01' }];
    assert.equal(startsAt(mondayNoon, '2026-06-15T12:01'), '2026-06-22T12:00');
  });

  test('the window is read in the time zone of the call', () => {
    // 17:00 in Berlin is 15:00 UTC in June and 16:00 UTC in December.
    assert.equal(startsAt(weekdayEvening, '2026-06-15T12:00', berlin), '2026-06-15T15:00');
    assert.equal(startsAt(weekdayEvening, '2026-12-21T12:00', berlin), '2026-12-21T16:00');
    // 14:00 UTC is 19:30 in Kolkata: Monday's window is over, Tuesday's starts at 11:30 UTC.
    assert.equal(startsAt(weekdayEvening, '2026-06-15T14:00', 'Asia/Kolkata'), '2026-06-16T11:30');
  });

  test('the rule is on at the moment it names and off the minute before', () => {
    const rule = happy({ hours: weekdayEvening });
    const from = Date.parse(outcomeAt(rule, '2026-06-19T21:00', berlin).startsAt ?? '');
    assert.equal(outcomeAt(rule, from, berlin).status, 'applied');
    assert.equal(outcomeAt(rule, from - 1, berlin).status, 'notValidNow');
  });

  test('a rule that is on has none', () => {
    const outcome = outcomeAt(happy({ hours: weekdayEvening }), '2026-06-15T17:30');
    assert.equal(outcome.status, 'applied');
    assert.equal(Object.hasOwn(outcome, 'startsAt'), false);
  });

  test('a cart rule has it too', () => {
    const hours: WeekHours[] = [{ from: '22:00' }];
    const rule: Rule = { id: 'late', kind: 'cartAmountOff', amount: 100, hours };
    assert.equal(outcomeAt(rule, '2026-06-15T20:10').startsAt, '2026-06-15T22:00:00.000Z');
  });
});

describe('startsAt of a rule outside its dates', () => {
  test('before validFrom it is validFrom, written as an instant in UTC', () => {
    const rule = happy({ validFrom: '2026-07-01T00:00:00+02:00' });
    assert.equal(outcomeAt(rule, '2026-06-15T12:00').startsAt, '2026-06-30T22:00:00.000Z');
  });

  test('a validFrom with seconds is kept to the millisecond', () => {
    const rule = happy({ validFrom: '2026-07-01T08:30:15.250Z' });
    assert.equal(outcomeAt(rule, '2026-06-15T12:00').startsAt, '2026-07-01T08:30:15.250Z');
  });

  test('a rule that has ended has none', () => {
    const rule = happy({ validFrom: '2026-06-01T00:00:00Z', validUntil: '2026-06-15T00:00:00Z' });
    assert.deepEqual(outcomeAt(rule, '2026-06-15T00:00'), {
      ruleId: 'happy',
      status: 'notValidNow',
      amount: 0,
    });
    assert.equal(Object.hasOwn(outcomeAt(rule, '2026-08-01T00:00'), 'startsAt'), false);
  });

  test('no time zone is needed for dates alone', () => {
    const rule = happy({ validFrom: '2026-07-01T00:00:00Z' });
    assert.equal(
      outcomeAt(rule, '2026-06-15T12:00', 'Asia/Tokyo').startsAt,
      outcomeAt(rule, '2026-06-15T12:00').startsAt,
    );
  });
});

describe('startsAt of a rule with dates and hours', () => {
  test('before validFrom it is the first window that starts in the dates', () => {
    // Wednesday 1 July at noon: the window of that evening.
    const more = { validFrom: '2026-07-01T12:00:00Z' };
    assert.equal(startsAt(weekdayEvening, '2026-06-15T12:00', undefined, more), '2026-07-01T17:00');
  });

  test('a validFrom inside a window is the start', () => {
    const rule = happy({ hours: weekdayEvening, validFrom: '2026-07-01T17:30:20Z' });
    assert.equal(outcomeAt(rule, '2026-06-15T12:00').startsAt, '2026-07-01T17:30:20.000Z');
  });

  test('a validFrom at the end of a window waits for the next one', () => {
    const more = { validFrom: '2026-07-01T19:00:00Z' };
    assert.equal(startsAt(weekdayEvening, '2026-06-15T12:00', undefined, more), '2026-07-02T17:00');
  });

  test('inside the dates and outside the hours it is the next window', () => {
    const more = { validFrom: '2026-06-01T00:00:00Z', validUntil: '2026-07-01T00:00:00Z' };
    assert.equal(startsAt(weekdayEvening, '2026-06-15T12:00', undefined, more), '2026-06-15T17:00');
  });

  test('a window that starts when the rule ends, or later, is not named', () => {
    const until = (validUntil: string): string | undefined =>
      startsAt(weekdayEvening, '2026-06-15T19:30', undefined, { validUntil });
    assert.equal(until('2026-06-16T17:00:00Z'), undefined);
    assert.equal(until('2026-06-16T12:00:00Z'), undefined);
    assert.equal(until('2026-06-16T17:00:00.001Z'), '2026-06-16T17:00');
  });

  test('dates that end before they begin name nothing', () => {
    const rule = happy({ validFrom: '2026-07-01T00:00:00Z', validUntil: '2026-06-20T00:00:00Z' });
    assert.equal(outcomeAt(rule, '2026-06-15T12:00').startsAt, undefined);
  });
});

// Europe/Berlin: on Sunday 29 March 2026 the clocks go from 02:00 to 03:00 (at 01:00 UTC), on
// Sunday 25 October 2026 from 03:00 back to 02:00 (at 01:00 UTC).
describe('startsAt when the clocks change', () => {
  test('a window that starts in the skipped hour starts when the hour is over', () => {
    const halfPastTwo: WeekHours[] = [{ days: [7], from: '02:30', until: '03:30' }];
    // 03:00 in Berlin, the first minute after 01:59.
    assert.equal(startsAt(halfPastTwo, '2026-03-28T20:00', berlin), '2026-03-29T01:00');
    // A week earlier it starts at 02:30, which is 01:30 UTC.
    assert.equal(startsAt(halfPastTwo, '2026-03-21T20:00', berlin), '2026-03-22T01:30');
  });

  test('a window inside the skipped hour comes a week later', () => {
    const atTwo: WeekHours[] = [{ days: [7], from: '02:00', until: '03:00' }];
    assert.equal(startsAt(atTwo, '2026-03-28T20:00', berlin), '2026-04-05T00:00');
  });

  test('a window after the change starts an hour earlier in UTC than the day before', () => {
    const noon: WeekHours[] = [{ from: '12:00', until: '13:00' }];
    assert.equal(startsAt(noon, '2026-03-28T12:00', berlin), '2026-03-29T10:00');
    assert.equal(startsAt(noon, '2026-03-27T12:00', berlin), '2026-03-28T11:00');
  });

  test('a window in the hour that comes twice starts the first time', () => {
    const halfPastTwo: WeekHours[] = [{ days: [7], from: '02:30', until: '02:45' }];
    assert.equal(startsAt(halfPastTwo, '2026-10-24T20:00', berlin), '2026-10-25T00:30');
  });

  test('between the two times it is the second one', () => {
    const halfPastTwo: WeekHours[] = [{ days: [7], from: '02:30', until: '02:45' }];
    // 00:50 UTC is 02:50 for the first time; 02:30 comes again at 01:30 UTC.
    assert.equal(startsAt(halfPastTwo, '2026-10-25T00:50', berlin), '2026-10-25T01:30');
    assert.equal(startsAt(halfPastTwo, '2026-10-25T01:45', berlin), '2026-11-01T01:30');
  });

  test('a window after the change starts an hour later in UTC than the day before', () => {
    const noon: WeekHours[] = [{ from: '12:00', until: '13:00' }];
    assert.equal(startsAt(noon, '2026-10-24T12:00', berlin), '2026-10-25T11:00');
  });

  test('a zone that moves by half an hour', () => {
    // Lord Howe Island: 02:00 becomes 02:30 on Sunday 4 October 2026 (at 15:30 UTC on Saturday).
    const quarterPastTwo: WeekHours[] = [{ days: [7], from: '02:15', until: '04:00' }];
    assert.equal(
      startsAt(quarterPastTwo, '2026-10-03T12:00', 'Australia/Lord_Howe'),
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
// which the rule applies. It is slow and knows nothing of weeks or clock changes.
describe('startsAt against a walk through the minutes', () => {
  const random = generator(20261230);
  const whole = (below: number): number => Math.floor(random() * below);
  const time = (): string =>
    `${String(whole(24)).padStart(2, '0')}:${String(whole(4) * 15).padStart(2, '0')}`;
  const window = (): WeekHours => {
    const days = [1, 2, 3, 4, 5, 6, 7].filter(() => random() < 0.3);
    return {
      ...(days.length > 0 ? { days } : {}),
      ...(random() < 0.8 ? { from: time() } : {}),
      ...(random() < 0.8 ? { until: time() } : {}),
    };
  };
  const hoursOf = (): WeekHours[] => {
    const hours = [window(), ...(random() < 0.4 ? [window()] : [])];
    return hours.some((w) => Object.keys(w).length === 0) ? [{ days: [3], from: '09:00' }] : hours;
  };

  /** The first whole minute after `at` at which the rule applies, within `days` days. */
  const walked = (rule: Rule, at: number, timeZone: string, days: number): number | undefined => {
    const first = Math.floor(at / 60_000) * 60_000 + 60_000;
    for (let ms = first; ms < first + days * 86_400_000; ms += 60_000) {
      if (outcomeAt(rule, ms, timeZone).status === 'applied') return ms;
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
    test(`12 rules around ${night.slice(0, 10)} in ${timeZone}`, () => {
      let named = 0;
      for (let round = 0; round < 12; round += 1) {
        const rule = happy({ hours: hoursOf() });
        // A moment within 16 hours of the start, not on a whole minute.
        const at = Date.parse(night) + whole(16 * 60) * 60_000 + whole(60_000);
        const outcome = outcomeAt(rule, at, timeZone);
        const show = `${JSON.stringify(rule.hours)} at ${new Date(at).toISOString()}`;
        if (outcome.status !== 'notValidNow') {
          assert.equal(outcome.startsAt, undefined, show);
          continue;
        }
        const expected = walked(rule, at, timeZone, 9);
        assert.ok(expected !== undefined, show);
        assert.equal(outcome.startsAt, new Date(expected).toISOString(), show);
        named += 1;
      }
      assert.ok(named >= 4, `only ${named} rules were off`);
    });
  }
});
