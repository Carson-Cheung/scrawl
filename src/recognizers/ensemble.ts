import { Recognition, RecognitionError, RecognitionRequest, Recognizer, ScoredCandidate } from './types';

export type ChildEngineId = 'google' | 'windows' | 'personal';

export interface EngineOutcome {
  id: ChildEngineId;
  candidates: readonly string[];
  scores?: readonly number[];
  reliabilities?: readonly number[];
}

const DEFAULT_MAX_RESULTS = 8;
const DEFAULT_GRACE_MS = 1500;
const RANK_WEIGHTS: Record<ChildEngineId, number> = {
  google: 1.0,
  windows: 0.85,
  personal: 0.85,
};
const RANK_DECAY = 0.55;
const ENSEMBLE_TEMP = 0.55;
const CODE_SYMBOL_RE = /[()\[\]{};:+\-*/<>|=!~^&%]/;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

function isCodeSymbol(text: string): boolean {
  return CODE_SYMBOL_RE.test(text.trim());
}

function softmaxWeights(weights: readonly number[]): number[] {
  const maxW = weights.reduce((a, b) => Math.max(a, b), -Infinity);
  const raw = weights.map((w) => Math.exp((w - maxW) / ENSEMBLE_TEMP));
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((r) => r / (sum > 0 ? sum : 1));
}

function passthroughSingle(outcome: EngineOutcome, maxResults: number): Recognition {
  const hasScores = outcome.scores !== undefined && outcome.scores.length === outcome.candidates.length;
  const candidates: string[] = [];
  const rawScores: number[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < outcome.candidates.length; i++) {
    const text = outcome.candidates[i];
    if (!seen.has(text)) {
      seen.add(text);
      candidates.push(text);
      if (hasScores) {
        rawScores.push(Math.max(0, outcome.scores![i]));
      }
      if (candidates.length >= maxResults) {
        break;
      }
    }
  }
  if (!hasScores || rawScores.length === 0) {
    return { candidates };
  }
  const sum = rawScores.reduce((a, b) => a + b, 0);
  const scores = sum > 0 ? rawScores.map((s) => s / sum) : rawScores.map(() => 1 / rawScores.length);
  return { candidates, scores };
}

/**
 * Fuses candidates across Personal, Google, and Windows recognizers, weighing
 * historical reliability and confidence so high-confidence personal code symbols
 * can beat prose-biased top guesses while uncertain personal guesses yield to
 * cross-engine consensus.
 */
export function combineRecognitions(outcomes: readonly EngineOutcome[], maxResults = DEFAULT_MAX_RESULTS): Recognition {
  const active = outcomes.filter((o) => o.candidates.length > 0);
  if (active.length === 0 || maxResults <= 0) {
    return { candidates: [] };
  }
  if (active.length === 1) {
    return passthroughSingle(active[0], maxResults);
  }

  interface Tally {
    text: string;
    score: number;
    engines: Set<ChildEngineId>;
    strong: Set<ChildEngineId>;
    bestRank: number;
  }

  const stats = new Map<string, Tally>();
  for (const outcome of active) {
    const scoredPersonal =
      outcome.id === 'personal' &&
      outcome.scores !== undefined &&
      outcome.scores.length === outcome.candidates.length;
    const seenInEngine = new Set<string>();

    for (let k = 0; k < outcome.candidates.length; k++) {
      const text = outcome.candidates[k];
      if (seenInEngine.has(text)) {
        continue;
      }
      seenInEngine.add(text);

      let vote: number;
      let isStrong: boolean;
      if (scoredPersonal) {
        const p = clamp01(outcome.scores![k]);
        const rel = clamp01(outcome.reliabilities?.[k] ?? 0.75);
        const relScale = 0.55 + 0.6 * rel;
        vote = (0.55 * p + 1.3 * p * p) * relScale;
        if (isCodeSymbol(text) && p >= 0.8 && rel >= 0.65) {
          vote += 0.55 * p * relScale;
        }
        isStrong = p >= 0.25;
      } else {
        vote = RANK_WEIGHTS[outcome.id] / (1 + RANK_DECAY * k);
        isStrong = k < 3;
      }

      let tally = stats.get(text);
      if (!tally) {
        tally = { text, score: 0, engines: new Set(), strong: new Set(), bestRank: k };
        stats.set(text, tally);
      }
      tally.score += vote;
      tally.engines.add(outcome.id);
      if (isStrong) {
        tally.strong.add(outcome.id);
      }
      if (k < tally.bestRank) {
        tally.bestRank = k;
      }
    }
  }

  for (const tally of stats.values()) {
    if (tally.strong.size >= 3) {
      tally.score += 0.4;
    } else if (tally.strong.size === 2) {
      tally.score += 0.25;
    } else if (tally.engines.size >= 2) {
      tally.score += 0.15;
    }
  }

  const ranked = [...stats.values()].sort(
    (a, b) => b.score - a.score || b.engines.size - a.engines.size || a.bestRank - b.bestRank,
  );
  const selected = ranked.slice(0, maxResults);
  const selectedTexts = new Set(selected.map((e) => e.text));

  // Ensure every active engine's top guess remains visible among the returned candidates.
  const top1Texts: string[] = [];
  const top1Set = new Set<string>();
  for (const outcome of active) {
    const first = outcome.candidates[0];
    if (!top1Set.has(first)) {
      top1Set.add(first);
      top1Texts.push(first);
    }
  }
  if (maxResults >= top1Texts.length) {
    for (const first of top1Texts) {
      if (selectedTexts.has(first)) {
        continue;
      }
      const tally = stats.get(first);
      if (!tally) {
        continue;
      }
      if (selected.length < maxResults) {
        selected.push(tally);
        selectedTexts.add(first);
      } else {
        for (let i = selected.length - 1; i >= 0; i--) {
          if (!top1Set.has(selected[i].text)) {
            selectedTexts.delete(selected[i].text);
            selected[i] = tally;
            selectedTexts.add(first);
            break;
          }
        }
      }
    }
    selected.sort((a, b) => b.score - a.score || b.engines.size - a.engines.size || a.bestRank - b.bestRank);
  }

  return {
    candidates: selected.map((e) => e.text),
    scores: softmaxWeights(selected.map((e) => e.score)),
  };
}

