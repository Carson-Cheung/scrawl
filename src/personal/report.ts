import { CharSources, ModelJson } from './model';

/** One character in the Accuracy tab. */
export interface AccuracyEntry {
  char: string;
  sources: CharSources;
  /** All samples the model has for the character, whatever their source. */
  samples: number;
  correct: number;
  total: number;
  /** Whether held-out samples were checked; false means too few samples yet. */
  evaluated: boolean;
  /** Every sample came from lines learned from use. */
  useOnly: boolean;
}

const EMPTY: CharSources = { deliberate: 0, practice: 0, use: 0 };

/**
 * Per-character accuracy for every character the model knows. Models saved
 * before sources were recorded only know the deliberate counts, which
 * `deliberate` supplies. Evaluated characters come first, worst first.
 */
export function accuracyReport(
  model: Pick<ModelJson, 'accuracy' | 'samplesPerChar' | 'sourcesPerChar'> | undefined,
  deliberate: ReadonlyMap<string, number>,
): AccuracyEntry[] {
  const known = new Map<string, CharSources>();
  for (const [char, n] of deliberate) {
    known.set(char, { ...EMPTY, deliberate: n });
  }
  if (model?.sourcesPerChar) {
    for (const [char, s] of Object.entries(model.sourcesPerChar)) {
      known.set(char, { ...EMPTY, ...s });
      const fresh = deliberate.get(char);
      // Samples added since the last training are deliberate and not in the model yet.
      if (fresh !== undefined && fresh > s.deliberate) known.get(char)!.deliberate = fresh;
    }
  } else if (model) {
    for (const [char, n] of Object.entries(model.samplesPerChar)) {
      if (!known.has(char)) known.set(char, { ...EMPTY, deliberate: n });
    }
  }
  const perChar = model?.accuracy?.perChar ?? {};
  const entries: AccuracyEntry[] = [];
  for (const [char, sources] of known) {
    const samples = sources.deliberate + sources.practice + sources.use;
    if (samples === 0) continue;
    const { correct, total } = perChar[char] ?? { correct: 0, total: 0 };
    entries.push({
      char,
      sources,
      samples,
      correct,
      total,
      evaluated: total > 0,
      useOnly: sources.use > 0 && sources.deliberate === 0 && sources.practice === 0,
    });
  }
  return entries.sort((a, b) => {
    if (a.evaluated !== b.evaluated) return a.evaluated ? -1 : 1;
    if (a.evaluated) return a.correct / a.total - b.correct / b.total || a.samples - b.samples || (a.char < b.char ? -1 : 1);
    return b.samples - a.samples || (a.char < b.char ? -1 : 1);
  });
}

/** Characters whose held-out accuracy is below the threshold, worst first. */
export function weakCharacters(entries: readonly AccuracyEntry[], threshold: number, limit: number): AccuracyEntry[] {
  return entries
    .filter((e) => e.evaluated && e.correct / e.total < threshold)
    .sort((a, b) => a.correct / a.total - b.correct / b.total || b.total - a.total)
    .slice(0, limit);
}
