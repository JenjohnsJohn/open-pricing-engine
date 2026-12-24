import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { price, PricingError, type CartLine, type Quote, type Rule } from '../src/index.js';

const at = new Date('2026-06-15T10:00:00Z');
const coffee: CartLine = { sku: 'coffee', unitPrice: 350, quantity: 2, tags: ['drinks'] };
const cake: CartLine = { sku: 'cake', unitPrice: 420, quantity: 1, tags: ['food'] };

function assertAddsUp(quote: Quote): void {
  for (const line of quote.lines) {
    const adjusted = line.adjustments.reduce((sum, a) => sum + a.amount, 0);
    assert.equal(adjusted, line.discount, `${line.sku}: adjustments`);
    assert.equal(line.net + line.tax, line.gross, `${line.sku}: gross`);
    assert.ok(line.discount <= line.listAmount, `${line.sku}: discount`);
  }
  const sum = (pick: (l: Quote['lines'][number]) => number): number =>
    quote.lines.reduce((total, l) => total + pick(l), 0);
  assert.equal(quote.listTotal, sum((l) => l.listAmount));
  assert.equal(quote.discountTotal, sum((l) => l.discount));
  assert.equal(quote.total, quote.netTotal + quote.taxTotal);
  assert.equal(quote.taxTotal, quote.taxes.reduce((total, t) => total + t.tax, 0));
  const applied = quote.rules.reduce((total, r) => total + r.amount, 0);
  assert.equal(applied, quote.discountTotal);
}

describe('without rules', () => {
  test('an empty cart costs nothing', () => {
    const quote = price([]);
    assert.equal(quote.total, 0);
    assert.deepEqual(quote.lines, []);
    assert.deepEqual(quote.taxes, []);
  });

  test('lines are unit price times quantity', () => {
    const quote = price([coffee, cake]);
    assert.equal(quote.listTotal, 1120);
    assert.equal(quote.discountTotal, 0);
    assert.equal(quote.total, 1120);
    assertAddsUp(quote);
  });
});

