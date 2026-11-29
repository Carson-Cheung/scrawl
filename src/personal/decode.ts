import { Box, Frame, Trace } from './ink';
import { PersonalModel } from './model';
import {
  Atom,
  atomTraces,
  buildAtoms,
  CUT_JOIN,
  fitFrame,
  initialFrame,
  isContinuation,
  joinProbability,
  MAX_GROUP_ATOMS,
  spaceProbability,
  unionBox,
} from './segment';

const BEAM_WIDTH = 32;
const CLASSES_PER_GROUP = 5;
const MIN_PROBABILITY = 1e-4;
/** A character wider than this (in x-heights) is not considered unless it is a single piece. */
const MAX_GROUP_WIDTH = 2.6;
/** Pieces further apart than this never form one character. */
const MAX_INNER_GAP = 1.0;
const MIN_SPACE_PROBABILITY = 0.01;

interface Group {
  box: Box;
  /** Log probability of the joins between the atoms inside the group. */
  joinScore: number;
  options: { cls: number; logp: number }[];
  /** Log probability per class, for forced alignment. */
  logp: Float64Array;
}

/** Candidate character groups of one drawing under one frame, classified on demand. */
class Lattice {
  private readonly cache = new Map<number, Group | null>();
  readonly xh: number;

  constructor(
    readonly model: PersonalModel,
    readonly strokes: readonly Trace[],
    readonly atoms: readonly Atom[],
    readonly frame: Frame,
  ) {
    this.xh = frame.xHeight;
  }

  /** Atoms start..start+count-1 as one character, or null when that can't be one. */
  group(start: number, count: number): Group | null {
    const key = start * (MAX_GROUP_ATOMS + 1) + count;
    const hit = this.cache.get(key);
    if (hit !== undefined) {
      return hit;
    }
    const group = this.build(start, count);
    this.cache.set(key, group);
    return group;
  }

  /** Log probability that atom `i` starts a new character after ink ending at `right`. */
  boundaryScore(i: number, right: number): number {
    return Math.log(1 - this.joinChance(i, right));
  }

  private joinChance(i: number, right: number): number {
    if (i > 0 && isContinuation(this.atoms, i - 1, i)) {
      return CUT_JOIN;
    }
    return joinProbability((this.atoms[i].box.minX - right) / this.xh, this.model.geometry);
  }

  private build(start: number, count: number): Group | null {
    const members = this.atoms.slice(start, start + count);
    const box = unionBox(members.map((a) => a.box));
    if (count > 1 && box.maxX - box.minX > MAX_GROUP_WIDTH * this.xh) {
      return null;
    }
    let joinScore = 0;
    let right = members[0].box.maxX;
    for (let j = 1; j < count; j++) {
      const a = members[j];
      if ((a.box.minX - right) / this.xh > MAX_INNER_GAP) {
        return null;
      }
      joinScore += Math.log(this.joinChance(start + j, right));
      right = Math.max(right, a.box.maxX);
    }
    const { probs } = this.model.classify(atomTraces(this.strokes, members), this.frame);
    const logp = probs.map((p) => Math.log(Math.max(p, 1e-12)));
    const options = Array.from(probs.keys())
      .filter((c) => probs[c] >= MIN_PROBABILITY)
      .sort((a, b) => probs[b] - probs[a])
      .slice(0, CLASSES_PER_GROUP)
      .map((cls) => ({ cls, logp: logp[cls] }));
    return { box, joinScore, options, logp };
  }
}

interface Hyp {
  text: string;
  score: number;
  /** Right edge of the last character. */
  right: number;
  prev: Hyp | undefined;
  start: number;
  count: number;
  cls: number;
}

