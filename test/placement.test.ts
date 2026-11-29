import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeInk, resolveLineHeight } from '../src/placement';

const metrics = { lineHeight: 20, charWidth: 8, paddingTop: 10, textLeft: 50 };
const box = (minX: number, minY: number, maxX: number, maxY: number) => ({ minX, minY, maxX, maxY });

test('picks the line whose center is closest to the ink center', () => {
  // line 0 spans y 10..30 (center 20), line 1 spans 30..50 (center 40)
  assert.equal(placeInk(box(50, 12, 60, 28), metrics, [10, 10, 10]).line, 0);
  assert.equal(placeInk(box(50, 32, 60, 48), metrics, [10, 10, 10]).line, 1);
  assert.equal(placeInk(box(50, 52, 60, 68), metrics, [10, 10, 10]).line, 2);
});

test('uses the vertical center of the box, not its top', () => {
  // box 20..60 has center 40, which is line 1
  assert.equal(placeInk(box(50, 20, 60, 60), metrics, [10, 10, 10]).line, 1);
});

test('clamps the line to the document', () => {
  assert.equal(placeInk(box(50, -100, 60, -90), metrics, [5, 5]).line, 0);
  assert.equal(placeInk(box(50, 900, 60, 950), metrics, [5, 5]).line, 1);
});

test('column comes from the left edge in character widths', () => {
  assert.equal(placeInk(box(50, 12, 90, 28), metrics, [20]).column, 0);
  assert.equal(placeInk(box(50 + 8 * 5, 12, 200, 28), metrics, [20]).column, 5);
  assert.equal(placeInk(box(50 + 8 * 5 + 3, 12, 200, 28), metrics, [20]).column, 5);
  assert.equal(placeInk(box(50 + 8 * 5 + 5, 12, 200, 28), metrics, [20]).column, 6);
});

test('writing left of the text starts at column 0', () => {
  assert.equal(placeInk(box(0, 12, 20, 28), metrics, [20]).column, 0);
});

test('writing past the end of the line appends at the end', () => {
  assert.equal(placeInk(box(900, 12, 950, 28), metrics, [12]).column, 12);
});

test('column is limited by the length of the chosen line', () => {
  const p = placeInk(box(50 + 8 * 10, 32, 300, 48), metrics, [30, 4]);
  assert.deepEqual(p, { line: 1, column: 4 });
});

test('empty document and empty lines', () => {
  assert.deepEqual(placeInk(box(300, 300, 320, 320), metrics, []), { line: 0, column: 0 });
  assert.deepEqual(placeInk(box(300, 12, 320, 28), metrics, [0]), { line: 0, column: 0 });
});

test('degenerate metrics fall back to the origin', () => {
  const bad = { lineHeight: 0, charWidth: 0, paddingTop: 0, textLeft: 0 };
  assert.deepEqual(placeInk(box(100, 100, 120, 120), bad, [10, 10]), { line: 0, column: 0 });
});

test('resolveLineHeight follows editor.lineHeight rules', () => {
  assert.equal(resolveLineHeight(14, 0), 19);
  assert.equal(resolveLineHeight(12, 0), 16);
  assert.equal(resolveLineHeight(14, 1.5), 21);
  assert.equal(resolveLineHeight(14, 22), 22);
  assert.equal(resolveLineHeight(14, 8), 8);
});
