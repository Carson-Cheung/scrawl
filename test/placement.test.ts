import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeInk, resolveLineHeight } from '../src/placement';

const metrics = { lineHeight: 20, charWidth: 8, paddingTop: 10, textLeft: 50 };
const at = (x: number, y: number) => ({ x, y });
const box = (minX: number, minY: number, maxX: number, maxY: number) => ({ minX, minY, maxX, maxY });

test('picks the line under the starting point', () => {
  // line 0 spans y 10..30, line 1 spans 30..50, line 2 spans 50..70
  assert.equal(placeInk(box(50, 12, 60, 28), at(50, 12), metrics, [10, 10, 10]).line, 0);
  assert.equal(placeInk(box(50, 32, 60, 48), at(50, 32), metrics, [10, 10, 10]).line, 1);
  assert.equal(placeInk(box(50, 52, 60, 68), at(50, 52), metrics, [10, 10, 10]).line, 2);
});

test('line boundaries', () => {
  assert.equal(placeInk(box(50, 10, 60, 28), at(50, 29.9), metrics, [10, 10, 10]).line, 0);
  assert.equal(placeInk(box(50, 10, 60, 48), at(50, 30), metrics, [10, 10, 10]).line, 1);
});

test('large writing spanning several lines goes where it started', () => {
  // box covers lines 1..4 but the first stroke began on line 1
  const lines = [10, 10, 10, 10, 10, 10];
  assert.equal(placeInk(box(50, 35, 200, 115), at(52, 40), metrics, lines).line, 1);
});

test('the bounding box height does not influence the line', () => {
  const small = placeInk(box(50, 52, 60, 68), at(55, 55), metrics, [10, 10, 10, 10, 10]);
  const big = placeInk(box(50, 52, 60, 200), at(55, 55), metrics, [10, 10, 10, 10, 10]);
  assert.equal(small.line, big.line);
});

test('clamps the line to the document', () => {
  assert.equal(placeInk(box(50, -100, 60, -90), at(50, -100), metrics, [5, 5]).line, 0);
  assert.equal(placeInk(box(50, 900, 60, 950), at(50, 900), metrics, [5, 5]).line, 1);
});

test('column comes from the left edge in character widths', () => {
  assert.equal(placeInk(box(50, 12, 90, 28), at(50, 12), metrics, [20]).column, 0);
  assert.equal(placeInk(box(50 + 8 * 5, 12, 200, 28), at(90, 12), metrics, [20]).column, 5);
  assert.equal(placeInk(box(50 + 8 * 5 + 3, 12, 200, 28), at(93, 12), metrics, [20]).column, 5);
  assert.equal(placeInk(box(50 + 8 * 5 + 5, 12, 200, 28), at(95, 12), metrics, [20]).column, 6);
});

test('writing left of the text starts at column 0', () => {
  assert.equal(placeInk(box(0, 12, 20, 28), at(0, 12), metrics, [20]).column, 0);
});

test('writing past the end of the line appends at the end', () => {
  assert.equal(placeInk(box(900, 12, 950, 28), at(900, 12), metrics, [12]).column, 12);
});

test('column is limited by the length of the chosen line', () => {
  const p = placeInk(box(50 + 8 * 10, 32, 300, 48), at(130, 32), metrics, [30, 4]);
  assert.deepEqual(p, { line: 1, column: 4 });
});

test('empty document and empty lines', () => {
  assert.deepEqual(placeInk(box(300, 300, 320, 320), at(300, 300), metrics, []), { line: 0, column: 0 });
  assert.deepEqual(placeInk(box(300, 12, 320, 28), at(300, 12), metrics, [0]), { line: 0, column: 0 });
});

test('degenerate metrics fall back to the origin', () => {
  const bad = { lineHeight: 0, charWidth: 0, paddingTop: 0, textLeft: 0 };
  assert.deepEqual(placeInk(box(100, 100, 120, 120), at(100, 100), bad, [10, 10]), { line: 0, column: 0 });
});

test('a non-finite starting point falls back to line 0', () => {
  assert.equal(placeInk(box(50, 12, 60, 28), at(NaN, NaN), metrics, [10, 10]).line, 0);
});

test('resolveLineHeight follows editor.lineHeight rules', () => {
  assert.equal(resolveLineHeight(14, 0), 19);
  assert.equal(resolveLineHeight(12, 0), 16);
  assert.equal(resolveLineHeight(14, 1.5), 21);
  assert.equal(resolveLineHeight(14, 22), 22);
  assert.equal(resolveLineHeight(14, 8), 8);
});
