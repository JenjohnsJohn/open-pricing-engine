import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { cart as orderCart, receipt, rules as orderRules } from '../example/order.js';
import {
  type CartLine,
  PricingError,
  parseRules,
  price,
  type Rule,
  RuleFormatError,
  refund,
  roundToStep,
  validateRules,
  type WeekHours,
} from '../src/index.js';

// The values the README prints in the first block of "Example", in "Rules from JSON", "Half price
// instead of free", "Lines a rule leaves out", "A cap on a rule", "Hours of the week", "Tax
// rounding", "Cash rounding", "Close to an offer" and "Refunds", and the examples in the prose
// of "How a cart is priced". Each test prices the cart of one code block, table or sentence and
// compares the result with what the README says there, read from the README itself – so a
// number there cannot go stale without a test failing. The carts and rules are written here a
// second time; where the README has them in a code block, the tests check that the block has
// them. Under "How a cart is priced" the README names amounts for a few carts only; the other
// carts there are chosen here, and the tests hold what the sentence says about them. The block
// under "The quote" prints no values: its fields and statuses are compared with src/types.ts,
// read as text, and with the keys of a priced quote.
const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');

/** The text from a heading to the next heading of the same level or of one above it. */
function section(heading: string): string {
  const start = readme.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `no heading "${heading}"`);
  const level = heading.indexOf(' ');
  const rest = readme.slice(start + 1);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  return next === -1 ? rest : rest.slice(0, next);
}

/** A text on one line, so that a sentence is found wherever the README wraps it. */
const flat = (text: string): string => text.replace(/\s+/g, ' ');

/** The `ts` code blocks of a text, in order. */
function blocks(text: string): string[] {
  return text
    .split('```ts\n')
    .slice(1)
    .map((part) => part.slice(0, part.indexOf('\n```')));
}

/** The one code block of a text that has `marker`. */
function blockWith(text: string, marker: string): string {
  const found = blocks(text).filter((block) => block.includes(marker));
  assert.equal(found.length, 1, `${found.length} code blocks with "${marker}"`);
  return found[0] ?? '';
}

