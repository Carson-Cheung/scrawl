import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Change, InsertionHistory, labelFor, replaceTail, steps } from '../src/history';

const ins = (offset: number, after: string): Change => ({ offset, before: '', after });
const U = 'file:///a';

test('undo returns the inserted range and redo puts it back', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(5, 'abc')]);
  const e = h.take(U, 'undo')!;
  assert.deepEqual(steps(e, 'undo'), [{ offset: 5, expected: 'abc', text: '' }]);
  h.complete(U, e, 'undo');
  const r = h.take(U, 'redo')!;
  assert.deepEqual(steps(r, 'redo'), [{ offset: 5, expected: '', text: 'abc' }]);
});

test('undo of a backspace restores the deleted text', () => {
  const h = new InsertionHistory();
  h.record(U, [{ offset: 4, before: 'x', after: '' }]);
  const e = h.take(U, 'undo')!;
  assert.equal(e.label, 'Backspace');
  assert.deepEqual(steps(e, 'undo'), [{ offset: 4, expected: '', text: 'x' }]);
});

test('entries are undone latest first', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(0, 'a')]);
  h.record(U, [ins(1, 'b')]);
  assert.equal(h.take(U, 'undo')!.label, 'b');
  assert.equal(h.take(U, 'undo')!.label, 'a');
  assert.equal(h.take(U, 'undo'), undefined);
});

test('an edit before the range shifts it', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(10, 'abc')]);
  h.onDocumentChange(U, [{ offset: 2, length: 0, text: 'xxxx' }]);
  assert.equal(h.take(U, 'undo')!.changes[0].offset, 14);
  h.record(U, [ins(10, 'abc')]);
  h.onDocumentChange(U, [{ offset: 0, length: 5, text: '' }]);
  assert.equal(h.take(U, 'undo')!.changes[0].offset, 5);
});

test('edits after the range, or typed right after it, leave it alone', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(10, 'abc')]);
  h.onDocumentChange(U, [{ offset: 13, length: 0, text: 'more' }]);
  h.onDocumentChange(U, [{ offset: 40, length: 2, text: '' }]);
  const e = h.take(U, 'undo')!;
  assert.equal(e.valid, true);
  assert.equal(e.changes[0].offset, 10);
});

test('an edit inside or overlapping the range invalidates the entry', () => {
  for (const d of [
    { offset: 11, length: 0, text: 'x' },
    { offset: 11, length: 1, text: '' },
    { offset: 8, length: 4, text: 'zz' },
    { offset: 12, length: 5, text: '' },
    { offset: 9, length: 10, text: 'q' },
  ]) {
    const h = new InsertionHistory();
    h.record(U, [ins(10, 'abc')]);
    h.onDocumentChange(U, [d]);
    assert.equal(h.take(U, 'undo')!.valid, false, JSON.stringify(d));
  }
});

test('several changes in one event use pre-change coordinates', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(20, 'abc')]);
  h.onDocumentChange(U, [
    { offset: 0, length: 0, text: '12' },
    { offset: 5, length: 3, text: '' },
  ]);
  assert.equal(h.take(U, 'undo')!.changes[0].offset, 19);
});

test('multi-cursor entries get post-edit offsets and flip consistently', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(2, 'ab'), { offset: 10, before: 'XY', after: 'c' }]);
  const e = h.take(U, 'undo')!;
  assert.deepEqual(
    e.changes.map((c) => c.offset),
    [2, 12],
  );
  h.complete(U, e, 'undo');
  const r = h.take(U, 'redo')!;
  assert.deepEqual(
    r.changes.map((c) => c.offset),
    [2, 10],
  );
  h.complete(U, r, 'redo');
  assert.deepEqual(
    h.take(U, 'undo')!.changes.map((c) => c.offset),
    [2, 12],
  );
});

test('redo entries track edits too', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(10, 'abc')]);
  h.complete(U, h.take(U, 'undo')!, 'undo');
  h.onDocumentChange(U, [{ offset: 0, length: 0, text: 'zz' }]);
  assert.equal(h.take(U, 'redo')!.changes[0].offset, 12);
});

