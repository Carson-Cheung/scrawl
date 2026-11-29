/**
 * Synthetic handwriting for the personal engine tests: hand-made polyline
 * templates per character (in x-heights, y up from the baseline) and a
 * jittered "writer" that turns them into canvas strokes.
 */
import type { Frame, Trace } from '../src/personal/ink';
import { createRng, gaussian, Rng, uniform } from '../src/personal/math';
import type { LabeledInk } from '../src/personal/train';

type Pt = [number, number];
type Template = Pt[][];

function arc(cx: number, cy: number, rx: number, ry: number, fromDeg: number, toDeg: number, steps = 16): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = ((fromDeg + ((toDeg - fromDeg) * i) / steps) * Math.PI) / 180;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

const dot = (x: number, y: number): Pt[] => [
  [x, y],
  [x + 0.03, y - 0.03],
];

export const TEMPLATES: Record<string, Template> = {
  o: [arc(0.35, 0.5, 0.35, 0.5, 90, 450)],
  O: [arc(0.6, 0.85, 0.6, 0.85, 90, 450)],
  '0': [arc(0.38, 0.85, 0.38, 0.85, 90, 450)],
  c: [arc(0.35, 0.5, 0.35, 0.5, 40, 320)],
  C: [arc(0.6, 0.85, 0.6, 0.85, 40, 320)],
  '(': [arc(0.6, 0.6, 0.6, 1.0, 120, 240)],
  ')': [arc(-0.3, 0.6, 0.6, 1.0, 60, -60)],
  ',': [
    [
      [0.08, 0.15],
      [0.06, -0.05],
      [-0.06, -0.3],
    ],
  ],
  '.': [dot(0, 0.05)],
  ':': [dot(0, 0.85), dot(0, 0.05)],
  ';': [
    dot(0.02, 0.85),
    [
      [0.08, 0.15],
      [0.06, -0.05],
      [-0.06, -0.3],
    ],
  ],
  S: [
    [
      [0.9, 1.5],
      [0.6, 1.7],
      [0.2, 1.6],
      [0.05, 1.3],
      [0.3, 1.0],
      [0.7, 0.75],
      [0.95, 0.4],
      [0.8, 0.1],
      [0.4, 0],
      [0.05, 0.15],
    ],
  ],
  s: [
    [
      [0.55, 0.85],
      [0.35, 1.0],
      [0.1, 0.92],
      [0.05, 0.75],
      [0.25, 0.55],
      [0.5, 0.42],
      [0.6, 0.2],
      [0.45, 0.02],
      [0.2, 0],
      [0.02, 0.1],
    ],
  ],
  '5': [
    [
      [0.15, 1.7],
      [0.12, 1.0],
      [0.5, 1.1],
      [0.85, 0.8],
      [0.85, 0.3],
      [0.5, 0],
      [0.1, 0.1],
    ],
    [
      [0.15, 1.7],
      [0.85, 1.7],
    ],
  ],
  l: [
    [
      [0, 1.8],
      [0, 0.1],
      [0.15, 0],
    ],
  ],
  '1': [
    [
      [-0.25, 1.35],
      [0.05, 1.7],
      [0.05, 0],
    ],
  ],
  '|': [
    [
      [0, 1.9],
      [0, -0.45],
    ],
  ],
  i: [
    [
      [0, 1],
      [0, 0],
    ],
    dot(0, 1.45),
  ],
  a: [
    [
      [0.6, 0.8],
      [0.35, 1.0],
      [0.05, 0.7],
      [0.05, 0.3],
      [0.3, 0],
      [0.6, 0.3],
      [0.62, 1.0],
      [0.62, 0.1],
      [0.75, 0],
    ],
  ],
  h: [
    [
      [0, 1.8],
      [0, 0],
      [0, 0.5],
      [0.2, 0.9],
      [0.45, 1.0],
      [0.6, 0.8],
      [0.6, 0],
    ],
  ],
  d: [
    [
      [0.6, 0.8],
      [0.35, 1.0],
      [0.05, 0.7],
      [0.05, 0.3],
      [0.3, 0],
      [0.6, 0.3],
      [0.62, 1.8],
      [0.62, 0.1],
      [0.75, 0],
    ],
  ],
};

export const SYNTH_CHARS = Object.keys(TEMPLATES);

function densify(points: Pt[], step: number): Pt[] {
  const out: Pt[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let k = 1; k <= n; k++) {
      out.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
    }
  }
  return out;
}

/**
 * One handwritten instance of `char` with its left edge at `left` (canvas px),
 * as canvas strokes. Every instance gets its own slant, size and wobble.
 */
export function writeChar(char: string, left: number, frame: Frame, rng: Rng): Trace[] {
  const template = TEMPLATES[char];
  if (!template) {
    throw new Error(`No template for ${char}`);
  }
  const sx = uniform(rng, 0.9, 1.1);
  const sy = uniform(rng, 0.9, 1.1);
  const slant = uniform(rng, -0.12, 0.12);
  const lift = uniform(rng, -0.05, 0.05);
  const strokes = template.map((stroke) =>
    stroke.map(([x, y]): Pt => [x * sx + slant * y + gaussian(rng) * 0.03, y * sy + lift + gaussian(rng) * 0.03]),
  );
  const minX = Math.min(...strokes.flat().map((p) => p[0]));
  const xh = frame.xHeight;
  return strokes.map((stroke) => {
    const pts = densify(stroke, 0.05);
    return {
      x: pts.map(([x]) => left + (x - minX) * xh + gaussian(rng) * 0.3),
      y: pts.map(([, y]) => frame.baseline - y * xh + gaussian(rng) * 0.3),
    };
  });
}

/** `perChar` training samples of every template character, as if written in the training panel. */
export function synthSamples(perChar: number, seed = 1, chars = SYNTH_CHARS): LabeledInk[] {
  const rng = createRng(seed);
  const out: LabeledInk[] = [];
  for (let n = 0; n < perChar; n++) {
    for (const char of chars) {
      const frame = { baseline: 90, xHeight: 30 * uniform(rng, 0.92, 1.08) };
      out.push({ char, strokes: writeChar(char, 40, frame, rng), frame });
    }
  }
  return out;
}

/** A line of text written left to right, with letter gaps and wider word gaps. */
export function writeLine(text: string, rng: Rng, xHeight = 30): Trace[] {
  const frame = { baseline: 200, xHeight };
  const strokes: Trace[] = [];
  let right = 20;
  let space = false;
  for (const ch of text) {
    if (ch === ' ') {
      space = true;
      continue;
    }
    const gap = (space ? uniform(rng, 1.0, 1.3) : uniform(rng, 0.22, 0.4)) * xHeight;
    space = false;
    const local = { baseline: frame.baseline + uniform(rng, -0.05, 0.05) * xHeight, xHeight };
    const char = writeChar(ch, right + gap, local, rng);
    strokes.push(...char);
    right = Math.max(...char.flatMap((t) => t.x));
  }
  return strokes;
}

export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}
