import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Trace } from '../src/personal/ink';
import {
  appliedRanges,
  Clock,
  commonAccuracy,
  DEDUPE_MS,
  labelFor,
  readyToSwitch,
  rejectReason,
  RetrainScheduler,
  SETTLE_MS,
  SettledUse,
  thinStrokes,
  TURBO_SWAP_MS,
  UseCapture,
  UseTracker,
} from '../src/personal/learn';
import { createRng } from '../src/personal/math';
import { Mlp, trainMlp } from '../src/personal/mlp';
import {
  capUseLines,
  clampMaxUseLines,
  DEFAULT_MAX_USE_LINES,
  emptySampleFile,
  mergeSampleFiles,
  parseSampleFile,
  SAMPLES_VERSION,
  StoredUseLine,
  toTrainingData,
  useLineWeight,
} from '../src/personal/store';

class FakeClock implements Clock {
  time = 1_000_000;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.push({ at: this.time + ms, fn, id });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((t) => t.id !== handle);
  }

  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const t = this.timers[0];
      if (!t || t.at > end) break;
      this.timers.shift();
      this.time = t.at;
      t.fn();
    }
    this.time = end;
  }
}

const strokes = (n: number): Trace[] => Array.from({ length: n }, (_, i) => ({ x: [i * 10, i * 10 + 5], y: [0, 10] }));

function capture(text: string, extra: Partial<UseCapture> = {}): UseCapture {
  return { strokes: strokes(Math.max(1, [...text].filter((c) => c !== ' ').length)), width: 300, height: 100, text, engine: 'google', label: 'machine', ...extra };
}

function tracker() {
  const clock = new FakeClock();
  const committed: SettledUse[] = [];
  return { clock, committed, t: new UseTracker(clock, (u) => committed.push(u)) };
}

test('the label says whether the user confirmed a machine guess or chose the text', () => {
  assert.equal(labelFor('foo', ['foo', 'f00']), 'machine');
  assert.equal(labelFor('f00', ['foo', 'f00']), 'user');
  assert.equal(labelFor('fox', ['foo']), 'user');
  assert.equal(labelFor('foo', []), 'user');
  assert.equal(useLineWeight('machine'), 0.5);
  assert.equal(useLineWeight('user'), 1);
});

test('quality filters skip drawings that would teach the wrong thing', () => {
  assert.equal(rejectReason('abc', strokes(3)), undefined);
  assert.equal(rejectReason('a b', strokes(2)), undefined);
  assert.ok(rejectReason('   ', strokes(2)), 'whitespace only');
  assert.ok(rejectReason('', strokes(2)));
  assert.ok(rejectReason('x'.repeat(61), strokes(61)), 'too long');
  assert.equal(rejectReason('x'.repeat(60), strokes(60)), undefined);
  assert.ok(rejectReason('x'.repeat(40), strokes(201)), 'too many strokes');
  assert.ok(rejectReason('abcdefghij', strokes(2)), 'too few strokes for the text');
  assert.ok(rejectReason('ab', strokes(13)), 'too many strokes for the text');
  assert.equal(rejectReason('ab', strokes(12)), undefined);
  assert.ok(rejectReason('ab', []));
});

test('thinning drops points closer than a pixel but keeps the ends', () => {
  const [t] = thinStrokes([{ x: [0, 0.2, 0.4, 2, 2.1], y: [0, 0, 0, 0, 0] }]);
  assert.deepEqual(t.x, [0, 2, 2.1]);
});

test('applied ranges move by the edits before them', () => {
  assert.deepEqual(
    appliedRanges([
      { offset: 10, length: 2, text: 'abc' },
      { offset: 0, length: 0, text: 'xy' },
    ]),
    [
      { offset: 0, length: 2 },
      { offset: 12, length: 3 },
    ],
  );
});

test('an insertion is committed once it settles, with edits elsewhere shifting it', () => {
  const { clock, committed, t } = tracker();
  t.begin('a', [{ offset: 10, length: 3 }], capture('foo'));
  t.onDocumentChange('a', [{ offset: 0, length: 0, text: 'xx' }]);
  t.onDocumentChange('a', [{ offset: 15, length: 0, text: ';' }]);
  t.onDocumentChange('b', [{ offset: 11, length: 1, text: '' }]);
  clock.advance(SETTLE_MS - 1);
  assert.equal(committed.length, 0);
  // Typing right after the inserted text does not touch it.
  t.onDocumentChange('a', [{ offset: 15, length: 0, text: ' ' }]);
  clock.advance(1);
  assert.equal(committed.length, 1);
  assert.equal(committed[0].text, 'foo');
  assert.equal(committed[0].label, 'machine');
  assert.equal(t.size, 0);
});

