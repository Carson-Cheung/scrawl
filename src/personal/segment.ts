import { Box, boxOf, cutPoints, Frame, sliceTrace, Trace } from './ink';
import { clamp, median, sigmoid } from './math';
import { Geometry, ModelJson } from './model';

/** Most pieces one character is assembled from (E, #, % and cut cursive). */
export const MAX_GROUP_ATOMS = 4;
/** Likelihood that a cut through a connected stroke falls inside one letter. */
export const CUT_JOIN = 0.5;
/** Cutting strokes is skipped for drawings with more strokes than this. */
const MAX_STROKES_FOR_CUTS = 60;

/** A stroke or a piece of a cut stroke: points start..end inclusive of stroke `stroke`. */
export interface Atom {
  stroke: number;
  start: number;
  end: number;
  box: Box;
  cx: number;
  /** The piece continues the previous piece of the same stroke. */
  cutBefore: boolean;
}

/** Strokes (and pieces of wide connected strokes) ordered left to right. */
export function buildAtoms(strokes: readonly Trace[], xHeight: number): Atom[] {
  const atoms: Atom[] = [];
  const allowCuts = strokes.length <= MAX_STROKES_FOR_CUTS;
  strokes.forEach((t, s) => {
    if (t.x.length === 0) {
      return;
    }
    const cuts = allowCuts ? cutPoints(t, xHeight) : [];
    const bounds = [0, ...cuts, t.x.length - 1];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const start = bounds[k];
      const end = bounds[k + 1];
      const box = boxOf([sliceTrace(t, start, end)]);
      atoms.push({ stroke: s, start, end, box, cx: (box.minX + box.maxX) / 2, cutBefore: k > 0 });
    }
  });
  // Stable, so pieces of one stroke keep their order when centres tie.
  return atoms.sort((a, b) => a.cx - b.cx);
}

/** The ink of some atoms in writing order, with neighbouring pieces of a stroke joined again. */
export function atomTraces(strokes: readonly Trace[], atoms: readonly Atom[]): Trace[] {
  const ordered = [...atoms].sort((a, b) => a.stroke - b.stroke || a.start - b.start);
  const out: Trace[] = [];
  let last: Atom | undefined;
  for (const a of ordered) {
    const piece = sliceTrace(strokes[a.stroke], a.start, a.end);
    if (last && last.stroke === a.stroke && last.end === a.start) {
      const t = out[out.length - 1];
      t.x.push(...piece.x.slice(1));
      t.y.push(...piece.y.slice(1));
    } else {
      out.push(piece);
    }
    last = a;
  }
  return out;
}

export function unionBox(boxes: readonly Box[]): Box {
  return {
    minX: Math.min(...boxes.map((b) => b.minX)),
    minY: Math.min(...boxes.map((b) => b.minY)),
    maxX: Math.max(...boxes.map((b) => b.maxX)),
    maxY: Math.max(...boxes.map((b) => b.maxY)),
  };
}

/** Atom `j` directly continues atom `i` along one stroke. */
export function isContinuation(atoms: readonly Atom[], i: number, j: number): boolean {
  const a = atoms[i];
  const b = atoms[j];
  return b.cutBefore && a.stroke === b.stroke && a.end === b.start;
}

/** Probability that ink starting `gap` x-heights right of the ink before it belongs to the same character. */
export function joinProbability(gap: number, g: Geometry): number {
  return 0.02 + 0.83 * sigmoid((g.joinGap - gap) / g.joinSoftness);
}

export function spaceProbability(gap: number, g: Geometry): number {
  return sigmoid((gap - g.spaceGap) / g.spaceSoftness);
}

/**
 * Horizontal gaps between the strokes of one written character, measured the
 * way the decoder measures joins: each stroke against the right edge of the
 * strokes left of it.
 */
export function internalGaps(strokes: readonly Trace[], xHeight: number): number[] {
  const boxes = strokes.filter((t) => t.x.length > 0).map((t) => boxOf([t]));
  boxes.sort((a, b) => a.minX + a.maxX - (b.minX + b.maxX));
  const gaps: number[] = [];
  let right = -Infinity;
  for (const b of boxes) {
    if (Number.isFinite(right)) {
      gaps.push((b.minX - right) / xHeight);
    }
    right = Math.max(right, b.maxX);
  }
  return gaps;
}

/**
 * First guess at the frame of a drawing: overlapping atoms are lumped into
 * rough characters, the x-height comes from their median height and the
 * baseline from the median bottom of the taller ones (so commas and dots
 * don't pull it down). With few characters the trained size is trusted more.
 */
export function initialFrame(atoms: readonly Atom[], g: Geometry): Frame {
  const lumps: Box[] = [];
  for (const a of atoms) {
    const last = lumps[lumps.length - 1];
    if (last && a.box.minX <= last.maxX + 0.05 * g.xHeightPx) {
      lumps[lumps.length - 1] = unionBox([last, a.box]);
    } else {
      lumps.push({ ...a.box });
    }
  }
  const heights = lumps.map((b) => b.maxY - b.minY);
  const tall = heights.filter((h) => h > 0.15 * g.xHeightPx);
  let xHeight = g.xHeightPx;
  if (tall.length > 0) {
    const estimate = clamp(median(tall) / Math.max(g.medianRelHeight, 0.1), g.xHeightPx / 3, g.xHeightPx * 3);
    const w = Math.min(1, tall.length / 3);
    xHeight = Math.exp(w * Math.log(estimate) + (1 - w) * Math.log(g.xHeightPx));
  }
  const mid = tall.length > 0 ? median(tall) : 0;
  const bottoms = lumps.filter((b) => b.maxY - b.minY >= 0.5 * mid).map((b) => b.maxY);
  const baseline = bottoms.length > 0 ? median(bottoms) : Math.max(...lumps.map((b) => b.maxY));
  return { baseline, xHeight };
}

