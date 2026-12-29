import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChangeStatus } from '../src/lib/changes';
import { FORM_KEY, HISTORY_KEY, LEGACY_KEY, loadState, MODE_KEY, reconcileChanges, retiredSettingsNote, saveState, StateStore } from '../src/lib/state';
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
  model: 'qwen3:4b',
  mode: 'ask'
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
  assert.deepEqual(loaded, { model: 'qwen3:4b' });
});

// ADR-0027: tool calling and the temperature are settings; the sidebar's saved values are retired.
test('tool calling, the temperature and the tips saved by an older version are dropped, and returned', () => {
  const global = new MemoryStore({ [FORM_KEY]: { model: 'qwen3:4b', strategy: 'native', temperature: 0.3, tipsVisible: false } });
  const loaded = loadState(global, new MemoryStore(), 20);
  assert.deepEqual(loaded.form, { model: 'qwen3:4b' });
  assert.deepEqual(loaded.retired, { strategy: 'native', temperature: 0.3 });
  assert.deepEqual(loadState(new MemoryStore(), new MemoryStore(), 20).retired, { strategy: undefined, temperature: undefined });
});

test('the user is told about a retired value only if it differs from its setting', () => {
  const settings = { strategy: 'constrained', temperature: 0.1 };
  assert.equal(retiredSettingsNote({}, settings), undefined);
  assert.equal(retiredSettingsNote({ strategy: 'constrained', temperature: 0.1 }, settings), undefined, 'the defaults the sidebar saved');
  assert.equal(
    retiredSettingsNote({ temperature: 0.3 }, settings),
    'The sidebar no longer chooses tool calling or the temperature, so the value it saved, temperature 0.3 ' +
      '(localCodeAssistant.temperature is 0.1), is no longer used. To keep it, set it in Settings.'
  );
  assert.match(
    retiredSettingsNote({ strategy: 'native', temperature: 0.3 }, settings) ?? '',
    /the values it saved, temperature 0\.3 .* and tool calling "native" \(localCodeAssistant.toolCalling is "constrained"\), are no longer used\. To keep them/
  );
});

test('the mode is kept per workspace, not with the shared settings (ADR-0024)', async () => {
  const global = new MemoryStore();
  const projectA = new MemoryStore();
  const projectB = new MemoryStore();
  await saveState(global, projectA, form, []);

  assert.equal(global.get<Partial<FormState>>(FORM_KEY)?.mode, undefined);
  assert.equal(projectA.get(MODE_KEY), 'ask');
  assert.equal(loadState(global, projectA, 20).form.mode, 'ask');
  assert.equal(loadState(global, projectB, 20).form.mode, undefined, 'another workspace keeps the default');
});

test('a saved mode that is not ask or edit is ignored', () => {
  const loaded = loadState(new MemoryStore(), new MemoryStore({ [MODE_KEY]: 'auto' }), 20);
  assert.equal(loaded.form.mode, undefined);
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

test('only the latest answers are loaded, with their changes as saved', () => {
  const pending = answer('propose', 3);
  pending.changes = [
    { id: 'c1', path: 'a.py', isNew: false, status: 'pending' },
    { id: 'c2', path: 'b.py', isNew: false, status: 'applied' }
  ];
  const workspace = new MemoryStore({ [HISTORY_KEY]: [answer('first', 1), answer('second', 2), pending] });

  const history = loadState(new MemoryStore(), workspace, 2).history;
  assert.deepEqual(history.map((entry) => entry.prompt), ['second', 'propose']);
  assert.deepEqual(history[1].changes?.map((change) => change.status), ['pending', 'applied']);
});

// ADR-0023: a pending change survives a reload when its set was restored from storage.
test('changes take their status from the restored proposals, and pending ones without any expire', () => {
  const entry = answer('propose');
  entry.changes = [
    { id: 'as1-1', path: 'a.py', isNew: false, status: 'pending' },
    { id: 'as1-2', path: 'b.py', isNew: false, status: 'pending' },
    { id: 'bs1-1', path: 'c.py', isNew: false, status: 'pending' },
    { id: 'bs1-2', path: 'd.py', isNew: false, status: 'applied' }
  ];
  const restored: Record<string, ChangeStatus> = { 'as1-1': 'pending', 'as1-2': 'applied' };
  const history = [entry, answer('no changes')];
  assert.equal(reconcileChanges(history, (id) => restored[id]), true);
  assert.deepEqual(entry.changes.map((change) => change.status), ['pending', 'applied', 'expired', 'applied']);
  assert.equal(reconcileChanges(history, (id) => restored[id]), false, 'nothing left to change');
});

test('a malformed history is ignored rather than crashing activation', () => {
  const workspace = new MemoryStore({ [HISTORY_KEY]: { not: 'a list' } });
  assert.deepEqual(loadState(new MemoryStore(), workspace, 20).history, []);
});
