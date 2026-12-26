/**
 * The second session of the integration tests (see runTests.ts): VS Code opens the same
 * workspace and profile again, after the first session closed it with a proposal waiting.
 */

import * as fs from 'fs';
import * as path from 'path';
import { runAll } from '../suite/harness';

export async function run(): Promise<void> {
  for (const file of fs.readdirSync(__dirname).filter((name) => name.endsWith('.test.js')).sort()) {
    await import(path.join(__dirname, file));
  }
  await runAll();
}
