/** The extension host loads this module and calls `run()` (see runTests.ts). */

import * as fs from 'fs';
import * as path from 'path';
import { runAll } from './harness';

export async function run(): Promise<void> {
  for (const file of fs.readdirSync(__dirname).filter((name) => name.endsWith('.test.js')).sort()) {
    await import(path.join(__dirname, file));
  }
  await runAll();
}
