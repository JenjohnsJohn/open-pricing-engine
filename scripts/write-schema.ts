// Writes schema/rules.schema.json from the table `validateRules` uses.
// Run with `npm run schema` after changing a rule kind; a test fails while
// the file and the table differ.
import { writeFileSync } from 'node:fs';

import { rulesSchema } from '../src/index.js';

const file = new URL('../../schema/rules.schema.json', import.meta.url);
writeFileSync(file, `${JSON.stringify(rulesSchema(), null, 2)}\n`);
console.log(`wrote ${file.pathname}`);
