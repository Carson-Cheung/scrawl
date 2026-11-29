import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  charAtColumn,
  clampZoom,
  DEFAULT_ZOOM,
  indentText,
  IndentStyle,
  MAX_ZOOM,
  MIN_ZOOM,
  needsBlankLineBelow,
  placeInk,
  planInsertion,
  resolveLineHeight,
  shiftOffset,
  visualWidth,
} from '../src/placement';

const metrics = { lineHeight: 20, charWidth: 8, paddingTop: 10, textLeft: 50 };
const at = (x: number, y: number) => ({ x, y });
const box = (minX: number, minY: number, maxX: number, maxY: number) => ({ minX, minY, maxX, maxY });
const spaces4: IndentStyle = { insertSpaces: true, tabSize: 4, indentSize: 4 };
const tabs4: IndentStyle = { insertSpaces: false, tabSize: 4, indentSize: 4 };

test('picks the line under the starting point', () => {
  // line 0 spans y 10..30, line 1 spans 30..50, line 2 spans 50..70
  assert.equal(placeInk(box(50, 12, 60, 28), at(50, 12), metrics).line, 0);
  assert.equal(placeInk(box(50, 32, 60, 48), at(50, 32), metrics).line, 1);
  assert.equal(placeInk(box(50, 52, 60, 68), at(50, 52), metrics).line, 2);
});

test('line boundaries', () => {
  assert.equal(placeInk(box(50, 20, 60, 39.8), at(50, 29.9), metrics).line, 0);
  assert.equal(placeInk(box(50, 20, 60, 40), at(50, 30), metrics).line, 1);
});

test('tall strokes starting slightly in the line above land on the line with most ink', () => {
  // line 0 spans y 10..30, line 1 spans 30..50; stroke starts at y=27 but spans 27..49 (midpoint 38)
  assert.equal(placeInk(box(50, 27, 65, 49), at(50, 27), metrics).line, 1);
  // spanning lines 1..3 (35..85, midpoint 60) lands on line 2 (50..70)
  assert.equal(placeInk(box(50, 35, 200, 85), at(52, 40), metrics).line, 2);
});

test('degenerate bounds fall back to the starting point for the line', () => {
  const withStart = placeInk(box(50, NaN, 60, NaN), at(55, 55), metrics);
  assert.equal(withStart.line, 2);
});

test('lines above the document clamp to 0, lines below it are kept', () => {
  assert.equal(placeInk(box(50, -100, 60, -90), at(50, -100), metrics).line, 0);
  assert.equal(placeInk(box(50, 900, 60, 950), at(50, 900), metrics).line, 45);
});

test('column comes from the left edge in character widths', () => {
  assert.equal(placeInk(box(50, 12, 90, 28), at(50, 12), metrics).column, 0);
  assert.equal(placeInk(box(50 + 8 * 5, 12, 200, 28), at(90, 12), metrics).column, 5);
  assert.equal(placeInk(box(50 + 8 * 5 + 3, 12, 200, 28), at(93, 12), metrics).column, 5);
  assert.equal(placeInk(box(50 + 8 * 5 + 5, 12, 200, 28), at(95, 12), metrics).column, 6);
});

test('writing left of the text starts at column 0', () => {
  assert.equal(placeInk(box(0, 12, 20, 28), at(0, 12), metrics).column, 0);
});

test('the column is not limited to the line length', () => {
  assert.equal(placeInk(box(900, 12, 950, 28), at(900, 12), metrics).column, 106);
});

test('degenerate metrics fall back to the origin', () => {
  const bad = { lineHeight: 0, charWidth: 0, paddingTop: 0, textLeft: 0 };
  assert.deepEqual(placeInk(box(100, 100, 120, 120), at(100, 100), bad), { line: 0, column: 0 });
});

test('a non-finite starting point falls back to line 0', () => {
  assert.equal(placeInk(box(50, 12, 60, 28), at(NaN, NaN), metrics).line, 0);
});

