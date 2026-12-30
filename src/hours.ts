import { PricingError } from './money.js';
import type { WeekHours } from './types.js';

/** A moment as a clock on the wall shows it. */
export interface LocalTime {
  /** 1 is Monday, 7 is Sunday. */
  day: number;
  /** Minutes since midnight, 0 to 1439. */
  minutes: number;
}

/** A time of day as `HH:MM`, 00:00 to 23:59. Also the `pattern` of the JSON Schema. */
export const timeOfDay = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

const dayNumbers: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

/**
 * The day of the week and the time of day of a moment in a time zone. The
 * zone is an IANA name (`Europe/Berlin`) or `UTC`; the runtime's own time
 * zone data does the work, so daylight saving time is followed.
 */
export function localTime(at: Date, timeZone: string): LocalTime {
  if (Number.isNaN(at.getTime())) {
    wallClock(timeZone);
    throw new PricingError('at is not a date');
  }
  return wallClock(timeZone)(at.getTime());
}

/**
 * A reader of the clock on the wall in one time zone: give it a moment in
 * milliseconds and it answers with the local time. The formatter behind it
 * is made once, so it is the thing to use for more than one moment.
 */
export function wallClock(timeZone: string): (ms: number) => LocalTime {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    throw new PricingError(`timeZone is not a time zone the runtime knows: ${String(timeZone)}`);
  }
  return (ms) => {
    const parts = format.formatToParts(ms);
    const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    const day = dayNumbers[part('weekday')];
    const minutes = Number(part('hour')) * 60 + Number(part('minute'));
    if (day === undefined || !Number.isInteger(minutes)) {
      throw new PricingError(`the local time in ${timeZone} could not be read`);
    }
    return { day, minutes };
  };
}

/** Whether a local time is inside one of the windows. */
export function inHours(hours: readonly WeekHours[], local: LocalTime): boolean {
  const { day, minutes } = local;
  const dayBefore = day === 1 ? 7 : day - 1;
  return hours.some((window) => {
    const on = (d: number): boolean => window.days === undefined || window.days.includes(d);
    const from = window.from === undefined ? 0 : minutesOf(window.from);
    if (window.until === undefined) return on(day) && minutes >= from;
    const until = minutesOf(window.until);
    // An end that is not after the start is on the next day; the window
    // belongs to the day it starts on.
    if (until <= from) return (on(day) && minutes >= from) || (on(dayBefore) && minutes < until);
    return on(day) && minutes >= from && minutes < until;
  });
}

const minute = 60_000;
const minutesOfDay = 1440;
const minutesOfWeek = 7 * minutesOfDay;
/** Far enough for a window that the change of the clocks skips once: it comes a week later. */
const horizon = 15 * minutesOfDay * minute;

/**
 * The first moment after `after` (in milliseconds) at which one of the
 * windows is on, read with `clock`, or `undefined` when none comes within 15
 * days. It is a whole minute, since the windows are. `after` itself is not
 * looked at.
 *
 * Between two changes of the clock, local time moves with the moment, so
 * the way to the next start of a window is counted on the week and not
 * walked minute by minute. Where the clock at the moment found is not the
 * one that was counted on, the clocks were changed on the way: the search
 * goes to the minute of the change and counts again from there. That keeps
 * the answer the first minute `inHours` says yes to, also on the two nights
 * of the year on which a local time is skipped or comes twice.
 */
export function nextOn(
  hours: readonly WeekHours[],
  after: number,
  clock: (ms: number) => LocalTime,
): number | undefined {
  return firstMinute(hours, after, clock, true);
}

/**
 * The first moment after `after` (in milliseconds) at which none of the
 * windows is on, read with `clock`, or `undefined` when the windows are on
 * for 15 days on end. A whole minute, found the way `nextOn` finds its
 * minute, with the ends of the windows in the place of their starts: two
 * windows that touch or overlap are one stretch, and the first minute
 * `inHours` says no to is the answer.
 */
export function nextOff(
  hours: readonly WeekHours[],
  after: number,
  clock: (ms: number) => LocalTime,
): number | undefined {
  return firstMinute(hours, after, clock, false);
}

/** The first whole minute after `after` at which `inHours` answers `wanted`. */
function firstMinute(
  hours: readonly WeekHours[],
  after: number,
  clock: (ms: number) => LocalTime,
  wanted: boolean,
): number | undefined {
  const inWeek = (local: LocalTime): number => (local.day - 1) * minutesOfDay + local.minutes;
  const on = (weekMinute: number): boolean =>
    inHours(hours, {
      day: Math.floor(weekMinute / minutesOfDay) + 1,
      minutes: weekMinute % minutesOfDay,
    });
  // A stretch that is off ends at the start of a window, one that is on at the end of one.
  const turns = hours.flatMap((window) =>
    (window.days ?? [1, 2, 3, 4, 5, 6, 7]).map((day) => {
      const midnight = (day - 1) * minutesOfDay;
      const from = window.from === undefined ? 0 : minutesOf(window.from);
      if (wanted) return midnight + from;
      // As in `inHours`: no end is the end of the day, an end that is not after the start is
      // on the next day.
      if (window.until === undefined) return midnight + minutesOfDay;
      const until = minutesOf(window.until);
      return midnight + until + (until <= from ? minutesOfDay : 0);
    }),
  );
  let moment = Math.floor(after / minute) * minute + minute;
  const end = moment + horizon;
  while (moment < end) {
    const now = inWeek(clock(moment));
    if (on(now) === wanted) return moment;
    // The nearest turn after this minute is the way, counted round the week. At the end of one
    // window another may still be on, so a turn at this very minute is a week away.
    const way = Math.min(
      ...turns.map((turn) => ((turn - now - 1 + minutesOfWeek) % minutesOfWeek) + 1),
    );
    const from = moment;
    const moved = (steps: number): boolean =>
      inWeek(clock(from + steps * minute)) !== (now + steps) % minutesOfWeek;
    if (!moved(way)) {
      moment += way * minute;
      continue;
    }
    // The first minute on which the clock is not where it was counted to be.
    let low = 0;
    let high = way;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (moved(middle)) high = middle;
      else low = middle;
    }
    moment += high * minute;
  }
  return undefined;
}

/** Throws a `PricingError` for hours `inHours` cannot work with. `name` says whose they are. */
export function checkHours(hours: unknown, name: string): void {
  if (!Array.isArray(hours) || hours.length === 0) {
    throw new PricingError(`${name}: hours needs at least one window`);
  }
  for (const window of hours as readonly (WeekHours | null)[]) {
    if (typeof window !== 'object' || window === null) {
      throw new PricingError(`${name}: a window of hours must be an object`);
    }
    const days: unknown = window.days;
    if (days !== undefined) {
      const ok =
        Array.isArray(days) &&
        days.length > 0 &&
        days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7);
      if (!ok) throw new PricingError(`${name}: days must be a list of 1 (Monday) to 7 (Sunday)`);
    }
    for (const key of ['from', 'until'] as const) {
      const value: unknown = window[key];
      if (value !== undefined && (typeof value !== 'string' || !timeOfDay.test(value))) {
        throw new PricingError(`${name}: ${key} is not a time of day (HH:MM): ${String(value)}`);
      }
    }
  }
}

function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}
