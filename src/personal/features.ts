import { boxOf, Frame, resampleTrace, Trace, traceLength } from './ink';
import { clamp } from './math';

/** Points the pen path of one character is resampled to. */
export const RESAMPLE_POINTS = 32;
/** Per point: x, y, direction cos, direction sin, pen lifted before this point. */
export const POINT_FEATURES = 5;
export const SHAPE_DIM = RESAMPLE_POINTS * POINT_FEATURES;
/**
 * Size and position relative to the baseline, in x-heights. Shape alone can't
 * tell , from ' or c from C; these can.
 */
export const EXTRA_NAMES = ['width', 'height', 'top', 'bottom', 'middle', 'aspect', 'strokes', 'length', 'closure'] as const;
export const FEATURE_DIM = SHAPE_DIM + EXTRA_NAMES.length;

/** Splits RESAMPLE_POINTS over the strokes in proportion to their length, at least one each. */
function allocate(lengths: number[], total: number): number[] {
  const sum = lengths.reduce((a, b) => a + b, 0);
  const counts = lengths.map((l) => Math.max(1, Math.round((total * l) / sum)));
  let assigned = counts.reduce((a, b) => a + b, 0);
  while (assigned > total) {
    let k = -1;
    for (let i = 0; i < counts.length; i++) {
      if (counts[i] > 1 && (k < 0 || counts[i] > counts[k])) {
        k = i;
      }
    }
    if (k < 0) {
      break;
    }
    counts[k]--;
    assigned--;
  }
  while (assigned < total) {
    let k = 0;
    for (let i = 1; i < counts.length; i++) {
      if (lengths[i] / counts[i] > lengths[k] / counts[k]) {
        k = i;
      }
    }
    counts[k]++;
    assigned++;
  }
  return counts;
}

/**
 * Feature vector of one character candidate. The shape part is centred on the
 * bounding box and scaled by its larger side, so it does not depend on where
 * or how big the character was written; the extra part is measured against
 * the frame. Moving or scaling ink and frame together leaves the vector as is.
 */
export function extractFeatures(input: readonly Trace[], frame: Frame): Float64Array {
  const out = new Float64Array(FEATURE_DIM);
  const traces = input.filter((t) => t.x.length > 0).slice(0, RESAMPLE_POINTS);
  if (traces.length === 0) {
    return out;
  }
  const xh = frame.xHeight > 0 ? frame.xHeight : 1;
  const box = boxOf(traces);
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  // The floor keeps a dot a dot instead of blowing its tremor up to full size.
  const scale = Math.max(w, h, 0.25 * xh);
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;

  const lengths = traces.map((t) => traceLength(t));
  const counts = allocate(
    lengths.map((l) => Math.max(l, 0.05 * scale)),
    RESAMPLE_POINTS,
  );
  let p = 0;
  for (let s = 0; s < traces.length; s++) {
    const r = resampleTrace(traces[s], counts[s]);
    const n = r.x.length;
    for (let i = 0; i < n; i++) {
      const prev = Math.max(0, i - 1);
      const next = Math.min(n - 1, i + 1);
      const dx = r.x[next] - r.x[prev];
      const dy = r.y[next] - r.y[prev];
      const d = Math.hypot(dx, dy);
      const o = p * POINT_FEATURES;
      out[o] = (r.x[i] - cx) / scale;
      out[o + 1] = (r.y[i] - cy) / scale;
      out[o + 2] = d > 0 ? dx / d : 0;
      out[o + 3] = d > 0 ? dy / d : 0;
      out[o + 4] = s > 0 && i === 0 ? 1 : 0;
      p++;
    }
  }

  const first = traces[0];
  const last = traces[traces.length - 1];
  const closure = Math.hypot(first.x[0] - last.x[last.x.length - 1], first.y[0] - last.y[last.y.length - 1]) / scale;
  const extras = [
    clamp(w / xh, 0, 6),
    clamp(h / xh, 0, 6),
    clamp((frame.baseline - box.minY) / xh, -4, 6),
    clamp((frame.baseline - box.maxY) / xh, -4, 6),
    clamp((frame.baseline - cy) / xh, -4, 6),
    clamp(Math.log((h + 0.05 * xh) / (w + 0.05 * xh)), -3, 3),
    Math.min(traces.length, 4) / 4,
    clamp(lengths.reduce((a, b) => a + b, 0) / xh / 4, 0, 3),
    clamp(closure, 0, 2),
  ];
  out.set(extras, SHAPE_DIM);
  return out;
}