function neutralDecayScores(count: number): number[] {
  const weights = Array.from({ length: count }, (_, i) => Math.exp(-i));
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map((w) => w / (sum > 0 ? sum : 1));
}

async function runChild(engine: Recognizer, request: RecognitionRequest, signal: AbortSignal): Promise<EngineOutcome> {
  const childId = engine.id as ChildEngineId;
  if (engine.recognizeScored) {
    const scored = await engine.recognizeScored(request, signal);
    const reliabilities = scored.map((c) => c.reliability);
    return {
      id: childId,
      candidates: scored.map((c) => c.text),
      scores: scored.map((c) => c.score),
      ...(reliabilities.some((r) => r !== undefined)
        ? { reliabilities: reliabilities.map((r) => r ?? 0.75) }
        : {}),
    };
  }
  return {
    id: childId,
    candidates: await engine.recognize(request, signal),
  };
}

/**
 * Runs multiple recognizers in parallel, waiting briefly after the first
 * result so slower engines can contribute without blocking on stalled ones.
 */
export function createEnsembleRecognizer(
  engines: readonly Recognizer[],
  options: { graceMs?: number } = {},
): Recognizer {
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;

  async function recognizeScored(request: RecognitionRequest, signal?: AbortSignal): Promise<ScoredCandidate[]> {
    if (engines.length === 0 || request.strokes.length === 0 || signal?.aborted) {
      return [];
    }

    const controllers = engines.map(() => new AbortController());
    let graceTimer: NodeJS.Timeout | undefined;
    let settled = false;

    const abortAll = () => {
      for (const c of controllers) {
        c.abort();
      }
    };
    signal?.addEventListener('abort', abortAll, { once: true });

    const startGrace = () => {
      if (graceTimer !== undefined || settled) {
        return;
      }
      graceTimer = setTimeout(abortAll, graceMs);
    };

    try {
      const results = await Promise.allSettled(
        engines.map((engine, i) =>
          runChild(engine, request, controllers[i].signal).then((outcome) => {
            if (outcome.candidates.length > 0) {
              startGrace();
            }
            return outcome;
          }),
        ),
      );
      settled = true;

      if (signal?.aborted) {
        return [];
      }

      const outcomes: EngineOutcome[] = [];
      let firstError: RecognitionError | undefined;
      let rejectedCount = 0;

      for (const res of results) {
        if (res.status === 'fulfilled') {
          if (res.value.candidates.length > 0) {
            outcomes.push(res.value);
          }
        } else {
          rejectedCount++;
          if (!firstError && res.reason instanceof RecognitionError) {
            firstError = res.reason;
          }
        }
      }

      if (outcomes.length === 0) {
        if (rejectedCount > 0) {
          throw firstError ?? new RecognitionError('No handwriting engine could recognize this drawing.');
        }
        return [];
      }

      const combined = combineRecognitions(outcomes);
      const scores = combined.scores ?? neutralDecayScores(combined.candidates.length);
      return combined.candidates.map((text, i) => ({ text, score: scores[i] }));
    } finally {
      settled = true;
      if (graceTimer !== undefined) {
        clearTimeout(graceTimer);
      }
      signal?.removeEventListener('abort', abortAll);
    }
  }

  return {
    id: 'auto',
    async recognize(request: RecognitionRequest, signal?: AbortSignal): Promise<string[]> {
      return (await recognizeScored(request, signal)).map((c) => c.text);
    },
    recognizeScored,
    dispose(): void {
      for (const engine of engines) {
        engine.dispose();
      }
    },
  };
}