test('an undo or an edit inside the inserted text drops the sample', () => {
  const { clock, committed, t } = tracker();
  t.begin('a', [{ offset: 10, length: 3 }], capture('foo'));
  t.onDocumentChange('a', [{ offset: 10, length: 3, text: '' }]);
  t.begin('a', [{ offset: 20, length: 3 }], capture('bar'));
  t.onDocumentChange('a', [{ offset: 21, length: 0, text: 'x' }]);
  t.begin('a', [{ offset: 30, length: 3 }], capture('baz'), true);
  clock.advance(5000);
  t.onDocumentChange('a', [{ offset: 32, length: 1, text: '' }]);
  clock.advance(SETTLE_MS);
  assert.equal(committed.length, 0);
  // Changes after the window no longer matter.
  t.begin('a', [{ offset: 40, length: 3 }], capture('qux'));
  clock.advance(SETTLE_MS);
  t.onDocumentChange('a', [{ offset: 40, length: 3, text: '' }]);
  assert.deepEqual(
    committed.map((c) => c.text),
    ['qux'],
  );
});

test('a Turbo alternative picked in time replaces the text and counts as the user label', () => {
  const { clock, committed, t } = tracker();
  // Placement may add a prefix; the swap replaces the tail.
  t.begin('a', [{ offset: 5, length: 4 }], capture('5ad'), true);
  clock.advance(2000);
  t.beginSwap('a', '5ad', 'Sad');
  t.onDocumentChange('a', [{ offset: 6, length: 3, text: 'Sad' }]);
  t.endSwap();
  clock.advance(SETTLE_MS);
  assert.equal(committed.length, 1);
  assert.equal(committed[0].text, 'Sad');
  assert.equal(committed[0].label, 'user');
});

test('a swap that does not match the announced replacement drops the sample', () => {
  const { clock, committed, t } = tracker();
  t.begin('a', [{ offset: 0, length: 3 }], capture('abc'), true);
  t.beginSwap('a', 'abc', 'xyz');
  t.onDocumentChange('a', [{ offset: 0, length: 3, text: 'other' }]);
  t.endSwap();
  clock.advance(SETTLE_MS);
  assert.equal(committed.length, 0);
});

test('only Turbo insertions can be swapped, and an undo after a swap still drops', () => {
  const { clock, committed, t } = tracker();
  t.begin('a', [{ offset: 0, length: 3 }], capture('abc'));
  t.beginSwap('a', 'abc', 'xyz');
  t.onDocumentChange('a', [{ offset: 0, length: 3, text: 'xyz' }]);
  t.endSwap();
  t.begin('a', [{ offset: 10, length: 3 }], capture('def'), true);
  t.beginSwap('a', 'def', 'dEf');
  t.onDocumentChange('a', [{ offset: 10, length: 3, text: 'dEf' }]);
  t.endSwap();
  t.onDocumentChange('a', [{ offset: 10, length: 3, text: '' }]);
  clock.advance(SETTLE_MS);
  assert.equal(committed.length, 0);
});

test('exact repeats in a short window are stored once', () => {
  const { clock, committed, t } = tracker();
  const c = capture('ab');
  t.begin('a', [{ offset: 0, length: 2 }], c);
  clock.advance(SETTLE_MS);
  t.begin('a', [{ offset: 0, length: 2 }], c);
  clock.advance(SETTLE_MS);
  assert.equal(committed.length, 1);
  clock.advance(DEDUPE_MS);
  t.begin('a', [{ offset: 0, length: 2 }], c);
  clock.advance(SETTLE_MS);
  assert.equal(committed.length, 2);
  // Rejected captures are never tracked.
  assert.equal(t.begin('a', [{ offset: 0, length: 2 }], capture('  ')), undefined);
});

test('retraining waits for a batch or an idle stretch, and for a pause in drawing', () => {
  const clock = new FakeClock();
  const runs: number[] = [];
  const s = new RetrainScheduler(clock, (n) => runs.push(n), { batch: 3, idleMs: 60_000, quietMs: 5000 });
  s.noteSample();
  s.noteSample();
  clock.advance(59_000);
  assert.deepEqual(runs, []);
  // Drawing pushes the idle deadline out.
  s.noteActivity();
  clock.advance(30_000);
  assert.deepEqual(runs, []);
  clock.advance(30_000);
  assert.deepEqual(runs, [2]);

  // A full batch starts as soon as the user has paused for quietMs.
  s.noteActivity();
  for (let i = 0; i < 3; i++) s.noteSample();
  clock.advance(4000);
  assert.deepEqual(runs, [2]);
  s.noteActivity();
  clock.advance(4999);
  assert.deepEqual(runs, [2]);
  clock.advance(1);
  assert.deepEqual(runs, [2, 3]);
  assert.equal(s.pending, 0);

  // Many samples in a row collapse into one run.
  clock.advance(10_000);
  for (let i = 0; i < 10; i++) s.noteSample();
  clock.advance(0);
  assert.deepEqual(runs, [2, 3, 10]);

  s.noteSample();
  s.reset();
  clock.advance(120_000);
  assert.deepEqual(runs, [2, 3, 10]);
  assert.equal(s.dueAt(), undefined);
});

