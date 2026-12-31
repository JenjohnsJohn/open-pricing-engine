import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { price, type CartLine, type Rule, type WeekHours } from '../src/index.js';
import { generator, makeCart, makeRule } from './carts.js';

// The carts and rules of test/mixed-rules.test.ts, priced within five hours
// of a change of the clocks, with windows and dates that lie around it. What
// the engine answers is held against a second reading of the clock, written
// here and not taken from the engine: the offsets of each zone in 2026 as a
// table, where the engine asks the runtime's time zone data. So a mistake in
// `inHours`, in the search for `startsAt` / `endsAt` or in the table shows
// as a difference.

const minute = 60_000;

/** A zone as a table: its offset from UTC in minutes, and the moments in 2026 it changes. */
interface Zone {
  name: string;
  offset: number;
  changes: readonly (readonly [moment: string, offset: number])[];
}

const zones: Zone[] = [
  {
    name: 'Europe/Berlin',
    offset: 60,
    changes: [
      ['2026-03-29T01:00:00Z', 120],
      ['2026-10-25T01:00:00Z', 60],
    ],
  },
  {
    name: 'America/New_York',
    offset: -300,
    changes: [
      ['2026-03-08T07:00:00Z', -240],
      ['2026-11-01T06:00:00Z', -300],
    ],
  },
  {
    // The clocks move by half an hour: 02:00 back to 01:30 in April, 02:00 on to 02:30 in October.
    name: 'Australia/Lord_Howe',
    offset: 660,
    changes: [
      ['2026-04-04T15:00:00Z', 630],
      ['2026-10-03T15:30:00Z', 660],
    ],
  },
  {
    // An offset that is not a whole hour, and a change of a whole one.
    name: 'America/St_Johns',
    offset: -210,
    changes: [
      ['2026-03-08T05:30:00Z', -150],
      ['2026-11-01T04:30:00Z', -210],
    ],
  },
  // No change: the same moments as in Berlin, read on a clock that stays.
  { name: 'Asia/Tokyo', offset: 540, changes: [] },
];

const offsetAt = (zone: Zone, ms: number): number =>
  zone.changes.reduce(
    (offset, [moment, next]) => (ms >= Date.parse(moment) ? next : offset),
    zone.offset,
  );

/** The minute of the week on the wall of a zone: 0 is Monday 00:00. */
function weekMinute(zone: Zone, ms: number): number {
  const local = new Date(ms + offsetAt(zone, ms) * minute);
  const day = (local.getUTCDay() + 6) % 7;
  return day * 1440 + local.getUTCHours() * 60 + local.getUTCMinutes();
}

// The README's words for a window, a second time: `from` counts and `until`
// does not, an end that is not after the start is on the next day, and the
// window belongs to the day it starts on.
function inWindow(window: WeekHours, at: number): boolean {
  const minutesOf = (time: string): number => {
    const [hours, minutes] = time.split(':').map(Number);
    return (hours ?? 0) * 60 + (minutes ?? 0);
  };
  const from = window.from === undefined ? 0 : minutesOf(window.from);
  const until = window.until === undefined ? 1440 : minutesOf(window.until);
  const length = until > from ? until - from : until + 1440 - from;
  return (window.days ?? [1, 2, 3, 4, 5, 6, 7]).some((day) => {
    const start = (day - 1) * 1440 + from;
    return (at - start + 10080) % 10080 < length;
  });
}

/** Whether a rule is on at a moment, by the table. */
function on(rule: Rule, zone: Zone, ms: number): boolean {
  if (rule.validFrom !== undefined && ms < Date.parse(rule.validFrom)) return false;
  if (rule.validUntil !== undefined && ms >= Date.parse(rule.validUntil)) return false;
  if (rule.hours === undefined) return true;
  const at = weekMinute(zone, ms);
  return rule.hours.some((window) => inWindow(window, at));
}

/**
 * The first moment after `ms` at which the rule is on (`wanted`) or off, by
 * the table: every whole minute of 15 days is tried, and the two dates of
 * the rule, which need not be on a whole minute.
 */