test('visual width and columns expand tabs to tab stops', () => {
  assert.equal(visualWidth('ab', 4), 2);
  assert.equal(visualWidth('\tx', 4), 5);
  assert.equal(visualWidth('a\tb', 4), 5);
  assert.equal(charAtColumn('\tfoo', 4, 4), 1);
  assert.equal(charAtColumn('\tfoo', 1, 4), 0);
  assert.equal(charAtColumn('\tfoo', 3, 4), 1);
  assert.equal(charAtColumn('abc', 2, 4), 2);
  assert.equal(charAtColumn('abc', 9, 4), 3);
});

test('indentation text follows insertSpaces and tabSize', () => {
  assert.equal(indentText(8, spaces4), '        ');
  assert.equal(indentText(8, tabs4), '\t\t');
  assert.equal(indentText(6, tabs4), '\t  ');
  assert.equal(indentText(0, tabs4), '');
});

test('inside a line the text goes at the written column', () => {
  assert.deepEqual(planInsertion({ line: 0, column: 3 }, ['foo(bar)'], '\n', spaces4), { line: 0, character: 3, prefix: '' });
  assert.deepEqual(planInsertion({ line: 0, column: 8 }, ['foo(bar)'], '\n', spaces4), { line: 0, character: 8, prefix: '' });
  // A tab counts as the columns it covers.
  assert.deepEqual(planInsertion({ line: 0, column: 5 }, ['\tfoo'], '\n', tabs4), { line: 0, character: 2, prefix: '' });
});

test('writing just past the end appends without a space', () => {
  assert.deepEqual(planInsertion({ line: 0, column: 10 }, ['foo(bar)'], '\n', spaces4), { line: 0, character: 8, prefix: '' });
});

test('writing clearly past the end appends with one space', () => {
  assert.deepEqual(planInsertion({ line: 0, column: 11 }, ['foo(bar)'], '\n', spaces4), { line: 0, character: 8, prefix: ' ' });
  assert.deepEqual(planInsertion({ line: 0, column: 30 }, ['foo, '], '\n', spaces4), { line: 0, character: 5, prefix: '' });
});

test('an empty line is indented to the written column, snapped to the indent unit', () => {
  assert.deepEqual(planInsertion({ line: 1, column: 5 }, ['a', '', 'b'], '\n', spaces4), { line: 1, character: 0, prefix: '    ' });
  assert.deepEqual(planInsertion({ line: 1, column: 7 }, ['a', '', 'b'], '\n', spaces4), { line: 1, character: 0, prefix: '        ' });
  assert.deepEqual(planInsertion({ line: 1, column: 1 }, ['a', '', 'b'], '\n', spaces4), { line: 1, character: 0, prefix: '' });
  assert.deepEqual(planInsertion({ line: 1, column: 8 }, ['a', '', 'b'], '\n', tabs4), { line: 1, character: 0, prefix: '\t\t' });
  const twoSpaces: IndentStyle = { insertSpaces: true, tabSize: 4, indentSize: 2 };
  assert.deepEqual(planInsertion({ line: 0, column: 1 }, [''], '\n', twoSpaces), { line: 0, character: 0, prefix: '  ' });
});

test('a whitespace-only line keeps its indentation and adds what is missing', () => {
  assert.deepEqual(planInsertion({ line: 0, column: 8 }, ['    '], '\n', spaces4), { line: 0, character: 4, prefix: '    ' });
  assert.deepEqual(planInsertion({ line: 0, column: 0 }, ['    '], '\n', spaces4), { line: 0, character: 4, prefix: '' });
});

test('below the end of the document, line breaks and indentation come first', () => {
  assert.deepEqual(planInsertion({ line: 4, column: 4 }, ['a', 'bc'], '\n', spaces4), {
    line: 1,
    character: 2,
    prefix: '\n\n\n    ',
  });
  assert.deepEqual(planInsertion({ line: 2, column: 0 }, ['a', ''], '\r\n', spaces4), { line: 1, character: 0, prefix: '\r\n' });
  assert.deepEqual(planInsertion({ line: 1, column: 4 }, ['x'], '\n', tabs4), { line: 0, character: 1, prefix: '\n\t' });
});

test('an empty document is a single empty line', () => {
  assert.deepEqual(planInsertion({ line: 0, column: 4 }, [], '\n', spaces4), { line: 0, character: 0, prefix: '    ' });
  assert.deepEqual(planInsertion({ line: 2, column: 0 }, [''], '\n', spaces4), { line: 0, character: 0, prefix: '\n\n' });
});