const useLine = (id: string, created: number, label: 'machine' | 'user' = 'machine'): StoredUseLine => ({
  id,
  text: 'f(x)',
  strokes: strokes(4),
  width: 300,
  height: 100,
  engine: 'google',
  label,
  source: 'use',
  created,
});

test('version 1 samples files migrate to the current version with no use lines', () => {
  assert.equal(SAMPLES_VERSION, 2);
  const v1 = {
    version: 1,
    samples: [{ id: 's', char: 'C', strokes: strokes(1), guide: { baseline: 60, xHeight: 20 }, created: 1 }],
    practice: [{ id: 'p', text: 'f(x).', strokes: strokes(3), created: 2 }],
  };
  const file = parseSampleFile(v1);
  assert.equal(file.version, 2);
  assert.equal(file.samples.length, 1);
  assert.equal(file.practice.length, 1);
  assert.deepEqual(file.useLines, []);
});

test('use lines are validated, merged, capped and weighted for training', () => {
  const file = parseSampleFile({
    version: 2,
    samples: [],
    practice: [],
    useLines: [
      useLine('a', 1),
      { ...useLine('b', 2, 'user'), engine: 'windows' },
      { ...useLine('c', 3), text: ' ' },
      { ...useLine('d', 4), text: 'x'.repeat(61) },
      { ...useLine('e', 5), strokes: [] },
      { ...useLine('f', 6), label: 'bogus', width: -1 },
    ],
  });
  assert.deepEqual(
    file.useLines.map((u) => u.id),
    ['a', 'b', 'f'],
  );
  assert.equal(file.useLines[1].label, 'user');
  assert.equal(file.useLines[2].label, 'machine');
  assert.equal(file.useLines[2].width, 0);

  const merged = mergeSampleFiles(file, { ...emptySampleFile(), useLines: [useLine('a', 1), useLine('g', 7)] });
  assert.deepEqual(
    merged.useLines.map((u) => u.id),
    ['a', 'b', 'f', 'g'],
  );
  assert.deepEqual(
    capUseLines(merged.useLines, 2).map((u) => u.id),
    ['f', 'g'],
  );
  assert.equal(capUseLines(merged.useLines, 0).length, 0);

  const { practice } = toTrainingData({ ...emptySampleFile(), practice: [{ id: 'p', text: 'ab', strokes: strokes(2), created: 9 }], useLines: merged.useLines });
  assert.equal(practice[0].fromUse, undefined);
  const fromUse = practice.filter((p) => p.fromUse);
  assert.equal(fromUse.length, 4);
  assert.equal(fromUse.find((p) => p.weight === 1)?.text, 'f(x)');
  assert.equal(fromUse.filter((p) => p.weight === 0.5).length, 3);
});

test('a lower weight counts for less when samples disagree', async () => {
  const x = new Float64Array(4).fill(0.5);
  const run = async (weights: number[]) => {
    const mlp = new Mlp(4, 8, 2, createRng(1));
    await trainMlp(mlp, [[x], [x]], [0, 1], { epochs: 300, rng: createRng(2), weights, batchSize: 2 });
    return mlp.forward(x);
  };
  const favourUser = await run([0.3, 1]);
  assert.ok(favourUser[1] > 0.65, `user label wins: ${favourUser[1]}`);
  const favourFirst = await run([1, 0.3]);
  assert.ok(favourFirst[0] > 0.65, `first label wins: ${favourFirst[0]}`);
});

test('switching is suggested only with enough held-out evidence on the common characters', () => {
  const perChar: Record<string, { correct: number; total: number }> = {};
  const samplesPerChar: Record<string, number> = {};
  for (let i = 0; i < 40; i++) {
    const c = String.fromCharCode(97 + (i % 26)) + (i >= 26 ? '2' : '');
    samplesPerChar[c] = 100 - i;
    perChar[c] = { correct: i < 30 ? 3 : 0, total: 3 };
  }
  assert.equal(commonAccuracy({ accuracy: { heldOut: 0.7, perChar }, samplesPerChar }), 1);
  assert.equal(readyToSwitch({ accuracy: { heldOut: 0.7, perChar }, samplesPerChar }), true);
  perChar.a = { correct: 0, total: 30 };
  assert.ok(!readyToSwitch({ accuracy: { heldOut: 0.7, perChar }, samplesPerChar }));
  assert.equal(commonAccuracy({ accuracy: { heldOut: 1, perChar: { a: { correct: 5, total: 5 } } }, samplesPerChar: { a: 5 } }), undefined);
  assert.equal(readyToSwitch(undefined), false);
});

