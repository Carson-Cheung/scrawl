/**
 * Snaps recognized identifiers to words that already appear in the document.
 * Recognizers are tuned for prose, so code comes back with wrong case and
 * digit/letter mix-ups that the surrounding file can usually settle.
 */

const MAX_RESULTS = 8;
const CASE_COST = 0.25;
const LOOKALIKE_COST = 0.3;
const THRESHOLD_RATIO = 0.35;
const MIN_THRESHOLD = 0.5;

/** Letters and digits that handwriting commonly confuses, compared case-insensitively. */
const LOOKALIKE_GROUPS = ['o0', 'l1i', 's5', 'z2', 'b8', 'g9q'];

const lookalikes = new Set<string>();
for (const group of LOOKALIKE_GROUPS) {
  for (const a of group) {
    for (const b of group) {
      if (a !== b) {
        lookalikes.add(a + b);
      }
    }
  }
}

/** A word set that also remembers how often each word occurs, to break ties. */
export class Vocabulary extends Set<string> {
  readonly counts = new Map<string, number>();

  record(word: string): void {
    this.add(word);
    this.counts.set(word, (this.counts.get(word) ?? 0) + 1);
  }
}

export function buildVocabulary(text: string): Set<string> {
  const vocab = new Vocabulary();
  for (const match of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?/g)) {
    vocab.record(match[0]);
  }
  return vocab;
}

/** Rebuilds the vocabulary only when the document changed. */
export class VocabularyCache {
  private key: string | undefined;
  private version = -1;
  private vocab: Set<string> = new Vocabulary();

  get(key: string, version: number, getText: () => string): Set<string> {
    if (this.key !== key || this.version !== version) {
      this.vocab = buildVocabulary(getText());
      this.key = key;
      this.version = version;
    }
    return this.vocab;
  }
}

function substitutionCost(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la === lb) {
    return CASE_COST;
  }
  return lookalikes.has(la + lb) ? LOOKALIKE_COST : 1;
}

/** Edit distance where case changes and lookalike swaps are cheap; gives up once `limit` is exceeded. */
export function confusionDistance(a: string, b: string, limit = Infinity): number {
  if (Math.abs(a.length - b.length) > limit) {
    return Infinity;
  }
  let prev = new Array<number>(b.length + 1);
  let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) {
    prev[j] = j;
  }
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + substitutionCost(a[i - 1], b[j - 1]));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > limit) {
      return Infinity;
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

const EPSILON = 1e-9;

function closestWord(token: string, vocab: Set<string>): string | undefined {
  const limit = Math.max(MIN_THRESHOLD, THRESHOLD_RATIO * token.length);
  const counts = vocab instanceof Vocabulary ? vocab.counts : undefined;
  let best: string | undefined;
  let bestCost = Infinity;
  for (const word of vocab) {
    const cost = confusionDistance(token, word, limit);
    if (cost > limit + EPSILON) {
      continue;
    }
    if (best === undefined || cost < bestCost - EPSILON) {
      best = word;
      bestCost = cost;
      continue;
    }
    if (Math.abs(cost - bestCost) <= EPSILON) {
      const sameLength = word.length === token.length;
      const bestSameLength = best.length === token.length;
      if (sameLength !== bestSameLength ? sameLength : (counts?.get(word) ?? 1) > (counts?.get(best) ?? 1)) {
        best = word;
      }
    }
  }
  return best;
}

const TOKEN = /[A-Za-z0-9_]+/g;

/** A lone l, I, 1 or i between brackets could be a variable or a stray stroke; leave it alone. */
function isAmbiguousLone(token: string, before: string, after: string): boolean {
  return token.length === 1 && /[lI1i]/.test(token) && /[([{]$/.test(before) && /^[)\]}]/.test(after);
}

function correctOne(candidate: string, vocab: Set<string>, cache: Map<string, string | undefined>): string {
  return candidate.replace(TOKEN, (token, offset: number) => {
    if (vocab.has(token) || /^\d+$/.test(token)) {
      return token;
    }
    if (isAmbiguousLone(token, candidate.slice(0, offset), candidate.slice(offset + token.length))) {
      return token;
    }
    if (!cache.has(token)) {
      cache.set(token, closestWord(token, vocab));
    }
    return cache.get(token) ?? token;
  });
}

export function correctCandidates(candidates: string[], vocab: Set<string>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  };
  if (vocab.size > 0) {
    const cache = new Map<string, string | undefined>();
    for (const candidate of candidates) {
      const corrected = correctOne(candidate, vocab, cache);
      if (corrected !== candidate) {
        push(corrected);
      }
    }
  }
  candidates.forEach(push);
  return result.slice(0, MAX_RESULTS);
}
