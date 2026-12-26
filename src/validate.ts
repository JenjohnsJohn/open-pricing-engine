import { timeOfDay } from './hours.js';
import { PricingError } from './money.js';
import type { Rule } from './types.js';

/** One thing that is wrong with a rule list, and where. */
export interface RuleIssue {
  /** Where the problem is, for example `rules[2].tiers[0].minQuantity`. */
  path: string;
  message: string;
}

/** A JSON Schema, as far as this package writes one. */
export type JsonSchema = { readonly [keyword: string]: unknown };

type Check = (value: unknown, path: string, issues: RuleIssue[]) => void;

/** How one field is checked, and the same thing said as a JSON Schema. */
interface Field {
  check: Check;
  schema: JsonSchema;
}

const whole = (min: number, max: number = Number.MAX_SAFE_INTEGER): Field => ({
  check: (value, path, issues) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
      issues.push({ path, message: `must be a whole number of at least ${min}` });
    } else if (value > max) {
      issues.push({ path, message: `must be at most ${max}` });
    }
  },
  schema: { type: 'integer', minimum: min, maximum: max },
});

const text: Field = {
  check: (value, path, issues) => {
    if (typeof value !== 'string' || value === '') {
      issues.push({ path, message: 'must be a text that is not empty' });
    }
  },
  schema: { type: 'string', minLength: 1 },
};

const flag: Field = {
  check: (value, path, issues) => {
    if (typeof value !== 'boolean') issues.push({ path, message: 'must be true or false' });
  },
  schema: { type: 'boolean' },
};

const instant: Field = {
  check: (value, path, issues) => {
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
      issues.push({ path, message: 'must be an ISO 8601 date and time' });
    }
  },
  // No `format`: validators differ in whether they enforce it, and the schema
  // must not turn down a date that `validateRules` takes.
  schema: { type: 'string', minLength: 1, description: 'An ISO 8601 date and time.' },
};

const priority: Field = {
  check: (value, path, issues) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      issues.push({ path, message: 'must be a whole number' });
    }
  },
  schema: {
    type: 'integer',
    minimum: Number.MIN_SAFE_INTEGER,
    maximum: Number.MAX_SAFE_INTEGER,
  },
};

const texts: Field = {
  check: (value, path, issues) => {
    if (!Array.isArray(value)) {
      issues.push({ path, message: 'must be a list of texts' });
      return;
    }
    value.forEach((item, index) => {
      text.check(item, `${path}[${index}]`, issues);
    });
  },
  schema: { type: 'array', items: text.schema },
};

const targetFields: Record<string, Field> = {
  skus: texts,
  tags: texts,
  exceptSkus: texts,
  exceptTags: texts,
};

const target: Field = {
  check: (value, path, issues) => {
    if (!isRecord(value)) {
      issues.push({ path, message: 'must be an object with skus, tags or both' });
      return;
    }
    checkKeys(value, path, targetFields, [], issues);
    checkExcepted(value, path, issues);
  },
  schema: objectSchema(targetFields, []),
};

/**
 * An object like a target that has to name something: without a sku or a tag
 * every line would be a gift, or fill a slot.
 */
const naming = (fields: Record<string, Field>): Field => ({
  check: (value, path, issues) => {
    if (!isRecord(value)) {
      issues.push({ path, message: 'must be an object with skus, tags or both' });
      return;
    }
    const before = issues.length;
    checkKeys(value, path, fields, [], issues);
    if (issues.length > before) return;
    const names = (list: unknown): number => (Array.isArray(list) ? list.length : 0);
    if (names(value['skus']) + names(value['tags']) === 0) {
      issues.push({ path, message: 'must name at least one sku or tag' });
    }
    checkExcepted(value, path, issues);
  },
  schema: {
    ...objectSchema(fields, []),
    anyOf: (['skus', 'tags'] as const).map((list) => ({
      required: [list],
      properties: { [list]: { type: 'array', minItems: 1 } },
    })),
  },
});

const gift = naming(targetFields);

/** A slot of a set: what a gift has, and how many units of it one set takes. */
const slot = naming({ ...targetFields, count: whole(1) });

/** The slots of a set: at least two. */
const slots: Field = {
  check: (value, path, issues) => {
    if (!Array.isArray(value) || value.length < 2) {
      issues.push({ path, message: 'must be a list with at least two slots' });
      return;
    }
    value.forEach((item, index) => {
      slot.check(item, `${path}[${index}]`, issues);
    });
  },
  schema: { type: 'array', minItems: 2, items: slot.schema },
};

const tierFields: Record<string, Field> = { minQuantity: whole(1), unitPrice: whole(0) };
const tierRequired = ['minQuantity', 'unitPrice'];

const tiers: Field = {
  check: (value, path, issues) => {
    if (!Array.isArray(value) || value.length === 0) {
      issues.push({ path, message: 'must be a list with at least one tier' });
      return;
    }
    value.forEach((tier, index) => {
      const at = `${path}[${index}]`;
      if (!isRecord(tier)) {
        issues.push({ path: at, message: 'must be an object with minQuantity and unitPrice' });
        return;
      }
      checkKeys(tier, at, tierFields, tierRequired, issues);
    });
  },
  schema: { type: 'array', minItems: 1, items: objectSchema(tierFields, tierRequired) },
};