describe('line rules', () => {
  test('percentOff takes a share off the targeted lines only', () => {
    const rules: Rule[] = [
      { id: 'drinks-10', kind: 'percentOff', rate: 1000, target: { tags: ['drinks'] } },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.deepEqual(quote.lines[0]?.adjustments, [{ ruleId: 'drinks-10', amount: 70 }]);
    assert.deepEqual(quote.lines[1]?.adjustments, []);
    assert.equal(quote.total, 1050);
    assert.deepEqual(quote.rules, [{ ruleId: 'drinks-10', status: 'applied', amount: 70 }]);
    assertAddsUp(quote);
  });

  test('a target matches by sku or by tag', () => {
    const rules: Rule[] = [
      { id: 'r', kind: 'amountOffUnit', amount: 50, target: { skus: ['cake'], tags: ['drinks'] } },
    ];
    const quote = price([coffee, cake, { sku: 'mug', unitPrice: 900, quantity: 1 }], rules, { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [100, 50, 0]);
  });

  test('amountOffUnit never takes a line below zero', () => {
    const rules: Rule[] = [{ id: 'big', kind: 'amountOffUnit', amount: 500 }];
    const quote = price([coffee], rules, { at });
    assert.equal(quote.lines[0]?.discount, 700);
    assert.equal(quote.total, 0);
    assertAddsUp(quote);
  });

  test('tieredPrice uses the highest tier the quantity reaches', () => {
    const tiers: Rule = {
      id: 'volume',
      kind: 'tieredPrice',
      tiers: [
        { minQuantity: 10, unitPrice: 300 },
        { minQuantity: 5, unitPrice: 320 },
      ],
    };
    const of = (quantity: number): number =>
      price([{ ...coffee, quantity }], [tiers], { at }).total;
    assert.equal(of(4), 4 * 350);
    assert.equal(of(5), 5 * 320);
    assert.equal(of(9), 9 * 320);
    assert.equal(of(10), 10 * 300);
  });

  test('a tier never makes a line dearer', () => {
    const rules: Rule[] = [
      { id: 'half', kind: 'percentOff', rate: 5000, priority: 1 },
      { id: 'volume', kind: 'tieredPrice', tiers: [{ minQuantity: 1, unitPrice: 300 }] },
    ];
    const quote = price([coffee], rules, { at });
    assert.equal(quote.total, 350);
    assert.deepEqual(quote.rules[1], { ruleId: 'volume', status: 'noEffect', amount: 0 });
  });

  test('buyXGetY gives whole groups only', () => {
    const threeForTwo: Rule = { id: '3for2', kind: 'buyXGetY', buy: 2, free: 1 };
    const of = (quantity: number): number =>
      price([{ ...coffee, quantity }], [threeForTwo], { at }).total;
    assert.equal(of(2), 700);
    assert.equal(of(3), 700);
    assert.equal(of(5), 1400);
    assert.equal(of(6), 1400);
  });

  test('rules combine in priority order, each on what the earlier ones left', () => {
    const rules: Rule[] = [
      { id: 'minus-50', kind: 'amountOffUnit', amount: 50 },
      { id: 'ten', kind: 'percentOff', rate: 1000, priority: 10 },
    ];
    const quote = price([coffee], rules, { at });
    // 700 - 10 % = 630, then 2 x 50 off = 530
    assert.deepEqual(quote.lines[0]?.adjustments, [
      { ruleId: 'ten', amount: 70 },
      { ruleId: 'minus-50', amount: 100 },
    ]);
    assert.equal(quote.total, 530);
    assert.deepEqual(quote.rules.map((r) => r.ruleId), ['ten', 'minus-50']);
    assertAddsUp(quote);
  });

  test('an exclusive rule closes the line for later rules', () => {
    const rules: Rule[] = [
      { id: 'staff', kind: 'percentOff', rate: 3000, exclusive: true, priority: 5 },
      { id: 'ten', kind: 'percentOff', rate: 1000 },
    ];
    const quote = price([coffee], rules, { at });
    assert.equal(quote.total, 490);
    assert.deepEqual(quote.rules, [
      { ruleId: 'staff', status: 'applied', amount: 210 },
      { ruleId: 'ten', status: 'blocked', amount: 0 },
    ]);
  });

  test('an exclusive rule is left out on a line that is already reduced', () => {
    const rules: Rule[] = [
      { id: 'ten', kind: 'percentOff', rate: 1000, target: { skus: ['coffee'] } },
      { id: 'staff', kind: 'percentOff', rate: 3000, exclusive: true },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [70, 126]);
    assert.equal(quote.rules[1]?.status, 'applied');
  });
});

describe('cheapest free', () => {
  const tea: CartLine = { sku: 'tea', unitPrice: 300, quantity: 1, tags: ['drinks'] };
  const threeForTwo: Rule = { id: 'mix', kind: 'cheapestFree', groupSize: 3, free: 1 };

  test('counts the units of all targeted lines together', () => {
    // 2 coffee at 3.50 and 1 cake at 4.20: three units, the cheapest one is a coffee.
    const quote = price([coffee, cake], [threeForTwo], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [350, 0]);
    assert.deepEqual(quote.rules, [
      { ruleId: 'mix', status: 'applied', amount: 350, next: { units: 3 } },
    ]);
    assert.equal(quote.total, 770);
    assertAddsUp(quote);
  });

  test('takes the cheapest units of the whole cart, not of each group', () => {
    // Six units: 3.00, 3.50, 3.50, 4.20, 4.20, 4.20. Two are free: 3.00 and one 3.50.
    const quote = price([{ ...cake, quantity: 3 }, coffee, tea], [threeForTwo], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [0, 350, 300]);
    assert.equal(quote.discountTotal, 650);
    assertAddsUp(quote);
  });

  test('can give more than one unit per group', () => {
    const rule: Rule = { id: 'mix', kind: 'cheapestFree', groupSize: 5, free: 2 };
    const quote = price([{ ...coffee, quantity: 4 }, tea], [rule], { at });
    // 3.00 and one of the four coffees.
    assert.deepEqual(quote.lines.map((l) => l.discount), [350, 300]);
    assertAddsUp(quote);
  });

  test('units that cost the same are taken in cart order', () => {
    const a: CartLine = { sku: 'a', unitPrice: 200, quantity: 2 };
    const b: CartLine = { sku: 'b', unitPrice: 200, quantity: 2 };
    const quote = price([a, b], [{ ...threeForTwo, groupSize: 2 }], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [400, 0]);
    assertAddsUp(quote);
  });

  test('only targeted lines count and only they give free units', () => {
    const rule: Rule = { ...threeForTwo, target: { tags: ['drinks'] } };
    // Two coffees are not a group of three, whatever else is in the cart.
    const short = price([coffee, cake], [rule], { at });
    assert.deepEqual(short.rules, [
      { ruleId: 'mix', status: 'noEffect', amount: 0, next: { units: 1 } },
    ]);
    assert.equal(short.discountTotal, 0);

    const full = price([coffee, cake, tea], [rule], { at });
    assert.deepEqual(full.lines.map((l) => l.discount), [0, 0, 300]);
    assertAddsUp(full);
  });

  test('compares what a unit costs after earlier rules', () => {
    // Half off cake makes a cake (2.10) the cheapest unit.
    const half: Rule = {
      id: 'half',
      kind: 'percentOff',
      rate: 5000,
      target: { skus: ['cake'] },
      priority: 1,
    };
    const quote = price([coffee, cake], [threeForTwo, half], { at });
    assert.deepEqual(quote.lines[1]?.adjustments, [
      { ruleId: 'half', amount: 210 },
      { ruleId: 'mix', amount: 210 },
    ]);
    assert.equal(quote.lines[0]?.discount, 0);
    assertAddsUp(quote);
  });

  test('a free unit costs the line divided by its quantity', () => {
    // 3 x 3.33 = 9.99; one unit free is 3.33.
    const odd: CartLine = { sku: 'odd', unitPrice: 333, quantity: 3 };
    const quote = price([odd], [threeForTwo], { at });
    assert.equal(quote.lines[0]?.discount, 333);
    assertAddsUp(quote);
  });

  test('a line closed by an exclusive rule is left out of the count', () => {
    const only: Rule = {
      id: 'only',
      kind: 'percentOff',
      rate: 1000,
      target: { skus: ['coffee'] },
      exclusive: true,
      priority: 1,
    };
    // Without the two coffees there are two units left: no group.
    const quote = price([coffee, cake, tea], [only, threeForTwo], { at });
    assert.deepEqual(quote.rules, [
      { ruleId: 'only', status: 'applied', amount: 70 },
      { ruleId: 'mix', status: 'blocked', amount: 0 },
    ]);
    assertAddsUp(quote);
  });

  test('needs a group of at least two and fewer free units than the group', () => {
    const bad: Rule[] = [
      { id: 'r', kind: 'cheapestFree', groupSize: 1, free: 1 },
      { id: 'r', kind: 'cheapestFree', groupSize: 3, free: 0 },
      { id: 'r', kind: 'cheapestFree', groupSize: 3, free: 3 },
      { id: 'r', kind: 'cheapestFree', groupSize: 2.5, free: 1 },
    ];
    for (const rule of bad) {
      assert.throws(() => price([coffee], [rule], { at }), PricingError);
    }
  });
});

describe('bundle price', () => {
  const tea: CartLine = { sku: 'tea', unitPrice: 300, quantity: 1, tags: ['drinks'] };
  const anyThree: Rule = { id: 'deal', kind: 'bundlePrice', size: 3, price: 1000 };

  test('a full group costs the bundle price', () => {
    // 2 coffee at 3.50 and 1 cake at 4.20 are 11.20; as a group they cost 10.00.
    const quote = price([coffee, cake], [anyThree], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [75, 45]);
    assert.deepEqual(quote.rules, [
      { ruleId: 'deal', status: 'applied', amount: 120, next: { units: 3 } },
    ]);
    assert.equal(quote.total, 1000);
    assertAddsUp(quote);
  });

  test('the dearest units fill the groups, the rest keep their price', () => {
    // Four units: 4.20, 3.50, 3.50, 3.00. The tea stays out and costs 3.00.
    const quote = price([tea, coffee, cake], [anyThree], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [0, 75, 45]);
    assert.equal(quote.total, 1300);
    assertAddsUp(quote);
  });

  test('a line can be partly in a group', () => {
    // Four coffees: three are a group (10.50 -> 9.00), the fourth costs 3.50.
    const quote = price([{ ...coffee, quantity: 4 }], [{ ...anyThree, price: 900 }], { at });
    assert.equal(quote.lines[0]?.discount, 150);
    assert.equal(quote.total, 1250);
    assertAddsUp(quote);
  });

  test('every full group gets the price', () => {
    const quote = price([{ ...coffee, quantity: 6 }, tea], [{ ...anyThree, price: 900 }], { at });
    // Two groups of coffee: 21.00 -> 18.00. The tea is the seventh unit.
    assert.deepEqual(quote.lines.map((l) => l.discount), [300, 0]);
    assertAddsUp(quote);
  });

  test('does nothing below a full group or when the units already cost less', () => {
    const tooFew = price([coffee], [anyThree], { at });
    assert.deepEqual(tooFew.rules, [
      { ruleId: 'deal', status: 'noEffect', amount: 0, next: { units: 1 } },
    ]);
    const cheaper = price([{ ...tea, quantity: 3 }], [anyThree], { at });
    assert.deepEqual(cheaper.rules, [
      { ruleId: 'deal', status: 'noEffect', amount: 0, next: { units: 3 } },
    ]);
    assert.equal(cheaper.total, 900);
  });

  test('counts only the targeted lines', () => {
    const rule: Rule = { ...anyThree, price: 900, target: { tags: ['drinks'] } };
    const quote = price([coffee, cake, tea], [rule], { at });
    // Coffee, coffee, tea: 10.00 -> 9.00, spread 70 : 30.
    assert.deepEqual(quote.lines.map((l) => l.discount), [70, 0, 30]);
    assertAddsUp(quote);
  });

  test('works on what earlier rules left', () => {
    const rules: Rule[] = [
      anyThree,
      { id: 'coffee-10', kind: 'percentOff', rate: 1000, priority: 1, target: { skus: ['coffee'] } },
    ];
    // Coffee is 6.30 after the 10 %, with the cake 10.50: the group takes 50 more off.
    const quote = price([coffee, cake], rules, { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [100, 20]);
    assert.equal(quote.total, 1000);
    assertAddsUp(quote);
  });

  test('needs a group of at least two and a price that is a whole number', () => {
    const bad: Rule[] = [
      { id: 'r', kind: 'bundlePrice', size: 1, price: 100 },
      { id: 'r', kind: 'bundlePrice', size: 2.5, price: 100 },
      { id: 'r', kind: 'bundlePrice', size: 3, price: -1 },
      { id: 'r', kind: 'bundlePrice', size: 3, price: 9.99 },
    ];
    for (const rule of bad) {
      assert.throws(() => price([coffee], [rule], { at }), PricingError);
    }
  });
});

describe('sets with slots', () => {
  const burger: CartLine = { sku: 'burger', unitPrice: 800, quantity: 1, tags: ['main'] };
  const fries: CartLine = { sku: 'fries', unitPrice: 300, quantity: 1, tags: ['side'] };
  const cola: CartLine = { sku: 'cola', unitPrice: 250, quantity: 1, tags: ['drink'] };
  const menu: Rule = {
    id: 'menu',
    kind: 'bundleSlots',
    slots: [{ tags: ['main'] }, { tags: ['side'] }, { tags: ['drink'] }],
    price: 1000,
  };
  const off = (quote: Quote): number[] => quote.lines.map((line) => line.discount);

  test('one unit from every slot costs the price together', () => {
    const quote = price([burger, fries, cola], [menu], { at });
    assert.equal(quote.total, 1000);
    // 3.50 off, spread by amount: 800 / 300 / 250 of 1350.
    assert.deepEqual(off(quote), [207, 78, 65]);
    assert.deepEqual(quote.rules, [{ ruleId: 'menu', status: 'applied', amount: 350 }]);
    assertAddsUp(quote);
  });

  test('an empty slot means no set', () => {
    const quote = price([burger, { ...fries, quantity: 4 }], [menu], { at });
    assert.equal(quote.discountTotal, 0);
    assert.deepEqual(quote.rules, [{ ruleId: 'menu', status: 'noEffect', amount: 0 }]);
  });

  test('the slot with the fewest units decides how many sets there are', () => {
    const cart = [{ ...burger, quantity: 3 }, { ...fries, quantity: 2 }, { ...cola, quantity: 5 }];
    const quote = price(cart, [menu], { at });
    // Two sets at 1350; one burger and three colas keep their price.
    assert.equal(quote.discountTotal, 700);
    assert.equal(quote.total, 2 * 1000 + 800 + 3 * 250);
    assertAddsUp(quote);
  });

  test('the dearest units of a slot go into the sets', () => {
    const salad: CartLine = { sku: 'salad', unitPrice: 600, quantity: 1, tags: ['main'] };
    const quote = price([salad, burger, fries, cola], [menu], { at });
    assert.equal(quote.lines[0]?.discount, 0);
    assert.equal(quote.discountTotal, 350);
    assertAddsUp(quote);
  });

  test('sets are made from the top, a line at a time', () => {
    const cart: CartLine[] = [
      { ...burger, quantity: 2 },
      { sku: 'wrap', unitPrice: 700, quantity: 1, tags: ['main'] },
      fries,
      { sku: 'slaw', unitPrice: 200, quantity: 3, tags: ['side'] },
      { ...cola, quantity: 3 },
    ];
    const quote = price(cart, [menu], { at });
    // 800 + 300 + 250, 800 + 200 + 250 and 700 + 200 + 250 against 3 x 1000.
    assert.equal(quote.discountTotal, 750);
    assert.equal(quote.lines[3]?.discount, Math.floor((750 * 400) / 3750));
    assertAddsUp(quote);
  });

  test('a set that would cost more than its units is not made', () => {
    const cart: CartLine[] = [
      burger,
      { sku: 'toast', unitPrice: 500, quantity: 1, tags: ['main'] },
      fries,
      { sku: 'pickle', unitPrice: 100, quantity: 1, tags: ['side'] },
      cola,
      { sku: 'water', unitPrice: 100, quantity: 1, tags: ['drink'] },
    ];
    const quote = price(cart, [menu], { at });
    // The second set would be 7.00 of food for 10.00. Both together would still save 0.50.
    assert.equal(quote.discountTotal, 350);
    assert.deepEqual(off(quote), [207, 0, 78, 0, 65, 0]);
    assertAddsUp(quote);
  });

  test('units that cost exactly the price are left alone', () => {
    const quote = price([burger, fries, cola], [{ ...menu, price: 1350 }], { at });
    assert.deepEqual(quote.rules, [{ ruleId: 'menu', status: 'noEffect', amount: 0 }]);
    assert.deepEqual(quote.lines.map((line) => line.adjustments), [[], [], []]);
  });

  test('a line fills the first slot that matches it', () => {
    const both: CartLine = { sku: 'shake', unitPrice: 400, quantity: 2, tags: ['side', 'drink'] };
    // Both shakes are sides, so there is no drink.
    assert.equal(price([burger, both], [menu], { at }).discountTotal, 0);
    const quote = price([burger, both, cola], [menu], { at });
    assert.deepEqual(off(quote), [248, 124, 78]);
    assertAddsUp(quote);
  });

  test('a slot can name skus', () => {
    const rule: Rule = {
      id: 'breakfast',
      kind: 'bundleSlots',
      slots: [{ skus: ['coffee'] }, { skus: ['cake'], tags: ['pastry'] }],
      price: 600,
    };
    const quote = price([coffee, cake], [rule], { at });
    assert.equal(quote.total, 600 + 350);
    assertAddsUp(quote);
  });

  test('a target narrows the lines that can fill a slot', () => {
    const lunch: Rule = { ...menu, target: { tags: ['lunch'] } };
    const cart = [burger, fries, cola].map((line) => ({ ...line, tags: [...(line.tags ?? []), 'lunch'] }));
    assert.equal(price(cart, [lunch], { at }).discountTotal, 350);
    assert.equal(price([burger, ...cart.slice(1)], [lunch], { at }).discountTotal, 0);
  });

  test('works on what earlier rules left, also when a unit is not a whole amount', () => {
    const cart = [{ ...burger, unitPrice: 335, quantity: 3 }, fries, cola];
    const tenOff: Rule = { id: 'ten', kind: 'percentOff', rate: 1000, target: { tags: ['main'] }, priority: 1 };
    // 1005 - 101 = 904 for three, so a main is 301.33 and a set 851.33.
    const quote = price(cart, [tenOff, { ...menu, price: 850 }], { at });
    assert.equal(quote.rules[1]?.amount, 1);
    assertAddsUp(quote);
    const dearer = price(cart, [tenOff, { ...menu, price: 852 }], { at });
    assert.equal(dearer.rules[1]?.status, 'noEffect');
  });

  test('large quantities are taken in runs', () => {
    const many = 1_000_000;
    const cart = [burger, fries, cola].map((line) => ({ ...line, quantity: many }));
    const quote = price(cart, [menu], { at });
    assert.equal(quote.total, many * 1000);
    assertAddsUp(quote);
  });

  test('an exclusive rule keeps its line out of the sets', () => {
    const happyHour: Rule = { id: 'happy', kind: 'percentOff', rate: 2000, exclusive: true, target: { tags: ['drink'] }, priority: 1 };
    const quote = price([burger, fries, cola], [happyHour, menu], { at });
    assert.deepEqual(quote.rules[1], { ruleId: 'menu', status: 'blocked', amount: 0 });
    assert.equal(quote.discountTotal, 50);
    assertAddsUp(quote);
  });

  test('an exclusive set closes the lines it used', () => {
    const tenOff: Rule = { id: 'ten', kind: 'percentOff', rate: 1000 };
    const cart = [burger, fries, cola, cake];
    const quote = price(cart, [{ ...menu, exclusive: true }, tenOff], { at });
    assert.deepEqual(off(quote), [207, 78, 65, 42]);
    assertAddsUp(quote);
  });

  describe('a slot with a count', () => {
    const slaw: CartLine = { sku: 'slaw', unitPrice: 200, quantity: 1, tags: ['side'] };
    const twoSides: Rule = {
      id: 'plate',
      kind: 'bundleSlots',
      slots: [{ tags: ['main'] }, { tags: ['side'], count: 2 }],
      price: 1100,
    };

    test('takes that many units of the slot for one set', () => {
      const quote = price([burger, { ...fries, quantity: 2 }], [twoSides], { at });
      // 800 + 2 x 300 for 11.00: 3.00 off, spread by amount.
      assert.equal(quote.total, 1100);
      assert.deepEqual(off(quote), [171, 129]);
      assert.deepEqual(quote.rules, [{ ruleId: 'plate', status: 'applied', amount: 300 }]);
      assertAddsUp(quote);
    });

    test('the units can come from two lines', () => {
      const quote = price([burger, fries, slaw], [{ ...twoSides, price: 1000 }], { at });
      assert.equal(quote.total, 1000);
      assert.deepEqual(off(quote), [185, 69, 46]);
      assertAddsUp(quote);
    });

    test('fewer units than the count means no set', () => {
      const quote = price([{ ...burger, quantity: 3 }, fries], [twoSides], { at });
      assert.deepEqual(quote.rules, [{ ruleId: 'plate', status: 'noEffect', amount: 0 }]);
      assert.equal(quote.discountTotal, 0);
    });

    test('the count decides how many sets a slot holds', () => {
      const cart = [{ ...burger, quantity: 4 }, { ...fries, quantity: 5 }];
      const quote = price(cart, [twoSides], { at });
      // Five sides are two sets; two burgers and one side keep their price.
      assert.equal(quote.discountTotal, 2 * 300);
      assert.equal(quote.total, 2 * 1100 + 2 * 800 + 300);
      assertAddsUp(quote);
    });

    test('the dearest units of the slot go first, across lines', () => {
      const cart = [{ ...burger, quantity: 2 }, fries, { ...slaw, quantity: 3 }];
      const quote = price(cart, [{ ...twoSides, price: 1150 }], { at });
      // First set 800 + 300 + 200 = 13.00. The second would be 800 + 200 + 200 = 12.00,
      // which is still more than 11.50, so it is made as well.
      assert.equal(quote.discountTotal, 150 + 50);
      assert.equal(quote.lines[1]?.discount, Math.floor((200 * 300) / 2500));
      assertAddsUp(quote);
    });

    test('a set that takes cheaper units and is not worth the price is not made', () => {
      const cart = [{ ...burger, quantity: 2 }, fries, { ...slaw, quantity: 3 }];
      const quote = price(cart, [{ ...twoSides, price: 1200 }], { at });
      // The second set would be exactly 12.00.
      assert.equal(quote.discountTotal, 100);
      assert.deepEqual(off(quote), [62, 23, 15]);
      assertAddsUp(quote);
    });

    test('count 1 is a slot without a count', () => {
      const counted: Rule = {
        ...menu,
        slots: [{ tags: ['main'], count: 1 }, { tags: ['side'], count: 1 }, { tags: ['drink'] }],
      };
      const cart = [{ ...burger, quantity: 3 }, { ...fries, quantity: 2 }, { ...cola, quantity: 5 }];
      assert.deepEqual(price(cart, [counted], { at }).lines, price(cart, [menu], { at }).lines);
    });

    test('several slots can have a count', () => {
      const party: Rule = {
        id: 'party',
        kind: 'bundleSlots',
        slots: [{ tags: ['main'], count: 2 }, { tags: ['side'], count: 3 }, { tags: ['drink'], count: 2 }],
        price: 2500,
      };
      const cart = [{ ...burger, quantity: 5 }, { ...fries, quantity: 7 }, { ...cola, quantity: 4 }];
      const quote = price(cart, [party], { at });
      // 2 x 800 + 3 x 300 + 2 x 250 = 30.00 per set; mains, sides and drinks all allow two.
      assert.equal(quote.discountTotal, 2 * 500);
      assert.equal(quote.total, 2 * 2500 + 800 + 300);
      assertAddsUp(quote);
    });

    test('works on what earlier rules left, also when a unit is not a whole amount', () => {
      const cart = [burger, { ...fries, unitPrice: 335, quantity: 3 }];
      const tenOff: Rule = { id: 'ten', kind: 'percentOff', rate: 1000, target: { tags: ['side'] }, priority: 1 };
      // 1005 - 101 = 904 for three sides, so two of them are 602.67 and a set 1402.67.
      const quote = price(cart, [tenOff, { ...twoSides, price: 1402 }], { at });
      assert.equal(quote.rules[1]?.amount, 1);
      assertAddsUp(quote);
      const dearer = price(cart, [tenOff, { ...twoSides, price: 1403 }], { at });
      assert.equal(dearer.rules[1]?.status, 'noEffect');
    });

    test('large quantities are taken in runs', () => {
      const many = 1_000_000;
      const cart = [{ ...burger, quantity: many }, { ...fries, quantity: 2 * many + 1 }];
      const quote = price(cart, [twoSides], { at });
      assert.equal(quote.total, many * 1100 + 300);
      assertAddsUp(quote);
    });

    test('runs give what making the sets one by one gives', () => {
      // A small generator with a fixed seed, so a failure can be repeated.
      let seed = 20261224;
      const random = (below: number): number => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return Math.floor((seed / 2147483648) * below);
      };
      const tags = ['main', 'side', 'drink'];
      for (let round = 0; round < 300; round++) {
        const cart: CartLine[] = Array.from({ length: 1 + random(7) }, (_, i) => ({
          sku: `item-${i}`,
          unitPrice: 100 + 50 * random(12),
          quantity: 1 + random(6),
          tags: [tags[random(3)] ?? 'main'],
        }));
        const counts = [1 + random(2), 1 + random(3), 1 + random(2)];
        const setPrice = 400 + 100 * random(20);
        const rule: Rule = {
          id: 'set',
          kind: 'bundleSlots',
          slots: tags.map((tag, i) => ({ tags: [tag], count: counts[i] ?? 1 })),
          price: setPrice,
        };

        // One by one: every unit on its own, dearest first in each slot.
        const units = tags.map((tag) =>
          cart
            .filter((line) => line.tags?.includes(tag))
            .flatMap((line) => Array.from({ length: line.quantity }, () => line.unitPrice))
            .sort((a, b) => b - a),
        );
        let expected = 0;
        for (;;) {
          const taken = units.map((slot, i) => slot.splice(0, counts[i] ?? 1));
          if (taken.some((slot, i) => slot.length < (counts[i] ?? 1))) break;
          const worth = taken.flat().reduce((sum, amount) => sum + amount, 0);
          if (worth <= setPrice) break;
          expected += worth - setPrice;
        }

        const quote = price(cart, [rule], { at });
        assert.equal(quote.discountTotal, expected, JSON.stringify({ cart, counts, setPrice }));
        assertAddsUp(quote);
      }
    });

    test('throws for a count that is not a whole number of at least 1', () => {
      for (const count of [0, -1, 1.5, '2']) {
        const rule = { ...twoSides, slots: [{ tags: ['main'] }, { tags: ['side'], count }] };
        assert.throws(() => price([burger], [rule as unknown as Rule], { at }), PricingError);
      }
    });
  });

  test('throws for fewer than two slots, a slot that names nothing or a price with a fraction', () => {
    const main = { tags: ['main'] };
    const broken = [
      { id: 'r', kind: 'bundleSlots', slots: [main], price: 1000 },
      { id: 'r', kind: 'bundleSlots', slots: [main, {}], price: 1000 },
      { id: 'r', kind: 'bundleSlots', slots: [main, { skus: [], tags: [] }], price: 1000 },
      { id: 'r', kind: 'bundleSlots', price: 1000 },
      { id: 'r', kind: 'bundleSlots', slots: [main, { tags: ['side'] }], price: 9.5 },
    ] as unknown as Rule[];
    for (const rule of broken) {
      assert.throws(() => price([burger], [rule], { at }), PricingError);
    }
  });
});

describe('gift with a purchase', () => {
  const beans: CartLine = { sku: 'beans', unitPrice: 1190, quantity: 2, tags: ['retail'] };
  const mug: CartLine = { sku: 'mug', unitPrice: 900, quantity: 1, tags: ['gifts'] };
  const mugWithBeans: Rule = {
    id: 'mug',
    kind: 'giftWith',
    buy: 2,
    free: 1,
    target: { skus: ['beans'] },
    gift: { skus: ['mug'] },
  };

  test('the gift line is free and the bought lines keep their price', () => {
    const quote = price([beans, mug], [mugWithBeans], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [0, 900]);
    assert.deepEqual(quote.lines[1]?.adjustments, [{ ruleId: 'mug', amount: 900 }]);
    assert.deepEqual(quote.rules, [
      { ruleId: 'mug', status: 'applied', amount: 900, next: { units: 2 } },
    ]);
    assert.equal(quote.total, 2380);
    assertAddsUp(quote);
  });

  test('does nothing while too few units are bought', () => {
    const quote = price([{ ...beans, quantity: 1 }, mug], [mugWithBeans], { at });
    assert.deepEqual(quote.rules, [
      { ruleId: 'mug', status: 'noEffect', amount: 0, next: { units: 1 } },
    ]);
    assert.equal(quote.total, 2090);
  });

  test('does not put the gift into the cart', () => {
    const quote = price([beans], [mugWithBeans], { at });
    assert.deepEqual(quote.rules, [{ ruleId: 'mug', status: 'noEffect', amount: 0 }]);
    assert.equal(quote.lines.length, 1);
    assert.equal(quote.total, 2380);
  });

  test('every full `buy` earns `free` units, and never more than the cart has', () => {
    // Five bags earn two mugs; of three mugs in the cart one is paid.
    const cart = [{ ...beans, quantity: 5 }, { ...mug, quantity: 3 }];
    const three = price(cart, [mugWithBeans], { at });
    assert.equal(three.lines[1]?.discount, 1800);
    assertAddsUp(three);
    // Only one mug in the cart: one is free, the second one earned is not owed.
    const one = price([{ ...beans, quantity: 5 }, mug], [mugWithBeans], { at });
    assert.equal(one.lines[1]?.discount, 900);
    assertAddsUp(one);
  });

  test('the bought units are counted over all targeted lines', () => {
    const decaf: CartLine = { sku: 'decaf', unitPrice: 1290, quantity: 1, tags: ['retail'] };
    const rule: Rule = { ...mugWithBeans, target: { tags: ['retail'] } };
    const quote = price([{ ...beans, quantity: 1 }, decaf, mug], [rule], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [0, 0, 900]);
    assertAddsUp(quote);
  });

  test('the cheapest gift units are the free ones', () => {
    const cup: CartLine = { sku: 'cup', unitPrice: 600, quantity: 1, tags: ['gifts'] };
    const rule: Rule = { ...mugWithBeans, gift: { tags: ['gifts'] } };
    const quote = price([beans, mug, cup], [rule], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [0, 0, 600]);
    assertAddsUp(quote);
  });

  test('a line that can be the gift does not count as bought', () => {
    // No target: everything counts, except the mugs themselves.
    const rule: Rule = { id: 'mug', kind: 'giftWith', buy: 2, free: 1, gift: { skus: ['mug'] } };
    const mugsOnly = price([{ ...mug, quantity: 3 }], [rule], { at });
    assert.deepEqual(mugsOnly.rules, [
      { ruleId: 'mug', status: 'noEffect', amount: 0, next: { units: 2 } },
    ]);
    const withCoffee = price([coffee, { ...mug, quantity: 3 }], [rule], { at });
    assert.equal(withCoffee.lines[1]?.discount, 900);
    assertAddsUp(withCoffee);
  });

  test('a free unit is the gift line after earlier rules, divided by its quantity', () => {
    const tenOff: Rule = {
      id: 'gifts-10',
      kind: 'percentOff',
      rate: 1000,
      priority: 1,
      target: { tags: ['gifts'] },
    };
    // Two mugs are 16.20 after 10 % off; one of them free is 8.10.
    const quote = price([beans, { ...mug, quantity: 2 }], [mugWithBeans, tenOff], { at });
    assert.deepEqual(quote.lines[1]?.adjustments, [
      { ruleId: 'gifts-10', amount: 180 },
      { ruleId: 'mug', amount: 810 },
    ]);
    assertAddsUp(quote);
  });

  test('an exclusive rule on the bought lines does not stop the gift', () => {
    const only: Rule = {
      id: 'only',
      kind: 'percentOff',
      rate: 1000,
      priority: 1,
      exclusive: true,
      target: { skus: ['beans'] },
    };
    const quote = price([beans, mug], [only, mugWithBeans], { at });
    assert.deepEqual(quote.rules, [
      { ruleId: 'only', status: 'applied', amount: 238 },
      { ruleId: 'mug', status: 'applied', amount: 900, next: { units: 2 } },
    ]);
    assertAddsUp(quote);
  });

  test('an exclusive rule on the gift line blocks it', () => {
    const only: Rule = {
      id: 'only',
      kind: 'percentOff',
      rate: 1000,
      priority: 1,
      exclusive: true,
      target: { skus: ['mug'] },
    };
    const quote = price([beans, mug], [only, mugWithBeans], { at });
    assert.deepEqual(quote.rules, [
      { ruleId: 'only', status: 'applied', amount: 90 },
      { ruleId: 'mug', status: 'blocked', amount: 0 },
    ]);
    assertAddsUp(quote);
  });

  test('an exclusive gift closes the gift line for later rules, not the bought lines', () => {
    const rules: Rule[] = [
      { ...mugWithBeans, exclusive: true, priority: 1 },
      { id: 'all-10', kind: 'percentOff', rate: 1000 },
    ];
    // Two mugs: one is free; the 10 % then skips the mug line and applies to the beans.
    const quote = price([beans, { ...mug, quantity: 2 }], rules, { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [238, 900]);
    assertAddsUp(quote);
  });

  test('a free gift carries no tax', () => {
    const quote = price(
      [{ ...beans, taxRate: 700 }, { ...mug, taxRate: 1900 }],
      [mugWithBeans],
      { at },
    );
    assert.equal(quote.lines[1]?.tax, 0);
    assert.deepEqual(quote.taxes, [
      { rate: 700, net: 2380, tax: 167 },
      { rate: 1900, net: 0, tax: 0 },
    ]);
    assertAddsUp(quote);
  });

  test('needs whole numbers of at least one and a gift that names something', () => {
    const gift = { skus: ['mug'] };
    const bad: Rule[] = [
      { id: 'r', kind: 'giftWith', buy: 0, free: 1, gift },
      { id: 'r', kind: 'giftWith', buy: 2, free: 0, gift },
      { id: 'r', kind: 'giftWith', buy: 1.5, free: 1, gift },
      { id: 'r', kind: 'giftWith', buy: 2, free: 1, gift: {} },
      { id: 'r', kind: 'giftWith', buy: 2, free: 1, gift: { skus: [], tags: [] } },
    ];
    for (const rule of bad) {
      assert.throws(() => price([beans, mug], [rule], { at }), PricingError);
    }
    // What JSON without the field would give.
    const noGift = { id: 'r', kind: 'giftWith', buy: 2, free: 1 } as unknown as Rule;
    assert.throws(() => price([beans, mug], [noGift], { at }), /gift needs at least one sku/);
  });
});

describe('gift from an amount on', () => {
  const beans: CartLine = { sku: 'beans', unitPrice: 1190, quantity: 3, tags: ['retail'] };
  const mug: CartLine = { sku: 'mug', unitPrice: 900, quantity: 1, tags: ['gifts'] };
  const mugFrom30: Rule = {
    id: 'mug',
    kind: 'giftFromAmount',
    minAmount: 3000,
    free: 1,
    target: { skus: ['beans'] },
    gift: { skus: ['mug'] },
  };

  test('the gift is free once the amount is reached', () => {
    const quote = price([beans, mug], [mugFrom30], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [0, 900]);
    assert.deepEqual(quote.lines[1]?.adjustments, [{ ruleId: 'mug', amount: 900 }]);
    assert.deepEqual(quote.rules, [{ ruleId: 'mug', status: 'applied', amount: 900 }]);
    assert.equal(quote.total, 3570);
    assertAddsUp(quote);
  });

  test('reports belowMinimum while the amount is not reached', () => {
    const quote = price([{ ...beans, quantity: 2 }, mug], [mugFrom30], { at });
    assert.deepEqual(quote.rules, [
      { ruleId: 'mug', status: 'belowMinimum', amount: 0, missing: 620 },
    ]);
    assert.equal(quote.total, 3280);
  });

  test('the amount itself is enough', () => {
    const exact: Rule = { ...mugFrom30, minAmount: 3570 };
    assert.equal(price([beans, mug], [exact], { at }).rules[0]?.status, 'applied');
    const oneMore: Rule = { ...mugFrom30, minAmount: 3571 };
    assert.equal(price([beans, mug], [oneMore], { at }).rules[0]?.status, 'belowMinimum');
  });

  test('is earned once, however far the amount is passed', () => {
    const quote = price([{ ...beans, quantity: 9 }, { ...mug, quantity: 3 }], [mugFrom30], { at });
    assert.equal(quote.lines[1]?.discount, 900);
    assertAddsUp(quote);
  });

  test('free says how many units the gift is', () => {
    const two: Rule = { ...mugFrom30, free: 2 };
    const quote = price([beans, { ...mug, quantity: 3 }], [two], { at });
    assert.equal(quote.lines[1]?.discount, 1800);
    // Never more units than the cart holds.
    assert.equal(price([beans, mug], [two], { at }).lines[1]?.discount, 900);
  });

  test('does not put the gift into the cart', () => {
    const quote = price([beans], [mugFrom30], { at });
    assert.equal(quote.lines.length, 1);
    assert.deepEqual(quote.rules, [{ ruleId: 'mug', status: 'noEffect', amount: 0 }]);
  });

  test('the amount is what the lines cost after earlier line rules', () => {
    const tenOff: Rule = { id: 'ten', kind: 'percentOff', rate: 1000, target: { skus: ['beans'] } };
    // 3570 - 357 = 3213 counts when the discount goes first ...
    const after: Rule = { ...mugFrom30, minAmount: 3500 };
    const quote = price([beans, mug], [tenOff, after], { at });
    assert.deepEqual(quote.rules.map((r) => r.status), ['applied', 'belowMinimum']);
    // ... and 3570 when the gift rule has the higher priority.
    const first = price([beans, mug], [tenOff, { ...after, priority: 1 }], { at });
    assert.deepEqual(first.rules.map((r) => r.status), ['applied', 'applied']);
    assert.equal(first.lines[1]?.discount, 900);
    assertAddsUp(first);
  });

  test('a cart rule does not lower the amount', () => {
    const cart: Rule = { id: 'cart', kind: 'cartAmountOff', amount: 1000 };
    const quote = price([beans, mug], [cart, mugFrom30], { at });
    assert.deepEqual(quote.rules.map((r) => [r.ruleId, r.status]), [
      ['mug', 'applied'],
      ['cart', 'applied'],
    ]);
    assertAddsUp(quote);
  });

  test('a gift line never counts towards the amount', () => {
    const anything: Rule = { id: 'any', kind: 'giftFromAmount', minAmount: 3000, free: 1, gift: { tags: ['gifts'] } };
    const mugs = { ...mug, quantity: 4 };
    // 3600 of mugs and 1190 of beans: only the beans count.
    const quote = price([{ ...beans, quantity: 1 }, mugs], [anything], { at });
    assert.equal(quote.rules[0]?.status, 'belowMinimum');
    assert.equal(price([beans, mugs], [anything], { at }).lines[1]?.discount, 900);
  });

  test('the cheapest gift unit is the free one', () => {
    const cup: CartLine = { sku: 'cup', unitPrice: 600, quantity: 1, tags: ['gifts'] };
    const either: Rule = { ...mugFrom30, gift: { tags: ['gifts'] } };
    const quote = price([beans, mug, cup], [either], { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [0, 0, 600]);
  });

  test('exclusive rules: only the gift line matters', () => {
    const beansOff: Rule = { id: 'x', kind: 'percentOff', rate: 500, exclusive: true, target: { skus: ['beans'] } };
    const onBeans = price([beans, mug], [beansOff, { ...mugFrom30, minAmount: 3000 }], { at });
    assert.equal(onBeans.lines[1]?.discount, 900);
    const mugOff: Rule = { id: 'x', kind: 'percentOff', rate: 500, exclusive: true, target: { skus: ['mug'] } };
    const onMug = price([beans, mug], [mugOff, mugFrom30], { at });
    assert.deepEqual(onMug.rules[1], { ruleId: 'mug', status: 'blocked', amount: 0 });
    assertAddsUp(onMug);
  });

  test('below the amount wins over blocked', () => {
    const mugOff: Rule = { id: 'x', kind: 'percentOff', rate: 500, exclusive: true, target: { skus: ['mug'] } };
    const quote = price([{ ...beans, quantity: 1 }, mug], [mugOff, mugFrom30], { at });
    assert.equal(quote.rules[1]?.status, 'belowMinimum');
  });

  test('with tax, the free gift carries none', () => {
    const quote = price(
      [{ ...beans, taxRate: 700 }, { ...mug, taxRate: 1900 }],
      [mugFrom30],
      { at, taxMode: 'inclusive' },
    );
    assert.deepEqual(quote.lines[1] && [quote.lines[1].net, quote.lines[1].tax], [0, 0]);
    assertAddsUp(quote);
  });

  test('needs an amount and a free count of at least one and a gift that names something', () => {
    const gift = { skus: ['mug'] };
    const bad: Rule[] = [
      { id: 'r', kind: 'giftFromAmount', minAmount: 0, free: 1, gift },
      { id: 'r', kind: 'giftFromAmount', minAmount: 29.99, free: 1, gift },
      { id: 'r', kind: 'giftFromAmount', minAmount: 3000, free: 0, gift },
      { id: 'r', kind: 'giftFromAmount', minAmount: 3000, free: 1, gift: {} },
    ];
    for (const rule of bad) {
      assert.throws(() => price([beans, mug], [rule], { at }), PricingError);
    }
    const noGift = { id: 'r', kind: 'giftFromAmount', minAmount: 3000, free: 1 } as unknown as Rule;
    assert.throws(() => price([beans, mug], [noGift], { at }), /gift needs at least one sku/);
  });
});

describe('validity', () => {
  const rule: Rule = {
    id: 'june',
    kind: 'percentOff',
    rate: 1000,
    validFrom: '2026-06-01T00:00:00Z',
    validUntil: '2026-07-01T00:00:00Z',
  };
  const totalAt = (iso: string): number => price([cake], [rule], { at: new Date(iso) }).total;

  test('the start counts, the end does not', () => {
    assert.equal(totalAt('2026-05-31T23:59:59Z'), 420);
    assert.equal(totalAt('2026-06-01T00:00:00Z'), 378);
    assert.equal(totalAt('2026-06-30T23:59:59Z'), 378);
    assert.equal(totalAt('2026-07-01T00:00:00Z'), 420);
  });

  test('a rule outside its dates is reported', () => {
    const quote = price([cake], [rule], { at: new Date('2026-08-01T00:00:00Z') });
    assert.deepEqual(quote.rules, [{ ruleId: 'june', status: 'notValidNow', amount: 0 }]);
  });
});

describe('cart rules', () => {
  test('run after line rules and are spread over the lines', () => {
    const rules: Rule[] = [
      { id: 'welcome', kind: 'cartAmountOff', amount: 100, priority: 99 },
      { id: 'drinks-10', kind: 'percentOff', rate: 1000, target: { tags: ['drinks'] } },
    ];
    const quote = price([coffee, cake], rules, { at });
    // lines after the line rule: 630 and 420; 100 is split 60 : 40
    assert.deepEqual(quote.lines[0]?.adjustments, [
      { ruleId: 'drinks-10', amount: 70 },
      { ruleId: 'welcome', amount: 60 },
    ]);
    assert.deepEqual(quote.lines[1]?.adjustments, [{ ruleId: 'welcome', amount: 40 }]);
    assert.equal(quote.total, 950);
    assertAddsUp(quote);
  });

  test('a split that does not divide evenly still adds up', () => {
    const lines: CartLine[] = [
      { sku: 'a', unitPrice: 333, quantity: 1 },
      { sku: 'b', unitPrice: 333, quantity: 1 },
      { sku: 'c', unitPrice: 334, quantity: 1 },
    ];
    const quote = price(lines, [{ id: 'off', kind: 'cartAmountOff', amount: 100 }], { at });
    assert.equal(quote.discountTotal, 100);
    assert.deepEqual(quote.lines.map((l) => l.discount), [33, 33, 34]);
    assertAddsUp(quote);
  });

  test('minAmount is compared with the amount after line rules', () => {
    const rules: Rule[] = [
      { id: 'half', kind: 'percentOff', rate: 5000 },
      { id: 'over-10', kind: 'cartPercentOff', rate: 1000, minAmount: 1000 },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.equal(quote.rules[1]?.status, 'belowMinimum');
    assert.equal(quote.total, 560);
  });

  test('a target limits both the minimum and the lines that get the discount', () => {
    const rules: Rule[] = [
      { id: 'food', kind: 'cartAmountOff', amount: 500, minAmount: 400, target: { tags: ['food'] } },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.deepEqual(quote.lines.map((l) => l.discount), [0, 420]);
    assert.deepEqual(quote.rules, [{ ruleId: 'food', status: 'applied', amount: 420 }]);
    assertAddsUp(quote);
  });

  test('an exclusive cart rule blocks the cart rules after it', () => {
    const rules: Rule[] = [
      { id: 'voucher', kind: 'cartAmountOff', amount: 200, exclusive: true, priority: 1 },
      { id: 'five', kind: 'cartPercentOff', rate: 500 },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.equal(quote.total, 920);
    assert.equal(quote.rules[1]?.status, 'blocked');
  });
});

describe('tax', () => {
  const lines: CartLine[] = [
    { sku: 'book', unitPrice: 1000, quantity: 1, taxRate: 700 },
    { sku: 'pen', unitPrice: 199, quantity: 3 },
  ];

  test('exclusive: tax is added per line, after discounts', () => {
    const rules: Rule[] = [{ id: 'ten', kind: 'percentOff', rate: 1000 }];
    const quote = price(lines, rules, { at, defaultTaxRate: 1900 });
    // book 900 + 63; pens 597 - 60 = 537 + 102 (102.03)
    assert.deepEqual(quote.lines.map((l) => [l.net, l.tax, l.gross]), [
      [900, 63, 963],
      [537, 102, 639],
    ]);
    assert.deepEqual(quote.taxes, [
      { rate: 700, net: 900, tax: 63 },
      { rate: 1900, net: 537, tax: 102 },
    ]);
    assert.equal(quote.total, 1602);
    assertAddsUp(quote);
  });

  test('inclusive: the total is the discounted price and tax is taken out of it', () => {
    const quote = price(lines, [], { at, taxMode: 'inclusive', defaultTaxRate: 1900 });
    assert.equal(quote.total, 1597);
    // 1000 / 1.07 = 934.58 -> 935; 597 / 1.19 = 501.68 -> 502
    assert.deepEqual(quote.lines.map((l) => [l.net, l.tax]), [
      [935, 65],
      [502, 95],
    ]);
    assertAddsUp(quote);
  });
});

describe('tax rounded per rate', () => {
  const rolls: CartLine[] = [
    { sku: 'roll', unitPrice: 99, quantity: 1, taxRate: 1900 },
    { sku: 'pretzel', unitPrice: 99, quantity: 1, taxRate: 1900 },
    { sku: 'bun', unitPrice: 99, quantity: 1, taxRate: 1900 },
  ];

  test('per line is the default and rounds every line on its own', () => {
    const quote = price(rolls, [], { at });
    // 99 * 19 % = 18.81 -> 19, three times
    assert.deepEqual(quote.lines.map((l) => l.tax), [19, 19, 19]);
    assert.equal(quote.taxTotal, 57);
    assert.deepEqual(quote, price(rolls, [], { at, taxRounding: 'line' }));
    assertAddsUp(quote);
  });

  test('exclusive: the tax of a rate is the rate applied to its net total', () => {
    const quote = price(rolls, [], { at, taxRounding: 'rate' });
    // 297 * 19 % = 56.43 -> 56, spread over three equal lines
    assert.deepEqual(quote.taxes, [{ rate: 1900, net: 297, tax: 56 }]);
    assert.deepEqual(quote.lines.map((l) => l.tax), [19, 19, 18]);
    assert.deepEqual(quote.lines.map((l) => l.net), [99, 99, 99]);
    assert.equal(quote.total, 353);
    assertAddsUp(quote);
  });

  test('inclusive: the total stays the same, only the split into net and tax moves', () => {
    const perLine = price(rolls, [], { at, taxMode: 'inclusive' });
    const perRate = price(rolls, [], { at, taxMode: 'inclusive', taxRounding: 'rate' });
    // per line: 99 / 1.19 = 83.19 -> 83 net, 16 tax, three times
    assert.equal(perLine.taxTotal, 48);
    // per rate: 297 / 1.19 = 249.58 -> 250 net, 47 tax
    assert.deepEqual(perRate.taxes, [{ rate: 1900, net: 250, tax: 47 }]);
    assert.deepEqual(perRate.lines.map((l) => l.gross), [99, 99, 99]);
    assert.equal(perRate.total, perLine.total);
    assertAddsUp(perRate);
  });

  test('rates are rounded separately and lines keep their order', () => {
    const mixed: CartLine[] = [
      { sku: 'a', unitPrice: 99, quantity: 1, taxRate: 1900 },
      { sku: 'b', unitPrice: 105, quantity: 1, taxRate: 700 },
      { sku: 'c', unitPrice: 99, quantity: 2, taxRate: 1900 },
      { sku: 'd', unitPrice: 105, quantity: 1 },
    ];
    const quote = price(mixed, [], { at, taxRounding: 'rate', defaultTaxRate: 700 });
    // 7 %: 210 -> 14.7 -> 15; 19 %: 297 -> 56.43 -> 56
    assert.deepEqual(quote.taxes, [
      { rate: 700, net: 210, tax: 15 },
      { rate: 1900, net: 297, tax: 56 },
    ]);
    assert.deepEqual(quote.lines.map((l) => [l.sku, l.tax]), [
      ['a', 19],
      ['b', 8],
      ['c', 37],
      ['d', 7],
    ]);
    assertAddsUp(quote);
  });

  test('works on the amounts the rules left, and a free line carries no tax', () => {
    const cart: CartLine[] = [
      { sku: 'gift', unitPrice: 500, quantity: 1, taxRate: 1900 },
      { sku: 'mug', unitPrice: 1299, quantity: 1, taxRate: 1900 },
    ];
    const rules: Rule[] = [
      { id: 'gift-free', kind: 'percentOff', rate: 10_000, target: { skus: ['gift'] } },
      { id: 'ten-off', kind: 'cartPercentOff', rate: 1000 },
    ];
    const quote = price(cart, rules, { at, taxRounding: 'rate' });
    // mug: 1299 - 130 = 1169; 19 % = 222.11 -> 222
    assert.deepEqual(quote.lines.map((l) => [l.net, l.tax]), [
      [0, 0],
      [1169, 222],
    ]);
    assertAddsUp(quote);
  });

  test('a rate of zero and an empty cart', () => {
    assert.equal(price([coffee, cake], [], { at, taxRounding: 'rate' }).taxTotal, 0);
    assert.deepEqual(price([], [], { at, taxRounding: 'rate' }).taxes, []);
  });

  test('stays within the rounding of the lines, and every rate adds up', () => {
    const lines: CartLine[] = Array.from({ length: 40 }, (_, i) => ({
      sku: `sku-${i}`,
      unitPrice: 37 + ((i * 53) % 211),
      quantity: 1 + (i % 4),
      taxRate: i % 3 === 0 ? 700 : 1900,
    }));
    for (const taxMode of ['exclusive', 'inclusive'] as const) {
      const perLine = price(lines, [], { at, taxMode });
      const perRate = price(lines, [], { at, taxMode, taxRounding: 'rate' });
      assertAddsUp(perRate);
      // Each line can be off by half a cent one way, each rate by half a cent the other.
      const difference = Math.abs(perRate.taxTotal - perLine.taxTotal);
      assert.ok(difference * 2 <= lines.length + perRate.taxes.length);
      for (const group of perRate.taxes) {
        const sum = perRate.lines
          .filter((l) => l.taxRate === group.rate)
          .reduce((total, l) => total + l.tax, 0);
        assert.equal(sum, group.tax);
      }
    }
  });
});

describe('invalid input', () => {
  const bad = (lines: CartLine[], rules: Rule[] = []): void => {
    assert.throws(() => price(lines, rules, { at }), PricingError);
  };

  test('lines', () => {
    bad([{ sku: '', unitPrice: 100, quantity: 1 }]);
    bad([{ sku: 'a', unitPrice: 9.99, quantity: 1 }]);
    bad([{ sku: 'a', unitPrice: -1, quantity: 1 }]);
    bad([{ sku: 'a', unitPrice: 100, quantity: 0 }]);
    bad([{ sku: 'a', unitPrice: 100, quantity: 1.5 }]);
    bad([{ sku: 'a', unitPrice: Number.MAX_SAFE_INTEGER, quantity: 2 }]);
  });

  test('rules', () => {
    bad([], [{ id: '', kind: 'percentOff', rate: 100 }]);
    bad([], [{ id: 'a', kind: 'percentOff', rate: 10_001 }]);
    bad([], [{ id: 'a', kind: 'percentOff', rate: 12.5 }]);
    bad([], [{ id: 'a', kind: 'buyXGetY', buy: 0, free: 1 }]);
    bad([], [{ id: 'a', kind: 'tieredPrice', tiers: [{ minQuantity: 0, unitPrice: 1 }] }]);
    bad([], [{ id: 'a', kind: 'cartAmountOff', amount: 1, validFrom: 'next week' }]);
    bad([], [
      { id: 'a', kind: 'percentOff', rate: 100 },
      { id: 'a', kind: 'amountOffUnit', amount: 1 },
    ]);
  });
});

describe('maxDiscount', () => {
  const laptop: CartLine = { sku: 'laptop', unitPrice: 90_000, quantity: 1, tags: ['tech'] };
  const phone: CartLine = { sku: 'phone', unitPrice: 30_000, quantity: 1, tags: ['tech'] };

  test('a rule below its cap is not changed', () => {
    const rules: Rule[] = [{ id: 'r', kind: 'percentOff', rate: 1000, maxDiscount: 70 }];
    const quote = price([coffee], rules, { at });
    assert.deepEqual(quote.lines[0]?.adjustments, [{ ruleId: 'r', amount: 70 }]);
    assertAddsUp(quote);
  });

  test('20 % off, at most 50.00: one line gets the cap', () => {
    const rules: Rule[] = [{ id: 'r', kind: 'percentOff', rate: 2000, maxDiscount: 5000 }];
    const quote = price([laptop], rules, { at });
    assert.deepEqual(quote.lines[0]?.adjustments, [{ ruleId: 'r', amount: 5000 }]);
    assert.deepEqual(quote.rules, [{ ruleId: 'r', status: 'applied', amount: 5000 }]);
    assert.equal(quote.total, 85_000);
    assertAddsUp(quote);
  });

  test('the cap is for the cart, split by what each line would have got', () => {
    const rules: Rule[] = [{ id: 'r', kind: 'percentOff', rate: 2000, maxDiscount: 6000 }];
    const quote = price([laptop, phone, cake], rules, { at });
    // Without the cap: 18000, 6000 and 84. Of 6000 that is 4484.30, 1494.77 and 20.93;
    // rounded down they leave two cents, for the two lines that lost the largest fraction.
    assert.deepEqual(
      quote.lines.map((l) => l.discount),
      [4484, 1495, 21],
    );
    assert.equal(quote.discountTotal, 6000);
    assertAddsUp(quote);
  });

  test('the parts of a split cap add up to the cap, cent for cent', () => {
    const thirds: CartLine[] = ['a', 'b', 'c'].map((sku) => ({ sku, unitPrice: 1000, quantity: 1 }));
    const rules: Rule[] = [{ id: 'r', kind: 'percentOff', rate: 5000, maxDiscount: 100 }];
    const quote = price(thirds, rules, { at });
    assert.deepEqual(
      quote.lines.map((l) => l.discount),
      [34, 33, 33],
    );
    assertAddsUp(quote);
  });

  test('a line the rule does not lower gets no part of the cap', () => {
    const rules: Rule[] = [
      {
        id: 'volume',
        kind: 'tieredPrice',
        tiers: [{ minQuantity: 2, unitPrice: 300 }],
        maxDiscount: 60,
      },
    ];
    const quote = price([coffee, cake], rules, { at });
    assert.deepEqual(quote.lines[0]?.adjustments, [{ ruleId: 'volume', amount: 60 }]);
    assert.deepEqual(quote.lines[1]?.adjustments, []);
    assertAddsUp(quote);
  });

  test('the next rule works on what the capped rule left', () => {
    const rules: Rule[] = [
      { id: 'capped', kind: 'percentOff', rate: 5000, maxDiscount: 10_000 },
      { id: 'after', kind: 'percentOff', rate: 1000 },
    ];
    const quote = price([laptop], rules, { at });
    assert.deepEqual(quote.lines[0]?.adjustments, [
      { ruleId: 'capped', amount: 10_000 },
      { ruleId: 'after', amount: 8000 },
    ]);
    assertAddsUp(quote);
  });

  test('a capped exclusive rule still closes the lines it changed', () => {
    const rules: Rule[] = [
      { id: 'capped', kind: 'percentOff', rate: 5000, maxDiscount: 100, exclusive: true },
      { id: 'after', kind: 'percentOff', rate: 1000 },
    ];
    const quote = price([laptop], rules, { at });
    assert.equal(quote.lines[0]?.discount, 100);
    assert.equal(quote.rules[1]?.status, 'blocked');
    assertAddsUp(quote);
  });

  test('free units: the cap limits what a gift is worth', () => {
    const mug: CartLine = { sku: 'mug', unitPrice: 900, quantity: 1 };
    const rules: Rule[] = [
      {
        id: 'mug',
        kind: 'giftWith',
        buy: 2,
        free: 1,
        target: { skus: ['coffee'] },
        gift: { skus: ['mug'] },
        maxDiscount: 500,
      },
    ];
    const quote = price([coffee, mug], rules, { at });
    assert.deepEqual(quote.lines[1]?.adjustments, [{ ruleId: 'mug', amount: 500 }]);
    assertAddsUp(quote);
  });

  test('a set with slots: the cap is split over the lines in sets', () => {
    const burger: CartLine = { sku: 'burger', unitPrice: 900, quantity: 1, tags: ['main'] };
    const fries: CartLine = { sku: 'fries', unitPrice: 300, quantity: 1, tags: ['side'] };
    const rules: Rule[] = [
      {
        id: 'menu',
        kind: 'bundleSlots',
        slots: [{ tags: ['main'] }, { tags: ['side'] }],
        price: 800,
        maxDiscount: 200,
      },
    ];
    const quote = price([burger, fries], rules, { at });
    // Without the cap the set takes 400 off: 300 and 100.
    assert.deepEqual(
      quote.lines.map((l) => l.discount),
      [150, 50],
    );
    assertAddsUp(quote);
  });

  test('cartPercentOff: 10 % off the cart, at most 5.00', () => {
    const rules: Rule[] = [{ id: 'r', kind: 'cartPercentOff', rate: 1000, maxDiscount: 500 }];
    const quote = price([laptop, phone], rules, { at });
    assert.deepEqual(quote.rules, [{ ruleId: 'r', status: 'applied', amount: 500 }]);
    assert.deepEqual(
      quote.lines.map((l) => l.discount),
      [375, 125],
    );
    assertAddsUp(quote);
  });

  test('cartAmountOff: the smaller of amount and cap counts', () => {
    const rules: Rule[] = [{ id: 'r', kind: 'cartAmountOff', amount: 500, maxDiscount: 200 }];
    const quote = price([coffee, cake], rules, { at });
    assert.equal(quote.discountTotal, 200);
    assertAddsUp(quote);
  });

  test('the cap does not change when a minimum is reached', () => {
    const rules: Rule[] = [
      { id: 'r', kind: 'cartPercentOff', rate: 1000, minAmount: 2000, maxDiscount: 50 },
    ];
    assert.equal(price([coffee, cake], rules, { at }).rules[0]?.status, 'belowMinimum');
  });

  test('tax is worked out of the capped amount', () => {
    const rules: Rule[] = [{ id: 'r', kind: 'percentOff', rate: 2000, maxDiscount: 5000 }];
    const quote = price([{ ...laptop, taxRate: 1900 }], rules, { at });
    assert.equal(quote.netTotal, 85_000);
    assert.equal(quote.taxTotal, 16_150);
    assertAddsUp(quote);
  });

  test('a cap of zero, a fraction or a negative cap is an error', () => {
    for (const maxDiscount of [0, 1.5, -100]) {
      const rules: Rule[] = [{ id: 'r', kind: 'percentOff', rate: 1000, maxDiscount }];
      assert.throws(() => price([coffee], rules, { at }), PricingError);
    }
  });

  test('amounts too large to split exactly are an error, not a wrong split', () => {
    const big: CartLine[] = ['a', 'b'].map((sku) => ({ sku, unitPrice: 4e9, quantity: 1 }));
    const rules: Rule[] = [{ id: 'r', kind: 'percentOff', rate: 5000, maxDiscount: 3e9 }];
    assert.throws(() => price(big, rules, { at }), /rule r: amount is too large/);
  });
});

describe('what is missing below a minimum', () => {
  const beans: CartLine = { sku: 'beans', unitPrice: 1190, quantity: 2, tags: ['retail'] };
  const mug: CartLine = { sku: 'mug', unitPrice: 900, quantity: 1, tags: ['gifts'] };
  const fiveOff: Rule = { id: 'five-off', kind: 'cartAmountOff', amount: 500, minAmount: 3000 };

  test('a cart rule says how far the cart is from its minimum', () => {
    const quote = price([beans], [fiveOff], { at });
    assert.deepEqual(quote.rules, [
      { ruleId: 'five-off', status: 'belowMinimum', amount: 0, missing: 620 },
    ]);
    assertAddsUp(quote);
  });

  test('adding what is missing reaches the minimum, one cent less does not', () => {
    const filler = (unitPrice: number): CartLine => ({ sku: 'filler', unitPrice, quantity: 1 });
    assert.equal(price([beans, filler(620)], [fiveOff], { at }).rules[0]?.status, 'applied');
    assert.deepEqual(price([beans, filler(619)], [fiveOff], { at }).rules[0], {
      ruleId: 'five-off',
      status: 'belowMinimum',
      amount: 0,
      missing: 1,
    });
  });

  test('only the targeted lines count', () => {
    const retail: Rule = { ...fiveOff, target: { tags: ['retail'] } };
    // 2380 of beans and 900 of mugs: the mug brings the rule no closer.
    assert.equal(price([beans, mug], [retail], { at }).rules[0]?.missing, 620);
    assert.equal(price([mug], [retail], { at }).rules[0]?.missing, 3000);
  });

  test('it is counted after the line rules', () => {
    const rules: Rule[] = [{ id: 'ten', kind: 'percentOff', rate: 1000 }, fiveOff];
    // 2380 less 10 % is 2142.
    assert.equal(price([beans], rules, { at }).rules[1]?.missing, 858);
  });

  test('and after the cart rules before it', () => {
    const rules: Rule[] = [
      { id: 'welcome', kind: 'cartAmountOff', amount: 200, priority: 1 },
      { ...fiveOff, minAmount: 2380 },
    ];
    const quote = price([beans], rules, { at });
    assert.deepEqual(quote.rules[1], {
      ruleId: 'five-off',
      status: 'belowMinimum',
      amount: 0,
      missing: 200,
    });
    assertAddsUp(quote);
  });

  test('a percentage from a minimum on reports it the same way', () => {
    const rules: Rule[] = [{ id: 'r', kind: 'cartPercentOff', rate: 1000, minAmount: 2500 }];
    assert.equal(price([beans], rules, { at }).rules[0]?.missing, 120);
  });

  test('giftFromAmount: gift lines do not count, earlier line rules do', () => {
    const gift: Rule = {
      id: 'mug',
      kind: 'giftFromAmount',
      minAmount: 3000,
      free: 1,
      gift: { skus: ['mug'] },
    };
    assert.equal(price([beans, mug], [gift], { at }).rules[0]?.missing, 620);
    const rules: Rule[] = [
      { id: 'ten', kind: 'percentOff', rate: 1000, target: { skus: ['beans'] }, priority: 1 },
      gift,
    ];
    assert.equal(price([beans, mug], rules, { at }).rules[1]?.missing, 858);
  });

  test('with prices that contain tax it is a gross amount', () => {
    const taxed = { ...beans, taxRate: 700 };
    const quote = price([taxed], [fiveOff], { at, taxMode: 'inclusive' });
    assert.equal(quote.rules[0]?.missing, 620);
  });

  test('no other outcome carries it', () => {
    const rules: Rule[] = [
      { id: 'applied', kind: 'percentOff', rate: 1000 },
      { id: 'no-effect', kind: 'percentOff', rate: 1000, target: { skus: ['tea'] } },
      { id: 'later', kind: 'percentOff', rate: 1000, validFrom: '2027-01-01T00:00:00Z' },
      { id: 'cart', kind: 'cartAmountOff', amount: 100, minAmount: 100 },
      { id: 'blocked', kind: 'cartAmountOff', amount: 100, minAmount: 99_999, exclusive: true },
      { id: 'late', kind: 'cartAmountOff', amount: 100, minAmount: 5000, validUntil: '2026-01-01T00:00:00Z' },
    ];
    const quote = price([beans], rules, { at });
    assert.deepEqual(quote.rules.map((r) => r.status), [
      'applied',
      'noEffect',
      'notValidNow',
      'applied',
      'blocked',
      'notValidNow',
    ]);
    for (const outcome of quote.rules) assert.equal('missing' in outcome, false, outcome.ruleId);
  });
});

describe('units to the next step', () => {
  const tea: CartLine = { sku: 'tea', unitPrice: 300, quantity: 1, tags: ['drinks'] };
  const beans: CartLine = { sku: 'beans', unitPrice: 1190, quantity: 2, tags: ['retail'] };
  const mug: CartLine = { sku: 'mug', unitPrice: 900, quantity: 1, tags: ['gifts'] };
  const mugWithBeans: Rule = {
    id: 'mug',
    kind: 'giftWith',
    buy: 2,
    free: 1,
    target: { skus: ['beans'] },
    gift: { skus: ['mug'] },
  };
  const next = (lines: CartLine[], rules: Rule[], index = 0): unknown =>
    price(lines, rules, { at }).rules[index]?.next;

  test('a tier names the line that is nearest to its next tier', () => {
    const volume: Rule = {
      id: 'volume',
      kind: 'tieredPrice',
      tiers: [
        { minQuantity: 10, unitPrice: 280 },
        { minQuantity: 5, unitPrice: 300 },
      ],
    };
    // 2 coffees are 3 short of the tier from 5; 1 cake is 4 short.
    assert.deepEqual(next([cake, coffee], [volume]), { units: 3, sku: 'coffee' });
    // On the tier from 5 the next one is from 10, in whatever order the tiers are given.
    assert.deepEqual(next([{ ...coffee, quantity: 7 }], [volume]), { units: 3, sku: 'coffee' });
    // Equally near: the first line of the cart.
    assert.deepEqual(next([{ ...cake, quantity: 2 }, coffee], [volume]), { units: 3, sku: 'cake' });
  });

  test('a line on the last tier has no next step', () => {
    const volume: Rule = {
      id: 'volume',
      kind: 'tieredPrice',
      tiers: [{ minQuantity: 5, unitPrice: 300 }],
    };
    const quote = price([{ ...coffee, quantity: 5 }], [volume], { at });
    assert.deepEqual(quote.rules, [{ ruleId: 'volume', status: 'applied', amount: 250 }]);
    // Another line can still be on its way there.
    assert.deepEqual(next([{ ...coffee, quantity: 5 }, cake], [volume]), { units: 4, sku: 'cake' });
  });

  test('buy x get y counts every line on its own', () => {
    const threeForTwo: Rule = { id: '3for2', kind: 'buyXGetY', buy: 2, free: 1 };
    // 2 coffees need one more; 1 cake needs two more.
    assert.deepEqual(next([cake, coffee], [threeForTwo]), { units: 1, sku: 'coffee' });
    // A full group starts the next one.
    assert.deepEqual(next([{ ...coffee, quantity: 3 }], [threeForTwo]), { units: 3, sku: 'coffee' });
    assert.deepEqual(next([{ ...coffee, quantity: 4 }], [threeForTwo]), { units: 2, sku: 'coffee' });
  });

  test('adding the units reaches the step, one unit less does not', () => {
    const threeForTwo: Rule = { id: '3for2', kind: 'buyXGetY', buy: 2, free: 1 };
    const mix: Rule = { id: 'mix', kind: 'cheapestFree', groupSize: 4, free: 1 };
    for (const rule of [threeForTwo, mix]) {
      for (let quantity = 1; quantity <= 9; quantity++) {
        const amountAt = (units: number): number =>
          price([{ ...coffee, quantity: units }], [rule], { at }).discountTotal;
        const units = price([{ ...coffee, quantity }], [rule], { at }).rules[0]?.next?.units ?? 0;
        assert.ok(units >= 1, `${rule.id} ${quantity}`);
        // The free units of a rule only change at a step.
        const freeAt = (total: number): number => amountAt(total) / coffee.unitPrice;
        assert.equal(freeAt(quantity + units), freeAt(quantity) + 1, `${rule.id} ${quantity}: reached`);
        assert.equal(freeAt(quantity + units - 1), freeAt(quantity), `${rule.id} ${quantity}: short`);
      }
    }
  });

  test('rules that count lines together name no line', () => {
    const mix: Rule = {
      id: 'mix',
      kind: 'cheapestFree',
      groupSize: 3,
      free: 1,
      target: { tags: ['drinks'] },
    };
    // Coffee and tea are three drinks; the cake does not count.
    assert.deepEqual(next([coffee, tea, cake], [mix]), { units: 3 });
    assert.deepEqual(next([coffee, cake], [mix]), { units: 1 });
    // Nothing of the kind in the cart: a whole group is missing.
    assert.deepEqual(next([cake], [mix]), { units: 3 });
    const deal: Rule = { id: 'deal', kind: 'bundlePrice', size: 3, price: 1000 };
    assert.deepEqual(next([coffee, { ...tea, quantity: 2 }], [deal]), { units: 2 });
  });

  test('a gift counts the bought units, not the gifts', () => {
    const cart = [{ ...beans, quantity: 3 }, { ...mug, quantity: 5 }];
    assert.deepEqual(next(cart, [mugWithBeans]), { units: 1 });
    // No mug in the cart yet and none earned: one more bag earns the first.
    assert.deepEqual(next([{ ...beans, quantity: 1 }], [mugWithBeans]), { units: 1 });
  });

  test('an earned gift that is not in the cart is not answered with "buy more"', () => {
    // Two bags earn a mug; what is missing is the mug.
    assert.deepEqual(price([beans], [mugWithBeans], { at }).rules, [
      { ruleId: 'mug', status: 'noEffect', amount: 0 },
    ]);
    // Four bags earn two mugs and one is in the cart: still the mug.
    const quote = price([{ ...beans, quantity: 4 }, mug], [mugWithBeans], { at });
    assert.deepEqual(quote.rules, [{ ruleId: 'mug', status: 'applied', amount: 900 }]);
  });

  test('lines closed by an exclusive rule are not counted', () => {
    const only: Rule = {
      id: 'only',
      kind: 'percentOff',
      rate: 1000,
      priority: 1,
      exclusive: true,
      target: { skus: ['coffee'] },
    };
    const mix: Rule = { id: 'mix', kind: 'cheapestFree', groupSize: 3, free: 1 };
    // The two coffees are closed: four cakes count, not six units.
    const cakes = { ...cake, quantity: 4 };
    assert.deepEqual(next([coffee, cakes], [only, mix], 1), { units: 2 });
    // And the coffees, one short of a free one, are not the nearest line.
    const threeForTwo: Rule = { id: '3for2', kind: 'buyXGetY', buy: 2, free: 1 };
    assert.deepEqual(next([coffee, cakes], [only, threeForTwo], 1), { units: 2, sku: 'cake' });
    // A rule that is blocked altogether says nothing.
    const blocked = price([coffee], [only, threeForTwo], { at }).rules[1];
    assert.deepEqual(blocked, { ruleId: '3for2', status: 'blocked', amount: 0 });
  });

  test('only rules that count units and ran have the field', () => {
    const rules: Rule[] = [
      { id: 'percent', kind: 'percentOff', rate: 1000 },
      { id: 'unit', kind: 'amountOffUnit', amount: 10 },
      { id: 'later', kind: 'buyXGetY', buy: 2, free: 1, validFrom: '2027-01-01T00:00:00Z' },
      { id: 'only', kind: 'buyXGetY', buy: 2, free: 1, exclusive: true },
      {
        id: 'menu',
        kind: 'bundleSlots',
        slots: [{ skus: ['coffee'] }, { skus: ['cake'] }],
        price: 700,
        target: { skus: ['tea'] },
      },
      { id: 'spend', kind: 'giftFromAmount', minAmount: 100, free: 1, gift: { skus: ['mug'] } },
      { id: 'cart', kind: 'cartAmountOff', amount: 100 },
    ];
    const quote = price([coffee, cake, mug], rules, { at });
    assert.deepEqual(quote.rules.map((r) => r.status), [
      'applied',
      'applied',
      'notValidNow',
      'blocked',
      'noEffect',
      'applied',
      'applied',
    ]);
    for (const outcome of quote.rules) assert.equal('next' in outcome, false, outcome.ruleId);
    assertAddsUp(quote);
  });
});
