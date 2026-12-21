import { PricingError } from './money.js';
import type { Rule } from './types.js';

/** One thing that is wrong with a rule list, and where. */
export interface RuleIssue {
  /** Where the problem is, for example `rules[2].tiers[0].minQuantity`. */
  path: string;
  message: string;
}

type Check = (value: unknown, path: string, issues: RuleIssue[]) => void;

const whole =
  (min: number, max?: number): Check =>
  (value, path, issues) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
      issues.push({ path, message: `must be a whole number of at least ${min}` });
    } else if (max !== undefined && value > max) {
      issues.push({ path, message: `must be at most ${max}` });
    }
  };

const text: Check = (value, path, issues) => {
  if (typeof value !== 'string' || value === '') {
    issues.push({ path, message: 'must be a text that is not empty' });
  }
};

const flag: Check = (value, path, issues) => {
  if (typeof value !== 'boolean') issues.push({ path, message: 'must be true or false' });
};

const instant: Check = (value, path, issues) => {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    issues.push({ path, message: 'must be an ISO 8601 date and time' });
  }
};

const priority: Check = (value, path, issues) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    issues.push({ path, message: 'must be a whole number' });
  }
};

const texts: Check = (value, path, issues) => {
  if (!Array.isArray(value)) {
    issues.push({ path, message: 'must be a list of texts' });
    return;
  }
  value.forEach((item, index) => text(item, `${path}[${index}]`, issues));
};

const target: Check = (value, path, issues) => {
  if (!isRecord(value)) {
    issues.push({ path, message: 'must be an object with skus, tags or both' });
    return;
  }
  checkKeys(value, path, { skus: texts, tags: texts }, [], issues);
};

/** A target that names something: without a sku or a tag every line would be a gift. */
const gift: Check = (value, path, issues) => {
  const before = issues.length;
  target(value, path, issues);
  if (issues.length > before || !isRecord(value)) return;
  const names = (list: unknown): number => (Array.isArray(list) ? list.length : 0);
  if (names(value['skus']) + names(value['tags']) === 0) {
    issues.push({ path, message: 'must name at least one sku or tag' });
  }
};

const tiers: Check = (value, path, issues) => {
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
    const fields = { minQuantity: whole(1), unitPrice: whole(0) };
    checkKeys(tier, at, fields, ['minQuantity', 'unitPrice'], issues);
  });
};

/** What every rule may carry. */
const common: Record<string, Check> = {
  id: text,
  kind: text,
  priority,
  exclusive: flag,
  validFrom: instant,
  validUntil: instant,
  target,
};

/** What each kind carries on top; `required` lists the fields that must be there. */
const kinds: Record<Rule['kind'], { fields: Record<string, Check>; required: string[] }> = {
  percentOff: { fields: { rate: whole(0, 10_000) }, required: ['rate'] },
  amountOffUnit: { fields: { amount: whole(0) }, required: ['amount'] },
  tieredPrice: { fields: { tiers }, required: ['tiers'] },
  buyXGetY: { fields: { buy: whole(1), free: whole(1) }, required: ['buy', 'free'] },
  cheapestFree: {
    fields: { groupSize: whole(2), free: whole(1) },
    required: ['groupSize', 'free'],
  },
  bundlePrice: { fields: { size: whole(2), price: whole(0) }, required: ['size', 'price'] },
  giftWith: {
    fields: { buy: whole(1), gift, free: whole(1) },
    required: ['buy', 'gift', 'free'],
  },
  giftFromAmount: {
    fields: { minAmount: whole(1), gift, free: whole(1) },
    required: ['minAmount', 'gift', 'free'],
  },
  cartPercentOff: {
    fields: { rate: whole(0, 10_000), minAmount: whole(0) },
    required: ['rate'],
  },
  cartAmountOff: { fields: { amount: whole(0), minAmount: whole(0) }, required: ['amount'] },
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

function checkKeys(
  value: Record<string, unknown>,
  path: string,
  fields: Record<string, Check>,
  required: readonly string[],
  issues: RuleIssue[],
  reportUnknown = true,
): void {
  for (const key of required) {
    if (value[key] === undefined) issues.push({ path: `${path}.${key}`, message: 'is missing' });
  }
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    const check = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (check !== undefined) check(item, `${path}.${key}`, issues);
    else if (reportUnknown) issues.push({ path: `${path}.${key}`, message: 'is not a known field' });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}