test('shiftOffset follows edits before, at and around the offset', () => {
  assert.equal(shiftOffset(10, [{ offset: 2, length: 0, text: 'abc' }]), 13);
  assert.equal(shiftOffset(10, [{ offset: 10, length: 0, text: 'abc' }]), 13);
  assert.equal(shiftOffset(10, [{ offset: 11, length: 3, text: '' }]), 10);
  assert.equal(shiftOffset(10, [{ offset: 0, length: 4, text: '' }]), 6);
  assert.equal(shiftOffset(10, [{ offset: 7, length: 3, text: '' }]), 7);
  assert.equal(shiftOffset(10, [{ offset: 8, length: 5, text: 'xy' }]), 10);
  assert.equal(
    shiftOffset(10, [
      { offset: 0, length: 0, text: 'zz' },
      { offset: 8, length: 5, text: 'q' },
    ]),
    11,
  );
});

test('resolveLineHeight follows editor.lineHeight rules', () => {
  assert.equal(resolveLineHeight(14, 0), 19);
  assert.equal(resolveLineHeight(12, 0), 16);
  assert.equal(resolveLineHeight(14, 1.5), 21);
  assert.equal(resolveLineHeight(14, 22), 22);
  assert.equal(resolveLineHeight(14, 8), 8);
});

test('writing a word beside an existing word adds a separating space', () => {
  assert.deepEqual(planInsertion({ line: 0, column: 3 }, ['int'], '\n', spaces4, 'target'), { line: 0, character: 3, prefix: ' ' });
  assert.deepEqual(planInsertion({ line: 0, column: 4 }, ['int'], '\n', spaces4, 'target'), { line: 0, character: 3, prefix: ' ' });
  assert.deepEqual(planInsertion({ line: 0, column: 5 }, ['int'], '\n', spaces4, 'target'), { line: 0, character: 3, prefix: ' ' });
  assert.deepEqual(planInsertion({ line: 0, column: 11 }, ['int target'], '\n', spaces4, '='), { line: 0, character: 10, prefix: ' ' });
  assert.deepEqual(planInsertion({ line: 0, column: 13 }, ['int target ='], '\n', spaces4, '5'), { line: 0, character: 12, prefix: ' ' });
  assert.deepEqual(planInsertion({ line: 0, column: 5 }, ['foo,'], '\n', spaces4, 'bar'), { line: 0, character: 4, prefix: ' ' });
});

test('attaching punctuation, delimiters, underscores, and existing whitespace stay unpadded', () => {
  for (const col of [8, 9, 10]) {
    assert.deepEqual(planInsertion({ line: 0, column: col }, ['foo(bar)'], '\n', spaces4, ';'), { line: 0, character: 8, prefix: '' });
    assert.deepEqual(planInsertion({ line: 0, column: col }, ['foo(bar)'], '\n', spaces4, '.baz'), { line: 0, character: 8, prefix: '' });
    assert.deepEqual(planInsertion({ line: 0, column: col }, ['foo(bar)'], '\n', spaces4, ')'), { line: 0, character: 8, prefix: '' });
  }
  assert.deepEqual(planInsertion({ line: 0, column: 4 }, ['foo'], '\n', spaces4, '(x)'), { line: 0, character: 3, prefix: '' });
  assert.deepEqual(planInsertion({ line: 0, column: 5 }, ['foo('], '\n', spaces4, 'bar'), { line: 0, character: 4, prefix: '' });
  assert.deepEqual(planInsertion({ line: 0, column: 5 }, ['obj.'], '\n', spaces4, 'bar'), { line: 0, character: 4, prefix: '' });
  assert.deepEqual(planInsertion({ line: 0, column: 4 }, ['item'], '\n', spaces4, '_count'), { line: 0, character: 4, prefix: '' });
  assert.deepEqual(planInsertion({ line: 0, column: 5 }, ['int '], '\n', spaces4, 'target'), { line: 0, character: 4, prefix: '' });
  assert.deepEqual(planInsertion({ line: 0, column: 4 }, ['int'], '\n', spaces4, ' target'), { line: 0, character: 3, prefix: '' });
});

