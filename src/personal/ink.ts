import { gaussian, Rng, uniform } from './math';

/** A pen stroke without timing; the personal engine only looks at shape. */
export interface Trace {
  x: number[];
  y: number[];
}

/**
 * Where the writing sits: canvas y of the baseline and the x-height in px.
 * Canvas y grows downwards.
 */
export interface Frame {
  baseline: number;
  xHeight: number;
}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boxOf(traces: readonly Trace[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const t of traces) {
    for (let i = 0; i < t.x.length; i++) {
      if (t.x[i] < minX) minX = t.x[i];
      if (t.x[i] > maxX) maxX = t.x[i];
      if (t.y[i] < minY) minY = t.y[i];
      if (t.y[i] > maxY) maxY = t.y[i];
    }
  }
  return { minX, minY, maxX, maxY };
}

export function traceLength(t: Trace): number {
  let len = 0;
  for (let i = 1; i < t.x.length; i++) {
    len += Math.hypot(t.x[i] - t.x[i - 1], t.y[i] - t.y[i - 1]);
  }
  return len;
}

/** `n` points spaced evenly along the trace. A single point lands half way. */
export function resampleTrace(t: Trace, n: number): Trace {
  const count = t.x.length;
  const out: Trace = { x: [], y: [] };
  if (count === 0 || n <= 0) {
    return out;
  }
  const total = traceLength(t);
  if (count === 1 || total === 0) {
    for (let i = 0; i < n; i++) {
      out.x.push(t.x[0]);
      out.y.push(t.y[0]);
    }
    return out;
  }
  const targets: number[] = [];
  for (let i = 0; i < n; i++) {
    targets.push(n === 1 ? total / 2 : (total * i) / (n - 1));
  }
  let seg = 1;
  let walked = 0;
  let segLen = Math.hypot(t.x[1] - t.x[0], t.y[1] - t.y[0]);
  for (const target of targets) {
    while (seg < count - 1 && walked + segLen < target) {
      walked += segLen;
      seg++;
      segLen = Math.hypot(t.x[seg] - t.x[seg - 1], t.y[seg] - t.y[seg - 1]);
    }
    const f = segLen > 0 ? Math.min(1, Math.max(0, (target - walked) / segLen)) : 0;
    out.x.push(t.x[seg - 1] + (t.x[seg] - t.x[seg - 1]) * f);
    out.y.push(t.y[seg - 1] + (t.y[seg] - t.y[seg - 1]) * f);
  }
  return out;
}

export function mapTraces(traces: readonly Trace[], fn: (x: number, y: number) => [number, number]): Trace[] {
  return traces.map((t) => {
    const out: Trace = { x: [], y: [] };
    for (let i = 0; i < t.x.length; i++) {
      const [x, y] = fn(t.x[i], t.y[i]);
      out.x.push(x);
      out.y.push(y);
    }
    return out;
  });
}

export function sliceTrace(t: Trace, start: number, end: number): Trace {
  return { x: t.x.slice(start, end + 1), y: t.y.slice(start, end + 1) };
}

/**
 * A plausible variation of a sample: slight rotation, slant, stretch and
 * tremor, plus a frame that is a little off, since at recognition time the
 * baseline and x-height are only estimates.
 */
export function augment(traces: readonly Trace[], frame: Frame, rng: Rng): { traces: Trace[]; frame: Frame } {
  const box = boxOf(traces);
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  const angle = uniform(rng, -0.12, 0.12);
  const shear = uniform(rng, -0.15, 0.15);
  const sx = uniform(rng, 0.88, 1.12);
  const sy = uniform(rng, 0.88, 1.12);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const noise = 0.015 * Math.max(box.maxX - box.minX, box.maxY - box.minY, frame.xHeight * 0.25);
  const out = mapTraces(traces, (x, y) => {
    let dx = (x - cx) * sx;
    const dy = (y - cy) * sy;
    dx -= shear * dy;
    return [cx + dx * cos - dy * sin + gaussian(rng) * noise, cy + dx * sin + dy * cos + gaussian(rng) * noise];
  });
  return {
    traces: out,
    frame: {
      baseline: frame.baseline + uniform(rng, -0.1, 0.1) * frame.xHeight,
      xHeight: frame.xHeight * uniform(rng, 0.9, 1.1),
    },
  };
}

/**
 * Indices where a connected stroke could be cut into letters: the bottoms of
 * valleys, as in the joins of cursive "nn" or "uu". Only wide strokes are
 * considered and at most `maxCuts` per stroke, to keep decoding bounded.
 */
export function cutPoints(t: Trace, xHeight: number, maxCuts = 3): number[] {
  const n = t.x.length;
  if (n < 7) {
    return [];
  }
  const box = boxOf([t]);
  if (box.maxX - box.minX < 1.3 * xHeight) {
    return [];
  }
  const minProminence = 0.3 * xHeight;
  const minEdge = 0.3 * xHeight;
  const candidates: { index: number; prominence: number }[] = [];
  for (let i = 2; i < n - 2; i++) {
    // Canvas y grows downwards, so a valley bottom is a local maximum of y.
    if (!(t.y[i] >= t.y[i - 1] && t.y[i] >= t.y[i + 1] && t.y[i] > Math.min(t.y[i - 2], t.y[i + 2]))) {
      continue;
    }
    if (Math.abs(t.x[i] - t.x[0]) < minEdge || Math.abs(t.x[n - 1] - t.x[i]) < minEdge) {
      continue;
    }
    let leftTop = t.y[i];
    for (let j = i - 1; j >= 0 && t.y[j] <= t.y[i]; j--) {
      leftTop = Math.min(leftTop, t.y[j]);
    }
    let rightTop = t.y[i];
    for (let j = i + 1; j < n && t.y[j] <= t.y[i]; j++) {
      rightTop = Math.min(rightTop, t.y[j]);
    }
    const prominence = Math.min(t.y[i] - leftTop, t.y[i] - rightTop);
    if (prominence >= minProminence) {
      candidates.push({ index: i, prominence });
    }
  }
  const limit = Math.min(maxCuts, Math.floor((box.maxX - box.minX) / (0.6 * xHeight)));
  const chosen: number[] = [];
  for (const c of candidates.sort((a, b) => b.prominence - a.prominence)) {
    if (chosen.length >= limit) {
      break;
    }
    // A flat valley floor yields several neighbouring maxima; keep one.
    if (chosen.every((i) => Math.abs(t.x[i] - t.x[c.index]) >= minEdge)) {
      chosen.push(c.index);
    }
  }
  return chosen.sort((a, b) => a - b);
}