function decodePass(lattice: Lattice): Hyp[] {
  const n = lattice.atoms.length;
  const beams: Hyp[][] = Array.from({ length: n + 1 }, () => []);
  beams[0].push({ text: '', score: 0, right: -Infinity, prev: undefined, start: 0, count: 0, cls: -1 });
  const geometry = lattice.model.geometry;
  for (let i = 0; i < n; i++) {
    const beam = prune(beams[i]);
    for (const hyp of beam) {
      const boundary = i > 0 ? lattice.boundaryScore(i, hyp.right) : 0;
      for (let k = 1; k <= MAX_GROUP_ATOMS && i + k <= n; k++) {
        const group = lattice.group(i, k);
        if (!group) {
          continue;
        }
        const spacing: { text: string; score: number }[] = [];
        if (i === 0) {
          spacing.push({ text: '', score: 0 });
        } else {
          const p = spaceProbability((group.box.minX - hyp.right) / lattice.xh, geometry);
          if (1 - p >= MIN_SPACE_PROBABILITY) spacing.push({ text: '', score: Math.log(1 - p) });
          if (p >= MIN_SPACE_PROBABILITY) spacing.push({ text: ' ', score: Math.log(p) });
        }
        const base = hyp.score + boundary + group.joinScore;
        const right = Math.max(hyp.right, group.box.maxX);
        for (const option of group.options) {
          for (const s of spacing) {
            beams[i + k].push({
              text: hyp.text + s.text + lattice.model.classes[option.cls],
              score: base + s.score + option.logp,
              right,
              prev: hyp,
              start: i,
              count: k,
              cls: option.cls,
            });
          }
        }
      }
    }
    beams[i] = [];
  }
  return prune(beams[n], Infinity);
}

/** Best hypotheses first, one per distinct text. */
function prune(hyps: Hyp[], width = BEAM_WIDTH): Hyp[] {
  hyps.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const out: Hyp[] = [];
  for (const h of hyps) {
    if (seen.has(h.text)) {
      continue;
    }
    seen.add(h.text);
    out.push(h);
    if (out.length >= width) {
      break;
    }
  }
  return out;
}

function chain(hyp: Hyp): Hyp[] {
  const out: Hyp[] = [];
  for (let h: Hyp | undefined = hyp; h && h.count > 0; h = h.prev) {
    out.unshift(h);
  }
  return out;
}

function groupBoxes(atoms: readonly Atom[], steps: readonly { start: number; count: number; cls: number }[]) {
  return steps.map((s) => ({ box: unionBox(atoms.slice(s.start, s.start + s.count).map((a) => a.box)), cls: s.cls }));
}

function prepare(
  model: PersonalModel,
  strokes: readonly Trace[],
  xHeightHint?: number,
): { atoms: Atom[]; frame: Frame } | undefined {
  const usable = strokes.filter((t) => t.x.length > 0);
  if (usable.length === 0) {
    return undefined;
  }
  const hasHint = xHeightHint !== undefined && Number.isFinite(xHeightHint) && xHeightHint > 0;
  const geometry = hasHint ? { ...model.geometry, xHeightPx: xHeightHint } : model.geometry;
  const rough = buildAtoms(strokes, geometry.xHeightPx);
  const frame = initialFrame(rough, geometry);
  // Cutting depends on the x-height, so redo it with the drawing's own.
  return { atoms: buildAtoms(strokes, frame.xHeight), frame };
}

/**
 * Recognizes one line of handwriting: beam search over ways to group the
 * strokes into characters, scored by the classifier, by how likely each join
 * or split is given the gap, and by whether gaps are spaces. The frame is
 * guessed first, then refitted to the best reading and the search repeated.
 */
export function recognizeInk(
  model: PersonalModel,
  strokes: readonly Trace[],
  maxResults = 8,
  xHeightHint?: number,
): string[] {
  return recognizeInkScored(model, strokes, maxResults, xHeightHint).map((c) => c.text);
}

/**
 * Like recognizeInk, with each reading's probability among the returned ones
 * (a softmax of the beam log-probabilities), so correction can tell a sure
 * reading from a guess.
 */
export function recognizeInkScored(
  model: PersonalModel,
  strokes: readonly Trace[],
  maxResults = 8,
  xHeightHint?: number,
): { text: string; score: number }[] {
  const prepared = prepare(model, strokes, xHeightHint);
  if (!prepared) {
    return [];
  }
  const { atoms } = prepared;
  let frame = prepared.frame;
  let results: Hyp[] = [];
  for (let pass = 0; pass < 2; pass++) {
    results = decodePass(new Lattice(model, strokes, atoms, frame));
    if (results.length === 0 || pass === 1) {
      break;
    }
    frame = fitFrame(groupBoxes(atoms, chain(results[0])), model.json.stats, frame);
  }
  const top = results.slice(0, maxResults);
  if (top.length === 0) {
    return [];
  }
  const best = top[0].score;
  const weights = top.map((h) => Math.exp(h.score - best));
  const total = weights.reduce((a, b) => a + b, 0);
  return top.map((h, i) => ({ text: h.text, score: weights[i] / total }));
}

