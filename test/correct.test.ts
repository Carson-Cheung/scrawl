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

const CASH_DOC = [
  'cash(Cash, []) :-',
  '    start(Cash).',
  'cash(Cash, [sell(C, G)|S]) :-',
  '    cash(OldC, S),',
  '    price(G, M, P),',
  '    Cash is OldC + P.',
  'cash(Cash, [buy(C, G)|S]) :-',
  '    cash(OldC, S),',
  '    price(G, M, P),',
  '    Cash is OldC - P.',
  'cash(Cash, [upgrade(C)|S]) :-',
  '    cash(',
].join('\n');
const MISREAD = ['old(.5).', 'old(_S).', 'old(_5).', 'old(_s).', 'cold(.5).'];

test('reads punctuation and digits as the letters the document uses', () => {
  const doc = buildVocabulary(CASH_DOC);
  assert.equal(doc.commaSpace, true);
  const out = correctCandidates(MISREAD, doc, CASH_DOC);
  assert.equal(out[0], 'OldC, S),');
  for (const original of MISREAD) {
    assert.ok(out.includes(original), original);
  }
  assert.ok(out.length <= 8);
});

test('commas keep the recognized spacing when the document writes them tight', () => {
  const tight = CASH_DOC.replace(/, /g, ',');
  const doc = buildVocabulary(tight);
  assert.equal(doc.commaSpace, false);
  assert.equal(correctCandidates(MISREAD, doc, tight)[0], 'OldC,S),');
});

test('digit lookalikes inside a call are fixed with document context', () => {
  assert.equal(correctCandidates(['cash(01dc,'], buildVocabulary(CASH_DOC), CASH_DOC)[0], 'cash(OldC,');
});

test('plain text with no document words stays first', () => {
  const doc = buildVocabulary(CASH_DOC);
  assert.equal(correctCandidates(['the quick brown fox', 'the quick brawn fox'], doc, CASH_DOC)[0], 'the quick brown fox');
  assert.deepEqual(correctCandidates(['see you soon, I hope'], doc, CASH_DOC), ['see you soon, I hope']);
});

test('list brackets and the bar are recovered from letters and digits', () => {
  const doc = buildVocabulary('len([], 0).\nlen([H|T], N) :- len(T, M), N is M + 1.\n');
  assert.equal(correctCandidates(['LH1T]'], doc, 'len(')[0], '[H|T]');
});

test('lookalikes split across several words of an expression', () => {
  const doc = buildVocabulary('foo(X, Y) :- X is Y + 1, bar(X).');
  assert.equal(correctCandidates(['X i5 Y+l'], doc, 'foo(X, Y) :- ')[0], 'X is Y+1');
});

test('a letter read for an opening bracket is turned back', () => {
  assert.equal(correctCandidates(['priceCG, M, P),'], buildVocabulary(CASH_DOC), '    cash(OldC, S),\n    ')[0], 'price(G, M, P),');
});

test('semicolon and colon swap back to the operator the document uses', () => {
  assert.equal(correctCandidates(['cash(Cash, []) ;-'], buildVocabulary(CASH_DOC))[0], 'cash(Cash, []) :-');
});

test('a closing bracket read as J closes the bracket left open before it', () => {
  const doc = buildVocabulary('X = [a, b, c].\nY = [d].');
  assert.equal(correctCandidates(['cJ'], doc, 'Z = [a, b, ')[0], 'c]');
});

test('C-like code: letter O for zero and u for v', () => {
  const doc = buildVocabulary('int n = 10;\nfor (int i = 0; i < n; i++) { sum += i; }\nint total = 0;\nreturn total;');
  assert.equal(correctCandidates(['for (int i = O; i < n; i++)'], doc)[0], 'for (int i = 0; i < n; i++)');
  assert.equal(correctCandidates(['retvrn tota1;'], doc)[0], 'return total;');
});

test('a standalone number is not turned into a one-letter name', () => {
  assert.deepEqual(correctCandidates(['X = 5'], buildVocabulary('X = S, S = 3.')), ['X = 5']);
});