const clock: Field = {
  check: (value, path, issues) => {
    if (typeof value !== 'string' || !timeOfDay.test(value)) {
      issues.push({ path, message: 'must be a time of day as HH:MM, from 00:00 to 23:59' });
    }
  },
  schema: { type: 'string', pattern: timeOfDay.source },
};

const weekday = whole(1, 7);

const days: Field = {
  check: (value, path, issues) => {
    if (!Array.isArray(value) || value.length === 0) {
      issues.push({ path, message: 'must be a list with at least one day, 1 (Monday) to 7 (Sunday)' });
      return;
    }
    value.forEach((item, index) => {
      weekday.check(item, `${path}[${index}]`, issues);
    });
  },
  schema: { type: 'array', minItems: 1, items: weekday.schema },
};

const windowFields: Record<string, Field> = { days, from: clock, until: clock };

/** The times of the week a rule is on: at least one window, and no window that says nothing. */
const hours: Field = {
  check: (value, path, issues) => {
    if (!Array.isArray(value) || value.length === 0) {
      issues.push({ path, message: 'must be a list with at least one window' });
      return;
    }
    value.forEach((window, index) => {
      const at = `${path}[${index}]`;
      if (!isRecord(window)) {
        issues.push({ path: at, message: 'must be an object with days, from or until' });
        return;
      }
      checkKeys(window, at, windowFields, [], issues);
      if (Object.values(window).every((item) => item === undefined)) {
        issues.push({ path: at, message: 'must have days, from or until' });
      }
    });
  },
  schema: {
    type: 'array',
    minItems: 1,
    items: { ...objectSchema(windowFields, []), minProperties: 1 },
  },
};

/** The share off the `free` units of a rule: 0 would be a rule that does nothing. */
const freeRate = whole(1, 10_000);

/** What every rule may carry. */
const common: Record<string, Field> = {
  id: text,
  kind: text,
  priority,
  exclusive: flag,
  validFrom: instant,
  validUntil: instant,
  hours,
  target,
  maxDiscount: whole(1),
};

/** What each kind carries on top; `required` lists the fields that must be there. */
const kinds: Record<Rule['kind'], { fields: Record<string, Field>; required: string[] }> = {
  percentOff: { fields: { rate: whole(0, 10_000) }, required: ['rate'] },
  amountOffUnit: { fields: { amount: whole(0) }, required: ['amount'] },
  tieredPrice: { fields: { tiers }, required: ['tiers'] },
  buyXGetY: {
    fields: { buy: whole(1), free: whole(1), rate: freeRate },
    required: ['buy', 'free'],
  },
  cheapestFree: {
    fields: { groupSize: whole(2), free: whole(1), rate: freeRate },
    required: ['groupSize', 'free'],
  },
  bundlePrice: { fields: { size: whole(2), price: whole(0) }, required: ['size', 'price'] },
  bundleSlots: { fields: { slots, price: whole(0) }, required: ['slots', 'price'] },
  giftWith: {
    fields: { buy: whole(1), gift, free: whole(1), rate: freeRate },
    required: ['buy', 'gift', 'free'],
  },
  giftFromAmount: {
    fields: { minAmount: whole(1), gift, free: whole(1), rate: freeRate },
    required: ['minAmount', 'gift', 'free'],
  },
  cartPercentOff: {
    fields: { rate: whole(0, 10_000), minAmount: whole(0), minQuantity: whole(1) },
    required: ['rate'],
  },
  cartAmountOff: {
    fields: { amount: whole(0), minAmount: whole(0), minQuantity: whole(1) },
    required: ['amount'],
  },
};

/**
 * Checks a rule list that came from outside the type system: a JSON file, a
 * database row, an admin form. Returns every problem it finds, each with the
 * place it is in, and an empty list when the rules can be handed to `price`.
 * It never throws.
 *
 * A field the rule kind does not know is reported too: a mistyped optional
 * field (`minAmout`) would otherwise be dropped without a word and the rule
 * would apply more often than intended.
 */
