import { extractFeatures, FEATURE_DIM } from './features';
import { Frame, Trace } from './ink';
import { knnClassify } from './knn';
import { sigmoid } from './math';
import { Mlp, MlpWeights } from './mlp';

export const MODEL_VERSION = 1;

/** Writing geometry learned from the samples, in x-heights unless noted. */
export interface Geometry {
  /** Typical x-height of the training samples in canvas px. */
  xHeightPx: number;
  /** Median character height over all samples. */
  medianRelHeight: number;
  /** Horizontal gap below which two strokes probably belong to one character. */
  joinGap: number;
  joinSoftness: number;
  /** Horizontal gap above which two characters probably have a space between them. */
  spaceGap: number;
  spaceSoftness: number;
}

export interface CharAccuracy {
  correct: number;
  total: number;
}

export type SampleSource = 'deliberate' | 'practice' | 'use';

/** How many of a character's samples came from each source. */
export type CharSources = Record<SampleSource, number>;

export interface ModelJson {
  version: number;
  classes: string[];
  featureMean: number[];
  featureStd: number[];
  /** Absent while there are too few samples to train it. */
  mlp?: MlpWeights;
  knn: {
    prototypes: number[][];
    labels: number[];
    temperature: number;
    /** Median distance from a prototype to its nearest sibling, the scale for rejecting. */
    nearestMedian: number;
  };
  /** Share of the nearest-prototype classifier in the blended probabilities. */
  knnWeight: number;
  /** Per class: mean top and bottom relative to the baseline, and their spread. */
  stats: { top: number[]; bottom: number[]; spread: number[] };
  geometry: Geometry;
  /** Accuracy on samples held out of training, when there were enough. */
  accuracy?: { heldOut: number; perChar: Record<string, CharAccuracy> };
  samplesPerChar: Record<string, number>;
  /** Per character, samples by source; absent in models trained before it was recorded. */
  sourcesPerChar?: Record<string, CharSources>;
  sampleCount: number;
  practiceCount: number;
  /** Lines learned from use that gave character samples in the last training. */
  useLineCount?: number;
  /** Character samples taken from those lines. */
  useCharCount?: number;
  trainedAt: string;
}

export interface Classification {
  /** Probability per class index, already scaled down by `reject`. */
  probs: Float64Array;
  /** Probability that the ink is not one character at all. */
  reject: number;
}

function isNumberArray(v: unknown, length?: number): v is number[] {
  return Array.isArray(v) && (length === undefined || v.length === length) && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

/** Checks a model read from disk; returns undefined for anything malformed or from another version. */
export function parseModel(value: unknown): ModelJson | undefined {
  const m = value as Partial<ModelJson> | null;
  if (!m || m.version !== MODEL_VERSION || !Array.isArray(m.classes) || m.classes.length === 0) {
    return undefined;
  }
  const c = m.classes.length;
  if (!m.classes.every((s) => typeof s === 'string')) return undefined;
  if (!isNumberArray(m.featureMean, FEATURE_DIM) || !isNumberArray(m.featureStd, FEATURE_DIM)) return undefined;
  const knn = m.knn;
  if (!knn || !Array.isArray(knn.prototypes) || !isNumberArray(knn.labels, knn.prototypes.length)) return undefined;
  if (!knn.prototypes.every((p) => isNumberArray(p, FEATURE_DIM)) || !knn.labels.every((l) => l >= 0 && l < c)) return undefined;
  if (!m.stats || !isNumberArray(m.stats.top, c) || !isNumberArray(m.stats.bottom, c) || !isNumberArray(m.stats.spread, c)) return undefined;
  if (!m.geometry || !(m.geometry.xHeightPx > 0)) return undefined;
  if (m.mlp) {
    const w = m.mlp;
    if (w.inDim !== FEATURE_DIM || w.outDim !== c + 1 || !isNumberArray(w.w1, w.hidden * w.inDim) || !isNumberArray(w.w2, w.outDim * w.hidden)) {
      return undefined;
    }
  }
  return m as ModelJson;
}

export class PersonalModel {
  readonly classes: string[];
  private readonly mlp: Mlp | undefined;
  private readonly classIndex = new Map<string, number>();

  constructor(readonly json: ModelJson) {
    this.classes = json.classes;
    this.classes.forEach((c, i) => this.classIndex.set(c, i));
    this.mlp = json.mlp ? Mlp.fromJSON(json.mlp) : undefined;
  }

  get geometry(): Geometry {
    return this.json.geometry;
  }

  indexOf(char: string): number {
    return this.classIndex.get(char) ?? -1;
  }

  classify(traces: readonly Trace[], frame: Frame): Classification {
    return this.classifyFeatures(extractFeatures(traces, frame));
  }

  classifyFeatures(f: Float64Array): Classification {
    const { json } = this;
    const count = this.classes.length;
    const knn = knnClassify(f, json.knn.prototypes, json.knn.labels, count, json.knn.temperature);
    const probs = new Float64Array(count);
    let reject: number;
    if (this.mlp) {
      const x = new Float64Array(FEATURE_DIM);
      for (let i = 0; i < FEATURE_DIM; i++) x[i] = (f[i] - json.featureMean[i]) / json.featureStd[i];
      const p = this.mlp.forward(x);
      reject = p[count];
      const real = Math.max(1 - reject, 1e-9);
      const w = json.knnWeight;
      for (let c = 0; c < count; c++) probs[c] = ((1 - w) * (p[c] / real) + w * knn.probs[c]) * (1 - reject);
    } else {
      const scale = Math.max(json.knn.nearestMedian, 1e-3);
      reject = sigmoid((knn.nearest - 3 * scale) / scale);
      for (let c = 0; c < count; c++) probs[c] = knn.probs[c] * (1 - reject);
    }
    return { probs, reject };
  }
}
