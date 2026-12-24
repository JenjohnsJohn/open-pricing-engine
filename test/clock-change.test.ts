import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { price, type CartLine, type Rule, type WeekHours } from '../src/index.js';

const beer: CartLine = { sku: 'beer', unitPrice: 500, quantity: 2 };

/** Whether a rule with these hours is on at a moment (UTC, `2026-03-29T01:00`) in a zone. */
const on = (hours: readonly WeekHours[], at: string | number, timeZone: string): boolean => {
  const rule = { id: 'happy', kind: 'percentOff', rate: 2000, hours } as Rule;
  const moment = new Date(typeof at === 'string' ? `${at}:00Z` : at);
  return price([beer], [rule], { at: moment, timeZone }).rules[0]?.status === 'applied';
};

/** The minutes at which the rule is on, from noon UTC of a day to noon UTC two days later. */
const minutesOn = (hours: readonly WeekHours[], day: string, timeZone: string): number => {
  const start = Date.parse(`${day}T12:00:00Z`);
  let minutes = 0;
  for (let ms = start; ms < start + 48 * 3_600_000; ms += 60_000) {
    if (on(hours, ms, timeZone)) minutes += 1;
  }
  return minutes;
};

const berlin = 'Europe/Berlin';
const sundayAtTwo: WeekHours[] = [{ days: [7], from: '02:00', until: '03:00' }];
const sundayEarly: WeekHours[] = [{ days: [7], from: '01:00', until: '04:00' }];
const saturdayNight: WeekHours[] = [{ days: [6], from: '22:00', until: '04:00' }];

// Europe/Berlin in 2026: on Sunday 29 March the clocks go from 02:00 to 03:00 (at 01:00 UTC),
// on Sunday 25 October from 03:00 back to 02:00 (at 01:00 UTC). A count starts at noon UTC of
// the Saturday, so it covers the night before and the whole local Sunday.
describe('hours when the clocks go forward', () => {
  test('a window inside the skipped hour never comes', () => {
    assert.equal(minutesOn(sundayAtTwo, '2026-03-28', berlin), 0);
    // A week earlier the same window is an hour long.
    assert.equal(minutesOn(sundayAtTwo, '2026-03-21', berlin), 60);
  });

  test('a window around the skipped hour is an hour shorter', () => {
    assert.equal(minutesOn(sundayEarly, '2026-03-28', berlin), 120);
    assert.equal(on(sundayEarly, '2026-03-28T23:59', berlin), false); // 00:59
    assert.equal(on(sundayEarly, '2026-03-29T00:00', berlin), true); // 01:00
    assert.equal(on(sundayEarly, '2026-03-29T00:59', berlin), true); // 01:59
    assert.equal(on(sundayEarly, '2026-03-29T01:00', berlin), true); // 03:00
    assert.equal(on(sundayEarly, '2026-03-29T01:59', berlin), true); // 03:59
    assert.equal(on(sundayEarly, '2026-03-29T02:00', berlin), false); // 04:00
  });

  test('a start inside the skipped hour begins when the clocks have jumped', () => {
    const fromHalfPastTwo: WeekHours[] = [{ days: [7], from: '02:30', until: '05:00' }];
    assert.equal(on(fromHalfPastTwo, '2026-03-29T00:59', berlin), false); // 01:59
    assert.equal(on(fromHalfPastTwo, '2026-03-29T01:00', berlin), true); // 03:00
    assert.equal(minutesOn(fromHalfPastTwo, '2026-03-28', berlin), 120);
  });

  test('the Sunday has 23 hours and the night before it loses one', () => {
    assert.equal(minutesOn([{ days: [7] }], '2026-03-28', berlin), 23 * 60);
    assert.equal(minutesOn(saturdayNight, '2026-03-28', berlin), 5 * 60);
    assert.equal(on(saturdayNight, '2026-03-29T01:59', berlin), true); // 03:59
    assert.equal(on(saturdayNight, '2026-03-29T02:00', berlin), false); // 04:00
  });
});

describe('hours when the clocks go back', () => {
  test('a window inside the repeated hour is on both times', () => {
    assert.equal(minutesOn(sundayAtTwo, '2026-10-24', berlin), 120);
    assert.equal(on(sundayAtTwo, '2026-10-24T23:59', berlin), false); // 01:59
    assert.equal(on(sundayAtTwo, '2026-10-25T00:30', berlin), true); // 02:30, summer time
    assert.equal(on(sundayAtTwo, '2026-10-25T01:30', berlin), true); // 02:30, winter time
    assert.equal(on(sundayAtTwo, '2026-10-25T02:00', berlin), false); // 03:00
  });

  test('a window that ends inside the repeated hour goes off and comes back on', () => {
    const untilHalfPastTwo: WeekHours[] = [{ days: [7], from: '02:00', until: '02:30' }];
    assert.equal(on(untilHalfPastTwo, '2026-10-25T00:29', berlin), true); // 02:29, summer time
    assert.equal(on(untilHalfPastTwo, '2026-10-25T00:30', berlin), false); // 02:30
    assert.equal(on(untilHalfPastTwo, '2026-10-25T00:59', berlin), false); // 02:59
    assert.equal(on(untilHalfPastTwo, '2026-10-25T01:00', berlin), true); // 02:00, winter time
    assert.equal(on(untilHalfPastTwo, '2026-10-25T01:30', berlin), false); // 02:30
    assert.equal(minutesOn(untilHalfPastTwo, '2026-10-24', berlin), 60);
  });

  test('the Sunday has 25 hours and the night before it gains one', () => {
    assert.equal(minutesOn([{ days: [7] }], '2026-10-24', berlin), 25 * 60);
    assert.equal(minutesOn(sundayEarly, '2026-10-24', berlin), 4 * 60);
    assert.equal(minutesOn(saturdayNight, '2026-10-24', berlin), 7 * 60);
    assert.equal(on(saturdayNight, '2026-10-25T02:59', berlin), true); // 03:59
    assert.equal(on(saturdayNight, '2026-10-25T03:00', berlin), false); // 04:00
  });
});

describe('hours when the clocks change, other zones', () => {
  test('a zone without a change has the same hour on both nights', () => {
    for (const zone of ['UTC', 'Asia/Tokyo']) {
      assert.equal(minutesOn(sundayAtTwo, '2026-03-28', zone), 60);
      assert.equal(minutesOn(sundayAtTwo, '2026-10-24', zone), 60);
    }
  });

  test('the nights are those of the zone: New York changes on other Sundays', () => {
    const newYork = 'America/New_York';
    // 8 March 2026: 02:00 becomes 03:00. 1 November 2026: 02:00 goes back to 01:00.
    assert.equal(minutesOn(sundayAtTwo, '2026-03-07', newYork), 0);
    assert.equal(minutesOn(sundayAtTwo, '2026-03-28', newYork), 60);
    const sundayAtOne: WeekHours[] = [{ days: [7], from: '01:00', until: '02:00' }];
    assert.equal(minutesOn(sundayAtOne, '2026-10-31', newYork), 120);
    assert.equal(minutesOn(sundayAtOne, '2026-10-24', newYork), 60);
  });

  test('a change of half an hour repeats half an hour', () => {
    // Lord Howe Island, Sunday 5 April 2026: 02:00 goes back to 01:30.
    const lordHowe = 'Australia/Lord_Howe';
    const sundayAtOne: WeekHours[] = [{ days: [7], from: '01:00', until: '02:00' }];
    assert.equal(minutesOn(sundayAtOne, '2026-04-03', lordHowe), 90);
    assert.equal(minutesOn(sundayAtOne, '2026-04-10', lordHowe), 60);
  });
});
