# Changelog

## 0.2.0 – 2026-12-21

- `taxRounding: 'rate'` rounds tax once per rate instead of once per line. The tax of a rate is
  then exactly the rate applied to the total of its lines; it is split back over the lines, so
  every line still has its own net, tax and gross. The default, `'line'`, is unchanged.

## 0.1.0 – 2026-12-21

- First version: `price(lines, rules, options)` with `percentOff`, `amountOffUnit`,
  `tieredPrice`, `buyXGetY`, `cartPercentOff` and `cartAmountOff`; targets by sku or tag,
  priority, exclusive rules, validity dates; tax exclusive or inclusive; a quote that lists the
  adjustments per line and one outcome per rule.