/**
 * Least-squares fit of baseline and x-height to recognized characters: each
 * class has a known top and bottom relative to the baseline, so every
 * character votes for both. The prior keeps a lone character from drifting.
 */
export function fitFrame(groups: readonly { box: Box; cls: number }[], stats: ModelJson['stats'], prior: Frame): Frame {
  // Normal equations for unknowns (baseline, xHeight).
  let a11 = 0;
  let a12 = 0;
  let a22 = 0;
  let r1 = 0;
  let r2 = 0;
  const add = (c1: number, c2: number, y: number, w: number) => {
    a11 += w * c1 * c1;
    a12 += w * c1 * c2;
    a22 += w * c2 * c2;
    r1 += w * c1 * y;
    r2 += w * c2 * y;
  };
  const xh = prior.xHeight;
  for (const { box, cls } of groups) {
    const w = 1 / ((stats.spread[cls] + 0.1) * xh) ** 2;
    add(1, -stats.top[cls], box.minY, w);
    add(1, -stats.bottom[cls], box.maxY, w);
  }
  add(0, 1, prior.xHeight, 1 / (0.3 * xh) ** 2);
  add(1, 0, prior.baseline, 1 / (0.6 * xh) ** 2);
  const det = a11 * a22 - a12 * a12;
  if (!(Math.abs(det) > 1e-12)) {
    return prior;
  }
  const baseline = (r1 * a22 - a12 * r2) / det;
  const xHeight = clamp((a11 * r2 - a12 * r1) / det, 0.6 * xh, 1.6 * xh);
  return Number.isFinite(baseline) ? { baseline, xHeight } : prior;
}

/** Assumed character height in x-heights while nothing is known about the writer. */
export const FREE_REL_HEIGHT = 1.3;
/** Strokes closer than this (in x-heights) are taken as one character by the model-free split. */
const OVERLAP_TOLERANCE = 0.1;

/**
 * The frame of a drawing when there is no trained model to ask: the same
 * estimate recognition starts from, seeded with the drawing's own stroke
 * heights instead of a learned size.
 */
export function freeFrame(strokes: readonly Trace[]): Frame | undefined {
  const atoms = buildAtoms(strokes, Infinity);
  const heights = atoms.map((a) => a.box.maxY - a.box.minY).filter((h) => h > 0);
  if (heights.length === 0) {
    return undefined;
  }
  let frame: Frame = { baseline: 0, xHeight: Math.max(1, median(heights) / FREE_REL_HEIGHT) };
  for (let pass = 0; pass < 2; pass++) {
    const g: Geometry = {
      xHeightPx: frame.xHeight,
      medianRelHeight: FREE_REL_HEIGHT,
      joinGap: 0,
      joinSoftness: 1,
      spaceGap: 1,
      spaceSoftness: 1,
    };
    frame = initialFrame(atoms, g);
  }
  return frame.xHeight > 0 && Number.isFinite(frame.baseline) ? frame : undefined;
}

export interface OverlapSplit {
  frame: Frame;
  chars: { char: string; traces: Trace[] }[];
  letterGaps: number[];
  wordGaps: number[];
}

/**
 * Model-free reading of a labelled line: whole strokes are lumped by
 * horizontal overlap, and if that gives exactly one lump per non-space
 * character of the label, the lumps are taken as those characters. Joined-up
 * writing or touching letters simply fail the count and are skipped.
 */
export function splitByOverlap(strokes: readonly Trace[], label: string): OverlapSplit | undefined {
  const chars = [...label].filter((c) => !/\s/.test(c));
  const usable = strokes.filter((t) => t.x.length > 0);
  if (chars.length === 0 || usable.length < chars.length) {
    return undefined;
  }
  const frame = freeFrame(usable);
  if (!frame) {
    return undefined;
  }
  const tolerance = OVERLAP_TOLERANCE * frame.xHeight;
  const items = usable.map((t) => ({ t, box: boxOf([t]) })).sort((a, b) => a.box.minX - b.box.minX);
  const lumps: { traces: Trace[]; box: Box }[] = [];
  for (const item of items) {
    const last = lumps[lumps.length - 1];
    if (last && item.box.minX <= last.box.maxX + tolerance) {
      last.traces.push(item.t);
      last.box = unionBox([last.box, item.box]);
    } else {
      lumps.push({ traces: [item.t], box: item.box });
    }
  }
  if (lumps.length !== chars.length) {
    return undefined;
  }
  const spaceBefore: boolean[] = [];
  let pending = false;
  for (const ch of label) {
    if (/\s/.test(ch)) {
      pending = spaceBefore.length > 0;
    } else {
      spaceBefore.push(pending);
      pending = false;
    }
  }
  const letterGaps: number[] = [];
  const wordGaps: number[] = [];
  for (let j = 1; j < lumps.length; j++) {
    const gap = (lumps[j].box.minX - lumps[j - 1].box.maxX) / frame.xHeight;
    (spaceBefore[j] ? wordGaps : letterGaps).push(gap);
  }
  // Keep the writing order inside a character, as the decoder does.
  const order = new Map(usable.map((t, i) => [t, i]));
  return {
    frame,
    chars: lumps.map((l, j) => ({ char: chars[j], traces: [...l.traces].sort((a, b) => order.get(a)! - order.get(b)!) })),
    letterGaps,
    wordGaps,
  };
}
