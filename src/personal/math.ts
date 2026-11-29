/** Small numeric helpers shared by the personal engine. */

export type Rng = () => number;

/** Seeded generator (mulberry32) so training and tests are reproducible. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rng: Rng): number {
  const u = Math.max(rng(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

export function uniform(rng: Rng, lo: number, hi: number): number {
  return lo + (hi - lo) * rng();
}

export function shuffle<T>(items: T[], rng: Rng): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) {
    return NaN;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function median(values: readonly number[]): number {
  return quantile(values, 0.5);
}

export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/** Rounds for storage; full double precision only bloats the JSON files. */
export function roundTo(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/**
 * Lets long loops give the event loop a turn every `sliceMs`, so training never
 * freezes the extension host, and stops them when the signal fires.
 */
export class Slicer {
  private start = Date.now();

  constructor(
    private readonly sliceMs = 30,
    private readonly signal?: AbortSignal,
  ) {}

  async tick(): Promise<void> {
    if (this.signal?.aborted) {
      throw new Error('Training was cancelled.');
    }
    if (Date.now() - this.start >= this.sliceMs) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      this.start = Date.now();
      if (this.signal?.aborted) {
        throw new Error('Training was cancelled.');
      }
    }
  }
}