/** The comment that follows `marker` in a block, with the comment lines right below it. */
function commentAfter(block: string, marker: string): string {
  const at = block.indexOf(marker);
  assert.notEqual(at, -1, `"${marker}" is not in the block`);
  const lines = block.slice(at + marker.length).split('\n');
  const first = lines[0] ?? '';
  const parts = [first.slice(first.indexOf('//') + 2)];
  if (!first.includes('//')) parts.pop();
  for (const line of lines.slice(1)) {
    if (!/^\s*\/\//.test(line)) break;
    parts.push(line.replace(/^\s*\/\//, ''));
  }
  assert.ok(parts.length > 0, `no comment after "${marker}"`);
  return parts.join(' ').trim();
}

/** A value written the way the README writes one: `[{ ruleId: 'mix', amount: 0 }]`. */
function literal(text: string): unknown {
  const json = text.replace(/([{,]\s*)([A-Za-z]+):/g, '$1"$2":').replaceAll("'", '"');
  return JSON.parse(json);
}

/** `total 349, payable 350, rounding 1` as an object. */
function named(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [, name, value] of text.matchAll(/([A-Za-z]+) (-?\d+)/g)) {
    if (name !== undefined) out[name] = Number(value);
  }
  return out;
}

const euros = (cents: number | undefined): string => ((cents ?? Number.NaN) / 100).toFixed(2);

function hasAll(block: string, parts: string[]): void {
  for (const part of parts) assert.ok(block.includes(part), `the block does not have: ${part}`);
}

describe('README, "Example"', () => {
  const text = section('## Example');
  const cart: CartLine[] = [
    { sku: 'espresso', unitPrice: 280, quantity: 3, tags: ['drinks'], taxRate: 1900 },
    { sku: 'beans-250g', unitPrice: 1190, quantity: 5, tags: ['retail'], taxRate: 700 },
  ];
  const espresso = "{ id: '3-for-2-espresso', kind: 'buyXGetY', buy: 2, free: 1, ";
  const rules: Rule[] = [
    { id: '3-for-2-espresso', kind: 'buyXGetY', buy: 2, free: 1, target: { skus: ['espresso'] } },
    { id: 'over-50-euro', kind: 'cartAmountOff', amount: 500, minAmount: 5000 },
  ];
  const quote = price(cart, rules, { taxMode: 'inclusive' });
  const prose = flat(text);

  test('the section has one `ts` block, with the cart, the rules and the call', () => {
    assert.equal(blocks(text).length, 1);
    hasAll(blockWith(text, 'const quote = price('), [
      "import { price, type CartLine, type Rule } from 'open-pricing-engine';",
      "{ sku: 'espresso', unitPrice: 280, quantity: 3, tags: ['drinks'], taxRate: 1900 },",
      "{ sku: 'beans-250g', unitPrice: 1190, quantity: 5, tags: ['retail'], taxRate: 700 },",
      `${espresso}target: { skus: ['espresso'] } },`,
      "{ id: 'over-50-euro', kind: 'cartAmountOff', amount: 500, minAmount: 5000 },",
      "const quote = price(cart, rules, { taxMode: 'inclusive' });",
    ]);
  });

  test('`quote.total`', () => {
    const block = blockWith(text, 'const quote = price(');
    assert.equal(quote.total, Number(commentAfter(block, 'quote.total;')));
    // With the tax in the prices, the total is the two lines' prices less the two offers.
    assert.equal(quote.total, 3 * 280 + 5 * 1190 - 280 - 500);
  });

  test('`quote.lines[0].adjustments`: both rules, with the espressi\'s share of the 5.00', () => {
    const block = blockWith(text, 'const quote = price(');
    const said = literal(commentAfter(block, 'quote.lines[0].adjustments;'));
    assert.deepEqual(quote.lines[0]?.adjustments, said);
    // The block shows one line only; the rest of the cart offer is on the beans.
    const shares = quote.lines.map(
      (line) => line.adjustments.find((item) => item.ruleId === 'over-50-euro')?.amount ?? 0,
    );
    assert.equal(shares.length, 2);
    assert.equal(
      shares.reduce((sum, share) => sum + share, 0),
      500,
    );
    assert.ok(prose.includes(`The other ${shares[1]} of the 500 are on the beans.`));
  });

  test('`quote.rules`: what each rule did, in the order of the rules', () => {
    const block = blockWith(text, 'const quote = price(');
    assert.deepEqual(quote.rules, literal(commentAfter(block, 'quote.rules;')));
    assert.deepEqual(
      quote.rules.map((outcome) => outcome.ruleId),
      rules.map((rule) => rule.id),
    );
  });

  test('the sentence about `next`: three more espressi, and then one more is free', () => {
    const next = quote.rules[0]?.next;
    assert.deepEqual(next, { units: 3, sku: 'espresso' });
    assert.ok(prose.includes('`next` says that three more espressi bring the next free one'));
    const free = (quantity: number): number => {
      const lines = cart.map((line, at) => (at === 0 ? { ...line, quantity } : line));
      const more = price(lines, rules, { taxMode: 'inclusive' });
      return (more.rules[0]?.amount ?? 0) / 280;
    };
    assert.deepEqual([3, 4, 5, 6].map(free), [1, 1, 1, 2]);
  });

  test('the three comments are the only values the block prints', () => {
    const block = blockWith(text, 'const quote = price(');
    const printed = block.split('\n').filter((line) => /^quote\.[\w.[\]]+;\s+\/\//.test(line));
    assert.equal(printed.length, 3);
  });
});

describe('README, "Close to an offer"', () => {
  const text = section('### Close to an offer');
  const prose = flat(text);

  test('the section has its three code blocks', () => {
    assert.equal(blocks(text).length, 3);
  });

  test('a cart below a minimum amount: the outcome with `missing`', () => {
    const block = blockWith(text, "id: 'over-30'");
    hasAll(block, [
      "{ id: 'over-30', kind: 'cartAmountOff', amount: 500, minAmount: 3000 }",
      "price([{ sku: 'beans', unitPrice: 1190, quantity: 2 }], rules)",
    ]);
    const rules: Rule[] = [{ id: 'over-30', kind: 'cartAmountOff', amount: 500, minAmount: 3000 }];
    const quote = price([{ sku: 'beans', unitPrice: 1190, quantity: 2 }], rules);
    assert.deepEqual(quote.rules, literal(commentAfter(block, 'quote.rules;')));
    const missing = quote.rules[0]?.missing;
    assert.ok(prose.includes(`"${euros(missing)} more and you save ${euros(500)}"`));
  });

  test('the sentence about 10 % off the beans: where the cart is and what is missing', () => {
    const rules: Rule[] = [
      { id: 'beans-10', kind: 'percentOff', rate: 1000, target: { skus: ['beans'] } },
      { id: 'over-30', kind: 'cartAmountOff', amount: 500, minAmount: 3000 },
    ];
    const quote = price([{ sku: 'beans', unitPrice: 1190, quantity: 2 }], rules);
    const missing = quote.rules[1]?.missing ?? -1;
    assert.equal(quote.rules[1]?.status, 'belowMinimum');
    assert.equal(quote.total + missing, 3000);
    const said = `the cart above is at ${euros(quote.total)} and ${euros(missing)} are missing`;
    assert.ok(prose.includes(`with 10 % off the beans, ${said}`));
  });

  test('rules that count units: the outcomes with `next`', () => {
    const block = blockWith(text, "id: '3for2'");
    hasAll(block, [
      "{ id: '3for2', kind: 'buyXGetY', buy: 2, free: 1 },",
      "{ id: 'mix', kind: 'cheapestFree', groupSize: 4, free: 1, target: { tags: ['drinks'] } },",
      "{ sku: 'coffee', unitPrice: 350, quantity: 2, tags: ['drinks'] },",
      "{ sku: 'tea', unitPrice: 300, quantity: 1, tags: ['drinks'] },",
    ]);
    const rules: Rule[] = [
      { id: '3for2', kind: 'buyXGetY', buy: 2, free: 1 },
      { id: 'mix', kind: 'cheapestFree', groupSize: 4, free: 1, target: { tags: ['drinks'] } },
    ];
    const quote = price(
      [
        { sku: 'coffee', unitPrice: 350, quantity: 2, tags: ['drinks'] },
        { sku: 'tea', unitPrice: 300, quantity: 1, tags: ['drinks'] },
      ],
      rules,
    );
    assert.deepEqual(quote.rules, literal(commentAfter(block, 'quote.rules;')));
  });

  test('a cart rule with a minimum quantity: `next` with `belowMinimum`', () => {
    const block = blockWith(text, "id: 'six-bottles'");
    hasAll(block, [
      "kind: 'cartPercentOff',",
      'rate: 1000,',
      'minQuantity: 6,',
      "target: { tags: ['wine'] },",
      "{ sku: 'red', unitPrice: 900, quantity: 2, tags: ['wine'] },",
      "{ sku: 'white', unitPrice: 750, quantity: 3, tags: ['wine'] },",
    ]);
    const rules: Rule[] = [
      {
        id: 'six-bottles',
        kind: 'cartPercentOff',
        rate: 1000,
        minQuantity: 6,
        target: { tags: ['wine'] },
      },
    ];
    const quote = price(
      [
        { sku: 'red', unitPrice: 900, quantity: 2, tags: ['wine'] },
        { sku: 'white', unitPrice: 750, quantity: 3, tags: ['wine'] },
      ],
      rules,
    );
    assert.deepEqual(quote.rules, literal(commentAfter(block, 'quote.rules;')));
  });
});

describe('README, "Refunds"', () => {
  const text = section('## Refunds');
  const prose = flat(text);
  const rules: Rule[] = [
    { id: '3-for-2', kind: 'buyXGetY', buy: 2, free: 1, target: { skus: ['espresso'] } },
    { id: 'over-20', kind: 'cartAmountOff', amount: 200, minAmount: 2000 },
  ];
  const quote = price(
    [
      { sku: 'espresso', unitPrice: 280, quantity: 3, taxRate: 1900 },
      { sku: 'beans-250g', unitPrice: 1190, quantity: 2, taxRate: 700 },
    ],
    rules,
    { taxMode: 'inclusive' },
  );

  test('the section has its four code blocks', () => {
    assert.equal(blocks(text).length, 4);
  });

  test('the first block: the total of the quote, and the refund with its lines and tax', () => {
    const block = blockWith(text, 'const back = refund(quote, [');
    hasAll(block, [
      "{ id: '3-for-2', kind: 'buyXGetY', buy: 2, free: 1, target: { skus: ['espresso'] } },",
      "{ id: 'over-20', kind: 'cartAmountOff', amount: 200, minAmount: 2000 },",
      "{ sku: 'espresso', unitPrice: 280, quantity: 3, taxRate: 1900 },",
      "{ sku: 'beans-250g', unitPrice: 1190, quantity: 2, taxRate: 700 },",
      "{ taxMode: 'inclusive' },",
      '{ line: 0, quantity: 1 },',
      '{ line: 1, quantity: 1 },',
    ]);
    assert.deepEqual(named(commentAfter(block, ');   ')), { total: quote.total });
    const back = refund(quote, [
      { line: 0, quantity: 1 },
      { line: 1, quantity: 1 },
    ]);
    assert.equal(back.total, Number(commentAfter(block, 'back.total;')));
    assert.deepEqual(back.lines, literal(commentAfter(block, 'back.lines;')));
    assert.deepEqual(back.taxes, literal(commentAfter(block, 'back.taxes;')));
  });

  test('the paragraph below it: what three espressi and one of them cost', () => {
    const line = quote.lines[0];
    const one = refund(quote, [{ line: 0, quantity: 1 }]).lines[0];
    assert.ok(prose.includes(`The three espressi cost ${euros(line?.gross)} together`));
    assert.ok(prose.includes(`is ${euros(one?.gross)} – not the ${euros(280)} of the menu`));
  });

  test('the second block: one espresso back three times, with `returnedBefore`', () => {
    const block = blockWith(text, 'returnedBefore: 2 }]).lines[0];');
    const calls = block.split('\n');
    assert.equal(calls.length, 3);
    let net = 0;
    let tax = 0;
    for (const [before, call] of calls.entries()) {
      const returned = before === 0 ? '' : `, returnedBefore: ${before}`;
      assert.ok(call.startsWith(`refund(quote, [{ line: 0, quantity: 1${returned} }]).lines[0];`));
      const item = { line: 0, quantity: 1, ...(before === 0 ? {} : { returnedBefore: before }) };
      const got = refund(quote, [item]).lines[0];
      assert.deepEqual(named(commentAfter(call, '.lines[0];')), { net: got?.net, tax: got?.tax });
      net += got?.net ?? 0;
      tax += got?.tax ?? 0;
    }
    assert.equal(net, quote.lines[0]?.net);
    assert.equal(tax, quote.lines[0]?.tax);
    assert.ok(prose.includes(`the line's net of ${euros(net)} and its tax of ${euros(tax)}`));
    const first = refund(quote, [{ line: 0, quantity: 1 }]).lines[0]?.net ?? 0;
    assert.ok(prose.includes(`would give back ${euros(3 * first)} net`));
  });

  test('the third block: an order paid in cash, back in three parts', () => {
    const block = blockWith(text, 'const cashRounding = { step: 5 };');
    hasAll(block, [
      "{ sku: 'coffee', unitPrice: 349, quantity: 2 },",
      "{ sku: 'cake', unitPrice: 424, quantity: 1 },",
      'const first = refund(quote, [{ line: 0, quantity: 1 }], { cashRounding });',
      'const second = refund(quote, [{ line: 0, quantity: 1, returnedBefore: 1 }], {',
      'const third = refund(quote, [{ line: 1, quantity: 1 }], {',
    ]);
    const cashRounding = { step: 5 };
    const paid = price(
      [
        { sku: 'coffee', unitPrice: 349, quantity: 2 },
        { sku: 'cake', unitPrice: 424, quantity: 1 },
      ],
      [],
      { cashRounding },
    );
    assert.deepEqual(named(commentAfter(block, ');   ')), {
      total: paid.total,
      payable: paid.payable,
    });
    const first = refund(paid, [{ line: 0, quantity: 1 }], { cashRounding });
    const second = refund(paid, [{ line: 0, quantity: 1, returnedBefore: 1 }], {
      cashRounding,
      refundedBefore: first.total,
    });
    const third = refund(paid, [{ line: 1, quantity: 1 }], {
      cashRounding,
      refundedBefore: first.total + second.total,
    });
    // The block writes the two sums as numbers.
    assert.ok(block.includes(`refundedBefore: ${first.total}, `));
    assert.ok(block.includes(`refundedBefore: ${first.total + second.total}, `));
    const said = [...block.matchAll(/\n\/\/ (total .*)/g)].map((match) => named(match[1] ?? ''));
    assert.deepEqual(
      said,
      [first, second, third].map((back) => ({
        total: back.total,
        payable: back.payable,
        rounding: back.rounding,
      })),
    );

    // The paragraphs around the block.
    const [a, b, c] = [first, second, third].map((back) => roundToStep(back.total, 5));
    assert.ok(prose.includes(`cost ${euros(paid.total)} and were paid as ${euros(paid.payable)}`));
    const alone = `${euros(a)}, ${euros(b)} and ${euros(c)}`;
    assert.ok(prose.includes(`the three refunds would be ${alone} – five cents more`));
    assert.equal((a ?? 0) + (b ?? 0) + (c ?? 0) - (paid.payable ?? 0), 5);
    const two = first.total + second.total;
    const sums = [first.total, two, paid.total].map((sum) => euros(roundToStep(sum, 5)));
    assert.ok(
      prose.includes(
        `${sums[0]}, then ${sums[1]} for ${euros(two)}, then ${sums[2]} for ${euros(paid.total)}.`,
      ),
    );
    assert.equal(first.total + second.total + third.total, paid.total);
  });

  test('the last block: the two espressi that are kept, and the beans, cost the same', () => {
    const block = blockWith(text, 'const kept = price(keptLines');
    const kept = price(
      [
        { sku: 'espresso', unitPrice: 280, quantity: 2, taxRate: 1900 },
        { sku: 'beans-250g', unitPrice: 1190, quantity: 2, taxRate: 700 },
      ],
      rules,
      { taxMode: 'inclusive' },
    );
    const back = quote.total - kept.total;
    assert.ok(
      block.includes(
        `// ${back} here: two espressi and the beans cost ${euros(kept.total)} as well`,
      ),
    );
    assert.ok(prose.includes(`two cost ${euros(2 * 280)} on the menu`));
  });
});

describe('README, "Tax rounding"', () => {
  const text = section('### Tax rounding');
  const prose = flat(text);
  // Three rolls as three lines: with one line of three, 'line' would round once as well.
  const rolls = [1, 2, 3].map((n) => ({ sku: `roll-${n}`, unitPrice: 99, quantity: 1 }));
  const taxOf = (taxRounding: 'line' | 'rate'): number =>
    price(rolls, [], { defaultTaxRate: 1900, taxRounding }).taxTotal;

  /** The cells of the table row that starts with `` `'<name>'` ``. */
  function row(name: string): string[] {
    const found = text.split('\n').filter((line) => line.startsWith(`| \`'${name}'\` |`));
    assert.equal(found.length, 1, `${found.length} table rows for '${name}'`);
    return (found[0] ?? '')
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
  }

  test('the sentence above the table names the price and the rate of the rows', () => {
    assert.ok(prose.includes(`Three rolls at ${euros(99)} net with 19 % tax:`));
  });

  test("the row of 'line': the tax of one roll, three times", () => {
    const one = price(rolls.slice(0, 1), [], { defaultTaxRate: 1900 }).taxTotal;
    const [, how, tax] = row('line');
    assert.equal(tax, euros(taxOf('line')));
    assert.equal(how, `${euros(99)} × 19 % = 0.1881 → ${euros(one)}, three times`);
    assert.equal(taxOf('line'), 3 * one);
    // 'line' is the default.
    assert.equal(price(rolls, [], { defaultTaxRate: 1900 }).taxTotal, taxOf('line'));
  });

  test("the row of 'rate': the tax of the three together, once", () => {
    const quote = price(rolls, [], { defaultTaxRate: 1900, taxRounding: 'rate' });
    const [, how, tax] = row('rate');
    assert.equal(tax, euros(quote.taxTotal));
    assert.equal(how, `${euros(quote.netTotal)} × 19 % = 0.5643 → ${euros(quote.taxTotal)}, once`);
    // "`taxes` shows exactly the rate applied to its total", and the lines carry the split.
    assert.deepEqual(quote.taxes, [{ rate: 1900, net: 297, tax: 56 }]);
    assert.equal(
      quote.lines.reduce((sum, line) => sum + line.tax, 0),
      quote.taxTotal,
    );
  });

  test('the two rows differ, so the table shows a difference', () => {
    assert.notEqual(taxOf('line'), taxOf('rate'));
  });

  test("with taxMode 'inclusive' the total is the same, the split is not", () => {
    assert.ok(
      prose.includes("With `taxMode: 'inclusive'` the total does not change between the two"),
    );
    // The same rolls at 0.99 with the tax in the price: 0.16 three times, or 0.47 once.
    const inclusive = (taxRounding: 'line' | 'rate') =>
      price(rolls, [], { defaultTaxRate: 1900, taxMode: 'inclusive', taxRounding });
    const [line, rate] = [inclusive('line'), inclusive('rate')];
    assert.equal(line.total, 297);
    assert.equal(rate.total, 297);
    assert.deepEqual([line.netTotal, line.taxTotal], [249, 48]);
    assert.deepEqual([rate.netTotal, rate.taxTotal], [250, 47]);
  });
});

describe('README, "Cash rounding"', () => {
  const text = section('### Cash rounding');
  const prose = flat(text);

  test('the section has its one code block', () => {
    assert.equal(blocks(text).length, 1);
  });

  test('the block: total, payable and rounding of one quote', () => {
    const block = blockWith(text, 'cashRounding: { step: 5 }');
    assert.ok(block.includes('const quote = price(lines, rules, { cashRounding: { step: 5 } });'));
    const said = (field: string): number =>
      Number.parseInt(commentAfter(block, `quote.${field};`), 10);
    // The block does not say which cart; any cart with the total it prints will do.
    const quote = price([{ sku: 'lunch', unitPrice: said('total'), quantity: 1 }], [], {
      cashRounding: { step: 5 },
    });
    assert.equal(quote.total, said('total'));
    assert.equal(quote.payable, said('payable'));
    assert.equal(quote.rounding, said('rounding'));
    assert.equal(said('rounding'), said('payable') - said('total'));
    assert.ok(commentAfter(block, 'quote.rounding;').includes('payable - total'));
    // The sentence above the block has the same two amounts.
    const paid = `a total of ${euros(quote.total)} is paid as ${euros(quote.payable)} in cash`;
    assert.ok(prose.includes(`${paid} and as ${euros(quote.total)} by card`));
  });

  test('the modes, and the amount exactly between two multiples', () => {
    assert.ok(prose.includes("`mode` is `'nearest'` (default), `'down'` or `'up'`"));
    const [, amount, result, step] =
      /\((\d+) becomes (\d+) at step (\d+)\)/.exec(prose)?.map(Number) ?? [];
    assert.ok(amount !== undefined && result !== undefined && step !== undefined);
    assert.equal(step % 2, 0);
    assert.equal(amount % step, step / 2);
    assert.equal(roundToStep(amount, step), result);
    assert.equal(roundToStep(amount, step, 'nearest'), result);
    assert.equal(roundToStep(amount, step, 'up'), result);
    assert.equal(roundToStep(amount, step, 'down'), result - step);
  });

  test('`roundToStep` on its own gives what the quote gives', () => {
    assert.ok(prose.includes('`roundToStep(amount, step, mode?)` is the same rounding on its own'));
    for (const mode of ['nearest', 'down', 'up'] as const) {
      for (let total = 1115; total <= 1125; total++) {
        const quote = price([{ sku: 'lunch', unitPrice: total, quantity: 1 }], [], {
          cashRounding: { step: 5, mode },
        });
        assert.equal(quote.payable, roundToStep(total, 5, mode));
      }
    }
  });
});

/** The issues a comment lists: `{ path: 'rules[0].rate', message: 'must be at most 10000' }`. */
function issuesIn(comment: string): { path: string; message: string }[] {
  const found = comment.matchAll(/path: '([^']*)',\s*message: '([^']*)'/g);
  return [...found].map(([, path, message]) => ({ path: path ?? '', message: message ?? '' }));
}

describe('README, "Rules from JSON"', () => {
  const whole = section('## Rules from JSON');
  // Without the part about the schema, which has blocks of its own.
  const text = whole.slice(0, whole.indexOf('\n### '));
  const prose = flat(text);
  const input: unknown = [
    { id: 'spring', kind: 'percentOff', rate: 15000 },
    { id: 'spring', kind: 'cartAmountOff', amount: 500, minAmout: 5000 },
  ];

  test('the part before the schema has one `ts` block, with the two rules', () => {
    assert.equal(blocks(text).length, 1);
    hasAll(blockWith(text, 'validateRules(['), [
      "import { parseRules, validateRules } from 'open-pricing-engine';",
      "{ id: 'spring', kind: 'percentOff', rate: 15000 },",
      "{ id: 'spring', kind: 'cartAmountOff', amount: 500, minAmout: 5000 },",
    ]);
  });

  test('`validateRules`: the three issues, with their places and in this order', () => {
    const said = issuesIn(commentAfter(blockWith(text, 'validateRules(['), ']);'));
    assert.equal(said.length, 3);
    assert.deepEqual(validateRules(input), said);
  });

  test('`parseRules` throws one error that lists them all, as `.issues` and in its message', () => {
    const block = blockWith(text, 'validateRules([');
    assert.ok(commentAfter(block, 'parseRules(JSON.parse(text));').includes('RuleFormatError'));
    const said = issuesIn(commentAfter(block, ']);'));
    assert.throws(
      () => parseRules(input),
      (error: unknown) => {
        assert.ok(error instanceof RuleFormatError);
        assert.deepEqual(error.issues, said);
        for (const issue of said) assert.ok(error.message.includes(issue.message));
        return true;
      },
    );
    assert.ok(prose.includes('`parseRules` returns the rules or throws one error that lists them'));
  });

  test('`parseRules` hands usable rules back as they came, also through JSON', () => {
    const rules = [{ id: 'spring', kind: 'percentOff', rate: 1500 }];
    assert.deepEqual(parseRules(JSON.parse(JSON.stringify(rules))), rules);
    assert.deepEqual(validateRules(rules), []);
  });

  test('`price` stops at the first problem of the same rules', () => {
    const said = '`price` runs its own checks as before and stops at the first problem';
    assert.ok(prose.includes(said));
    assert.equal(validateRules(input)[0]?.path, 'rules[0].rate');
    assert.throws(
      () => price([{ sku: 'coffee', unitPrice: 300, quantity: 1 }], input as Rule[]),
      (error: unknown) => {
        assert.ok(error instanceof PricingError);
        assert.ok(!(error instanceof RuleFormatError));
        // One sentence, about the rate of the first rule; nothing about the other two problems.
        assert.equal(error.message, 'rule spring: rate is more than 100 %');
        return true;
      },
    );
  });
});

describe('README, "Half price instead of free"', () => {
  const text = section('### Half price instead of free');
  const prose = flat(text);
  const coffee: CartLine[] = [{ sku: 'coffee', unitPrice: 350, quantity: 2 }];
  const rules: Rule[] = [
    { id: 'second-half', kind: 'buyXGetY', buy: 1, free: 1, rate: 5000 },
    {
      id: 'pastries',
      kind: 'cheapestFree',
      groupSize: 3,
      free: 1,
      rate: 5000,
      target: { tags: ['pastry'] },
    },
    {
      id: 'mug',
      kind: 'giftWith',
      buy: 2,
      free: 1,
      rate: 2500,
      target: { skus: ['beans'] },
      gift: { skus: ['mug'] },
    },
  ];

  test('the section has one `ts` block, with the three rules and the cart', () => {
    assert.equal(blocks(text).length, 1);
    hasAll(blockWith(text, "id: 'second-half'"), [
      "{ id: 'second-half', kind: 'buyXGetY', buy: 1, free: 1, rate: 5000 },",
      "id: 'pastries',",
      "kind: 'cheapestFree',",
      'groupSize: 3,',
      "target: { tags: ['pastry'] },",
      "id: 'mug',",
      "kind: 'giftWith',",
      'rate: 2500,',
      "gift: { skus: ['mug'] },",
      "price([{ sku: 'coffee', unitPrice: 350, quantity: 2 }], rules).lines[0]?.adjustments;",
    ]);
  });

  test('two coffees: the adjustment the block prints', () => {
    const block = blockWith(text, "id: 'second-half'");
    const said = literal(commentAfter(block, '.lines[0]?.adjustments;'));
    assert.deepEqual(price(coffee, rules).lines[0]?.adjustments, said);
    assert.deepEqual(said, [{ ruleId: 'second-half', amount: 350 / 2 }]);
  });

  test('the comments of the other two rules: half a pastry, a quarter of a mug', () => {
    const block = blockWith(text, "id: 'second-half'");
    hasAll(block, [
      '// The second one at half price.',
      '// Take three pastries, the cheapest at half price.',
      '// Two bags of beans, and a mug is 25 % off.',
    ]);
    const cart: CartLine[] = [
      { sku: 'croissant', unitPrice: 220, quantity: 2, tags: ['pastry'] },
      { sku: 'roll', unitPrice: 180, quantity: 1, tags: ['pastry'] },
      { sku: 'beans', unitPrice: 1190, quantity: 2 },
      { sku: 'mug', unitPrice: 1200, quantity: 1 },
    ];
    const quote = price(cart, rules.slice(1));
    assert.deepEqual(
      quote.lines.map((line) => line.adjustments),
      [[], [{ ruleId: 'pastries', amount: 90 }], [], [{ ruleId: 'mug', amount: 300 }]],
    );
  });

  test('a rate of 10000 gives what the rule gives without one', () => {
    assert.ok(prose.includes('a rate of 10000 gives exactly what the rule gives without one'));
    const cart: CartLine[] = [
      { sku: 'croissant', unitPrice: 220, quantity: 2, tags: ['pastry'] },
      { sku: 'roll', unitPrice: 185, quantity: 3, tags: ['pastry'] },
      { sku: 'beans', unitPrice: 1190, quantity: 5 },
      { sku: 'mug', unitPrice: 1200, quantity: 2 },
    ];
    const withRate = (rate: number | undefined): Rule[] =>
      rules.map((rule) => {
        const { rate: _, ...rest } = rule as Rule & { rate?: number };
        return (rate === undefined ? rest : { ...rest, rate }) as Rule;
      });
    const full = price(cart, withRate(10000));
    assert.deepEqual(full, price(cart, withRate(undefined)));
    assert.ok(full.discountTotal > price(cart, withRate(5000)).discountTotal);
  });

  test('`rate` is a whole number from 1 to 10000, and `bundlePrice` does not take it', () => {
    assert.ok(prose.includes('`rate` is a whole number from 1 to 10000'));
    const issues = (rate: number): string[] =>
      validateRules([{ id: 'half', kind: 'buyXGetY', buy: 1, free: 1, rate }]).map(
        (issue) => issue.path,
      );
    assert.deepEqual(issues(1), []);
    assert.deepEqual(issues(10000), []);
    for (const rate of [0, 10001, 2500.5]) assert.deepEqual(issues(rate), ['rules[0].rate']);
    assert.deepEqual(
      validateRules([{ id: 'three', kind: 'bundlePrice', size: 3, price: 1000, rate: 5000 }]),
      [{ path: 'rules[0].rate', message: 'is not a known field' }],
    );
  });
});

describe('README, "Lines a rule leaves out"', () => {
  const text = section('### Lines a rule leaves out');
  const prose = flat(text);
  const cart: CartLine[] = [
    { sku: 'coffee', unitPrice: 300, quantity: 2, tags: ['drinks'] },
    { sku: 'cake', unitPrice: 450, quantity: 1, tags: ['food'] },
    { sku: 'gift-card', unitPrice: 2500, quantity: 1, tags: ['voucher'] },
    { sku: 'deposit', unitPrice: 25, quantity: 2, tags: ['drinks', 'deposit'] },
  ];
  const rules: Rule[] = [
    {
      id: 'ten-off',
      kind: 'percentOff',
      rate: 1000,
      target: { exceptTags: ['voucher', 'deposit'] },
    },
  ];
  const cola = {
    id: 'drinks',
    kind: 'percentOff',
    rate: 1000,
    target: { skus: ['coffee', 'cola'], exceptSkus: ['cola'] },
  };

  test('the section has its two code blocks', () => {
    assert.equal(blocks(text).length, 2);
  });

  test('the first block: the discount of each line, and the total', () => {
    const block = blockWith(text, "id: 'ten-off'");
    hasAll(block, [
      "kind: 'percentOff',",
      'rate: 1000,',
      "target: { exceptTags: ['voucher', 'deposit'] },",
      "{ sku: 'coffee', unitPrice: 300, quantity: 2, tags: ['drinks'] },",
      "{ sku: 'cake', unitPrice: 450, quantity: 1, tags: ['food'] },",
      "{ sku: 'gift-card', unitPrice: 2500, quantity: 1, tags: ['voucher'] },",
      "{ sku: 'deposit', unitPrice: 25, quantity: 2, tags: ['drinks', 'deposit'] },",
    ]);
    const quote = price(cart, rules);
    const discounts = literal(commentAfter(block, 'quote.lines.map((line) => line.discount);'));
    assert.deepEqual(
      quote.lines.map((line) => line.discount),
      discounts,
    );
    assert.equal(quote.total, Number(commentAfter(block, 'quote.total;')));
    // 10 % of the coffees and of the cake; the gift card and the deposit at their price.
    assert.deepEqual(discounts, [60, 45, 0, 0]);
    assert.equal(quote.total, 600 + 450 + 2500 + 50 - 60 - 45);
  });

  test('"the drinks, without their deposit": an exception wins over `tags`', () => {
    assert.ok(prose.includes("so `{ tags: ['drinks'], exceptTags: ['deposit'] }` is"));
    const drinks: Rule[] = [
      {
        id: 'drinks',
        kind: 'percentOff',
        rate: 1000,
        target: { tags: ['drinks'], exceptTags: ['deposit'] },
      },
    ];
    assert.deepEqual(
      price(cart, drinks).lines.map((line) => line.discount),
      [60, 0, 0, 0],
    );
  });

  test('the second block: what `validateRules` says about a sku in both lists', () => {
    const block = blockWith(text, "id: 'drinks'");
    hasAll(block, [
      "kind: 'percentOff',",
      'rate: 1000,',
      "target: { skus: ['coffee', 'cola'], exceptSkus: ['cola'] },",
    ]);
    const said = issuesIn(commentAfter(block, ']);'));
    assert.equal(said.length, 1);
    assert.deepEqual(validateRules([cola]), said);
  });

  test('a sku and a tag are not compared with each other', () => {
    assert.ok(prose.includes("`{ skus: ['cola'], exceptTags: ['deposit'] }` is fine"));
    const target = { skus: ['cola'], exceptTags: ['deposit'] };
    assert.deepEqual(validateRules([{ ...cola, target }]), []);
    const tags = { tags: ['drinks', 'deposit'], exceptTags: ['deposit'] };
    assert.deepEqual(
      validateRules([{ ...cola, target: tags }]).map((issue) => issue.path),
      ['rules[0].target.exceptTags[0]'],
    );
  });

  test('`price` does not make the check: the exception wins without a word', () => {
    assert.ok(prose.includes('`price` does not make the check'));
    const quote = price(
      [
        { sku: 'coffee', unitPrice: 300, quantity: 1 },
        { sku: 'cola', unitPrice: 250, quantity: 1 },
      ],
      [cola as Rule],
    );
    assert.deepEqual(
      quote.lines.map((line) => line.discount),
      [30, 0],
    );
  });
});

describe('README, "A cap on a rule"', () => {
  const text = section('### A cap on a rule');
  const prose = flat(text);
  const cart: CartLine[] = [
    { sku: 'laptop', unitPrice: 90000, quantity: 1 },
    { sku: 'phone', unitPrice: 30000, quantity: 1 },
  ];
  const capped: Rule = { id: 'welcome', kind: 'percentOff', rate: 2000, maxDiscount: 5000 };
  const { maxDiscount: cap, ...uncapped } = capped;

  test('the section has one `ts` block, with the rule', () => {
    assert.equal(blocks(text).length, 1);
    const block = blockWith(text, "id: 'welcome'");
    assert.ok(
      block.includes("{ id: 'welcome', kind: 'percentOff', rate: 2000, maxDiscount: 5000 }"),
    );
    assert.equal(commentAfter(block, 'maxDiscount: 5000 }'), `20 % off, at most ${euros(cap)}`);
  });

  test('the laptop and the phone: what comes off without the cap and with it', () => {
    const said = `A laptop at ${euros(90000)} and a phone at ${euros(30000)} with the rule above`;
    assert.ok(prose.includes(said));
    const without = price(cart, [uncapped]).lines.map((line) => line.discount);
    const withCap = price(cart, [capped]).lines.map((line) => line.discount);
    const [laptop, phone] = without;
    assert.ok(prose.includes(`would get ${euros(laptop)} and ${euros(phone)} off`));
    const [less, least] = withCap;
    assert.ok(prose.includes(`with the cap they get ${euros(less)} and ${euros(least)}`));
    assert.deepEqual(without, [18000, 6000]);
    assert.deepEqual(withCap, [3750, 1250]);
  });

  test('the outcome stays `applied`, with the cap as its amount', () => {
    assert.ok(prose.includes('The outcome stays `applied` and its `amount` is what was taken off'));
    const [outcome] = price(cart, [capped]).rules;
    assert.equal(outcome?.status, 'applied');
    assert.equal(outcome?.amount, cap);
  });

  test('below the cap the rule works as without it', () => {
    assert.ok(prose.includes('Below the cap the rule works as without it.'));
    const small: CartLine[] = [{ sku: 'phone', unitPrice: 24999, quantity: 1 }];
    assert.deepEqual(price(small, [capped]), price(small, [uncapped]));
    assert.equal(price(small, [capped]).discountTotal, 5000);
  });

  test('on a cart rule the cap is one more upper limit', () => {
    assert.ok(prose.includes('on a cart rule it is one more upper limit'));
    const rule: Rule = { id: 'welcome', kind: 'cartPercentOff', rate: 2000, maxDiscount: 5000 };
    const quote = price(cart, [rule]);
    assert.equal(quote.rules[0]?.amount, 5000);
    assert.deepEqual(
      quote.lines.map((line) => line.discount),
      [3750, 1250],
    );
  });
});

// 2026-12-21 is a Monday, 2026-12-25 a Friday, 2026-12-26 a Saturday, 2026-12-27 a Sunday.
describe('README, "Hours of the week"', () => {
  const text = section('### Hours of the week');
  const prose = flat(text);
  const beer: CartLine = { sku: 'beer', unitPrice: 500, quantity: 2, tags: ['drinks'] };
  const happyHour: Rule = {
    id: 'happy-hour',
    kind: 'percentOff',
    rate: 2000,
    target: { tags: ['drinks'] },
    hours: [
      { days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' },
      { days: [6], from: '15:00', until: '18:00' },
    ],
  };
  const during = (hours: readonly WeekHours[]): Rule => ({ ...happyHour, hours });
  /** The outcome of one rule for two beers at a moment; UTC unless a zone is given. */
  const outcomeAt = (rule: Rule, at: string, timeZone?: string) => {
    const options = timeZone === undefined ? { at: new Date(at) } : { at: new Date(at), timeZone };
    return price([beer], [rule], options).rules[0];
  };
  /** Whether a rule with these hours is on at a moment of the clock in UTC. */
  const on = (hours: readonly WeekHours[], at: string): boolean =>
    outcomeAt(during(hours), `${at}:00Z`)?.status === 'applied';
  /** The moment a block prices at: the text inside its `new Date('…')`. */
  const momentOf = (block: string): string => {
    const found = /at: new Date\('([^']+)'\)/.exec(block);
    assert.ok(found, 'the block has no `at: new Date(…)`');
    return found[1] ?? '';
  };

  test('the section has four `ts` blocks; the first is the rule with its two windows', () => {
    assert.equal(blocks(text).length, 4);
    hasAll(blockWith(text, 'hours: ['), [
      "id: 'happy-hour',",
      "kind: 'percentOff',",
      'rate: 2000,',
      "target: { tags: ['drinks'] },",
      "{ days: [1, 2, 3, 4, 5], from: '17:00', until: '19:00' }, // Monday to Friday",
      "{ days: [6], from: '15:00', until: '18:00' },             // Saturday",
    ]);
  });

  test('"17:00 to 19:00 is on at 18:59 and off at 19:00", and `from` counts', () => {
    assert.ok(prose.includes('so 17:00 to 19:00 is on at 18:59 and off at 19:00.'));
    assert.ok(prose.includes('1 for Monday to 7 for Sunday'));
    const hours = happyHour.hours ?? [];
    assert.equal(on(hours, '2026-12-21T16:59'), false);
    assert.equal(on(hours, '2026-12-21T17:00'), true);
    assert.equal(on(hours, '2026-12-21T18:59'), true);
    assert.equal(on(hours, '2026-12-21T19:00'), false);
    // The comments of the block: the first window is Monday to Friday, the second is Saturday.
    assert.equal(on(hours, '2026-12-25T18:00'), true);
    assert.equal(on(hours, '2026-12-26T18:00'), false);
    assert.equal(on(hours, '2026-12-26T15:00'), true);
    assert.equal(on(hours, '2026-12-26T17:59'), true);
    assert.equal(on(hours, '2026-12-27T17:30'), false);
  });

  test('the table: each window is on when its row says, and off next to it', () => {
    // What the right column says, and moments that are on and off for it.
    const expected: Record<string, { on: string[]; off: string[] }> = {
      'all of Sunday': {
        on: ['2026-12-27T00:00', '2026-12-27T23:59'],
        off: ['2026-12-26T23:59', '2026-12-28T00:00'],
      },
      'every day at lunch': {
        on: ['2026-12-21T12:00', '2026-12-24T13:59', '2026-12-27T12:30'],
        off: ['2026-12-21T11:59', '2026-12-24T14:00'],
      },
      'Monday from 18:00 to the end of the day': {
        on: ['2026-12-21T18:00', '2026-12-21T23:59'],
        off: ['2026-12-21T17:59', '2026-12-22T00:00', '2026-12-22T18:00'],
      },
      'every day from midnight to 06:00': {
        on: ['2026-12-21T00:00', '2026-12-26T05:59'],
        off: ['2026-12-21T06:00', '2026-12-26T23:59'],
      },
      'Friday 22:00 to Saturday 02:00': {
        on: ['2026-12-25T22:00', '2026-12-25T23:59', '2026-12-26T00:00', '2026-12-26T01:59'],
        off: ['2026-12-25T21:59', '2026-12-26T02:00', '2026-12-26T22:00', '2026-12-25T01:00'],
      },
    };
    const rows = text
      .split('\n')
      .filter((line) => line.startsWith('| `{'))
      .map((line) => line.split('|').map((cell) => cell.trim()));
    assert.deepEqual(
      rows.map((cells) => cells[2]),
      Object.keys(expected),
    );
    for (const cells of rows) {
      const window = literal((cells[1] ?? '').replaceAll('`', '')) as WeekHours;
      const moments = expected[cells[2] ?? ''];
      assert.deepEqual(validateRules([during([window])]), [], cells[1]);
      for (const at of moments?.on ?? []) assert.equal(on([window], at), true, `${cells[1]} ${at}`);
      for (const at of moments?.off ?? []) {
        assert.equal(on([window], at), false, `${cells[1]} ${at}`);
      }
    }
  });

  test('a window that ends before it starts belongs to the day it starts on', () => {
    assert.ok(
      prose.includes("Friday's night is on at 01:00 on Saturday and off at 01:00 on Friday."),
    );
    const night: WeekHours[] = [{ days: [5], from: '22:00', until: '02:00' }];
    assert.equal(on(night, '2026-12-26T01:00'), true);
    assert.equal(on(night, '2026-12-25T01:00'), false);
  });

  test('"a window with the same `from` and `until` is 24 hours from that time"', () => {
    assert.ok(prose.includes('A window with the same `from` and `until` is 24 hours from that'));
    const day: WeekHours[] = [{ days: [1], from: '09:00', until: '09:00' }];
    assert.equal(on(day, '2026-12-21T08:59'), false);
    assert.equal(on(day, '2026-12-21T09:00'), true);
    assert.equal(on(day, '2026-12-22T08:59'), true);
    assert.equal(on(day, '2026-12-22T09:00'), false);
  });

  test('the hours are read in the time zone of the option, and in UTC without it', () => {
    assert.ok(prose.includes('such as `Europe/Berlin`; without the option it is UTC.'));
    hasAll(blockWith(text, 'at: new Date(),'), [
      "price(lines, rules, { at: new Date(), timeZone: 'Europe/Berlin' });",
    ]);
    // 16:30 in UTC is 17:30 in Berlin in winter.
    const at = '2026-12-21T16:30:00Z';
    assert.equal(outcomeAt(happyHour, at)?.status, 'notValidNow');
    assert.equal(outcomeAt(happyHour, at, 'Europe/Berlin')?.status, 'applied');
    const later = '2026-12-21T18:30:00Z';
    assert.equal(outcomeAt(happyHour, later)?.status, 'applied');
    assert.equal(outcomeAt(happyHour, later, 'Europe/Berlin')?.status, 'notValidNow');
  });

  test('outside its hours a rule takes nothing off, and an exclusive one blocks nothing', () => {
    assert.ok(prose.includes('an `exclusive` rule that is off blocks nothing.'));
    assert.ok(prose.includes('a rule with dates and hours needs both.'));
    const morning = { at: new Date('2026-12-21T09:00:00Z') };
    const other: Rule = { id: 'other', kind: 'percentOff', rate: 1000 };
    const quote = price([beer], [{ ...happyHour, exclusive: true }, other], morning);
    assert.deepEqual(
      quote.rules.map((outcome) => [outcome.ruleId, outcome.status, outcome.amount]),
      [
        ['happy-hour', 'notValidNow', 0],
        ['other', 'applied', 100],
      ],
    );
    // In its hours but before its dates: off.
    const dated: Rule = { ...happyHour, validFrom: '2027-01-01T00:00:00Z' };
    assert.equal(outcomeAt(dated, '2026-12-21T17:30:00Z')?.status, 'notValidNow');
    assert.equal(outcomeAt(dated, '2027-01-04T17:30:00Z')?.status, 'applied');
  });

  test('the `startsAt` block: the outcome of the example order on the Monday morning', () => {
    const block = blockWith(text, 'startsAt');
    hasAll(block, ['const quote = price(lines, rules, {', "timeZone: 'Europe/Berlin',"]);
    const printed = literal(
      commentAfter(block, "quote.rules.find((outcome) => outcome.ruleId === 'happy-hour');"),
    );
    // `lines` and `rules` are the order and the rules of example/order.ts.
    const quote = price(orderCart, orderRules, {
      at: new Date(momentOf(block)),
      timeZone: 'Europe/Berlin',
    });
    assert.deepEqual(
      quote.rules.find((outcome) => outcome.ruleId === 'happy-hour'),
      printed,
    );
    // The rule of this section, with its Saturday window, answers the same for two beers.
    const own = price([beer], [happyHour], {
      at: new Date(momentOf(block)),
      timeZone: 'Europe/Berlin',
    });
    assert.deepEqual(own.rules[0], printed);
    assert.ok(prose.includes('That is 17:00 in Berlin, written as an instant in UTC'));
    assert.equal((printed as { startsAt: string }).startsAt, '2026-12-21T16:00:00.000Z');
    assert.ok(prose.includes('prints `on from Mon 17:00`'));
    assert.ok(receipt(new Date(momentOf(block))).includes('notValidNow (on from Mon 17:00)'));
  });

  test('what `startsAt` is with dates, with both, and when there is none', () => {
    assert.ok(prose.includes('for a rule whose dates have not begun it is `validFrom`;'));
    assert.ok(prose.includes('with both it is the first moment both hold.'));
    assert.ok(prose.includes('A rule that has ended has no `startsAt`'));
    const morning = '2026-12-21T09:00:00Z';
    const validFrom = '2027-01-01T00:00:00Z';
    const dated: Rule = { id: 'sale', kind: 'percentOff', rate: 1000, validFrom };
    assert.equal(outcomeAt(dated, morning)?.startsAt, '2027-01-01T00:00:00.000Z');
    // 2027-01-01 is a Friday: the first happy hour of the year is that day at 17:00.
    const both: Rule = { ...happyHour, validFrom };
    assert.equal(outcomeAt(both, morning)?.startsAt, '2027-01-01T17:00:00.000Z');
    const ended: Rule = { ...happyHour, validUntil: '2026-12-01T00:00:00Z' };
    assert.deepEqual(outcomeAt(ended, morning), {
      ruleId: 'happy-hour',
      status: 'notValidNow',
      amount: 0,
    });
    // It ends at 12:00, before the next window opens at 17:00.
    const never: Rule = { ...happyHour, validUntil: '2026-12-21T12:00:00Z' };
    assert.equal(outcomeAt(never, morning)?.status, 'notValidNow');
    assert.equal(outcomeAt(never, morning)?.startsAt, undefined);
  });

  test('the `endsAt` block: the outcome of the example order in the happy hour', () => {
    const block = blockWith(text, 'endsAt');
    hasAll(block, ['const quote = price(lines, rules, {', "timeZone: 'Europe/Berlin',"]);
    const printed = literal(
      commentAfter(block, "quote.rules.find((outcome) => outcome.ruleId === 'happy-hour');"),
    );
    const quote = price(orderCart, orderRules, {
      at: new Date(momentOf(block)),
      timeZone: 'Europe/Berlin',
    });
    assert.deepEqual(
      quote.rules.find((outcome) => outcome.ruleId === 'happy-hour'),
      printed,
    );
    assert.ok(prose.includes('That is 19:00 in Berlin, enough for "happy hour until 19:00"'));
    assert.equal((printed as { endsAt: string }).endsAt, '2026-12-21T18:00:00.000Z');
    assert.ok(prose.includes('the example prints `until Mon 19:00`'));
    assert.ok(receipt(new Date(momentOf(block))).includes('applied (until Mon 19:00)'));
  });

  test('what `endsAt` is: touching windows, `validUntil`, and the rules that have none', () => {
    assert.ok(prose.includes('so 17:00 to 19:00 and 19:00 to 21:00 end at 21:00.'));
    const inside = '2026-12-21T17:30:00Z';
    const touching = during([
      { from: '17:00', until: '19:00' },
      { from: '19:00', until: '21:00' },
    ]);
    assert.equal(outcomeAt(touching, inside)?.endsAt, '2026-12-21T21:00:00.000Z');
    assert.ok(prose.includes('with both it is the one that comes first.'));
    const early: Rule = { ...happyHour, validUntil: '2026-12-21T18:00:00Z' };
    assert.equal(outcomeAt(early, inside)?.endsAt, '2026-12-21T18:00:00.000Z');
    const late: Rule = { ...happyHour, validUntil: '2026-12-31T00:00:00Z' };
    assert.equal(outcomeAt(late, inside)?.endsAt, '2026-12-21T19:00:00.000Z');
    // A rule that is on and does nothing for this cart carries it as well.
    assert.ok(prose.includes('also one that is `blocked` or has `noEffect` on this cart'));
    const food: Rule = { ...happyHour, target: { tags: ['food'] } };
    assert.deepEqual(outcomeAt(food, inside), {
      ruleId: 'happy-hour',
      status: 'noEffect',
      amount: 0,
      endsAt: '2026-12-21T19:00:00.000Z',
    });
    assert.ok(prose.includes('A rule without `hours` and `validUntil` has no `endsAt`'));
    const always: Rule = { id: 'always', kind: 'percentOff', rate: 1000 };
    assert.equal(outcomeAt(always, inside)?.endsAt, undefined);
    const wholeWeek = during([{ from: '00:00', until: '00:00' }]);
    assert.equal(outcomeAt(wholeWeek, inside)?.status, 'applied');
    assert.equal(outcomeAt(wholeWeek, inside)?.endsAt, undefined);
  });
});

describe('README, "How a cart is priced"', () => {
  const text = section('## How a cart is priced');
  const intro = text.slice(0, text.indexOf('\n### '));
  const prose = flat(intro);
  const unit = (sku: string, unitPrice: number, tag?: string, quantity = 1): CartLine =>
    tag === undefined ? { sku, unitPrice, quantity } : { sku, unitPrice, quantity, tags: [tag] };
  const discounts = (cart: CartLine[], rules: Rule[]): number[] =>
    price(cart, rules).lines.map((line) => line.discount);

  const menu: Rule = {
    id: 'menu',
    kind: 'bundleSlots',
    slots: [{ tags: ['main'] }, { tags: ['side'] }, { tags: ['drink'] }],
    price: 1000,
  };
  const plate: Rule = {
    id: 'plate',
    kind: 'bundleSlots',
    slots: [{ tags: ['main'] }, { tags: ['side'], count: 2 }],
    price: 1000,
  };
  const mug: Rule = {
    id: 'mug',
    kind: 'giftWith',
    buy: 2,
    free: 1,
    target: { skus: ['beans'] },
    gift: { skus: ['mug'] },
  };
  const mugFrom30: Rule = {
    id: 'mug-from-30',
    kind: 'giftFromAmount',
    minAmount: 3000,
    free: 1,
    target: { skus: ['beans'] },
    gift: { skus: ['mug'] },
  };

  test('the part before the first subsection has four `ts` blocks, one rule each', () => {
    assert.equal(blocks(intro).length, 4);
    hasAll(blockWith(intro, "id: 'menu'"), [
      "kind: 'bundleSlots'",
      "slots: [{ tags: ['main'] }, { tags: ['side'] }, { tags: ['drink'] }]",
      'price: 1000',
    ]);
    hasAll(blockWith(intro, "id: 'plate'"), [
      "kind: 'bundleSlots'",
      "slots: [{ tags: ['main'] }, { tags: ['side'], count: 2 }]",
      'price: 1000',
    ]);
    hasAll(blockWith(intro, "id: 'mug'"), [
      "kind: 'giftWith'",
      'buy: 2',
      'free: 1',
      "target: { skus: ['beans'] }",
      "gift: { skus: ['mug'] }",
    ]);
    hasAll(blockWith(intro, "id: 'mug-from-30'"), [
      "kind: 'giftFromAmount'",
      'minAmount: 3000',
      'free: 1',
      "target: { skus: ['beans'] }",
      "gift: { skus: ['mug'] }",
    ]);
  });

  test('"10 % off after 1.00 off is 10 % of the reduced amount"', () => {
    assert.ok(prose.includes('so 10 % off after 1.00 off is 10 % of the reduced amount'));
    const rules: Rule[] = [
      { id: 'one-off', kind: 'amountOffUnit', amount: 100 },
      { id: 'ten', kind: 'percentOff', rate: 1000 },
    ];
    const [line] = price([unit('shirt', 1000)], rules).lines;
    assert.deepEqual(line?.adjustments, [
      { ruleId: 'one-off', amount: 100 },
      { ruleId: 'ten', amount: 90 },
    ]);
  });

  test('a cart rule is spread by amount, and the parts add up to the discount', () => {
    assert.ok(prose.includes('so the parts add up to the discount exactly'));
    const cart = [unit('a', 333), unit('b', 333), unit('c', 334)];
    const quote = price(cart, [{ id: 'one-off', kind: 'cartAmountOff', amount: 100 }]);
    const parts = quote.lines.map((line) => line.discount);
    assert.deepEqual(parts, [33, 33, 34]);
    assert.equal(quote.rules[0]?.amount, 100);
  });

  test('`minAmount` is compared with the sum of the targeted lines, after the line rules', () => {
    assert.ok(prose.includes('on the amounts the line rules left.'));
    assert.ok(prose.includes('`minAmount` is compared with the sum of the targeted lines,'));
    const wine: Rule = {
      id: 'wine',
      kind: 'cartPercentOff',
      rate: 1000,
      minAmount: 3000,
      target: { tags: ['wine'] },
    };
    const brie = unit('brie', 5000, 'cheese');
    // 30.00 of wine reach it, and the discount is on the wine only.
    assert.deepEqual(discounts([unit('red', 1500, 'wine', 2), brie], [wine]), [300, 0]);
    // 29.00 of wine do not, whatever else is in the cart.
    const short = price([unit('red', 1450, 'wine', 2), brie], [wine]);
    assert.deepEqual(short.rules, [
      { ruleId: 'wine', status: 'belowMinimum', amount: 0, missing: 100 },
    ]);
    // 1.00 off each bottle first: the 30.00 are 28.00 when the cart rule runs.
    const off: Rule = { id: 'one-off', kind: 'amountOffUnit', amount: 100 };
    const after = price([unit('red', 1500, 'wine', 2)], [off, wine]);
    assert.deepEqual(after.rules, [
      { ruleId: 'one-off', status: 'applied', amount: 200 },
      { ruleId: 'wine', status: 'belowMinimum', amount: 0, missing: 200 },
    ]);
  });

  test('"any six bottles, 10 % off": `minQuantity` is compared with units, not with lines', () => {
    assert.ok(prose.includes('`minQuantity` with their units ("any six bottles, 10 % off");'));
    const six: Rule = {
      id: 'six',
      kind: 'cartPercentOff',
      rate: 1000,
      minQuantity: 6,
      target: { tags: ['wine'] },
    };
    // Six units on two lines, and six on one.
    assert.deepEqual(
      discounts([unit('red', 1000, 'wine', 4), unit('white', 900, 'wine', 2)], [six]),
      [400, 180],
    );
    assert.deepEqual(discounts([unit('red', 1000, 'wine', 6)], [six]), [600]);
    // Five lines of one bottle are five units, and six glasses are no bottles.
    const five = ['a', 'b', 'c', 'd', 'e'].map((sku) => unit(sku, 1000, 'wine'));
    const quote = price([...five, unit('glass', 300, 'glasses', 6)], [six]);
    assert.deepEqual(quote.rules, [
      { ruleId: 'six', status: 'belowMinimum', amount: 0, next: { units: 1 } },
    ]);
  });

  test('"with both, both have to be reached"', () => {
    assert.ok(prose.includes('with both, both have to be reached.'));
    const both: Rule = {
      id: 'both',
      kind: 'cartPercentOff',
      rate: 1000,
      minAmount: 3000,
      minQuantity: 6,
      target: { tags: ['wine'] },
    };
    const outcome = (unitPrice: number, quantity: number) =>
      price([unit('red', unitPrice, 'wine', quantity)], [both]).rules[0];
    // Six bottles for 24.00: the units are there, the amount is not.
    assert.deepEqual(outcome(400, 6), {
      ruleId: 'both',
      status: 'belowMinimum',
      amount: 0,
      missing: 600,
    });
    // Two bottles for 40.00: the amount is there, the units are not.
    assert.deepEqual(outcome(2000, 2), {
      ruleId: 'both',
      status: 'belowMinimum',
      amount: 0,
      next: { units: 4 },
    });
    // Five bottles for 25.00: short of both.
    assert.deepEqual(outcome(500, 5), {
      ruleId: 'both',
      status: 'belowMinimum',
      amount: 0,
      missing: 500,
      next: { units: 1 },
    });
    assert.deepEqual(outcome(500, 6), { ruleId: 'both', status: 'applied', amount: 300 });
  });

  test('"leftover cents go to the lines that lost the largest fraction"', () => {
    assert.ok(prose.includes('leftover cents go to the lines that lost the largest fraction,'));
    const cart = [unit('a', 160), unit('b', 240), unit('c', 600)];
    const off = (amount: number): number[] =>
      discounts(cart, [{ id: 'off', kind: 'cartAmountOff', amount }]);
    // 0.10 by amount is 1.6, 2.4 and 6.0 cents: 1, 2 and 6 are nine, and the tenth goes to
    // the line that lost 0.6 of a cent – the smallest line, not the largest.
    assert.deepEqual(off(10), [2, 2, 6]);
    // 0.15 is 2.4, 3.6 and 9.0: the leftover cent goes to the middle line.
    assert.deepEqual(off(15), [2, 4, 9]);
    // 1.00 divides without a rest.
    assert.deepEqual(off(100), [16, 24, 60]);
  });

  test('six units and "3 for 2": the two cheapest of the six are free', () => {
    assert.ok(
      prose.includes(
        'With six units and "3 for 2" the two cheapest of the six are free, ' +
          'not the cheapest of each three',
      ),
    );
    const prices = [500, 400, 300, 900, 800, 700];
    const cart = prices.map((unitPrice, index) => unit(`item-${index}`, unitPrice));
    const rule: Rule = { id: '3-for-2', kind: 'cheapestFree', groupSize: 3, free: 1 };
    assert.deepEqual(discounts(cart, [rule]), [0, 400, 300, 0, 0, 0]);
    // The cheapest of each three, in cart order, would be 300 and 700.
    assert.notDeepEqual(discounts(cart, [rule]), [0, 0, 300, 0, 0, 700]);
  });

  test('"Units that cost the same are taken in cart order"', () => {
    assert.ok(prose.includes('Units that cost the same are taken in cart order.'));
    const cart = [unit('x', 500), unit('y', 500), unit('z', 500)];
    const rule: Rule = { id: '3-for-2', kind: 'cheapestFree', groupSize: 3, free: 1 };
    assert.deepEqual(discounts(cart, [rule]), [500, 0, 0]);
  });

  test('`bundlePrice`: the dearest units fill the group; a dearer group changes nothing', () => {
    assert.ok(prose.includes('("any 3 for 10.00")'));
    assert.ok(prose.includes('so the units left over are the cheapest ones and keep their price'));
    assert.ok(prose.includes('a rule never raises a price'));
    const rule: Rule = { id: 'any-3', kind: 'bundlePrice', size: 3, price: 1000 };
    const cart = [unit('a', 500, undefined, 2), unit('b', 400), unit('c', 200)];
    const quote = price(cart, [rule]);
    // 5.00 + 5.00 + 4.00 for 10.00; the unit at 2.00 is left over.
    assert.equal(quote.rules[0]?.amount, 400);
    assert.deepEqual(
      quote.lines.map((line) => line.discount),
      [286, 114, 0],
    );
    const cheap = price([unit('a', 300, undefined, 3)], [rule]);
    assert.equal(cheap.rules[0]?.status, 'noEffect');
    assert.equal(cheap.total, 900);
  });

  test('`menu`: the slot with the fewest units decides how many sets a cart holds', () => {
    assert.ok(
      prose.includes('so the slot with the fewest units decides how many sets a cart can hold'),
    );
    const cart = [
      unit('burger', 800, 'main', 2),
      unit('fries', 300, 'side'),
      unit('cola', 250, 'drink', 3),
    ];
    const quote = price(cart, [menu]);
    // One set: 8.00 + 3.00 + 2.50 for 10.00.
    assert.equal(quote.rules[0]?.amount, 350);
    assert.equal(quote.total, 2300);
  });

  test('`menu`: a second, cheaper lunch in the same cart is not made dearer', () => {
    const said =
      'stop at the first set whose units cost the price or less, so a second, cheaper lunch ' +
      'in the same cart is not made dearer to fill a set';
    assert.ok(prose.includes(said), said);
    const cart = [
      unit('burger', 800, 'main'),
      unit('toast', 400, 'main'),
      unit('fries', 300, 'side'),
      unit('slaw', 200, 'side'),
      unit('cola', 250, 'drink'),
      unit('water', 150, 'drink'),
    ];
    // The dearest of every slot is one set at 13.50; toast, slaw and water cost 7.50 together.
    assert.deepEqual(discounts(cart, [menu]), [207, 0, 78, 0, 65, 0]);
    assert.equal(price(cart, [menu]).total, 1750);
  });

  test('`plate`: a burger with fries and slaw is one set, and what it saves', () => {
    const burger = 800;
    const fries = 300;
    const slaw = 200;
    const said =
      `a burger at ${euros(burger)} with fries at ${euros(fries)} and slaw at ${euros(slaw)} ` +
      'is one set';
    assert.ok(prose.includes(said), said);
    const cart = [
      unit('burger', burger, 'main'),
      unit('fries', fries, 'side'),
      unit('slaw', slaw, 'side'),
    ];
    const quote = price(cart, [plate]);
    const saved = quote.rules[0]?.amount;
    assert.equal(saved, 300);
    assert.ok(prose.includes(`and the ${euros(saved)} it saves are spread over the three lines`));
    const parts = quote.lines.map((line) => line.discount);
    assert.deepEqual(parts, [185, 69, 46]);
    assert.ok(parts.every((part) => part > 0));
  });

  test('`plate`: "five sides are two sets and one side is left over"', () => {
    assert.ok(prose.includes('so five sides are two sets and one side is left over'));
    const cart = [unit('burger', 800, 'main', 3), unit('fries', 300, 'side', 5)];
    const quote = price(cart, [plate]);
    // A set is 8.00 + 2 × 3.00 for 10.00; the third burger has one side only.
    assert.equal(quote.rules[0]?.amount, 2 * 400);
    const one = price([unit('burger', 800, 'main'), unit('fries', 300, 'side', 2)], [plate]);
    assert.equal(one.rules[0]?.amount, 400);
  });

  test('"A line that matches two slots fills the first of them"', () => {
    assert.ok(prose.includes('A line that matches two slots fills the first of them (see'));
    const wrap = (quantity: number): CartLine => ({
      sku: 'wrap',
      unitPrice: 700,
      quantity,
      tags: ['main', 'side'],
    });
    const cola = unit('cola', 250, 'drink');
    const status = (cart: CartLine[]) => price(cart, [menu]).rules[0]?.status;
    // The wrap is a main here, so the side is missing – also with two wraps in the cart.
    assert.equal(status([wrap(1), cola]), 'noEffect');
    assert.equal(status([wrap(2), cola]), 'noEffect');
    // With fries the set is there, and the wrap is its main: 7.00 + 3.00 + 2.50 for 10.00.
    const quote = price([wrap(1), unit('fries', 300, 'side'), cola], [menu]);
    assert.equal(quote.rules[0]?.amount, 250);
    // The slots the other way round: the same wrap is the side, and a burger can be the main.
    const turned: Rule = {
      id: 'turned',
      kind: 'bundleSlots',
      slots: [{ tags: ['side'] }, { tags: ['main'] }, { tags: ['drink'] }],
      price: 1000,
    };
    const lunch = [wrap(1), unit('burger', 800, 'main'), cola];
    assert.equal(price(lunch, [menu]).rules[0]?.status, 'noEffect');
    assert.equal(price(lunch, [turned]).rules[0]?.amount, 750);
  });

  test('`mug`: the adjustment is on the mug and the beans keep their price', () => {
    assert.ok(prose.includes('so the adjustment is on the mug and the beans keep their price'));
    const cart = [unit('beans', 1200, undefined, 2), unit('mug', 900)];
    const [beans, gift] = price(cart, [mug]).lines;
    assert.deepEqual(beans?.adjustments, []);
    assert.deepEqual(gift?.adjustments, [{ ruleId: 'mug', amount: 900 }]);
  });

  test('`mug`: every full `buy` earns a gift, never more than the cart holds', () => {
    assert.ok(prose.includes('and never more than the cart holds'));
    assert.ok(prose.includes('The gift has to be a line of the cart'));
    const six = [unit('beans', 1200, undefined, 6), unit('mug', 900, undefined, 2)];
    assert.deepEqual(discounts(six, [mug]), [0, 1800]);
    const four = [unit('beans', 1200, undefined, 4), unit('mug', 900, undefined, 3)];
    assert.deepEqual(discounts(four, [mug]), [0, 1800]);
    const none = price([unit('beans', 1200, undefined, 2)], [mug]);
    assert.equal(none.rules[0]?.status, 'noEffect');
    assert.equal(none.lines.length, 1);
  });

  test('"buy any 2, get a mug free" is not earned by the mugs themselves', () => {
    assert.ok(
      prose.includes('so "buy any 2, get a mug free" is not earned by the mugs themselves'),
    );
    const any: Rule = { id: 'any-2', kind: 'giftWith', buy: 2, free: 1, gift: { skus: ['mug'] } };
    const mugs = price([unit('mug', 900, undefined, 3)], [any]);
    assert.equal(mugs.rules[0]?.status, 'noEffect');
    assert.equal(mugs.discountTotal, 0);
    const withTea = [unit('tea', 600, undefined, 2), unit('mug', 900)];
    assert.deepEqual(discounts(withTea, [any]), [0, 900]);
  });

  test('`mug-from-30`: "spend a little more" and "add the mug" are two outcomes', () => {
    assert.ok(prose.includes('("spend 30.00 on beans, get a mug free")'));
    assert.ok(
      prose.includes(
        'so an app can tell "spend a little more" from "add the mug" (`noEffect`), ' +
          'and `missing` says how much more',
      ),
    );
    const below = price([unit('beans', 1200, undefined, 2), unit('mug', 900)], [mugFrom30]);
    assert.deepEqual(below.rules, [
      { ruleId: 'mug-from-30', status: 'belowMinimum', amount: 0, missing: 600 },
    ]);
    const noMug = price([unit('beans', 1200, undefined, 3)], [mugFrom30]);
    assert.deepEqual(noMug.rules, [{ ruleId: 'mug-from-30', status: 'noEffect', amount: 0 }]);
  });

  test('`mug-from-30`: earned once, and gift lines never count towards the amount', () => {
    assert.ok(prose.includes('The gift is earned once, however far the amount is passed.'));
    assert.ok(prose.includes('Gift lines never count towards the amount.'));
    const far = [unit('beans', 1200, undefined, 6), unit('mug', 900, undefined, 2)];
    assert.deepEqual(discounts(far, [mugFrom30]), [0, 900]);
    // 24.00 of beans and 18.00 of mugs are 42.00, and still below the 30.00 of beans.
    const mugs = [unit('beans', 1200, undefined, 2), unit('mug', 900, undefined, 2)];
    assert.equal(price(mugs, [mugFrom30]).rules[0]?.status, 'belowMinimum');
  });

  test('`mug-from-30`: the amount is after the line rules before it, before any cart rule', () => {
    const said =
      'after the line rules before it, before any cart rule. ' +
      'Give the rule a higher `priority` to compare list prices instead';
    assert.ok(prose.includes(said), said);
    const cart = [unit('beans', 1200, undefined, 3), unit('mug', 900)];
    const off: Rule = { id: 'off', kind: 'percentOff', rate: 2000, target: { skus: ['beans'] } };
    // 36.00 of beans less 20 % is 28.80: 1.20 short.
    const after = price(cart, [off, mugFrom30]).rules[1];
    assert.equal(after?.ruleId, 'mug-from-30');
    assert.equal(after?.status, 'belowMinimum');
    assert.equal(after?.missing, 120);
    const first = price(cart, [off, { ...mugFrom30, priority: 10 }]);
    assert.deepEqual(
      first.lines.map((line) => line.discount),
      [720, 900],
    );
    const cartRule: Rule = { id: 'cart-off', kind: 'cartPercentOff', rate: 2000 };
    assert.deepEqual(discounts(cart, [cartRule, mugFrom30]), [720, 900]);
  });

  test('an exclusive rule on the bought lines does not stop the gift', () => {
    const said =
      'an exclusive rule on the bought lines does not stop the gift, ' +
      'since the gift rule takes nothing off them';
    assert.ok(prose.includes(said), said);
    const cart = [unit('beans', 1200, undefined, 2), unit('mug', 900)];
    const only: Rule = {
      id: 'only',
      kind: 'percentOff',
      rate: 1000,
      exclusive: true,
      target: { skus: ['beans'] },
    };
    assert.deepEqual(discounts(cart, [only, mug]), [240, 900]);
  });

  test('a line an exclusive rule closed cannot go into a set', () => {
    assert.ok(prose.includes('a line an exclusive rule closed cannot go into a set'));
    const cart = [
      unit('burger', 800, 'main'),
      unit('fries', 300, 'side'),
      unit('cola', 250, 'drink'),
    ];
    const only: Rule = {
      id: 'only',
      kind: 'percentOff',
      rate: 1000,
      exclusive: true,
      target: { skus: ['burger'] },
    };
    assert.deepEqual(discounts(cart, [only, menu]), [80, 0, 0]);
    assert.deepEqual(discounts(cart, [menu]), [207, 78, 65]);
  });
});

describe('README, "The quote"', () => {
  const text = section('## The quote');
  const intro = text.slice(0, text.indexOf('\n### '));
  const block = blockWith(intro, 'interface Quote {');
  const types = readFileSync(new URL('../../src/types.ts', import.meta.url), 'utf8');

  /** The fields of an interface as they are written: `total`, `payable?`. */
  function fields(source: string, name: string): string[] {
    const start = source.indexOf(`interface ${name} {\n`);
    assert.notEqual(start, -1, `no interface ${name}`);
    const body = source.slice(start, source.indexOf('\n}', start));
    return [...body.matchAll(/^ {2}([A-Za-z]+\??):/gm)].map((match) => match[1] ?? '');
  }

  const options = { taxMode: 'inclusive', cashRounding: { step: 5 } } as const;
  const quote = price(orderCart, orderRules, options);

  test('the section has one `ts` block, before "Close to an offer"', () => {
    assert.equal(blocks(intro).length, 1);
  });

  test('the block has the fields of `Quote` in src/types.ts, in its order', () => {
    const inBlock = fields(block, 'Quote');
    assert.deepEqual(inBlock, fields(types, 'Quote'));
    assert.deepEqual(
      inBlock.filter((field) => field.endsWith('?')),
      ['payable?', 'rounding?'],
    );
  });

  test('a quote has those fields, and the last two only with `cashRounding`', () => {
    const all = fields(block, 'Quote').map((field) => field.replace('?', ''));
    assert.deepEqual(Object.keys(quote).sort(), [...all].sort());
    const plain = price(orderCart, orderRules, { taxMode: 'inclusive' });
    const always = fields(block, 'Quote').filter((field) => !field.endsWith('?'));
    assert.deepEqual(Object.keys(plain).sort(), [...always].sort());
    assert.ok(block.includes('// only with `cashRounding`: the total as it is paid in cash'));
    assert.ok(block.includes('// only with `cashRounding`: payable - total'));
    assert.notEqual(quote.rounding, 0);
    assert.equal(quote.rounding, (quote.payable ?? Number.NaN) - quote.total);
  });

  test('the comment of `lines` names the fields of a line, in the order of `QuoteLine`', () => {
    const inComment = commentAfter(block, 'lines: QuoteLine[];')
      .split(',')
      .map((part) => part.trim());
    assert.deepEqual(inComment, fields(types, 'QuoteLine'));
    for (const line of quote.lines) assert.deepEqual(Object.keys(line), inComment);
  });

  test('the comment of `rules` names the statuses of `RuleStatus`, in its order', () => {
    const comment = flat(commentAfter(block, 'rules: RuleOutcome[];'));
    assert.ok(comment.startsWith('one per rule: '));
    const listed = comment.slice('one per rule: '.length, comment.indexOf(' with its amount;'));
    const union = types.slice(types.indexOf('export type RuleStatus ='));
    const statuses = [...union.slice(0, union.indexOf("';\n")).matchAll(/\| '([A-Za-z]+)/g)];
    assert.deepEqual(
      listed.split(' | '),
      statuses.map((match) => match[1]),
    );
  });

  test('every status the comment names comes out of one call', () => {
    const cart: CartLine[] = [
      { sku: 'tea', unitPrice: 400, quantity: 2 },
      { sku: 'cup', unitPrice: 900, quantity: 1 },
    ];
    const rules: Rule[] = [
      { id: 'a', kind: 'percentOff', rate: 1000, exclusive: true, target: { skus: ['tea'] } },
      { id: 'b', kind: 'percentOff', rate: 500, validUntil: '2026-12-31T23:00:00Z' },
      { id: 'c', kind: 'percentOff', rate: 500, target: { skus: ['pot'] } },
      { id: 'd', kind: 'cartAmountOff', amount: 100, minAmount: 5000 },
      { id: 'e', kind: 'amountOffUnit', amount: 50, target: { skus: ['tea'] } },
    ];
    const outcomes = price(cart, rules, { at: new Date('2027-01-02T10:00:00Z') }).rules;
    // Line rules first, then the cart rule: 17.00 less 0.80 is 33.80 short of 50.00.
    assert.deepEqual(outcomes, [
      { ruleId: 'a', status: 'applied', amount: 80 },
      { ruleId: 'b', status: 'notValidNow', amount: 0 },
      { ruleId: 'c', status: 'noEffect', amount: 0 },
      { ruleId: 'e', status: 'blocked', amount: 0 },
      { ruleId: 'd', status: 'belowMinimum', amount: 0, missing: 3380 },
    ]);
    const comment = flat(commentAfter(block, 'rules: RuleOutcome[];'));
    const listed = comment.slice('one per rule: '.length, comment.indexOf(' with its amount;'));
    assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), listed.split(' | ').sort());
  });

  test('the fields the comment adds to an outcome are the optional ones of `RuleOutcome`', () => {
    const comment = flat(commentAfter(block, 'rules: RuleOutcome[];'));
    const rest = comment.slice(comment.indexOf(' with its amount;'));
    const added = [...rest.matchAll(/also `([A-Za-z]+)`/g)].map((match) => `${match[1]}?`);
    const optional = fields(types, 'RuleOutcome').filter((field) => field.endsWith('?'));
    assert.deepEqual([...added].sort(), [...optional].sort());
    assert.deepEqual(
      fields(types, 'RuleOutcome').filter((field) => !field.endsWith('?')),
      ['ruleId', 'status', 'amount'],
    );
  });

  test('the three lines under "These always hold", on the example order paid in cash', () => {
    const prose = flat(intro);
    assert.ok(
      prose.includes("- a line's adjustments add up to its `discount`, and `net + tax = gross`;"),
    );
    assert.ok(prose.includes('- the amounts of all rule outcomes add up to `discountTotal`;'));
    assert.ok(
      prose.includes('- `total = netTotal + taxTotal`, and `taxes` adds up to `taxTotal`.'),
    );
    const sum = (amounts: number[]): number => amounts.reduce((a, b) => a + b, 0);
    assert.ok(quote.discountTotal > 0 && quote.taxes.length > 1);
    for (const line of quote.lines) {
      assert.equal(sum(line.adjustments.map((adjustment) => adjustment.amount)), line.discount);
      assert.equal(line.net + line.tax, line.gross);
    }
    assert.equal(sum(quote.rules.map((outcome) => outcome.amount)), quote.discountTotal);
    assert.equal(quote.total, quote.netTotal + quote.taxTotal);
    assert.equal(sum(quote.taxes.map((tax) => tax.tax)), quote.taxTotal);
  });
});
