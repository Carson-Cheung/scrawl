import { TRAINING_CHARS } from './charset';
import { alignLabel } from './decode';
import { extractFeatures, FEATURE_DIM } from './features';
import { augment, boxOf, Frame, mapTraces, Trace } from './ink';
import { sampleDistance } from './knn';
import { clamp, createRng, median, quantile, Rng, roundTo, shuffle, Slicer, uniform } from './math';
import { Mlp, trainMlp } from './mlp';
import { CharAccuracy, CharSources, Geometry, MODEL_VERSION, ModelJson, PersonalModel, SampleSource } from './model';
import { internalGaps, splitByOverlap } from './segment';

/** One character written in the training panel, with the guide lines it was written against. */
export interface LabeledInk {
  char: string;
  strokes: Trace[];
  frame: Frame;
  /** How much the sample counts in training; 1 when absent. */
  weight?: number;
  /** Where the sample came from; deliberate when absent. */
  source?: SampleSource;
}

/** A practice line, or a line learned from everyday writing, and the text it says. */
export interface PracticeInk {
  text: string;
  strokes: Trace[];
  /** Written during normal use rather than in the training panel. */
  fromUse?: boolean;
  /** How much the characters taken from the line count; 1 when absent. */
  weight?: number;
}

export interface TrainOptions {
  seed?: number;
  /** Longest stretch of work before yielding to the event loop. */
  sliceMs?: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number, message: string) => void;
}

const AUGMENTED_COPIES = 3;
const PROTOTYPES_PER_CLASS = 8;
const HIDDEN_UNITS = 64;
/** Classes with fewer samples are not split for the accuracy check. */
const MIN_SAMPLES_FOR_HELD_OUT = 5;
const HELD_OUT_SHARE = 0.2;
/** Practice alignments scoring worse than this are probably mislabelled or misaligned. */
const MIN_ALIGNMENT_LOGP = -2.5;
/**
 * Lines learned from use were not written on request, and their text may be
 * a machine guess, so only close alignments give character samples; looser
 * ones still count for spacing.
 */
const MIN_USE_ALIGNMENT_LOGP = -1.5;
/** Lines learned from use looked at per training run, newest first, to bound training time. */
const MAX_USE_LINES_PER_RUN = 1000;
/** Characters taken from lines learned from use, per character, so frequent letters don't swamp the rest. */
const MAX_USE_SAMPLES_PER_CHAR = 60;
/** Default gap between letters, in x-heights, until practice lines say otherwise. */
const DEFAULT_LETTER_GAP = 0.3;

interface Classifier {
  featureMean: number[];
  featureStd: number[];
  mlp?: ModelJson['mlp'];
  knn: ModelJson['knn'];
  knnWeight: number;
}

function sortClasses(chars: Iterable<string>): string[] {
  const order = new Map(TRAINING_CHARS.map((c, i) => [c, i]));
  return [...new Set(chars)].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9) || (a < b ? -1 : a > b ? 1 : 0));
}

function classStats(samples: readonly LabeledInk[], classes: readonly string[]): ModelJson['stats'] {
  const tops: number[][] = classes.map(() => []);
  const bottoms: number[][] = classes.map(() => []);
  const index = new Map(classes.map((c, i) => [c, i]));
  for (const s of samples) {
    const i = index.get(s.char);
    if (i === undefined) continue;
    const box = boxOf(s.strokes);
    tops[i].push((s.frame.baseline - box.minY) / s.frame.xHeight);
    bottoms[i].push((s.frame.baseline - box.maxY) / s.frame.xHeight);
  }
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
  const std = (v: number[]) => {
    const m = mean(v);
    return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
  };
  return {
    top: tops.map((v) => roundTo(mean(v), 4)),
    bottom: bottoms.map((v) => roundTo(mean(v), 4)),
    spread: tops.map((v, i) => roundTo(v.length > 1 ? (std(v) + std(bottoms[i])) / 2 : 0.15, 4)),
  };
}