test('an edit at the spot where text was removed does not break a redo entry', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(10, 'abc')]);
  h.complete(U, h.take(U, 'undo')!, 'undo');
  h.onDocumentChange(U, [{ offset: 10, length: 0, text: 'q' }]);
  assert.equal(h.take(U, 'redo')!.changes[0].offset, 11);
});

test('a new record clears the redo stack', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(0, 'a')]);
  h.complete(U, h.take(U, 'undo')!, 'undo');
  h.record(U, [ins(0, 'b')]);
  assert.equal(h.take(U, 'redo'), undefined);
});

test('history is capped at 100 entries and drops the oldest', () => {
  const h = new InsertionHistory();
  for (let i = 0; i < 130; i++) {
    h.record(U, [ins(i, 'x')]);
  }
  let count = 0;
  let last = -1;
  for (let e = h.take(U, 'undo'); e; e = h.take(U, 'undo')) {
    count++;
    last = e.changes[0].offset;
  }
  assert.equal(count, 100);
  assert.equal(last, 30);
});

test('documents have separate histories and can be forgotten', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(0, 'a')]);
  assert.equal(h.take('file:///b', 'undo'), undefined);
  h.forget(U);
  assert.equal(h.take(U, 'undo'), undefined);
});

test('restore puts an entry back and no-op edits are not recorded', () => {
  const h = new InsertionHistory();
  h.record(U, [{ offset: 0, before: '', after: '' }]);
  assert.equal(h.take(U, 'undo'), undefined);
  h.record(U, [ins(0, 'a')]);
  h.restore(U, h.take(U, 'undo')!, 'undo');
  assert.equal(h.take(U, 'undo')!.label, 'a');
});

test('labels show whitespace and are shortened', () => {
  assert.equal(labelFor([ins(0, '\n  ')]), '\\n  ');
  assert.equal(labelFor([ins(0, 'x'.repeat(40))]), 'x'.repeat(24) + '...');
});

test('labels skip surrounding whitespace added for placement', () => {
  assert.equal(labelFor([ins(0, '\n\n    foo')]), 'foo');
  assert.equal(labelFor([ins(0, ' ')]), ' ');
});

test('replaceTail swaps the end of an insertion and keeps one entry', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(4, '\n  old')]);
  const e = h.take(U, 'undo')!;
  const plan = replaceTail(e, 'old', 'newer')!;
  assert.deepEqual(plan.steps, [{ offset: 7, expected: 'old', text: 'newer' }]);
  h.record(U, plan.changes);
  const r = h.take(U, 'undo')!;
  assert.deepEqual(steps(r, 'undo'), [{ offset: 4, expected: '\n  newer', text: '' }]);
  assert.equal(h.take(U, 'undo'), undefined);
});

test('replaceTail handles several cursors and replaced selections', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(2, 'ab'), { offset: 10, before: 'XY', after: 'ab' }]);
  const e = h.take(U, 'undo')!;
  const plan = replaceTail(e, 'ab', 'xyz')!;
  assert.deepEqual(
    plan.steps.map((s) => s.offset),
    [2, 12],
  );
  assert.deepEqual(plan.changes, [
    { offset: 2, before: '', after: 'xyz' },
    { offset: 10, before: 'XY', after: 'xyz' },
  ]);
  h.record(U, plan.changes);
  assert.deepEqual(
    steps(h.take(U, 'undo')!, 'undo'),
    [
      { offset: 2, expected: 'xyz', text: '' },
      { offset: 13, expected: 'xyz', text: 'XY' },
    ],
  );
});

test('replaceTail refuses entries that no longer end with the text', () => {
  const h = new InsertionHistory();
  h.record(U, [ins(0, 'abc')]);
  assert.equal(replaceTail(h.take(U, 'undo')!, 'zz', 'q'), undefined);
  h.record(U, [ins(0, 'abc')]);
  h.onDocumentChange(U, [{ offset: 1, length: 0, text: 'x' }]);
  assert.equal(replaceTail(h.take(U, 'undo')!, 'abc', 'q'), undefined);
});