function turn(rule: Rule, zone: Zone, ms: number, wanted: boolean): number | undefined {
  const dates = [rule.validFrom, rule.validUntil]
    .flatMap((date) => (date === undefined ? [] : [Date.parse(date)]))
    .filter((date) => date > ms && on(rule, zone, date) === wanted);
  const first = Math.floor(ms / minute) * minute + minute;
  for (let at = first; at < first + 15 * 1440 * minute; at += minute) {
    if (on(rule, zone, at) === wanted) return Math.min(at, ...dates);
  }
  return dates.length > 0 ? Math.min(...dates) : undefined;
}

type Times = Pick<Rule, 'validFrom' | 'validUntil' | 'hours'>;

interface Case {
  cart: CartLine[];
  rules: Rule[];
  zone: Zone;
  /** The change of the clocks the case is priced around; for Tokyo one of Berlin's. */
  change: number;
  at: number;
}

/** Minutes since midnight as `HH:MM`. */
const clockTime = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** A quarter of an hour between midnight and 05:00. */
const quarter = (random: (below: number) => number): string => clockTime(15 * random(20));

/** A window of the early morning, or a night that starts late in the evening. */
function makeWindow(random: (below: number) => number): WeekHours {
  // The changes are on Sundays, early; Saturday's night reaches into them.
  const days = [[6], [7], [6, 7], [7, 1], [1, 2, 3, 4, 5]][random(8)];
  const evening = random(4) === 0;
  const from = evening ? `2${2 + random(2)}:${random(2) === 0 ? '00' : '30'}` : quarter(random);
  return {
    ...(days === undefined ? {} : { days }),
    ...(random(5) === 0 ? {} : { from }),
    ...(random(5) === 0 ? {} : { until: quarter(random) }),
  };
}

/** Hours, dates or both, all of them within a few hours of the change. */
function makeTimes(random: (below: number) => number, change: number): Times {
  // One date in three is on a quarter of an hour, where the windows start and end; one in
  // three has seconds, so it is not a minute a window can start or end on.
  const date = (): string => {
    const kind = random(3);
    const minutes = kind === 0 ? 15 * random(40) - 300 : random(600) - 300;
    return new Date(change + minutes * minute + (kind === 1 ? 30_000 : 0)).toISOString();
  };
  const kind = random(6);
  const hours = (): WeekHours[] => [
    makeWindow(random),
    ...(random(3) === 0 ? [makeWindow(random)] : []),
  ];
  return {
    ...(kind === 0 ? {} : { hours: hours() }),
    ...(kind < 2 || random(5) === 0 ? { validFrom: date() } : {}),
    ...(kind === 2 || random(5) === 0 ? { validUntil: date() } : {}),
  };
}

function cases(seed: number, perChange: number): Case[] {
  const random = generator(seed);
  const berlin = zones[0]?.changes ?? [];
  return zones.flatMap((zone) =>
    (zone.changes.length > 0 ? zone.changes : berlin).flatMap(([moment]) =>
      Array.from({ length: perChange }, (): Case => {
        const change = Date.parse(moment);
        const cart = makeCart(random);
        // Every second rule gets hours or dates; at least one rule per cart.
        const rules = Array.from({ length: 1 + random(5) }, (_, i): Rule => {
          const rule = makeRule(random, i);
          return random(2) === 0 ? rule : { ...rule, ...makeTimes(random, change) };
        });
        // Up to five hours before or after the change, half of the moments with seconds.
        const seconds = random(2) === 0 ? 0 : 1 + random(59_999);
        const at = change + (random(600) - 300) * minute + seconds;
        // One cart in six is priced at the very moment one of its rules starts or ends.
        const dates = rules
          .flatMap((rule) => [rule.validFrom, rule.validUntil])
          .flatMap((date) => (date === undefined ? [] : [Date.parse(date)]));
        const onDate = random(6) === 0 ? dates[random(dates.length)] : undefined;
        return { cart, rules, zone, change, at: onDate ?? at };
      }),
    ),
  );
}

const priced = (c: Case, at = c.at, rules = c.rules) =>
  price(c.cart, rules, { at: new Date(at), timeZone: c.zone.name });

/** The case as one line, so a failing round can be pasted into a test. */
const show = (c: Case): string =>
  JSON.stringify({
    zone: c.zone.name,
    at: new Date(c.at).toISOString(),
    rules: c.rules,
    cart: c.cart,
  });

