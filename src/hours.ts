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
  if (Number.isNaN(at.getTime())) throw new PricingError('at is not a date');
  const part = (type: string): string =>
    format.formatToParts(at).find((p) => p.type === type)?.value ?? '';
  const day = dayNumbers[part('weekday')];
  const minutes = Number(part('hour')) * 60 + Number(part('minute'));
  if (day === undefined || !Number.isInteger(minutes)) {
    throw new PricingError(`the local time in ${timeZone} could not be read`);
  }
  return { day, minutes };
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
