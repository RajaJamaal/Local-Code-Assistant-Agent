import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FORM_KEY, HISTORY_KEY, LEGACY_KEY, loadState, saveState, StateStore } from '../src/lib/state';
import { FormState, QueryResult } from '../src/lib/types';

/** An in-memory stand-in for `vscode.Memento`. */
class MemoryStore implements StateStore {
  readonly values = new Map<string, unknown>();
  constructor(initial: Record<string, unknown> = {}) {
    for (const [key, value] of Object.entries(initial)) this.values.set(key, value);
  }
  get<T>(key: string): T | undefined {
    return this.values.get(key) as T | undefined;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }
}

const form: FormState = {
  prompt: 'rename greet in client-a',
  contexts: ['src/secret.py'],
  strategy: 'constrained',
  model: 'qwen3:4b',
  temperature: 0.1,
  tipsVisible: false
};

const answer = (prompt: string, timestamp = 1): QueryResult => ({
  response: `answer to ${prompt}`,
  cwd: '/work',
  timestamp,
  prompt,
  model: 'qwen3:4b'
});

test('the history saved in one workspace does not show in another', async () => {
  const global = new MemoryStore();
  const projectA = new MemoryStore();
  const projectB = new MemoryStore();

  await saveState(global, projectA, form, [answer('client A task')]);

  assert.deepEqual(loadState(global, projectA, 20).history.map((entry) => entry.prompt), ['client A task']);
  assert.deepEqual(loadState(global, projectB, 20).history, []);
});

test('the settings are shared, but the prompt and context entries are not saved with them', async () => {
  const global = new MemoryStore();
  await saveState(global, new MemoryStore(), form, []);

  const saved = global.get<Partial<FormState>>(FORM_KEY);
  assert.equal(saved?.prompt, undefined);
  assert.equal(saved?.contexts, undefined);

  const loaded = loadState(global, new MemoryStore(), 20).form;
  assert.deepEqual(loaded, { strategy: 'constrained', model: 'qwen3:4b', temperature: 0.1, tipsVisible: false });
});

test('the shared history from before 0.2 is not shown, and is left in place', async () => {
  const legacy = { form: { ...form, model: 'phi4-mini:3.8b' }, history: [answer('old shared task')] };
  const global = new MemoryStore({ [LEGACY_KEY]: legacy });
  const workspace = new MemoryStore();

  const loaded = loadState(global, workspace, 20);
  assert.deepEqual(loaded.history, []);
  assert.equal(loaded.form.model, 'phi4-mini:3.8b', 'its settings are kept');
  assert.equal(loaded.form.prompt, undefined);

  await saveState(global, workspace, { ...form, model: 'qwen3:4b' }, []);
  assert.deepEqual(global.get(LEGACY_KEY), legacy, 'nothing deletes or rewrites it');
  assert.equal(loadState(global, workspace, 20).form.model, 'qwen3:4b', 'the new key wins once written');
});

test('only the latest answers are loaded, and pending changes come back expired', () => {
  const pending = answer('propose', 3);
  pending.changes = [
    { id: 'c1', path: 'a.py', isNew: false, status: 'pending' },
    { id: 'c2', path: 'b.py', isNew: false, status: 'applied' }
  ];
  const workspace = new MemoryStore({ [HISTORY_KEY]: [answer('first', 1), answer('second', 2), pending] });

  const history = loadState(new MemoryStore(), workspace, 2).history;
  assert.deepEqual(history.map((entry) => entry.prompt), ['second', 'propose']);
  assert.deepEqual(history[1].changes?.map((change) => change.status), ['expired', 'applied']);
});

test('a malformed history is ignored rather than crashing activation', () => {
  const workspace = new MemoryStore({ [HISTORY_KEY]: { not: 'a list' } });
  assert.deepEqual(loadState(new MemoryStore(), workspace, 20).history, []);
});