test('UseTracker.clear cancels pending captures and clears repeat history', () => {
  const { clock, committed, t } = tracker();
  const c = capture('foo');
  t.begin('a', [{ offset: 0, length: 3 }], c);
  assert.equal(t.size, 1);
  t.clear();
  assert.equal(t.size, 0);
  clock.advance(SETTLE_MS * 2);
  assert.equal(committed.length, 0);
  // Repeat history was cleared too, so the same drawing can be captured again right away.
  t.begin('a', [{ offset: 0, length: 3 }], c);
  clock.advance(SETTLE_MS);
  assert.equal(committed.length, 1);
});

test('Turbo swap near settle does not race and resets the undo window', () => {
  const { clock, committed, t } = tracker();
  t.begin('a', [{ offset: 0, length: 3 }], capture('5ad'), true);
  clock.advance(TURBO_SWAP_MS - 1);
  t.beginSwap('a', '5ad', 'Sad');
  // Simulate async edit taking past the original SETTLE_MS deadline.
  clock.advance(5);
  assert.equal(committed.length, 0);
  t.onDocumentChange('a', [{ offset: 0, length: 3, text: 'Sad' }]);
  t.endSwap();
  // Full SETTLE_MS undo window starts from the swap.
  clock.advance(SETTLE_MS - 1);
  assert.equal(committed.length, 0);
  clock.advance(1);
  assert.equal(committed.length, 1);
  assert.equal(committed[0].text, 'Sad');
  assert.equal(committed[0].label, 'user');

  // An undo within the refreshed settle window after a late swap still drops it.
  t.begin('a', [{ offset: 10, length: 3 }], capture('f00'), true);
  clock.advance(TURBO_SWAP_MS - 1);
  t.beginSwap('a', 'f00', 'foo');
  t.onDocumentChange('a', [{ offset: 10, length: 3, text: 'foo' }]);
  t.endSwap();
  clock.advance(SETTLE_MS - 500);
  t.onDocumentChange('a', [{ offset: 10, length: 3, text: '' }]);
  clock.advance(SETTLE_MS);
  assert.equal(committed.length, 1);

  // A failed swap re-arms the settle timer for the remaining window.
  t.begin('a', [{ offset: 20, length: 3 }], capture('bar'), true);
  clock.advance(2000);
  t.beginSwap('a', 'bar', 'baz');
  t.endSwap();
  clock.advance(SETTLE_MS - 2001);
  assert.equal(committed.length, 1);
  clock.advance(1);
  assert.equal(committed.length, 2);
  assert.equal(committed[1].text, 'bar');
});

test('retraining never starts while a stroke is actively in progress', () => {
  const clock = new FakeClock();
  const runs: number[] = [];
  const s = new RetrainScheduler(clock, (n) => runs.push(n), { batch: 2, idleMs: 10_000, quietMs: 5000 });
  s.setDrawing(true);
  s.noteSample();
  s.noteSample();
  clock.advance(60_000);
  assert.deepEqual(runs, []);
  s.setDrawing(false);
  clock.advance(4999);
  assert.deepEqual(runs, []);
  clock.advance(1);
  assert.deepEqual(runs, [2]);
});

test('NaN and non-finite max use sample limits fall back to the default', () => {
  assert.equal(clampMaxUseLines(Number.NaN), DEFAULT_MAX_USE_LINES);
  assert.equal(clampMaxUseLines(Number.POSITIVE_INFINITY), DEFAULT_MAX_USE_LINES);
  assert.equal(clampMaxUseLines(-5), 0);
  assert.equal(clampMaxUseLines(50000), 20000);
  assert.equal(capUseLines([useLine('a', 1), useLine('b', 2)], Number.NaN).length, 2);
});

test('UseTracker.flush commits unsettled captures once and drops swaps in flight', () => {
  const { clock, committed, t } = tracker();
  const c = capture('foo');
  t.begin('a', [{ offset: 0, length: 3 }], c);
  t.begin('a', [{ offset: 10, length: 3 }], capture('bar'), true);
  t.beginSwap('a', 'bar', 'baz');
  assert.equal(t.size, 2);

  t.flush();
  assert.equal(t.size, 0);
  assert.deepEqual(
    committed.map((u) => u.text),
    ['foo'],
  );

  // Advancing past SETTLE_MS must not double-commit or commit the dropped swap.
  clock.advance(SETTLE_MS * 2);
  assert.equal(committed.length, 1);

  // Deduplication and rejection rules still apply during flush.
  t.begin('a', [{ offset: 20, length: 3 }], c);
  t.flush();
  assert.equal(committed.length, 1);
});
