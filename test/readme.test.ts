import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { price, type Rule, refund, roundToStep } from '../src/index.js';

// The values the README prints next to its code in "Close to an offer" and "Refunds". Each test
// prices the cart of one code block and compares the result with what the comment in that block
// says, read from the README itself – so a number there cannot go stale without a test failing.
// The carts and rules are written here a second time; the tests check that the block has them.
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
