import { createRng, gaussian, Rng, shuffle, Slicer } from './math';

export interface MlpWeights {
  inDim: number;
  hidden: number;
  outDim: number;
  w1: number[];
  b1: number[];
  w2: number[];
  b2: number[];
}

/** One hidden ReLU layer and a softmax output, on plain typed arrays. */
export class Mlp {
  readonly w1: Float64Array;
  readonly b1: Float64Array;
  readonly w2: Float64Array;
  readonly b2: Float64Array;
  private readonly h: Float64Array;

  constructor(
    readonly inDim: number,
    readonly hidden: number,
    readonly outDim: number,
    rng: Rng = createRng(1),
  ) {
    this.w1 = new Float64Array(hidden * inDim);
    this.b1 = new Float64Array(hidden);
    this.w2 = new Float64Array(outDim * hidden);
    this.b2 = new Float64Array(outDim);
    this.h = new Float64Array(hidden);
    const s1 = Math.sqrt(2 / inDim);
    const s2 = Math.sqrt(1 / hidden);
    for (let i = 0; i < this.w1.length; i++) this.w1[i] = gaussian(rng) * s1;
    for (let i = 0; i < this.w2.length; i++) this.w2[i] = gaussian(rng) * s2;
  }

  static fromJSON(w: MlpWeights): Mlp {
    const mlp = new Mlp(w.inDim, w.hidden, w.outDim);
    mlp.w1.set(w.w1);
    mlp.b1.set(w.b1);
    mlp.w2.set(w.w2);
    mlp.b2.set(w.b2);
    return mlp;
  }

  toJSON(round: (v: number) => number = (v) => v): MlpWeights {
    return {
      inDim: this.inDim,
      hidden: this.hidden,
      outDim: this.outDim,
      w1: Array.from(this.w1, round),
      b1: Array.from(this.b1, round),
      w2: Array.from(this.w2, round),
      b2: Array.from(this.b2, round),
    };
  }

  /** Class probabilities. `hidden` receives the hidden activations when given. */
  forward(x: ArrayLike<number>, hidden: Float64Array = this.h): Float64Array {
    const { inDim, outDim } = this;
    for (let j = 0; j < this.hidden; j++) {
      let s = this.b1[j];
      const row = j * inDim;
      for (let i = 0; i < inDim; i++) s += this.w1[row + i] * x[i];
      hidden[j] = s > 0 ? s : 0;
    }
    const z = new Float64Array(outDim);
    let max = -Infinity;
    for (let k = 0; k < outDim; k++) {
      let s = this.b2[k];
      const row = k * this.hidden;
      for (let j = 0; j < this.hidden; j++) s += this.w2[row + j] * hidden[j];
      z[k] = s;
      if (s > max) max = s;
    }
    let sum = 0;
    for (let k = 0; k < outDim; k++) {
      z[k] = Math.exp(z[k] - max);
      sum += z[k];
    }
    for (let k = 0; k < outDim; k++) z[k] /= sum;
    return z;
  }
}

export interface MlpTrainOptions {
  epochs: number;
  batchSize?: number;
  learningRate?: number;
  weightDecay?: number;
  rng?: Rng;
  slicer?: Slicer;
  /** Per example, how much its error counts; 1 when absent. */
  weights?: readonly number[];
  onEpoch?: (epoch: number, loss: number) => void;
}

/**
 * Trains with softmax cross-entropy and Adam. Each example may come in several
 * variants (the original and augmented copies); every epoch draws one of them,
 * which gives fresh distortions without recomputing features.
 */
export async function trainMlp(mlp: Mlp, variants: Float64Array[][], labels: number[], options: MlpTrainOptions): Promise<number> {
  const batchSize = options.batchSize ?? 16;
  const lr = options.learningRate ?? 0.004;
  const decay = options.weightDecay ?? 1e-4;
  const rng = options.rng ?? createRng(7);
  const params = [mlp.w1, mlp.b1, mlp.w2, mlp.b2];
  const grads = params.map((p) => new Float64Array(p.length));
  const m = params.map((p) => new Float64Array(p.length));
  const v = params.map((p) => new Float64Array(p.length));
  const [gw1, gb1, gw2, gb2] = grads;
  const { inDim, hidden, outDim } = mlp;
  const h = new Float64Array(hidden);
  const dh = new Float64Array(hidden);
  const beta1 = 0.9;
  const beta2 = 0.999;
  let step = 0;
  let lastLoss = 0;
  const order = labels.map((_, i) => i);

  for (let epoch = 0; epoch < options.epochs; epoch++) {
    shuffle(order, rng);
    let lossSum = 0;
    for (let start = 0; start < order.length; start += batchSize) {
      const end = Math.min(order.length, start + batchSize);
      grads.forEach((g) => g.fill(0));
      for (let b = start; b < end; b++) {
        const idx = order[b];
        const pool = variants[idx];
        const x = pool[Math.floor(rng() * pool.length)];
        const p = mlp.forward(x, h);
        const y = labels[idx];
        const w = options.weights?.[idx] ?? 1;
        lossSum -= w * Math.log(Math.max(p[y], 1e-12));
        p[y] -= 1;
        if (w !== 1) {
          for (let k = 0; k < outDim; k++) p[k] *= w;
        }
        dh.fill(0);
        for (let k = 0; k < outDim; k++) {
          const dz = p[k];
          gb2[k] += dz;
          const row = k * hidden;
          for (let j = 0; j < hidden; j++) {
            gw2[row + j] += dz * h[j];
            dh[j] += mlp.w2[row + j] * dz;
          }
        }
        for (let j = 0; j < hidden; j++) {
          if (h[j] <= 0) continue;
          const d = dh[j];
          gb1[j] += d;
          const row = j * inDim;
          for (let i = 0; i < inDim; i++) gw1[row + i] += d * x[i];
        }
      }
      step++;
      const n = end - start;
      const c1 = 1 - beta1 ** step;
      const c2 = 1 - beta2 ** step;
      for (let q = 0; q < params.length; q++) {
        const param = params[q];
        const g = grads[q];
        const mq = m[q];
        const vq = v[q];
        const wd = q === 0 || q === 2 ? decay : 0;
        for (let i = 0; i < param.length; i++) {
          const gi = g[i] / n + wd * param[i];
          mq[i] = beta1 * mq[i] + (1 - beta1) * gi;
          vq[i] = beta2 * vq[i] + (1 - beta2) * gi * gi;
          param[i] -= (lr * (mq[i] / c1)) / (Math.sqrt(vq[i] / c2) + 1e-8);
        }
      }
      await options.slicer?.tick();
    }
    lastLoss = lossSum / Math.max(1, order.length);
    options.onEpoch?.(epoch, lastLoss);
  }
  return lastLoss;
}
