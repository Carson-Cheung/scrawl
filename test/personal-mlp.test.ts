import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FEATURE_DIM, POINT_FEATURES, RESAMPLE_POINTS } from '../src/personal/features';
import { dtwDistance } from '../src/personal/knn';
import { createRng, gaussian } from '../src/personal/math';
import { Mlp, trainMlp } from '../src/personal/mlp';

function blobs(perClass: number, seed: number) {
  const rng = createRng(seed);
  const centers = [
    [2, 0, 0, 1],
    [-2, 1, 0, 0],
    [0, -2, 2, 0],
  ];
  const xs: Float64Array[][] = [];
  const ys: number[] = [];
  for (let n = 0; n < perClass; n++) {
    centers.forEach((c, label) => {
      xs.push([Float64Array.from(c, (v) => v + gaussian(rng) * 0.5)]);
      ys.push(label);
    });
  }
  return { xs, ys };
}

function argmax(p: Float64Array): number {
  let best = 0;
  for (let i = 1; i < p.length; i++) if (p[i] > p[best]) best = i;
  return best;
}

test('MLP learns a separable toy dataset', async () => {
  const train = blobs(40, 1);
  const mlp = new Mlp(4, 16, 3, createRng(2));
  const losses: number[] = [];
  await trainMlp(mlp, train.xs, train.ys, { epochs: 30, rng: createRng(3), onEpoch: (_, loss) => losses.push(loss) });
  assert.ok(losses[losses.length - 1] < losses[0] / 3, `loss ${losses[0]} -> ${losses[losses.length - 1]}`);
  const test = blobs(30, 9);
  const correct = test.xs.filter((x, i) => argmax(mlp.forward(x[0])) === test.ys[i]).length;
  assert.ok(correct / test.xs.length >= 0.95, `accuracy ${correct / test.xs.length}`);
});

test('MLP weights survive a JSON round trip', () => {
  const mlp = new Mlp(4, 8, 3, createRng(5));
  const copy = Mlp.fromJSON(JSON.parse(JSON.stringify(mlp.toJSON())));
  const x = [0.3, -1, 2, 0.5];
  assert.deepEqual(Array.from(copy.forward(x)), Array.from(mlp.forward(x)));
  const sum = mlp.forward(x).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-12);
});

test('DTW is zero for identical sequences and absorbs a shift along the path', () => {
  const seq = (offset: number) => {
    const f = new Float64Array(FEATURE_DIM);
    for (let i = 0; i < RESAMPLE_POINTS; i++) {
      const t = Math.min(RESAMPLE_POINTS - 1, Math.max(0, i + offset)) / (RESAMPLE_POINTS - 1);
      f[i * POINT_FEATURES] = Math.cos(t * Math.PI) / 2;
      f[i * POINT_FEATURES + 1] = Math.sin(t * Math.PI) / 2;
    }
    return f;
  };
  assert.equal(dtwDistance(seq(0), seq(0)), 0);
  const shifted = dtwDistance(seq(0), seq(2));
  let diagonal = 0;
  const a = seq(0);
  const b = seq(2);
  for (let i = 0; i < RESAMPLE_POINTS; i++) {
    diagonal += Math.hypot(a[i * POINT_FEATURES] - b[i * POINT_FEATURES], a[i * POINT_FEATURES + 1] - b[i * POINT_FEATURES + 1]);
  }
  assert.ok(shifted < diagonal / RESAMPLE_POINTS / 2, `${shifted} vs ${diagonal / RESAMPLE_POINTS}`);
});
