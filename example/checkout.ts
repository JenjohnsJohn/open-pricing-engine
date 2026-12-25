// The order of order.ts, priced on a Monday morning and again in the evening, when the happy
// hour is on. Run with: npm run example
import { receipt } from './order.js';

console.log('Monday, 09:00\n');
console.log(receipt(new Date('2026-12-21T09:00:00+01:00')));
console.log('\n\nMonday, 17:30\n');
console.log(receipt(new Date('2026-12-21T17:30:00+01:00')));