export function spacingGeometry(
  xHeightPx: number,
  medianRelHeight: number,
  innerGaps: readonly number[],
  letterGaps: readonly number[],
  wordGaps: readonly number[],
): Geometry {
  const letter = letterGaps.length >= 3 ? median(letterGaps) : DEFAULT_LETTER_GAP;
  const inner = innerGaps.length >= 3 ? quantile(innerGaps, 0.9) : 0;
  const joinGap = clamp((Math.min(inner, letter - 0.05) + letter) / 2, -0.1, 0.35);
  const word = wordGaps.length >= 2 ? median(wordGaps) : undefined;
  const separated = word !== undefined && word > letter + 0.1;
  return {
    xHeightPx,
    medianRelHeight,
    joinGap,
    joinSoftness: 0.07,
    spaceGap: separated ? (letter + word) / 2 : Math.max(0.8, letter + 0.5),
    spaceSoftness: separated ? Math.max(0.05, (word - letter) / 5) : 0.12,
  };
}

/** Two samples side by side, which the classifier must learn to reject as one character. */
function pairedInk(a: LabeledInk, b: LabeledInk, rng: Rng): Trace[] {
  const f = a.frame.xHeight / b.frame.xHeight;
  const boxA = boxOf(a.strokes);
  const boxB = boxOf(b.strokes);
  const left = boxA.maxX + uniform(rng, 0.05, 0.45) * a.frame.xHeight;
  const moved = mapTraces(b.strokes, (x, y) => [left + (x - boxB.minX) * f, a.frame.baseline + (y - b.frame.baseline) * f]);
  return [...a.strokes, ...moved];
}

async function buildClassifier(
  samples: readonly LabeledInk[],
  classes: readonly string[],
  rng: Rng,
  slicer: Slicer,
  progress: (fraction: number) => void,
): Promise<Classifier> {
  const count = classes.length;
  const index = new Map(classes.map((c, i) => [c, i]));
  const variants: Float64Array[][] = [];
  const labels: number[] = [];
  const weights: number[] = [];
  for (const s of samples) {
    const pool = [extractFeatures(s.strokes, s.frame)];
    for (let a = 0; a < AUGMENTED_COPIES; a++) {
      const v = augment(s.strokes, s.frame, rng);
      pool.push(extractFeatures(v.traces, v.frame));
    }
    variants.push(pool);
    labels.push(index.get(s.char) ?? 0);
    weights.push(s.weight ?? 1);
    await slicer.tick();
  }
  if (count >= 2) {
    const negatives = Math.max(10, Math.round(0.12 * samples.length));
    for (let n = 0; n < negatives; n++) {
      const pool: Float64Array[] = [];
      for (let v = 0; v < 2; v++) {
        const a = samples[Math.floor(rng() * samples.length)];
        const b = samples[Math.floor(rng() * samples.length)];
        pool.push(extractFeatures(pairedInk(a, b, rng), a.frame));
      }
      variants.push(pool);
      labels.push(count);
      weights.push(1);
    }
  }
  progress(0.15);

  const mean = new Float64Array(FEATURE_DIM);
  const sq = new Float64Array(FEATURE_DIM);
  let total = 0;
  for (const pool of variants) {
    for (const x of pool) {
      for (let i = 0; i < FEATURE_DIM; i++) {
        mean[i] += x[i];
        sq[i] += x[i] * x[i];
      }
      total++;
    }
  }
  const std = new Float64Array(FEATURE_DIM);
  for (let i = 0; i < FEATURE_DIM; i++) {
    mean[i] /= total;
    // The floor stops nearly constant features from amplifying noise.
    std[i] = Math.max(0.05, Math.sqrt(Math.max(0, sq[i] / total - mean[i] * mean[i])));
  }

  const perClass = classes.map((c) => samples.filter((s) => s.char === c).length);
  const typical = median(perClass);
  const useMlp = count >= 2 && samples.length >= 2 * count;
  let mlp: Mlp | undefined;
  if (useMlp) {
    const scaled = variants.map((pool) =>
      pool.map((x) => {
        const z = new Float64Array(FEATURE_DIM);
        for (let i = 0; i < FEATURE_DIM; i++) z[i] = (x[i] - mean[i]) / std[i];
        return z;
      }),
    );
    mlp = new Mlp(FEATURE_DIM, HIDDEN_UNITS, count + 1, rng);
    const epochs = clamp(Math.round(10000 / labels.length), 10, 40);
    await trainMlp(mlp, scaled, labels, {
      epochs,
      rng,
      slicer,
      weights,
      onEpoch: (e) => progress(0.15 + (0.8 * (e + 1)) / epochs),
    });
  }

  const prototypes: number[][] = [];
  const protoLabels: number[] = [];
  const byClass: Float64Array[][] = classes.map(() => []);
  // Full-weight samples first, so prototypes come from the most trusted ink.
  shuffle(
    samples.map((_, i) => i),
    rng,
  )
    .sort((a, b) => weights[b] - weights[a])
    .forEach((i) => {
      const c = labels[i];
      if (byClass[c].length < PROTOTYPES_PER_CLASS) byClass[c].push(variants[i][0]);
    });
  const nearest: number[] = [];
  for (let c = 0; c < byClass.length; c++) {
    const list = byClass[c];
    list.forEach((p, i) => {
      prototypes.push(Array.from(p, (v) => roundTo(v, 3)));
      protoLabels.push(c);
      let best = Infinity;
      list.forEach((q, j) => {
        if (i !== j) best = Math.min(best, sampleDistance(p, q));
      });
      if (Number.isFinite(best)) nearest.push(best);
    });
    await slicer.tick();
  }
  const nearestMedian = nearest.length > 0 ? median(nearest) : 0.15;
  progress(1);
  return {
    featureMean: Array.from(mean, (v) => roundTo(v, 5)),
    featureStd: Array.from(std, (v) => roundTo(v, 5)),
    mlp: mlp?.toJSON((v) => roundTo(v, 5)),
    knn: {
      prototypes,
      labels: protoLabels,
      temperature: roundTo(Math.max(0.02, 0.5 * nearestMedian), 5),
      nearestMedian: roundTo(nearestMedian, 5),
    },
    knnWeight: !useMlp ? 1 : typical < 4 ? 0.6 : typical < 8 ? 0.4 : 0.25,
  };
}