describe('any cart with any rules, on the nights the clocks change', () => {
  const all = cases(20261231, 60);

  test('the table of offsets is the clock of the runtime', () => {
    // Every quarter of an hour, from two days before each change to two days after it.
    for (const zone of zones) {
      const format = new Intl.DateTimeFormat('en-GB', {
        timeZone: zone.name,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
      for (const [moment] of zone.changes) {
        const change = Date.parse(moment);
        for (let at = change - 2880 * minute; at <= change + 2880 * minute; at += 15 * minute) {
          const local = weekMinute(zone, at);
          const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][Math.floor(local / 1440)];
          const where = `${zone.name} ${new Date(at).toISOString()}`;
          assert.equal(format.format(at), `${day} ${clockTime(local % 1440)}`, where);
        }
      }
    }
  });

  test('a rule is notValidNow when the table says it is off, and only then', () => {
    let off = 0;
    let onWithTimes = 0;
    let before = 0;
    for (const c of all) {
      const quote = priced(c);
      if (c.at < c.change) before++;
      for (const rule of c.rules) {
        const outcome = quote.rules.find((o) => o.ruleId === rule.id);
        const expected = on(rule, c.zone, c.at);
        assert.equal(outcome?.status !== 'notValidNow', expected, `${rule.id}: ${show(c)}`);
        if (!expected) off++;
        else if (rule.hours !== undefined || rule.validUntil !== undefined) onWithTimes++;
      }
    }
    // Not a test of the engine: the generator has to reach both sides of rule and change.
    assert.ok(off > 300, `${off} rules that are off`);
    assert.ok(onWithTimes > 150, `${onWithTimes} rules with hours or an end that are on`);
    assert.ok(before > all.length / 3 && before < (all.length * 2) / 3, `${before} before`);
  });

  test('the quote is the quote of the rules that are on', () => {
    for (const c of all) {
      const quote = priced(c);
      const rest = priced(
        c,
        c.at,
        c.rules.filter((rule) => on(rule, c.zone, c.at)),
      );
      assert.deepEqual(
        { ...quote, rules: quote.rules.filter((o) => o.status !== 'notValidNow') },
        rest,
        show(c),
      );
    }
  });

  test('startsAt and endsAt are the first moment the table turns the rule', () => {
    let starts = 0;
    let ends = 0;
    let overTheChange = 0;
    let neither = 0;
    for (const c of all) {
      const quote = priced(c);
      for (const rule of c.rules) {
        const outcome = quote.rules.find((o) => o.ruleId === rule.id);
        const where = `${rule.id}: ${show(c)}`;
        assert.ok(outcome !== undefined, where);
        const off = outcome.status === 'notValidNow';
        const expected = turn(rule, c.zone, c.at, off);
        const iso = expected === undefined ? undefined : new Date(expected).toISOString();
        assert.equal(off ? outcome.startsAt : outcome.endsAt, iso, where);
        assert.equal(off ? outcome.endsAt : outcome.startsAt, undefined, where);
        if (expected === undefined) neither++;
        else if (off) starts++;
        else ends++;
        if (expected !== undefined && c.at < c.change && expected > c.change) overTheChange++;
      }
    }
    assert.ok(starts > 150, `${starts} rules that say when they start`);
    assert.ok(ends > 150, `${ends} rules that say when they end`);
    assert.ok(overTheChange > 80, `${overTheChange} turns on the other side of the change`);
    assert.ok(neither > 300, `${neither} rules that say neither`);
  });

  test('at the moment it names the rule has turned, a millisecond before it has not', () => {
    // The engine against itself this time: the answer handed back as the pricing moment.
    for (const c of all) {
      for (const outcome of priced(c).rules) {
        const off = outcome.status === 'notValidNow';
        const named = off ? outcome.startsAt : outcome.endsAt;
        if (named === undefined) continue;
        const moment = Date.parse(named);
        const isOn = (at: number): boolean =>
          priced(c, at).rules.find((o) => o.ruleId === outcome.ruleId)?.status !== 'notValidNow';
        assert.equal(isOn(moment), off, `${outcome.ruleId}: ${show(c)}`);
        assert.equal(isOn(moment - 1), !off, `${outcome.ruleId}: ${show(c)}`);
      }
    }
  });
});
