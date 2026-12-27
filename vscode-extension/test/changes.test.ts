// ADR-0006: proposed changes wait for the user; applying checks what changed meanwhile.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHANGE_ID,
  ChangeStore,
  changeIdOf,
  describeConflict,
  describeNotSaved,
  describeUndoConflict,
  findConflict,
  findUndoConflict,
  parseSavedSet,
  proposedUriPath,
  SavedSet,
  SET_ID,
  summarize,
} from '../src/lib/changes';

const edit = { path: 'src/a.py', original: 'x = 1\n', content: 'x = 2\n' };
const created = { path: 'b.py', content: 'y = 1\n' };

test('each request becomes a set of pending changes with unique ids', () => {
  const store = new ChangeStore('abc');
  const first = store.add('/w', [edit, created]);
  const second = store.add('/w', [edit]);
  assert.deepEqual(
    first.map((c) => c.id),
    ['abcs1-1', 'abcs1-2']
  );
  assert.equal(second[0].id, 'abcs2-1');
  assert.ok(first.every((c) => c.status === 'pending' && c.root === '/w' && CHANGE_ID.test(c.id)));
  assert.ok(SET_ID.test(first[0].setId));
  assert.deepEqual(
    store.inSet(first[0].setId).map((c) => c.path),
    ['src/a.py', 'b.py']
  );
  assert.equal(store.pending().length, 3);
  assert.deepEqual(summarize(first[1]), {
    id: 'abcs1-2',
    path: 'b.py',
    isNew: true,
    status: 'pending',
    added: 1,
    removed: 0,
  });
  assert.deepEqual([summarize(first[0]).added, summarize(first[0]).removed], [1, 1], 'a changed line');
});

test('a set keeps the problems its changes leave', () => {
  const store = new ChangeStore('abc');
  const [withProblems] = store.add('/w', [edit], ['a.py line 1: undefined name']);
  const [clean] = store.add('/w', [created]);
  assert.deepEqual(store.problemsOf(withProblems.setId), ['a.py line 1: undefined name']);
  assert.deepEqual(store.problemsOf(clean.setId), []);
  assert.deepEqual(store.problemsOf('unknown'), []);
});

test('stores in different sessions do not reuse ids', () => {
  assert.notEqual(new ChangeStore().add('/w', [edit])[0].id, new ChangeStore('other').add('/w', [edit])[0].id);
});

test('a change is settled once, and listeners hear about it', () => {
  const store = new ChangeStore('t');
  const [change] = store.add('/w', [edit]);
  const heard: string[] = [];
  store.onDidChangeStatus((c) => heard.push(`${c.id}:${c.status}`));
  assert.equal(store.settle(change.id, 'applied'), true);
  assert.equal(store.settle(change.id, 'rejected'), false, 'an applied change stays applied');
  assert.equal(store.settle('nope-1', 'applied'), false);
  assert.deepEqual(heard, ['ts1-1:applied']);
  assert.equal(store.pending().length, 0);
});

test('a proposal URI names the change and ends with the file path', () => {
  const path = proposedUriPath({ id: 'abcs1-2', path: 'src/a.py' });
  assert.equal(path, '/abcs1-2/src/a.py');
  assert.equal(changeIdOf(path), 'abcs1-2');
  assert.equal(changeIdOf('/../etc/passwd'), undefined);
  assert.equal(changeIdOf('/home/user/a.py'), undefined);
});

test('no conflict when the file is as the agent read it, line endings aside', () => {
  assert.equal(findConflict(edit, 'x = 1\n'), undefined);
  assert.equal(findConflict(edit, 'x = 1\r\n'), undefined);
  assert.equal(findConflict(created, undefined), undefined);
  assert.equal(findConflict(created, 'y = 1\n'), undefined, 'already applied by hand');
});