test('corrects five candidates against a 5k-word vocabulary in under 20 ms', () => {
  const parts = ['get', 'set', 'item', 'list', 'count', 'total', 'price', 'cash', 'user', 'name', 'node', 'tree', 'value', 'index', 'buffer', 'state', 'read', 'write', 'parse', 'token'];
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  const words: string[] = [];
  for (let i = 0; words.length < 5000; i++) {
    words.push(parts[i % 20] + cap(parts[Math.floor(i / 20) % 20]) + cap(parts[Math.floor(i / 400) % 20]) + (i >= 8000 ? i : ''));
  }
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += 3) {
    lines.push(`    ${words[i]}(${words[i + 1] ?? 'X'}, ${words[i + 2] ?? 'Y'}),`);
  }
  const text = lines.join('\n') + '\n' + CASH_DOC;
  const big = buildVocabulary(text);
  assert.ok(big.size >= 5000);
  correctCandidates(['getltem(Count,', 'priceTota1(X)'], big, CASH_DOC);
  const start = performance.now();
  const out = correctCandidates(MISREAD, big, CASH_DOC);
  const elapsed = performance.now() - start;
  assert.equal(out[0], 'OldC, S),');
  assert.ok(elapsed < 20, `took ${elapsed}ms`);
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

test('lone brackets stay ahead of lookalike 1-letter variable names', () => {
  const doc = buildVocabulary('for (int i = 0; i < n; i++) { sum += i; }');
  assert.equal(correctCandidates(['(', '[', 'L', '{', 'l', '1'], doc, 'for ')[0], '(');
  assert.equal(correctCandidates([')', '1', ']', '3'], doc, 'for ')[0], ')');
  assert.equal(correctCandidates(['}', 'l', ']', '3'], doc, 'for ')[0], '}');
  assert.equal(correctCandidates(['{', '(', 'l', '1'], doc, 'if (x) ')[0], '{');
});

test('code lookalike swaps resolve t/+, u/n, and x/* from context', () => {
  const javaDoc = [
    'int target = 0;',
    'int nums = 1;',
    'int sum = a + b + c + d + 1;',
    'int prod = a * b * c * d * 2;',
    'for (int i = 0; i < 10; i++) {',
    '  sum = sum + i + 1;',
    '  prod = prod * i * 2;',
    '}',
    'return target + sum + prod;',
  ].join('\n');
  const doc = buildVocabulary(javaDoc);
  assert.equal(correctCandidates(['in+'], doc)[0], 'int');
  assert.equal(correctCandidates(['+arget'], doc, 'int ')[0], 'target');
  assert.equal(correctCandidates(['nams'], doc)[0], 'nums');
  assert.equal(correctCandidates(['i t 1'], doc, 'int s = ')[0], 'i + 1');
  assert.equal(correctCandidates(['i x 2'], doc, 'int p = ')[0], 'i * 2');
});

test('language keywords work on empty files while document words win ties', () => {
  const javaEmpty = buildVocabulary('', 'java');
  assert.equal(correctCandidates(['re+urn'], javaEmpty)[0], 'return');
  assert.equal(correctCandidates(['in+'], javaEmpty)[0], 'int');

  const doc = buildVocabulary('int abcd = 1; int abce = 2; int abce = 3;', 'java');
  assert.equal(correctCandidates(['abcx'], doc)[0], 'abce');
});

test('completion hints resolve in-scope identifiers not yet in the file', () => {
  const doc = buildVocabulary('Map<String, Integer> map = new HashMap<>();', 'java');
  assert.equal(correctCandidates(['containsKey'], doc, 'map.')[0], 'containsKey');
  assert.equal(correctCandidates(['c0ntainsKey'], doc, 'map.', ['containsKey', 'getValue'])[0], 'containsKey');
  assert.equal(correctCandidates(['getVa1ue'], new Set(), 'map.', ['getValue'])[0], 'getValue');
});
