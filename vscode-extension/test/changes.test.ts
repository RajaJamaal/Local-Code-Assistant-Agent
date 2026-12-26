// ADR-0006: proposed changes wait for the user; applying checks what changed meanwhile.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHANGE_ID,
  ChangeStore,
  changeIdOf,
  describeConflict,
  findConflict,
  proposedUriPath,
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
  store.onDidSettle((c) => heard.push(`${c.id}:${c.status}`));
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
