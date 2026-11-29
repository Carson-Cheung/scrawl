import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildVocabulary, correctCandidates } from '../src/correct';
import { recognizeInk, recognizeInkScored } from '../src/personal/decode';
import { createRng } from '../src/personal/math';
import { PersonalModel } from '../src/personal/model';
import { trainPersonalModel } from '../src/personal/train';
import { RecognitionRequest, Recognizer, recognizeWithScores } from '../src/recognizers/types';
import { synthSamples, writeLine } from './personal-synth';

const REQUEST: RecognitionRequest = { strokes: [], width: 100, height: 50, language: 'en' };

test('personal decode returns ordered probabilities that sum to one', async () => {
  const json = await trainPersonalModel(synthSamples(6, 3), [], { seed: 5 });
  const model = new PersonalModel(JSON.parse(JSON.stringify(json)));
  const rng = createRng(7);
  for (const line of ['cash(OldC, S),', 'c(C), s(S).']) {
    const ink = writeLine(line, rng);
    const scored = recognizeInkScored(model, ink);
    assert.ok(scored.length > 0);
    const total = scored.reduce((sum, c) => sum + c.score, 0);
    assert.ok(Math.abs(total - 1) < 1e-9, `scores sum to ${total}`);
    for (let i = 0; i < scored.length; i++) {
      assert.ok(scored[i].score >= 0 && scored[i].score <= 1);
      if (i > 0) {
        assert.ok(scored[i].score <= scored[i - 1].score, 'best first');
      }
    }
    assert.deepEqual(
      scored.map((c) => c.text),
      recognizeInk(model, ink),
    );
  }
  assert.deepEqual(recognizeInkScored(model, []), []);
});

const DOC = 'let total = a + b; let value = 1; const items = []; f(s, b);';
const vocab = buildVocabulary(DOC);

test('a sure reading stays first even when a document word is a near match', () => {
  assert.equal(correctCandidates(['valve'], vocab)[0], 'value', 'corrected without scores');
  assert.deepEqual(correctCandidates(['valve'], vocab, '', undefined, [0.95]), ['valve']);
  assert.deepEqual(correctCandidates(['itens', 'items'], vocab, '', undefined, [0.97, 0.03]), ['itens', 'items']);
});

test('a sure reading still gives way to an exact lookalike of a document word', () => {
  assert.equal(correctCandidates(['va1ue'], vocab, '', undefined, [0.95])[0], 'value');
});

test('a guessed reading is corrected more freely', () => {
  assert.deepEqual(correctCandidates(['f(5)'], vocab), ['f(5)'], 'left alone without scores');
  assert.deepEqual(correctCandidates(['f(5)'], vocab, '', undefined, [0.3]), ['f(s)', 'f(5)']);
  assert.deepEqual(correctCandidates(['f(5)'], vocab, '', undefined, [0.7]), ['f(5)'], 'no change at middling confidence');
});

test('a guess never splits a word into unknown fragments', () => {
  const v = buildVocabulary(
    'let a = b * c; let total = a + b; foo(bar, baz); x = alpha + beta; let item = 1; if (a / b) {}',
  );
  assert.deepEqual(correctCandidates(['alpah'], v), ['alpah'], 'left alone without scores');
  assert.equal(correctCandidates(['alpah'], v, '', undefined, [0.3])[0], 'alpah');
  assert.ok(!correctCandidates(['alpah'], v, '', undefined, [0.1]).includes('a|pah'));
  assert.equal(correctCandidates(['alphu'], buildVocabulary('x = alpha + beta'), '', undefined, [0.3])[0], 'alpha');
  assert.deepEqual(correctCandidates(['f(5)'], vocab, '', undefined, [0.3]), ['f(s)', 'f(5)']);
});

test('a close second candidate can supply the correction', () => {
  const candidates = ['alpah', 'alphq'];
  const v = buildVocabulary('x = alpha + beta');
  assert.deepEqual(correctCandidates(candidates, v, '', undefined, [0.95, 0.05]), candidates);
  assert.equal(correctCandidates(candidates, v, '', undefined, [0.4, 0.35])[0], 'alpha');
});

test('without scores the output is unchanged', () => {
  const prolog = buildVocabulary('cash(Cash,[sell(C,G)|S]) :- Cash is OldC - 1.');
  assert.deepEqual(correctCandidates(['cash(01dc,', 'cash(OldC.'], prolog), ['cash(OldC,', 'cash(01dc,', 'cash(OldC.']);
  assert.equal(correctCandidates(['  oldc :- ( 5 ) ;'], prolog)[0], '  OldC :- ( 5 ) ;');
  assert.deepEqual(correctCandidates(['banana(zebra)'], prolog), ['banana(zebra)']);
  const cases: Array<[string[], Set<string>]> = [
    [['cash(01dc,', 'cash(OldC.'], prolog],
    [['oldc'], prolog],
    [['5um + 1'], buildVocabulary('Sum')],
    [['f(5)'], vocab],
    [['valve'], vocab],
  ];
  for (const [candidates, v] of cases) {
    assert.deepEqual(correctCandidates(candidates, v, '', undefined, undefined), correctCandidates(candidates, v));
  }
});

test('scores that do not match the candidates are ignored', () => {
  assert.deepEqual(correctCandidates(['valve'], vocab, '', undefined, [0.9, 0.1]), correctCandidates(['valve'], vocab));
  assert.deepEqual(correctCandidates(['valve'], vocab, '', undefined, [Number.NaN]), correctCandidates(['valve'], vocab));
});

test('engines that only return strings work as before', async () => {
  const plain: Recognizer = {
    id: 'google',
    recognize: async () => ['abc', 'abd'],
    dispose: () => undefined,
  };
  assert.deepEqual(await recognizeWithScores(plain, REQUEST), { candidates: ['abc', 'abd'] });
  const scored: Recognizer = {
    id: 'personal',
    recognize: async () => ['abc', 'abd'],
    recognizeScored: async () => [
      { text: 'abc', score: 0.8 },
      { text: 'abd', score: 0.2 },
    ],
    dispose: () => undefined,
  };
  assert.deepEqual(await recognizeWithScores(scored, REQUEST), { candidates: ['abc', 'abd'], scores: [0.8, 0.2] });
});