test('edits, new files and deletions since the agent read a file are conflicts', () => {
  assert.equal(findConflict(edit, 'x = 1\n# my unsaved edit\n'), 'changed');
  assert.equal(findConflict(created, 'someone else made it\n'), 'exists');
  assert.equal(findConflict(edit, undefined), 'deleted');
  assert.match(describeConflict('changed', 'src/a.py'), /src\/a\.py has changed.*unsaved/);
  assert.match(describeConflict('exists', 'b.py'), /exists now/);
  assert.match(describeConflict('deleted', 'src/a.py'), /deleted/);
});

// ADR-0023: a set is saved while something in it can be applied or undone, and comes back as it was.
test('a set is saved with its contents, statuses and problems, and restored as it was', () => {
  const store = new ChangeStore('old');
  const [changed, made] = store.add('/w', [edit, created], ['b.py line 1: undefined name']);
  store.settle(made.id, 'applied');
  const saved = store.saved(changed.setId);
  assert.deepEqual(saved, {
    version: 1,
    setId: 'olds1',
    root: '/w',
    problems: ['b.py line 1: undefined name'],
    changes: [
      { id: 'olds1-1', path: 'src/a.py', original: 'x = 1\n', content: 'x = 2\n', status: 'pending' },
      { id: 'olds1-2', path: 'b.py', content: 'y = 1\n', status: 'applied' },
    ],
  });
  const json = JSON.parse(JSON.stringify(saved));
  assert.deepEqual(parseSavedSet(json), saved, 'a saved set reads back unchanged');

  const next = new ChangeStore('new');
  const restored = next.restore(parseSavedSet(json) as SavedSet);
  assert.deepEqual(
    restored.map((c) => [c.id, c.status, c.root, c.setId]),
    [
      ['olds1-1', 'pending', '/w', 'olds1'],
      ['olds1-2', 'applied', '/w', 'olds1'],
    ]
  );
  assert.equal(next.get('olds1-1')?.content, 'x = 2\n');
  assert.equal(next.get('olds1-2')?.original, undefined);
  assert.deepEqual(next.problemsOf('olds1'), ['b.py line 1: undefined name']);
  assert.deepEqual(next.restore(parseSavedSet(json) as SavedSet), [], 'a set is restored once');
  assert.equal(next.add('/w', [edit])[0].id, 'news1-1', 'new sets get the new session\'s ids');
  assert.deepEqual(next.setIds(), ['olds1', 'news1']);
});

test('a set with nothing left to apply or undo is not saved, and a forgotten set is gone', () => {
  const store = new ChangeStore('abc');
  const [change] = store.add('/w', [edit], ['a problem']);
  store.settle(change.id, 'rejected');
  assert.equal(store.saved(change.setId), undefined);
  assert.equal(store.saved('unknown'), undefined);
  store.forget(change.setId);
  assert.equal(store.get(change.id), undefined);
  assert.deepEqual(store.problemsOf(change.setId), []);
  assert.deepEqual(store.setIds(), []);
});

test('a saved set read back from disk is checked field by field', () => {
  const good = {
    version: 1,
    setId: 'abcs1',
    root: '/w',
    problems: [],
    changes: [{ id: 'abcs1-1', path: 'a.py', content: 'x = 2\n', status: 'pending' }],
  };
  assert.ok(parseSavedSet(good));
  const change = good.changes[0];
  const bad: unknown[] = [
    null,
    'text',
    { ...good, version: 2 },
    { ...good, setId: '../etc' },
    { ...good, root: '' },
    { ...good, problems: [1] },
    { ...good, changes: [] },
    { ...good, changes: [{ ...change, id: 'others1-1' }] },
    { ...good, changes: [{ ...change, id: 'abcs1-x' }] },
    { ...good, changes: [{ ...change, path: '' }] },
    { ...good, changes: [{ ...change, content: 42 }] },
    { ...good, changes: [{ ...change, original: null }] },
    { ...good, changes: [{ ...change, status: 'expired' }] },
    { ...good, changes: [change, change] },
  ];
  for (const value of bad) assert.equal(parseSavedSet(value), undefined, JSON.stringify(value));
  const extra = parseSavedSet({ ...good, changes: [{ ...change, extra: '<script>' }] });
  assert.deepEqual(extra?.changes[0], change, 'unknown fields are dropped');
});