async function evaluate(model: PersonalModel, samples: readonly LabeledInk[], slicer: Slicer): Promise<Record<string, CharAccuracy>> {
  const result: Record<string, CharAccuracy> = {};
  for (const s of samples) {
    await slicer.tick();
    const { probs } = model.classify(s.strokes, s.frame);
    let best = 0;
    for (let c = 1; c < probs.length; c++) if (probs[c] > probs[best]) best = c;
    const entry = (result[s.char] ??= { correct: 0, total: 0 });
    entry.total++;
    if (model.classes[best] === s.char) entry.correct++;
  }
  return result;
}

/** Nothing usable to train on: no character samples and no line that could be split into characters. */
export class NoSamplesError extends Error {
  constructor() {
    super('There are no handwriting samples to train on.');
  }
}

function nonSpaceChars(text: string): string[] {
  return [...text].filter((c) => !/\s/.test(c));
}

function splitHeldOut(
  samples: readonly LabeledInk[],
  classes: readonly string[],
  rng: Rng,
): { train: LabeledInk[]; test: LabeledInk[] } {
  const train: LabeledInk[] = [];
  const test: LabeledInk[] = [];
  for (const c of classes) {
    const list = shuffle(
      samples.filter((s) => s.char === c),
      rng,
    );
    const held = list.length >= MIN_SAMPLES_FOR_HELD_OUT ? Math.max(1, Math.round(list.length * HELD_OUT_SHARE)) : 0;
    test.push(...list.slice(0, held));
    train.push(...list.slice(held));
  }
  return { train, test };
}

function summarizeAccuracy(perChar: Record<string, CharAccuracy>): ModelJson['accuracy'] {
  const values = Object.values(perChar);
  return {
    heldOut: values.reduce((a, v) => a + v.correct, 0) / Math.max(1, values.reduce((a, v) => a + v.total, 0)),
    perChar,
  };
}

