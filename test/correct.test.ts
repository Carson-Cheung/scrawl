import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildVocabulary, confusionDistance, correctCandidates, VocabularyCache } from '../src/correct';

const PROLOG = 'cash(Cash,[sell(C,G)|S]) :- Cash is OldC - 1.';
const vocab = buildVocabulary(PROLOG);

test('buildVocabulary collects identifiers and numbers', () => {
  const v = buildVocabulary('foo_bar(X1, y) :- 42 > 3.14, _tmp.');
  for (const w of ['foo_bar', 'X1', 'y', '42', '3.14', '_tmp']) {
    assert.ok(v.has(w), w);
  }
  assert.equal(v.size, 6);
});

test('buildVocabulary of empty text is empty', () => {
  assert.equal(buildVocabulary('').size, 0);
});

test('fixes digit lookalikes and case, putting the correction first', () => {
  const out = correctCandidates(['cash(01dc,', 'cash(OldC.'], vocab);
  assert.equal(out[0], 'cash(OldC,');
  assert.ok(out.includes('cash(01dc,'));
  assert.ok(out.includes('cash(OldC.'));
});

test('originals follow corrections and nothing repeats', () => {
  const out = correctCandidates(['cash(01dc,', 'cash(OldC.'], vocab);
  assert.deepEqual(out, ['cash(OldC,', 'cash(01dc,', 'cash(OldC.']);
});

test('case-only differences snap to the document spelling', () => {
  assert.equal(correctCandidates(['oldc'], vocab)[0], 'OldC');
  assert.equal(correctCandidates(['CASH'], vocab)[0], 'Cash');
});

test('words far from the vocabulary stay unchanged', () => {
  assert.deepEqual(correctCandidates(['banana(zebra)'], vocab), ['banana(zebra)']);
});

test('exact vocabulary words are kept', () => {
  assert.deepEqual(correctCandidates(['sell(C,G)'], vocab), ['sell(C,G)']);
});

test('empty vocabulary returns the input', () => {
  assert.deepEqual(correctCandidates(['a(b)', 'c'], new Set()), ['a(b)', 'c']);
});

test('empty candidate list', () => {
  assert.deepEqual(correctCandidates([], vocab), []);
});

test('punctuation and whitespace are preserved', () => {
  assert.equal(correctCandidates(['  oldc :- ( 5 ) ;'], vocab)[0], '  OldC :- ( 5 ) ;');
});

test('all-digit tokens are never rewritten', () => {
  assert.deepEqual(correctCandidates(['(100)'], buildVocabulary('x = 1000')), ['(100)']);
});

test('a lone l between brackets is left alone', () => {
  assert.deepEqual(correctCandidates(['f(l)'], buildVocabulary('f(I) :- I > 0, c.')), ['f(l)']);
  assert.deepEqual(correctCandidates(['[1]'], buildVocabulary('X = [I]')), ['[1]']);
});

test('a lone lookalike elsewhere may still be corrected', () => {
  assert.equal(correctCandidates(['5um + 1'], buildVocabulary('Sum'))[0], 'Sum + 1');
});

test('ties prefer the more frequent word', () => {
  const v = buildVocabulary('abcd abce abce');
  assert.equal(correctCandidates(['abcx'], v)[0], 'abce');
});

test('ties prefer the word of the same length', () => {
  const v = buildVocabulary('abcxd abcxd abcd');
  assert.equal(correctCandidates(['abcx'], v)[0], 'abcd');
});

test('closer words beat more frequent ones', () => {
  const v = buildVocabulary('Totel Totel Totel Totem');
  assert.equal(correctCandidates(['totem'], v)[0], 'Totem');
});

test('one ordinary edit is accepted for longer words only', () => {
  const v = buildVocabulary('length ab');
  assert.equal(correctCandidates(['lengtn'], v)[0], 'length');
  assert.deepEqual(correctCandidates(['ax'], v), ['ax']);
});

test('result is capped at 8 entries', () => {
  const many = Array.from({ length: 12 }, (_, i) => `w${i}x`);
  assert.equal(correctCandidates(many, buildVocabulary('w1x')).length, 8);
});

test('confusionDistance costs', () => {
  assert.equal(confusionDistance('abc', 'abc'), 0);
  assert.equal(confusionDistance('abc', 'aBc'), 0.25);
  assert.equal(confusionDistance('o', '0'), 0.3);
  assert.equal(confusionDistance('abc', 'abd'), 1);
  assert.equal(confusionDistance('abc', 'abcd'), 1);
  assert.equal(confusionDistance('abc', 'xyzxyz', 1), Infinity);
});

test('VocabularyCache rebuilds only when the version changes', () => {
  const cache = new VocabularyCache();
  let calls = 0;
  const get = (key: string, version: number, text: string) =>
    cache.get(key, version, () => {
      calls++;
      return text;
    });
  const first = get('a', 1, 'foo');
  assert.equal(get('a', 1, 'foo'), first);
  assert.equal(calls, 1);
  assert.ok(get('a', 2, 'bar').has('bar'));
  assert.ok(get('b', 2, 'baz').has('baz'));
  assert.equal(calls, 3);
});

test('handles a 5k-word vocabulary quickly', () => {
  const words = Array.from({ length: 5000 }, (_, i) => `ident${i}_name${(i * 7) % 13}`);
  const big = buildVocabulary(words.join(' '));
  assert.equal(big.size, 5000);
  const start = performance.now();
  const out = correctCandidates(['ldent42_name3(0ldC,', 'ident4999_name5', 'qqqqqqqq(zz)'], big);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 1500, `took ${elapsed}ms`);
  assert.ok(out.length >= 3);
});