test('a saved set keeps the answer that proposed it, if it belongs to the set', () => {
  const entry = { response: 'Done.', cwd: '/w', timestamp: 5, prompt: 'p', model: 'm', changeSetId: 'abcs1', changes: [] };
  const set = {
    version: 1,
    setId: 'abcs1',
    root: '/w',
    problems: [],
    changes: [{ id: 'abcs1-1', path: 'a.py', content: 'x = 2\n', status: 'pending' }],
  };
  assert.deepEqual(parseSavedSet({ ...set, entry })?.entry, entry);
  for (const wrong of [{ ...entry, changeSetId: 'others1' }, { ...entry, prompt: 7 }, { ...entry, changes: 'x' }, [entry], 'text']) {
    const parsed = parseSavedSet({ ...set, entry: wrong });
    assert.ok(parsed, 'the set itself is still read');
    assert.equal(parsed.entry, undefined, JSON.stringify(wrong));
  }
});

// Undo apply (UX-5): an applied change goes back to waiting, after checking what Apply wrote is still there.
test('only an applied change can be reopened, and a set can be undone while one is applied', () => {
  const store = new ChangeStore('abc');
  const heard: string[] = [];
  store.onDidChangeStatus((c) => heard.push(`${c.id}:${c.status}`));
  const [first, second] = store.add('/w', [edit, created]);
  assert.equal(store.canUndo(first.setId), false);
  assert.equal(store.reopen(first.id), false, 'a pending change is not reopened');
  store.settle(first.id, 'applied');
  store.settle(second.id, 'rejected');
  assert.equal(store.canUndo(first.setId), true);
  assert.equal(store.reopen(second.id), false, 'a rejected change is not reopened');
  assert.equal(store.reopen(first.id), true);
  assert.equal(store.get(first.id)?.status, 'pending');
  assert.equal(store.canUndo(first.setId), false);
  assert.deepEqual(heard, ['abcs1-1:applied', 'abcs1-2:rejected', 'abcs1-1:pending']);
});

test('undoing checks that each file still holds what Apply wrote', () => {
  assert.equal(findUndoConflict(edit, 'x = 2\n'), undefined);
  assert.equal(findUndoConflict(edit, 'x = 2\r\n'), undefined, 'line endings do not count');
  assert.equal(findUndoConflict(edit, 'x = 3\n'), 'changed');
  assert.equal(findUndoConflict(edit, undefined), 'deleted');
  assert.equal(findUndoConflict(created, 'y = 1\n'), undefined);
  assert.equal(findUndoConflict(created, undefined), undefined, 'a created file already gone has nothing to undo');
  assert.equal(findUndoConflict(created, 'y = 9\n'), 'changed');
  assert.match(describeUndoConflict('changed', edit), /src\/a\.py has changed since the change was applied\. Undoing replaces/);
  assert.match(describeUndoConflict('changed', created), /b\.py has changed since the assistant created it\. Undoing deletes it/);
  assert.match(describeUndoConflict('deleted', edit), /src\/a\.py has been deleted since the change was applied/);
});

// ADR-0025: a change VS Code did not save stays applied, and the warning names the files to save.
test('the warning for files VS Code did not save names them, and says why they need saving', () => {
  assert.equal(
    describeNotSaved('The change is applied', ['src/a.py']),
    'The change is applied, but VS Code did not save src/a.py. The agent reads files from disk, so save it before your next request.'
  );
  assert.equal(
    describeNotSaved('Applied 3 of 3 changes', ['a.py', 'b.py', 'c.py']),
    'Applied 3 of 3 changes, but VS Code did not save a.py, b.py and c.py. The agent reads files from disk, so save them before your next request.'
  );
  assert.match(describeNotSaved('The changes are undone', ['a.py', 'b.py']), /did not save a\.py and b\.py\. .* save them /);
});
