/**
 * A small test runner for the extension host: `test(name, fn)`, run in
 * order, each with a time limit. It needs no test framework, so the
 * integration tests add no dependencies to audit.
 */

interface Test {
  name: string;
  fn: () => unknown;
}

const tests: Test[] = [];

export function test(name: string, fn: () => unknown): void {
  tests.push({ name, fn });
}

const TIMEOUT_MS = 60_000;

function withTimeout<T>(work: Promise<T>, name: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name}: no result after ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** Runs every registered test; rejects if any failed. */
export async function runAll(): Promise<void> {
  let failed = 0;
  for (const { name, fn } of tests) {
    const started = Date.now();
    try {
      await withTimeout(Promise.resolve().then(fn), name);
      console.log(`ok - ${name} (${Date.now() - started} ms)`);
    } catch (error) {
      failed++;
      console.error(`not ok - ${name}\n${error instanceof Error ? error.stack : String(error)}`);
    }
  }
  console.log(`# pass ${tests.length - failed}\n# fail ${failed}`);
  if (failed) throw new Error(`${failed} of ${tests.length} integration tests failed.`);
}
