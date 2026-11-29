import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractFeatures, FEATURE_DIM, RESAMPLE_POINTS, SHAPE_DIM } from '../src/personal/features';
import { mapTraces, resampleTrace } from '../src/personal/ink';
import { createRng } from '../src/personal/math';
import { writeChar } from './personal-synth';

const extra = (f: Float64Array, name: 'width' | 'height' | 'top' | 'bottom') =>
  f[SHAPE_DIM + ['width', 'height', 'top', 'bottom'].indexOf(name)];

function assertClose(a: Float64Array, b: Float64Array, eps = 1e-9) {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) {
    assert.ok(Math.abs(a[i] - b[i]) < eps, `feature ${i}: ${a[i]} vs ${b[i]}`);
  }
}

test('resampling spaces points evenly along the stroke', () => {
  const r = resampleTrace({ x: [0, 10, 10], y: [0, 0, 10] }, 5);
  assert.deepEqual(r.x, [0, 5, 10, 10, 10]);
  assert.deepEqual(r.y, [0, 0, 0, 5, 10]);
  assert.deepEqual(resampleTrace({ x: [3], y: [4] }, 2), { x: [3, 3], y: [4, 4] });
});

test('feature vector has a fixed size, also for dots and many strokes', () => {
  const frame = { baseline: 50, xHeight: 20 };
  assert.equal(extractFeatures([{ x: [5], y: [5] }], frame).length, FEATURE_DIM);
  const many = Array.from({ length: 40 }, (_, i) => ({ x: [i, i + 1], y: [0, 1] }));
  assert.equal(extractFeatures(many, frame).length, FEATURE_DIM);
  assert.ok(extractFeatures(many, frame).every((v) => Number.isFinite(v)));
});

test('features do not change when ink and frame move together', () => {
  const rng = createRng(4);
  for (const ch of ['C', 'i', ';', '5']) {
    const frame = { baseline: 100, xHeight: 25 };
    const ink = writeChar(ch, 30, frame, rng);
    const moved = mapTraces(ink, (x, y) => [x + 173.5, y - 61.25]);
    assertClose(extractFeatures(ink, frame), extractFeatures(moved, { baseline: frame.baseline - 61.25, xHeight: 25 }));
  }
});

test('features do not change when ink and frame scale together', () => {
  const rng = createRng(5);
  for (const ch of ['o', ',', 'S', ':']) {
    const frame = { baseline: 100, xHeight: 25 };
    const ink = writeChar(ch, 30, frame, rng);
    const k = 2.7;
    const scaled = mapTraces(ink, (x, y) => [x * k, y * k]);
    assertClose(extractFeatures(ink, frame), extractFeatures(scaled, { baseline: 100 * k, xHeight: 25 * k }));
  }
});

test('size and position features separate lookalike shapes', () => {
  const rng = createRng(6);
  const frame = { baseline: 100, xHeight: 30 };
  const f = (ch: string) => extractFeatures(writeChar(ch, 10, frame, rng), frame);
  // Comma hangs below the baseline; a quote would sit high above it.
  const comma = f(',');
  const quote = extractFeatures(
    mapTraces(writeChar(',', 10, frame, rng), (x, y) => [x, y - 1.6 * frame.xHeight]),
    frame,
  );
  assert.ok(extra(comma, 'bottom') < 0 && extra(quote, 'bottom') > 1);
  assert.ok(extra(f('.'), 'height') < 0.3 && extra(f('o'), 'height') > 0.8);
  assert.ok(extra(f('C'), 'top') > extra(f('c'), 'top') + 0.4);
  // The shape part is normalized, so c and C look alike there.
  assert.equal(SHAPE_DIM, RESAMPLE_POINTS * 5);
});
