import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reliabilityForText } from '../src/personal/recognizer';
import { combineRecognitions, createEnsembleRecognizer } from '../src/recognizers/ensemble';
import { RecognitionError, RecognitionRequest, Recognizer, recognizeWithScores } from '../src/recognizers/types';

const req: RecognitionRequest = {
  strokes: [{ x: [0, 10], y: [0, 10], t: [0, 10] }],
  width: 200,
  height: 100,
  language: 'en',
};

function sum(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

test('confident reliable personal code symbol beats prose-biased Google and Windows guesses', () => {
  // Even when Google and Windows put '(' lower or miss it entirely, high-confidence Personal wins #1.
  const withParenInGoogle = combineRecognitions([
    { id: 'personal', candidates: ['(', 'C'], scores: [0.94, 0.06], reliabilities: [0.9, 0.9] },
    { id: 'google', candidates: ['C', 'c', '('] },
    { id: 'windows', candidates: ['C', 'c'] },
  ]);
  assert.equal(withParenInGoogle.candidates[0], '(');
  assert.equal(withParenInGoogle.candidates[1], 'C');
  assert.ok(withParenInGoogle.scores);
  assert.ok(Math.abs(sum(withParenInGoogle.scores) - 1) < 1e-6);

  const missingFromCloud = combineRecognitions([
    { id: 'personal', candidates: ['(', 'C'], scores: [0.94, 0.06], reliabilities: [0.9, 0.9] },
    { id: 'google', candidates: ['C', 'c'] },
    { id: 'windows', candidates: ['C', 'c'] },
  ]);
  assert.equal(missingFromCloud.candidates[0], '(');
  assert.equal(missingFromCloud.candidates[1], 'C');
});

test('unreliable personal prediction does not override Google and Windows consensus', () => {
  const res = combineRecognitions([
    { id: 'personal', candidates: ['(', 'C'], scores: [0.94, 0.06], reliabilities: [0.2, 0.8] },
    { id: 'google', candidates: ['C', 'c'] },
    { id: 'windows', candidates: ['C', 'c'] },
  ]);
  assert.equal(res.candidates[0], 'C');
  assert.ok(res.candidates.includes('('), 'personal top guess still stays visible');
});

test('unsure personal guess yields to Google and Windows agreement on words', () => {
  const res = combineRecognitions([
    { id: 'personal', candidates: ['retum', 'return'], scores: [0.52, 0.48], reliabilities: [0.75, 0.75] },
    { id: 'google', candidates: ['return', 'retvrn'] },
    { id: 'windows', candidates: ['return', 'returm'] },
  ]);
  assert.equal(res.candidates[0], 'return');
  assert.ok(res.candidates.includes('retum'));
});

test('calibrated output scores separate strong consensus from 3-way disagreement', () => {
  const agreed = combineRecognitions([
    { id: 'personal', candidates: ['return', 'retum'], scores: [0.9, 0.1], reliabilities: [0.9, 0.8] },
    { id: 'google', candidates: ['return', 'returm'] },
    { id: 'windows', candidates: ['return', 're+urn'] },
  ]);
  assert.ok(agreed.scores && agreed.scores[0] >= 0.85, `expected sure score >= 0.85, got ${agreed.scores?.[0]}`);

  const split = combineRecognitions([
    { id: 'personal', candidates: ['foo'], scores: [0.6], reliabilities: [0.75] },
    { id: 'google', candidates: ['for'] },
    { id: 'windows', candidates: ['far'] },
  ]);
  assert.ok(split.scores && split.scores[0] < 0.5, `expected low consensus score < 0.5, got ${split.scores?.[0]}`);
});

test('reliabilityForText combines held-out accuracy, sample count fallback, and minimum over chars', () => {
  const model = {
    accuracy: {
      heldOut: 0.8,
      perChar: {
        '(': { correct: 9, total: 10 },
        C: { correct: 1, total: 10 },
        z: { correct: 1, total: 2 },
      },
    },
    samplesPerChar: { '(': 12, C: 12, z: 6, x: 2 },
  };
  assert.equal(reliabilityForText(model, '('), 10 / 12);
  assert.equal(reliabilityForText(model, 'z'), 0.75);
  assert.equal(reliabilityForText(model, 'x'), 0.5);
  assert.equal(reliabilityForText(model, '(C'), 2 / 12);
});

test('createEnsembleRecognizer combines parallel engines, survives failures, and enforces grace timeout', async () => {
  const failing: Recognizer = {
    id: 'google',
    async recognize() {
      throw new RecognitionError('offline');
    },
    dispose() {},
  };
  const personal: Recognizer = {
    id: 'personal',
    async recognize() {
      return ['('];
    },
    async recognizeScored() {
      return [
        { text: '(', score: 0.94, reliability: 0.9 },
        { text: 'C', score: 0.06, reliability: 0.9 },
      ];
    },
    dispose() {},
  };
  const win: Recognizer = {
    id: 'windows',
    async recognize() {
      return ['C', '('];
    },
    dispose() {},
  };
  let abortedSlow = false;
  let disposedCount = 0;
  const slow: Recognizer = {
    id: 'google',
    recognize(_r, signal) {
      return new Promise<string[]>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          abortedSlow = true;
          reject(new RecognitionError('aborted'));
        });
      });
    },
    dispose() {
      disposedCount++;
    },
  };

  const ens = createEnsembleRecognizer(
    [
      { ...personal, dispose: () => { disposedCount++; } },
      { ...failing, dispose: () => { disposedCount++; } },
      { ...win, dispose: () => { disposedCount++; } },
      slow,
    ],
    { graceMs: 30 },
  );
  const res = await recognizeWithScores(ens, req);
  assert.equal(abortedSlow, true);
  assert.equal(res.candidates[0], '(');
  assert.ok(res.scores && res.scores.every((s) => s >= 0 && s <= 1));
  assert.ok(res.scores && Math.abs(sum(res.scores) - 1) < 1e-6);

  ens.dispose();
  assert.equal(disposedCount, 4);

  const allFail = createEnsembleRecognizer([failing]);
  await assert.rejects(() => allFail.recognize(req), RecognitionError);
});