export interface Alignment {
  frame: Frame;
  chars: { char: string; traces: Trace[]; box: Box }[];
  /** Gaps between neighbouring characters of one word, in x-heights. */
  letterGaps: number[];
  /** Gaps where the label has a space, in x-heights. */
  wordGaps: number[];
  /** Mean log probability of the labelled characters. */
  meanLogp: number;
}

/**
 * Forced alignment of a drawing with the text it is known to say: the best
 * grouping of its strokes into exactly those characters. Used to learn
 * spacing from practice lines and to harvest extra character samples.
 */
export function alignLabel(model: PersonalModel, strokes: readonly Trace[], label: string): Alignment | undefined {
  const chars: number[] = [];
  const spaceBefore: boolean[] = [];
  let pendingSpace = false;
  for (const ch of label) {
    if (/\s/.test(ch)) {
      pendingSpace = chars.length > 0;
      continue;
    }
    const cls = model.indexOf(ch);
    if (cls < 0) {
      return undefined;
    }
    chars.push(cls);
    spaceBefore.push(pendingSpace);
    pendingSpace = false;
  }
  const prepared = prepare(model, strokes);
  if (!prepared || chars.length === 0) {
    return undefined;
  }
  const { atoms } = prepared;
  const n = atoms.length;
  const m = chars.length;
  if (n < m) {
    return undefined;
  }
  let frame = prepared.frame;
  let steps: { start: number; count: number; cls: number }[] = [];
  let total = -Infinity;
  for (let pass = 0; pass < 2; pass++) {
    const lattice = new Lattice(model, strokes, atoms, frame);
    // best[i][j]: atoms 0..i-1 aligned to chars 0..j-1.
    const best: { score: number; k: number; right: number }[][] = Array.from({ length: n + 1 }, () =>
      Array.from({ length: m + 1 }, () => ({ score: -Infinity, k: 0, right: -Infinity })),
    );
    best[0][0].score = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < m; j++) {
        const cell = best[i][j];
        if (cell.score === -Infinity) continue;
        const boundary = i > 0 ? lattice.boundaryScore(i, cell.right) : 0;
        for (let k = 1; k <= MAX_GROUP_ATOMS && i + k <= n; k++) {
          const group = lattice.group(i, k);
          if (!group) continue;
          const score = cell.score + boundary + group.joinScore + group.logp[chars[j]];
          const next = best[i + k][j + 1];
          if (score > next.score) {
            next.score = score;
            next.k = k;
            next.right = Math.max(cell.right, group.box.maxX);
          }
        }
      }
    }
    if (best[n][m].score === -Infinity) {
      return undefined;
    }
    total = best[n][m].score;
    steps = [];
    for (let i = n, j = m; j > 0; j--) {
      const k = best[i][j].k;
      steps.unshift({ start: i - k, count: k, cls: chars[j - 1] });
      i -= k;
    }
    if (pass === 0) {
      frame = fitFrame(groupBoxes(atoms, steps), model.json.stats, frame);
    }
  }
  const boxes = groupBoxes(atoms, steps);
  const letterGaps: number[] = [];
  const wordGaps: number[] = [];
  for (let j = 1; j < m; j++) {
    const gap = (boxes[j].box.minX - boxes[j - 1].box.maxX) / frame.xHeight;
    (spaceBefore[j] ? wordGaps : letterGaps).push(gap);
  }
  return {
    frame,
    chars: steps.map((s, j) => ({
      char: model.classes[s.cls],
      traces: atomTraces(strokes, atoms.slice(s.start, s.start + s.count)),
      box: boxes[j].box,
    })),
    letterGaps,
    wordGaps,
    meanLogp: total / m,
  };
}
