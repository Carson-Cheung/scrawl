import { POINT_FEATURES, RESAMPLE_POINTS, SHAPE_DIM } from './features';

const BAND = 3;
/** Weights of the size and position features (see EXTRA_NAMES) in the distance. */
const EXTRA_WEIGHTS = [1, 1, 1, 1, 1, 0.3, 0.5, 0.05, 0.2];
const POSITION_FACTOR = 0.35;
/** Prototypes compared with full DTW per lookup. */
const REFINE = 24;

function pointCost(a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number {
  const p = i * POINT_FEATURES;
  const q = j * POINT_FEATURES;
  return (
    Math.hypot(a[p] - b[q], a[p + 1] - b[q + 1]) +
    0.25 * Math.hypot(a[p + 2] - b[q + 2], a[p + 3] - b[q + 3]) +
    0.5 * Math.abs(a[p + 4] - b[q + 4])
  );
}

/**
 * Dynamic time warping between the resampled point sequences of two feature
 * vectors, within a narrow band since arc-length resampling already lines
 * them up roughly. Returns the mean cost per point.
 */
export function dtwDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = RESAMPLE_POINTS;
  const inf = Number.POSITIVE_INFINITY;
  let prev = new Float64Array(n).fill(inf);
  let cur = new Float64Array(n).fill(inf);
  for (let i = 0; i < n; i++) {
    cur.fill(inf);
    const lo = Math.max(0, i - BAND);
    const hi = Math.min(n - 1, i + BAND);
    for (let j = lo; j <= hi; j++) {
      const c = pointCost(a, i, b, j);
      if (i === 0 && j === 0) {
        cur[j] = c;
        continue;
      }
      let best = inf;
      if (i > 0) {
        best = Math.min(best, prev[j]);
        if (j > 0) best = Math.min(best, prev[j - 1]);
      }
      if (j > 0) best = Math.min(best, cur[j - 1]);
      cur[j] = best + c;
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n - 1] / n;
}

function diagonalDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < RESAMPLE_POINTS; i++) s += pointCost(a, i, b, i);
  return s / RESAMPLE_POINTS;
}

export function positionDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let k = 0; k < EXTRA_WEIGHTS.length; k++) {
    const d = a[SHAPE_DIM + k] - b[SHAPE_DIM + k];
    s += EXTRA_WEIGHTS[k] * d * d;
  }
  return Math.sqrt(s);
}

export function sampleDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return dtwDistance(a, b) + POSITION_FACTOR * positionDistance(a, b);
}

export interface KnnResult {
  /** Probability per class index. */
  probs: Float64Array;
  /** Distance to the nearest prototype of any class. */
  nearest: number;
}

/**
 * Nearest-prototype classifier: each class scores the mean of its two closest
 * prototypes, and scores become probabilities through a softmax whose
 * temperature was calibrated on the training data.
 */
export function knnClassify(x: ArrayLike<number>, prototypes: ArrayLike<number>[], labels: number[], classCount: number, temperature: number): KnnResult {
  // The unwarped distance is one admissible DTW path, so it bounds DTW from
  // above; warping only the closest few keeps a lookup cheap.
  const rough = new Float64Array(prototypes.length);
  for (let i = 0; i < prototypes.length; i++) {
    rough[i] = diagonalDistance(x, prototypes[i]) + POSITION_FACTOR * positionDistance(x, prototypes[i]);
  }
  const order = Array.from(rough.keys()).sort((a, b) => rough[a] - rough[b]);
  for (const i of order.slice(0, REFINE)) {
    rough[i] = Math.min(rough[i], sampleDistance(x, prototypes[i]));
  }
  const best1 = new Float64Array(classCount).fill(Infinity);
  const best2 = new Float64Array(classCount).fill(Infinity);
  for (let i = 0; i < prototypes.length; i++) {
    const d = rough[i];
    const c = labels[i];
    if (d < best1[c]) {
      best2[c] = best1[c];
      best1[c] = d;
    } else if (d < best2[c]) {
      best2[c] = d;
    }
  }
  const scores = new Float64Array(classCount);
  let nearest = Infinity;
  for (let c = 0; c < classCount; c++) {
    scores[c] = Number.isFinite(best2[c]) ? (best1[c] + best2[c]) / 2 : best1[c];
    nearest = Math.min(nearest, best1[c]);
  }
  const probs = new Float64Array(classCount);
  let sum = 0;
  for (let c = 0; c < classCount; c++) {
    probs[c] = Number.isFinite(scores[c]) ? Math.exp(-(scores[c] - nearest) / temperature) : 0;
    sum += probs[c];
  }
  for (let c = 0; c < classCount; c++) probs[c] = sum > 0 ? probs[c] / sum : 1 / classCount;
  return { probs, nearest };
}