export function validateRules(input: unknown): RuleIssue[] {
  const issues: RuleIssue[] = [];
  if (!Array.isArray(input)) {
    return [{ path: 'rules', message: 'must be a list of rules' }];
  }
  const firstUse = new Map<string, number>();
  input.forEach((rule: unknown, index) => {
    const path = `rules[${index}]`;
    if (!isRecord(rule)) {
      issues.push({ path, message: 'must be an object' });
      return;
    }
    const kind = rule['kind'];
    const known = typeof kind === 'string' && Object.hasOwn(kinds, kind);
    if (kind !== undefined && !known) {
      const names = Object.keys(kinds).join(', ');
      issues.push({ path: `${path}.kind`, message: `must be one of ${names}` });
    }
    const own = known ? kinds[kind as Rule['kind']] : undefined;
    const fields = { ...common, ...own?.fields };
    const required = ['id', 'kind', ...(own?.required ?? [])];
    // The fields of an unknown kind cannot be told from typing mistakes.
    checkKeys(rule, path, fields, required, issues, own !== undefined);

    const id = rule['id'];
    if (typeof id === 'string' && id !== '') {
      const first = firstUse.get(id);
      if (first === undefined) firstUse.set(id, index);
      else issues.push({ path: `${path}.id`, message: `"${id}" is already used by rules[${first}]` });
    }
    const from = rule['validFrom'];
    const until = rule['validUntil'];
    if (typeof from === 'string' && typeof until === 'string') {
      // NaN compares false, so a date that is not one is only reported once, above.
      if (Date.parse(until) <= Date.parse(from)) {
        issues.push({ path: `${path}.validUntil`, message: 'must be later than validFrom' });
      }
    }
    if (kind === 'cheapestFree') {
      const { groupSize, free } = rule;
      if (isWhole(groupSize) && isWhole(free) && groupSize >= 2 && free >= groupSize) {
        issues.push({ path: `${path}.free`, message: 'must be less than groupSize' });
      }
    }
  });
  return issues;
}

/**
 * Returns the input as rules, or throws a `PricingError` that lists every
 * problem `validateRules` found. The error carries the list as `issues`.
 */
export function parseRules(input: unknown): Rule[] {
  const issues = validateRules(input);
  if (issues.length > 0) throw new RuleFormatError(issues);
  return input as Rule[];
}

export class RuleFormatError extends PricingError {
  override name = 'RuleFormatError';
  readonly issues: readonly RuleIssue[];

  constructor(issues: readonly RuleIssue[]) {
    super(
      `the rules are not usable:\n${issues.map((i) => `- ${i.path}: ${i.message}`).join('\n')}`,
    );
    this.issues = issues;
  }
}

/**
 * The rule list as a JSON Schema (draft 2020-12), built from the table
 * `validateRules` checks with, so the two cannot drift apart. It is for the
 * places `validateRules` does not run in: an editor that completes and
 * underlines a rules file, an admin form, a service in another language.
 *
 * The schema takes everything `validateRules` takes. Four checks compare
 * values with each other and are not in it: an id used twice, a `validUntil`
 * that is not later than `validFrom`, a `cheapestFree` whose `free` is not
 * less than `groupSize`, and a sku or a tag that is listed and excepted in
 * one target. Neither does it check that a date can be read.
 * So a file that passes the schema still goes through `validateRules` or
 * `parseRules` before it is priced with.
 *
 * The same schema is in the package as `schema/rules.schema.json`.
 */
export function rulesSchema(): JsonSchema {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://raw.githubusercontent.com/JenjohnsJohn/open-pricing-engine/main/schema/rules.schema.json',
    title: 'Rules of open-pricing-engine',
    description:
      'A list of pricing rules. Amounts are whole minor units (cents), rates are basis points ' +
      '(1000 is 10 %). Not checked here: ids used twice, validUntil later than validFrom, ' +
      'cheapestFree.free less than groupSize, a sku or tag that is listed and excepted in one ' +
      'target, and whether a date can be read - validateRules checks those.',
    type: 'array',
    items: {
      oneOf: Object.entries(kinds).map(([kind, own]) => ({
        title: kind,
        ...objectSchema(
          { ...common, ...own.fields, kind: { check: text.check, schema: { const: kind } } },
          ['id', 'kind', ...own.required],
        ),
      })),
    },
  };
}

function objectSchema(fields: Record<string, Field>, required: readonly string[]): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const [key, field] of Object.entries(fields)) properties[key] = field.schema;
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required: [...required] } : {}),
    additionalProperties: false,
  };
}

function checkKeys(
  value: Record<string, unknown>,
  path: string,
  fields: Record<string, Field>,
  required: readonly string[],
  issues: RuleIssue[],
  reportUnknown = true,
): void {
  for (const key of required) {
    if (value[key] === undefined) issues.push({ path: `${path}.${key}`, message: 'is missing' });
  }
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (field !== undefined) field.check(item, `${path}.${key}`, issues);
    else if (reportUnknown) issues.push({ path: `${path}.${key}`, message: 'is not a known field' });
  }
}

/**
 * A sku that is in `skus` and in `exceptSkus` of one target, gift or slot, or
 * a tag that is in `tags` and in `exceptTags`. The exception wins, so the
 * listed name never matches a line there: one of the two entries is a
 * mistake. Reported at the exception, once for every name.
 */
function checkExcepted(value: Record<string, unknown>, path: string, issues: RuleIssue[]): void {
  for (const [list, except] of [
    ['skus', 'exceptSkus'],
    ['tags', 'exceptTags'],
  ] as const) {
    const listed = value[list];
    const excepted = value[except];
    if (!Array.isArray(listed) || !Array.isArray(excepted)) continue;
    const reported = new Set<string>();
    excepted.forEach((name: unknown, index) => {
      if (typeof name !== 'string' || name === '' || reported.has(name)) return;
      if (!listed.includes(name)) return;
      reported.add(name);
      issues.push({
        path: `${path}.${except}[${index}]`,
        message:
          `"${name}" is also in ${list}, and the exception wins: ` +
          'take it out of one of the two',
      });
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}