/**
 * Trains the personal engine from character samples, practice lines and
 * lines learned from everyday writing.
 *
 * Lines learned from use whose characters have no deliberate samples are
 * split into characters without a model (one stroke cluster per character),
 * which lets a first model grow from use alone. When there are enough
 * samples a share of each class is held out to measure per-character
 * accuracy; that model also aligns the remaining lines with their text, which
 * yields letter and word gaps and extra character samples. The final model is
 * then trained on everything.
 */
export async function trainPersonalModel(
  samples: readonly LabeledInk[],
  practice: readonly PracticeInk[] = [],
  options: TrainOptions = {},
): Promise<ModelJson> {
  const rng = createRng(options.seed ?? 20240611);
  const slicer = new Slicer(options.sliceMs ?? 30, options.signal);
  const report = options.onProgress ?? (() => undefined);
  const clean = samples.filter((s) => s.char.length > 0 && s.frame.xHeight > 0 && s.strokes.some((t) => t.x.length > 0));
  const deliberate = practice.filter((p) => !p.fromUse);
  const used = practice.filter((p) => p.fromUse).slice(0, MAX_USE_LINES_PER_RUN);

  const useTaken = new Map<string, number>();
  const takeUse = (char: string): boolean => {
    const n = useTaken.get(char) ?? 0;
    if (n >= MAX_USE_SAMPLES_PER_CHAR) return false;
    useTaken.set(char, n + 1);
    return true;
  };
  const letterGaps: number[] = [];
  const wordGaps: number[] = [];
  const known = new Set(clean.map((s) => s.char));
  const bootstrap: LabeledInk[] = [];
  const toAlign: PracticeInk[] = [...deliberate];
  const unsplit: PracticeInk[] = [];
  let useLineCount = 0;
  for (const line of used) {
    const chars = nonSpaceChars(line.text);
    if (known.size > 0 && chars.every((c) => known.has(c))) {
      toAlign.push(line);
      continue;
    }
    const split = splitByOverlap(line.strokes, line.text);
    await slicer.tick();
    if (!split) {
      unsplit.push(line);
      continue;
    }
    letterGaps.push(...split.letterGaps);
    wordGaps.push(...split.wordGaps);
    let took = false;
    for (const c of split.chars) {
      if (takeUse(c.char)) {
        bootstrap.push({ char: c.char, strokes: c.traces, frame: split.frame, weight: line.weight ?? 1, source: 'use' });
        took = true;
      }
    }
    if (took) {
      useLineCount++;
    }
  }

  const base = [...clean, ...bootstrap];
  if (base.length === 0) {
    throw new NoSamplesError();
  }
  const classes = sortClasses(base.map((s) => s.char));
  const classSet = new Set(classes);
  toAlign.push(...unsplit.filter((line) => nonSpaceChars(line.text).every((c) => classSet.has(c))));
  const stats = classStats(base, classes);
  const xHeightPx = median(base.map((s) => s.frame.xHeight));
  const medianRelHeight = median(
    base.map((s) => {
      const b = boxOf(s.strokes);
      return (b.maxY - b.minY) / s.frame.xHeight;
    }),
  );
  const innerGaps = base.filter((s) => s.strokes.length > 1).flatMap((s) => internalGaps(s.strokes, s.frame.xHeight));
  let geometry = spacingGeometry(xHeightPx, medianRelHeight, innerGaps, letterGaps, wordGaps);

  const { train: trainPart, test: testPart } = splitHeldOut(base, classes, rng);

  const samplesPerChar: Record<string, number> = {};
  base.forEach((s) => (samplesPerChar[s.char] = (samplesPerChar[s.char] ?? 0) + 1));
  // Filled in again below once aligned lines add samples; the model objects share it.
  const sourcesPerChar: Record<string, CharSources> = {};
  const countSource = (s: LabeledInk): void => {
    const entry = (sourcesPerChar[s.char] ??= { deliberate: 0, practice: 0, use: 0 });
    entry[s.source ?? 'deliberate']++;
  };
  base.forEach(countSource);
  let useCharCount = bootstrap.length;
  const assemble = (part: Classifier, accuracy?: ModelJson['accuracy']): ModelJson => ({
    version: MODEL_VERSION,
    classes,
    ...part,
    stats,
    geometry,
    accuracy,
    samplesPerChar,
    sourcesPerChar,
    sampleCount: base.length,
    practiceCount: deliberate.length,
    useLineCount,
    useCharCount,
    trainedAt: new Date().toISOString(),
  });

  const hasToAlign = toAlign.length > 0;
  const evaluating = testPart.length > 0;
  const alignShare = hasToAlign ? 0.35 : evaluating ? 0.5 : 1;
  let accuracy: ModelJson['accuracy'];
  let aligner: PersonalModel | undefined;
  let final: Classifier | undefined;
  if (evaluating) {
    const part = await buildClassifier(trainPart, classes, rng, slicer, (f) => report(f * alignShare, 'Measuring accuracy'));
    aligner = new PersonalModel(assemble(part));
  } else if (hasToAlign) {
    final = await buildClassifier(base, classes, rng, slicer, (f) => report(f * alignShare, 'Training'));
    aligner = new PersonalModel(assemble(final));
  }

  const extraPractice: LabeledInk[] = [];
  const extraUse: LabeledInk[] = [];
  if (aligner && hasToAlign) {
    for (const p of toAlign) {
      const a = alignLabel(aligner, p.strokes, p.text);
      await slicer.tick();
      if (!a || a.meanLogp < MIN_ALIGNMENT_LOGP) {
        continue;
      }
      letterGaps.push(...a.letterGaps);
      wordGaps.push(...a.wordGaps);
      if (!p.fromUse) {
        a.chars.forEach((c) => extraPractice.push({ char: c.char, strokes: c.traces, frame: a.frame, source: 'practice' }));
        continue;
      }
      if (a.meanLogp < MIN_USE_ALIGNMENT_LOGP) {
        continue;
      }
      let took = false;
      for (const c of a.chars) {
        if (takeUse(c.char)) {
          extraUse.push({ char: c.char, strokes: c.traces, frame: a.frame, weight: p.weight ?? 1, source: 'use' });
          useCharCount++;
          took = true;
        }
      }
      if (took) {
        useLineCount++;
      }
    }
    geometry = spacingGeometry(xHeightPx, medianRelHeight, innerGaps, letterGaps, wordGaps);
    if (final && (extraPractice.length > 0 || extraUse.length > 0)) {
      // The aligner was the final model; retrain with what the lines added.
      final = undefined;
    }
  }

  let trainOffset = aligner ? alignShare : 0;
  if (extraUse.length > 0 || extraPractice.length > 0) {
    // Aligned samples join the held-out split so the report covers every character the model learned from, not only the deliberate ones.
    for (const s of [...extraPractice, ...extraUse]) {
      if (!classSet.has(s.char)) continue;
      samplesPerChar[s.char] = (samplesPerChar[s.char] ?? 0) + 1;
      countSource(s);
    }
    const { train: evalTrain, test: evalTest } = splitHeldOut([...base, ...extraPractice, ...extraUse], classes, rng);
    if (evalTest.length > 0) {
      const evalPart = await buildClassifier(evalTrain, classes, rng, slicer, (f) =>
        report(trainOffset + f * 0.3, 'Measuring accuracy'),
      );
      trainOffset += 0.3;
      accuracy = summarizeAccuracy(await evaluate(new PersonalModel(assemble(evalPart)), evalTest, slicer));
    }
  } else if (aligner && evaluating) {
    accuracy = summarizeAccuracy(await evaluate(aligner, testPart, slicer));
  }

  if (!final) {
    const extra = [...extraPractice, ...extraUse];
    final = await buildClassifier([...base, ...extra], classes, rng, slicer, (f) =>
      report(trainOffset + f * (1 - trainOffset), 'Training'),
    );
  }
  report(1, 'Done');
  return assemble(final, accuracy);
}
