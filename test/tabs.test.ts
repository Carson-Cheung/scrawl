import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildVocabulary, correctCandidates } from '../src/correct';
import { charAtColumn, visualWidth } from '../src/placement';

// The Quick Pad takes its context by character offset, so these pin that tabs
// count as one character there and as a tab stop only in visual columns.
const MIXED = '\t  \tfoo(a,\tb)';

for (const tabSize of [2, 4, 8]) {
  test(`visual column and character offset round-trip with tabSize ${tabSize}`, () => {
    for (let i = 0; i <= MIXED.length; i++) {
      const col = visualWidth(MIXED.slice(0, i), tabSize);
      assert.equal(charAtColumn(MIXED, col, tabSize), i, `offset ${i}`);
    }
  });
}

test('a tab spans to the next stop, spaces one column each', () => {
  assert.equal(visualWidth('\t', 4), 4);
  assert.equal(visualWidth('  \t', 4), 4);
  assert.equal(visualWidth(' \t\t', 8), 16);
  assert.equal(visualWidth('\tab\t', 2), 6);
});

test('comma spacing habit counts a tab after a comma as spaced', () => {
  assert.equal(buildVocabulary('f(a,\tb)\ng(c,\td)\nh(e,f)').commaSpace, true);
  assert.equal(buildVocabulary('f(a,b)\ng(c,\td)\nh(e,f)').commaSpace, false);
});

test('indentation made of tabs does not change what correction suggests', () => {
  const spaced = '    call(Alpha, Beta).\n    call(Gamma, Delta).\n';
  const tabbed = spaced.replace(/^ {4}/gm, '\t');
  const pre = (indent: string) => `${indent}call(Alpha, `;
  const a = correctCandidates(['alpha)'], buildVocabulary(spaced), pre('    '));
  const b = correctCandidates(['alpha)'], buildVocabulary(tabbed), pre('\t'));
  assert.deepEqual(b, a);
});