test('clampZoom defaults non-finite values, clamps bounds, and rounds', () => {
  assert.equal(clampZoom(undefined), DEFAULT_ZOOM);
  assert.equal(clampZoom(NaN), DEFAULT_ZOOM);
  assert.equal(clampZoom(Infinity), DEFAULT_ZOOM);
  assert.equal(clampZoom(0.1), MIN_ZOOM);
  assert.equal(clampZoom(10), MAX_ZOOM);
  assert.equal(clampZoom(1.756), 1.76);
  assert.equal(clampZoom(2), 2);
});

test('needsBlankLineBelow opens space only when editing an existing line whose next line is occupied or EOF', () => {
  assert.equal(needsBlankLineBelow(0, ['int a = 1;', 'int b = 2;']), true);
  assert.equal(needsBlankLineBelow(0, ['int a = 1;', '']), false);
  assert.equal(needsBlankLineBelow(0, ['int a = 1;', '   ']), false);
  assert.equal(needsBlankLineBelow(1, ['int a = 1;', 'int b = 2;']), true);
  assert.equal(needsBlankLineBelow(2, ['int a = 1;', 'int b = 2;']), false);
  assert.equal(needsBlankLineBelow(-1, ['int a = 1;']), false);
});

test('needsBlankLineBelow skips adding a blank line when adding or editing comments', () => {
  // Prolog / plain-text % comments (starting or continuing a comment)
  assert.equal(
    needsBlankLineBelow(0, ['capacity(C, OldCap, S),', 'Cap is OldCap - 1.'], {
      character: 23,
      inserted: '% find old cap',
      languageId: 'prolog',
    }),
    false,
  );
  assert.equal(
    needsBlankLineBelow(0, ['capacity(C, OldCap, S),', 'Cap is OldCap - 1.'], {
      character: 23,
      inserted: '% find old cap',
    }),
    false,
  );
  assert.equal(
    needsBlankLineBelow(0, ['capacity(C, OldCap, S), % find', 'Cap is OldCap - 1.'], {
      character: 30,
      inserted: 'old cap',
      languageId: 'prolog',
    }),
    false,
  );
  assert.equal(
    needsBlankLineBelow(0, ['Cap is OldCap - 1. %', 'next().'], {
      character: 20,
      inserted: 'update Cap',
    }),
    false,
  );

  // Slash, block, hash, and dash comments
  assert.equal(
    needsBlankLineBelow(0, ['let x = 1;', 'let y = 2;'], { character: 10, inserted: '// note', languageId: 'typescript' }),
    false,
  );
  assert.equal(
    needsBlankLineBelow(0, ['let x = 1; //', 'let y = 2;'], { character: 13, inserted: 'more', languageId: 'typescript' }),
    false,
  );
  assert.equal(
    needsBlankLineBelow(0, ['let x = 1; /*', 'let y = 2;'], { character: 13, inserted: 'note', languageId: 'typescript' }),
    false,
  );
  assert.equal(
    needsBlankLineBelow(0, ['x = 1', 'y = 2'], { character: 5, inserted: '# note', languageId: 'python' }),
    false,
  );
  assert.equal(
    needsBlankLineBelow(0, ['SELECT 1', 'FROM dual'], { character: 8, inserted: '-- note', languageId: 'sql' }),
    false,
  );

  // Non-comment code edits (modulo, decrement, and code outside closed strings/block comments) still open a line
  assert.equal(
    needsBlankLineBelow(0, ['int x = a', 'int y = 2;'], { character: 9, inserted: '% 2', languageId: 'java' }),
    true,
  );
  assert.equal(
    needsBlankLineBelow(0, ['let x = i', 'let y = 2;'], { character: 9, inserted: '--', languageId: 'javascript' }),
    true,
  );
  assert.equal(
    needsBlankLineBelow(0, ['const u = "http://example.com";', 'let y = 2;'], {
      character: 31,
      inserted: 'z',
      languageId: 'typescript',
    }),
    true,
  );
  assert.equal(
    needsBlankLineBelow(0, ['/* ok */ int x =', 'int y = 2;'], { character: 16, inserted: '1;', languageId: 'java' }),
    true,
  );
});
