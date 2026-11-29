/**
 * Turns recognizer output into code that fits the document it goes into.
 * Recognizers are tuned for prose, so code comes back with wrong case,
 * digit/letter mix-ups and punctuation read as letters (or the reverse).
 * Each candidate is searched over lookalike readings, and every reading is
 * scored against the words of the file, the file's own punctuation habits
 * and the brackets left open before the insertion point.
 */

import { languageKeywords } from './keywords';

const MAX_RESULTS = 8;
const MAX_CORRECTIONS = 3;
/** Further corrections are listed only when they score nearly as well as the best one. */
const CORRECTION_MARGIN = 0.25;
const CASE_COST = 0.25;
const LOOKALIKE_COST = 0.3;
const THRESHOLD_RATIO = 0.35;
const MIN_THRESHOLD = 0.5;

/** How much of the text before the insertion point is used to judge brackets. Stays local. */
export const CORRECTION_CONTEXT_LENGTH = 400;

// Search bounds: keep the work per candidate small and predictable.
const BEAM_WIDTH = 50;
const MAX_SEARCH_LENGTH = 40;
const FINAL_READINGS = 6;
/** Nearest-word scans per call; results are cached per vocabulary, so repeats are free. */
const MAX_LOOKUPS = 8;

// Reading scores, in rough units of "one unlikely edit".
// Unknown words cost more when longer, so merging two of them into one gains nothing.
const UNKNOWN_BASE = 0.15;
const UNKNOWN_PER_CHAR = 0.05;
/**
 * Letters that were not written as letters (a dropped space joining two words, or
 * punctuation read as a letter) are only worth it when the result is a document word.
 */
const INVENTED_COST = 1;
const KNOWN_NUMBER_REWARD = 0.3;
/** A number on its own is ordinary code; reading it as a one-letter name needs more evidence. */
const DIGIT_TO_LETTER_COST = 0.4;
const MISMATCH_COST = 0.8;
const CLOSE_REWARD = 0.4;
const UNCLOSED_COST = 0.15;
const RANK_COST = 0.1;
const VOTE_REWARD = 0.15;
const MODEL_WEIGHT = 0.35;
/** Class symbols of document text needed before its punctuation habits are fully trusted. */
const MODEL_CONFIDENT_SIZE = 200;
/** Largest effect, in nats, one symbol's fit can have. */
const MODEL_CLAMP = 1.5;
const EPSILON = 1e-9;

/** Letters and digits that handwriting commonly confuses, compared case-insensitively. */
const LOOKALIKE_GROUPS = ['o0', 'l1i', 's5', 'z2', 'b8', 'g9q'];

// Per-character tables for ASCII, because the distance runs for many words per lookup.
const lowerCode = new Uint8Array(128);
/** Maps a character to a code shared by its other case and its lookalikes. */
const canonical = new Uint8Array(128);
for (let c = 0; c < 128; c++) {
  lowerCode[c] = String.fromCharCode(c).toLowerCase().charCodeAt(0);
  canonical[c] = lowerCode[c];
}
for (const group of LOOKALIKE_GROUPS) {
  for (const ch of group) {
    canonical[ch.charCodeAt(0)] = group.charCodeAt(0);
    canonical[ch.toUpperCase().charCodeAt(0)] = group.charCodeAt(0);
  }
}

/** Glyphs an English-trained recognizer swaps for one another when the writing is code. */
const SWAPS: Array<[string, string, number]> = [
  ['C', '(', 0.4],
  ['c', '(', 0.4],
  [',', '.', 0.15],
  [')', ']', 0.3],
  [')', 'J', 0.5],
  [']', 'J', 0.5],
  ['{', '(', 0.4],
  ['}', ')', 0.4],
  ['[', '(', 0.3],
  ['[', 'L', 0.5],
  ['S', '5', 0.3],
  ['s', '5', 0.3],
  ['O', '0', 0.3],
  ['o', '0', 0.3],
  ['l', '1', 0.3],
  ['I', '1', 0.3],
  ['i', '1', 0.4],
  ['l', 'I', 0.3],
  ['l', '|', 0.35],
  ['I', '|', 0.35],
  ['1', '|', 0.35],
  ['_', '-', 0.3],
  [':', ';', 0.3],
  ["'", ',', 0.4],
  ['"', "''", 0.3],
  ['z', '2', 0.4],
  ['Z', '2', 0.4],
  ['b', '8', 0.4],
  ['B', '8', 0.4],
  ['g', '9', 0.4],
  ['q', '9', 0.4],
  ['t', '+', 0.35],
  ['x', '*', 0.35],
  ['v', '/', 0.4],
  ['c', '<', 0.35],
  ['C', '<', 0.4],
  ['(', '<', 0.35],
  [')', '>', 0.35],
  ['7', '>', 0.4],
  ['u', 'n', 0.35],
  ['r', 'v', 0.35],
  ['=', '-', 0.35],
];

/** Characters that are often stray strokes or wrongly split words. */
const DELETE_COST: Record<string, number> = { '.': 0.5, "'": 0.6, ' ': 0.4 };

const swapsFrom = new Map<string, Array<[string, number]>>();
for (const [a, b, cost] of SWAPS) {
  for (const [from, to] of [
    [a, b],
    [b, a],
  ]) {
    const list = swapsFrom.get(from) ?? [];
    list.push([to, cost]);
    swapsFrom.set(from, list);
  }
}

const OPENERS = '([{';
const CLOSER_OF: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

const BINARY_OPS = new Set(['+', '*', '/', '<', '>', '|']);
const INFIX_OPS = new Set(['+', '*', '/', '<', '>']);
const AMBIGUOUS_INFIX_CHARS = new Set(['t', 'x', 'v', 'c', '7']);
const INSIDE_WORD_SWAPPED_OP_PENALTY = 2.5;
const INSIDE_WORD_RAW_OP_PENALTY = 0.8;
const DANGLING_OP_SWAP_PENALTY = 1.0;
const BRACKET_TO_OP_PENALTY = 0.8;
const INFIX_LETTER_PENALTY = 1.0;
const INFIX_OP_REWARD = 0.45;
const POST_MODEL_CLASSES = 3;

const LEFT_NON_OPERAND_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'yield',
  'await',
  'typeof',
  'delete',
  'void',
  'new',
  'in',
  'of',
  'is',
  'not',
  'and',
  'or',
  'int',
  'float',
  'double',
  'char',
  'long',
  'short',
  'bool',
  'boolean',
  'var',
  'let',
  'const',
  'val',
  'def',
  'fn',
  'func',
  'function',
  'class',
  'struct',
  'enum',
  'import',
  'from',
  'export',
  'package',
  'else',
  'elif',
  'if',
  'while',
  'for',
  'do',
]);

const RIGHT_NON_OPERAND_KEYWORDS = new Set(['in', 'of', 'is', 'then', 'do', 'else', 'and', 'or', 'as']);

function isAlnum(ch: string): boolean {
  if (ch.length !== 1) {
    return false;
  }
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95;
}

function isLetter(ch: string): boolean {
  if (ch.length !== 1) {
    return false;
  }
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function isDigit(ch: string): boolean {
  if (ch.length !== 1) {
    return false;
  }
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

/**
 * Character classes for the punctuation model. Letters collapse into one class
 * so that the model learns shapes like `a(a, a)` rather than spellings.
 */
function classOf(ch: string, inIdentifier: boolean): string {
  if (isLetter(ch)) {
    return 'a';
  }
  if (isDigit(ch)) {
    return inIdentifier ? 'a' : '0';
  }
  if (ch === ' ' || ch === '\t') {
    return ' ';
  }
  return ch === '\r' ? '\n' : ch;
}

function collapses(last: string, cls: string): boolean {
  return (cls === last && (cls === 'a' || cls === '0' || cls === ' ' || cls === '\n')) || (cls === ' ' && last === '\n');
}

/** Interpolated trigram model over character classes, learned from the document. */
export class ClassModel {
  private readonly tri = new Map<string, number>();
  private readonly bi = new Map<string, number>();
  private readonly uni = new Map<string, number>();
  private readonly ctx2 = new Map<string, number>();
  private readonly ctx1 = new Map<string, number>();
  private total = 0;
  private readonly memo = new Map<string, number>();

  /**
   * Average cost of one class in the document. Costs are reported relative to it,
   * otherwise readings with fewer symbols (punctuation read as letters) always win.
   */
  private readonly baseline: number;

  constructor(text: string) {
    const sequence = classSequence(text, '\n');
    let ctx = '\n\n';
    for (const cls of sequence) {
      bump(this.tri, ctx + cls);
      bump(this.ctx2, ctx);
      bump(this.bi, ctx[1] + cls);
      bump(this.ctx1, ctx[1]);
      bump(this.uni, cls);
      this.total++;
      ctx = ctx[1] + cls;
    }
    let sum = 0;
    ctx = '\n\n';
    for (const cls of sequence) {
      sum += this.rawCost(ctx, cls);
      ctx = ctx[1] + cls;
    }
    this.baseline = sequence.length > 0 ? sum / sequence.length : 0;
    this.confidence = Math.min(1, sequence.length / MODEL_CONFIDENT_SIZE);
  }

  /** A few lines say little about a file's habits, so small documents count for less. */
  private readonly confidence: number;

  /** How much less likely than an average symbol `cls` is after the two classes in `ctx`. */
  cost(ctx: string, cls: string): number {
    const relative = this.rawCost(ctx, cls) - this.baseline;
    // Clamped so that a habit of the file nudges a choice but never outweighs the words.
    return Math.max(-MODEL_CLAMP, Math.min(MODEL_CLAMP, relative)) * this.confidence;
  }

  /** Negative log probability of class `cls` after the two classes in `ctx`. */
  private rawCost(ctx: string, cls: string): number {
    const key = ctx + cls;
    let value = this.memo.get(key);
    if (value === undefined) {
      const kinds = this.uni.size + 1;
      const p1 = ((this.uni.get(cls) ?? 0) + 0.5) / (this.total + 0.5 * kinds);
      const p2 = ((this.bi.get(ctx[1] + cls) ?? 0) + 2 * p1) / ((this.ctx1.get(ctx[1]) ?? 0) + 2);
      const p3 = ((this.tri.get(key) ?? 0) + 2 * p2) / ((this.ctx2.get(ctx) ?? 0) + 2);
      value = -Math.log(p3);
      this.memo.set(key, value);
    }
    return value;
  }
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function classSequence(text: string, start: string): string[] {
  const out: string[] = [];
  let last = start;
  let inIdentifier = false;
  for (const ch of text) {
    const cls = classOf(ch, inIdentifier);
    inIdentifier = cls === 'a';
    if (!collapses(last, cls)) {
      out.push(cls);
      last = cls;
    }
  }
  return out;
}

/** A word set that also remembers how often each word occurs, and how the file is punctuated. */
export class Vocabulary extends Set<string> {
  readonly counts = new Map<string, number>();
  model: ClassModel | undefined;
  /** True when the file mostly writes `a, b` rather than `a,b`. */
  commaSpace = false;

  record(word: string): void {
    this.add(word);
    this.counts.set(word, (this.counts.get(word) ?? 0) + 1);
  }
}

export function buildVocabulary(text: string, languageId?: string): Vocabulary {
  const vocab = new Vocabulary();
  for (const match of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?/g)) {
    vocab.record(match[0]);
  }
  for (const kw of languageKeywords(languageId)) {
    // Keywords do not bump `counts`, so words already in the document win ties.
    vocab.add(kw);
  }
  if (text.length > 0) {
    vocab.model = new ClassModel(text);
  }
  const spaced = text.match(/,[ \t]/g)?.length ?? 0;
  const tight = text.match(/,[^\s]/g)?.length ?? 0;
  vocab.commaSpace = spaced > tight;
  return vocab;
}

/** Rebuilds the vocabulary only when the document or language changed. */
export class VocabularyCache {
  private key: string | undefined;
  private version = -1;
  private languageId: string | undefined;
  private vocab: Vocabulary = new Vocabulary();

  get(key: string, version: number, getText: () => string, languageId?: string): Vocabulary {
    if (this.key !== key || this.version !== version || this.languageId !== languageId) {
      this.vocab = buildVocabulary(getText(), languageId);
      this.key = key;
      this.version = version;
      this.languageId = languageId;
    }
    return this.vocab;
  }
}

function substitutionCost(a: number, b: number): number {
  if (a === b) {
    return 0;
  }
  if (a < 128 && b < 128) {
    if (lowerCode[a] === lowerCode[b]) {
      return CASE_COST;
    }
    return canonical[a] === canonical[b] ? LOOKALIKE_COST : 1;
  }
  return String.fromCharCode(a).toLowerCase() === String.fromCharCode(b).toLowerCase() ? CASE_COST : 1;
}

let rowA = new Float64Array(64);
let rowB = new Float64Array(64);

/** Edit distance where case changes and lookalike swaps are cheap; gives up once `limit` is exceeded. */
export function confusionDistance(a: string, b: string, limit = Infinity): number {
  if (Math.abs(a.length - b.length) > limit) {
    return Infinity;
  }
  if (rowA.length <= b.length) {
    rowA = new Float64Array(b.length + 1);
    rowB = new Float64Array(b.length + 1);
  }
  let prev = rowA;
  let cur = rowB;
  for (let j = 0; j <= b.length; j++) {
    prev[j] = j;
  }
  for (let i = 1; i <= a.length; i++) {
    const ca = a.charCodeAt(i - 1);
    cur[0] = i;
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const value = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + substitutionCost(ca, b.charCodeAt(j - 1)));
      cur[j] = value;
      if (value < rowMin) {
        rowMin = value;
      }
    }
    if (rowMin > limit) {
      return Infinity;
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

interface Match {
  word: string;
  cost: number;
}

function canonicalCodes(word: string): Uint8Array {
  const codes = new Uint8Array(word.length);
  for (let i = 0; i < word.length; i++) {
    const c = word.charCodeAt(i);
    codes[i] = c < 128 ? canonical[c] : 0;
  }
  return codes;
}

const tally = new Int16Array(128);

/**
 * Characters of `word` and `token` left unpaired after matching equal canonical codes.
 * Each needs an edit costing at least 1, so this bounds the confusion distance from below
 * and lets most of the vocabulary be skipped without running the full distance.
 */
function unpairedBound(token: Uint8Array, word: Uint8Array): number {
  for (const c of token) {
    tally[c]++;
  }
  let extraWord = 0;
  for (const c of word) {
    if (tally[c] > 0) {
      tally[c]--;
    } else {
      extraWord++;
    }
  }
  let extraToken = 0;
  for (const c of token) {
    if (tally[c] > 0) {
      tally[c]--;
      extraToken++;
    }
  }
  return Math.max(extraWord, extraToken);
}

function closestWord(token: string, vocab: Set<string>, index: Index): Match | undefined {
  const limit = Math.max(MIN_THRESHOLD, THRESHOLD_RATIO * token.length);
  const counts = vocab instanceof Vocabulary ? vocab.counts : undefined;
  const tokenCodes = canonicalCodes(token);
  let best: string | undefined;
  let bestCost = Infinity;
  for (const [word, codes] of index.canonical) {
    if (Math.abs(word.length - token.length) > limit || unpairedBound(tokenCodes, codes) > limit) {
      continue;
    }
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
  return best === undefined ? undefined : { word: best, cost: bestCost };
}

/** Lookup structures derived from a vocabulary, built once per vocabulary. */
interface Index {
  byLower: Map<string, string>;
  sortedLower: string[];
  canonical: Array<[string, Uint8Array]>;
  closest: Map<string, Match | undefined>;
}

const indexes = new WeakMap<Set<string>, Index>();

function indexFor(vocab: Set<string>): Index {
  let index = indexes.get(vocab);
  if (!index) {
    const counts = vocab instanceof Vocabulary ? vocab.counts : undefined;
    const byLower = new Map<string, string>();
    for (const word of vocab) {
      const lower = word.toLowerCase();
      const seen = byLower.get(lower);
      if (seen === undefined || (counts?.get(word) ?? 1) > (counts?.get(seen) ?? 1)) {
        byLower.set(lower, word);
      }
    }
    index = {
      byLower,
      sortedLower: [...byLower.keys()].sort(),
      canonical: [...vocab].map((word) => [word, canonicalCodes(word)]),
      closest: new Map(),
    };
    indexes.set(vocab, index);
  }
  return index;
}

function isPrefixIn(list: string[], prefix: string): boolean {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < prefix) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo < list.length && list[lo].startsWith(prefix);
}

function isVocabPrefix(index: Index, prefix: string, hints?: Index): boolean {
  return isPrefixIn(index.sortedLower, prefix) || (hints !== undefined && isPrefixIn(hints.sortedLower, prefix));
}

/** Longer exact matches are stronger evidence; single letters match by accident often. */
function reward(word: string): number {
  return 0.25 + 0.25 * Math.min(word.length, 6);
}

const MAX_REWARD = reward('xxxxxx');

function unknownCost(token: string): number {
  return UNKNOWN_BASE + UNKNOWN_PER_CHAR * token.length;
}

/** A word to rewrite once the search is done; `word` is unset until the nearest match is looked up. */
interface Fix {
  start: number;
  text: string;
  word: string | undefined;
  invented?: boolean;
  reward?: number;
  next: Fix | undefined;
}

/** Provenance of a binary operator emitted into `State.out`. */
type OpKind = 'fromLetter' | 'fromDigit' | 'fromBracket' | 'raw';

interface OpMark {
  pos: number;
  kind: OpKind;
  next: OpMark | undefined;
}

interface State {
  out: string;
  cost: number;
  model: number;
  subs: number;
  ctx: string;
  stack: string;
  own: number;
  tok: string;
  tokStart: number;
  guard: boolean;
  /** The current word was joined across a dropped space or has a letter read from punctuation. */
  invented: boolean;
  /** The current word contains a letter that was recognized as a digit. */
  fromDigit: boolean;
  /** A space was just dropped, so the next letter continues the current word. */
  joining: boolean;
  fixes: Fix | undefined;
  opMarks: OpMark | undefined;
  leadCost: number;
  trailStart: number;
  trailEnd: number;
  trailCost: number;
  /** Search order: score so far plus a guess for the unfinished word. */
  key: number;
}

const MAX_HINT_INDEX = 150;
const HINT_ID = /^[A-Za-z_][A-Za-z0-9_]*$/;

function buildHintIndex(hints: Iterable<string>, vocab: Set<string>): { set: Set<string>; index: Index } | undefined {
  const set = new Set<string>();
  const byLower = new Map<string, string>();
  const canonicalList: Array<[string, Uint8Array]> = [];
  for (const raw of hints) {
    if (!HINT_ID.test(raw) || vocab.has(raw) || set.has(raw)) {
      continue;
    }
    set.add(raw);
    const lower = raw.toLowerCase();
    if (!byLower.has(lower)) {
      byLower.set(lower, raw);
    }
    canonicalList.push([raw, canonicalCodes(raw)]);
    if (set.size >= MAX_HINT_INDEX) {
      break;
    }
  }
  if (set.size === 0) {
    return undefined;
  }
  return {
    set,
    index: {
      byLower,
      sortedLower: [...byLower.keys()].sort(),
      canonical: canonicalList,
      closest: new Map(),
    },
  };
}

interface Search {
  vocab: Set<string>;
  index: Index;
  hintSet: Set<string> | undefined;
  hintIndex: Index | undefined;
  model: ClassModel | undefined;
  /** Vocabulary scans still allowed in this call. */
  lookups: number;
  commaSpace: boolean;
  preTail: string;
  post: string;
  postHead: string;
  preFrag: string;
  postFrag: string;
  postClosers: string;
}

function recordTokenCost(s: State, tokLen: number, delta: number): void {
  s.cost += delta;
  if (s.tokStart === 0) {
    s.leadCost = delta;
  }
  s.trailStart = s.tokStart;
  s.trailEnd = s.tokStart + tokLen;
  s.trailCost = delta;
}

function finishToken(s: State, q: Search): void {
  const tok = s.tok;
  s.tok = '';
  if (s.guard && tok.length === 1) {
    recordTokenCost(s, tok.length, 0);
    return;
  }
  if (/^\d+$/.test(tok)) {
    const delta = q.vocab.has(tok) ? -KNOWN_NUMBER_REWARD : 0;
    recordTokenCost(s, tok.length, delta);
    return;
  }
  let delta = s.fromDigit && tok.length === 1 ? DIGIT_TO_LETTER_COST : 0;
  if (q.vocab.has(tok) || q.hintSet?.has(tok)) {
    delta -= reward(tok);
    recordTokenCost(s, tok.length, delta);
    return;
  }
  const lower = tok.toLowerCase();
  const word = q.index.byLower.get(lower) ?? q.hintIndex?.byLower.get(lower);
  if (word !== undefined) {
    delta += confusionDistance(tok, word) - reward(word);
    s.fixes = { start: s.tokStart, text: tok, word, next: s.fixes };
    recordTokenCost(s, tok.length, delta);
    return;
  }
  delta += unknownCost(tok) + (s.invented ? INVENTED_COST : 0);
  s.fixes = { start: s.tokStart, text: tok, word: undefined, invented: s.invented || undefined, next: s.fixes };
  recordTokenCost(s, tok.length, delta);
}

/** Where an emitted character came from: kept raw, or swapped from a digit, letter, bracket or mark. */
type Origin = 'raw' | 'digit' | 'letter' | 'bracket' | 'mark' | undefined;

function emit(s: State, ch: string, guarded: boolean, q: Search, origin: Origin = undefined): void {
  const alnum = isAlnum(ch);
  const cls = classOf(ch, s.tok !== '' && !/^\d/.test(s.tok));
  if (alnum) {
    if (s.tok === '') {
      s.tokStart = s.out.length;
      s.guard = false;
      s.invented = false;
      s.fromDigit = false;
    } else if (s.joining) {
      s.invented = true;
    }
    s.tok += ch;
    s.guard ||= guarded;
    s.fromDigit ||= origin === 'digit';
    s.invented ||= origin === 'mark' || origin === 'bracket';
  } else if (s.tok !== '') {
    finishToken(s, q);
  }
  s.joining = false;
  if (BINARY_OPS.has(ch) && (origin === 'letter' || origin === 'digit' || origin === 'bracket' || origin === 'raw')) {
    const kind: OpKind =
      origin === 'letter'
        ? 'fromLetter'
        : origin === 'digit'
          ? 'fromDigit'
          : origin === 'bracket'
            ? 'fromBracket'
            : 'raw';
    s.opMarks = { pos: s.out.length, kind, next: s.opMarks };
  }
  if (q.model && q.commaSpace && cls !== ' ' && cls !== '\n' && s.out.endsWith(',')) {
    // The space is added when the reading is written out, so judge the reading with it.
    s.model += q.model.cost(s.ctx, ' ');
    s.ctx = s.ctx[1] + ' ';
  }
  if (q.model && !collapses(s.ctx[1], cls)) {
    s.model += q.model.cost(s.ctx, cls);
    s.ctx = s.ctx[1] + cls;
  }
  if (OPENERS.includes(ch)) {
    s.stack += ch;
    s.own++;
  } else if (CLOSER_OF[ch]) {
    if (s.stack.endsWith(CLOSER_OF[ch])) {
      s.stack = s.stack.slice(0, -1);
      if (s.own > 0) {
        s.own--;
      } else {
        s.cost -= CLOSE_REWARD;
      }
    } else {
      s.cost += MISMATCH_COST;
    }
  }
  s.out += ch;
}

function clone(s: State): State {
  return { ...s };
}

/** Brackets still open at the end of `text`, ignoring ones that were closed. */
function openBrackets(text: string): string {
  let stack = '';
  for (const ch of text) {
    if (OPENERS.includes(ch)) {
      stack += ch;
    } else if (CLOSER_OF[ch]) {
      stack = stack.endsWith(CLOSER_OF[ch]) ? stack.slice(0, -1) : '';
    }
  }
  return stack.slice(-20);
}

/** Closing brackets in `text` that are not matched by an earlier opener inside `text`. */
function unmatchedClosers(text: string): string {
  let stack = '';
  let unmatched = '';
  for (const ch of text) {
    if (OPENERS.includes(ch)) {
      stack += ch;
    } else if (CLOSER_OF[ch]) {
      if (stack.endsWith(CLOSER_OF[ch])) {
        stack = stack.slice(0, -1);
      } else {
        stack = '';
        unmatched += ch;
      }
    }
  }
  return unmatched.slice(0, 20);
}

function startState(preContext: string): State {
  const classes = classSequence(preContext, '\n');
  const ctx = ('\n\n' + classes.slice(-2).join('')).slice(-2);
  return {
    out: '',
    cost: 0,
    model: 0,
    subs: 0,
    ctx,
    stack: openBrackets(preContext),
    own: 0,
    tok: '',
    tokStart: 0,
    guard: false,
    invented: false,
    fromDigit: false,
    joining: false,
    fixes: undefined,
    opMarks: undefined,
    leadCost: 0,
    trailStart: 0,
    trailEnd: 0,
    trailCost: 0,
    key: 0,
  };
}

function identifierBefore(text: string, pos: number): string {
  let start = pos;
  while (start > 0 && isAlnum(text[start - 1])) {
    start--;
  }
  return text.slice(start, pos);
}

function identifierAfter(text: string, pos: number): string {
  let end = pos + 1;
  while (end < text.length && isAlnum(text[end])) {
    end++;
  }
  return text.slice(pos + 1, end);
}

function isKnownIdent(word: string, q: Search): boolean {
  if (q.vocab.has(word) || q.hintSet?.has(word)) {
    return true;
  }
  const lower = word.toLowerCase();
  return q.index.byLower.has(lower) || q.hintIndex?.byLower.has(lower) === true;
}

/** True when `full[pos]` is a single token surrounded by spaces between two operands. */
function isInfixPosition(full: string, pos: number): boolean {
  if (pos <= 0 || pos >= full.length - 1) {
    return false;
  }
  if ((full[pos - 1] !== ' ' && full[pos - 1] !== '\t') || (full[pos + 1] !== ' ' && full[pos + 1] !== '\t')) {
    return false;
  }
  let leftEnd = pos - 1;
  while (leftEnd >= 0 && (full[leftEnd] === ' ' || full[leftEnd] === '\t')) {
    leftEnd--;
  }
  if (leftEnd < 0 || !/[A-Za-z0-9_)\]]/.test(full[leftEnd])) {
    return false;
  }
  if (isAlnum(full[leftEnd])) {
    const leftWord = identifierBefore(full, leftEnd + 1);
    if (LEFT_NON_OPERAND_KEYWORDS.has(leftWord)) {
      return false;
    }
  }
  let rightStart = pos + 1;
  while (rightStart < full.length && (full[rightStart] === ' ' || full[rightStart] === '\t')) {
    rightStart++;
  }
  if (rightStart >= full.length || !/[A-Za-z0-9_(]/.test(full[rightStart])) {
    return false;
  }
  if (isLetter(full[rightStart])) {
    const rightWord = identifierAfter(full, rightStart - 1);
    if (RIGHT_NON_OPERAND_KEYWORDS.has(rightWord)) {
      return false;
    }
  }
  return true;
}

function opMarkAt(marks: OpMark | undefined, pos: number): OpMark | undefined {
  for (let m = marks; m; m = m.next) {
    if (m.pos === pos) {
      return m;
    }
  }
  return undefined;
}

function applyOperatorRules(done: State, q: Search): void {
  const out = done.out;
  if (out.length === 0) {
    return;
  }
  let full: string | undefined;
  const offset = q.preTail.length;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    const isOp = BINARY_OPS.has(ch);
    if (!isOp && !AMBIGUOUS_INFIX_CHARS.has(ch)) {
      continue;
    }
    if (full === undefined) {
      full = q.preTail + out + q.postHead;
    }
    const pos = offset + j;
    const mark = isOp ? opMarkAt(done.opMarks, j) : undefined;
    const betweenLetters = isOp && isLetter(full[pos - 1] ?? '') && isLetter(full[pos + 1] ?? '');
    if (mark && betweenLetters) {
      const leftWord = identifierBefore(full, pos);
      const rightWord = identifierAfter(full, pos);
      if (!isKnownIdent(leftWord, q) || !isKnownIdent(rightWord, q)) {
        if (mark.kind === 'fromLetter') {
          done.cost += INSIDE_WORD_SWAPPED_OP_PENALTY;
        } else if (mark.kind === 'raw') {
          done.cost += INSIDE_WORD_RAW_OP_PENALTY;
        }
      }
    }
    if (isInfixPosition(full, pos)) {
      if (AMBIGUOUS_INFIX_CHARS.has(ch)) {
        done.cost += INFIX_LETTER_PENALTY;
      } else if (INFIX_OPS.has(ch)) {
        done.cost -= INFIX_OP_REWARD;
      }
    } else if (mark?.kind === 'fromBracket') {
      done.cost += BRACKET_TO_OP_PENALTY;
    } else if (!betweenLetters && (mark?.kind === 'fromLetter' || mark?.kind === 'fromDigit')) {
      done.cost += DANGLING_OP_SWAP_PENALTY;
    }
  }
}

function applyPostContextModel(done: State, q: Search): void {
  if (!q.model || q.post === '') {
    return;
  }
  let ctx = done.ctx;
  let inIdentifier = ctx[1] === 'a';
  let scored = 0;
  for (const ch of q.post) {
    const cls = classOf(ch, inIdentifier);
    inIdentifier = cls === 'a';
    if (!collapses(ctx[1], cls)) {
      done.model += q.model.cost(ctx, cls);
      ctx = ctx[1] + cls;
      scored++;
      if (scored >= POST_MODEL_CLASSES) {
        break;
      }
    }
  }
}

function applyPostContextBrackets(done: State, q: Search): void {
  for (const ch of q.postClosers) {
    if (done.stack.endsWith(CLOSER_OF[ch])) {
      done.stack = done.stack.slice(0, -1);
      if (done.own > 0) {
        done.own--;
      } else {
        done.cost -= CLOSE_REWARD;
      }
    } else {
      done.cost += MISMATCH_COST;
    }
  }
}

function withoutFixAt(fixes: Fix | undefined, start: number, replacement?: Fix): Fix | undefined {
  if (!fixes) {
    return replacement;
  }
  if (fixes.start === start) {
    return replacement ? { ...replacement, next: fixes.next } : fixes.next;
  }
  const rest = withoutFixAt(fixes.next, start, replacement);
  if (rest === fixes.next) {
    return fixes;
  }
  return { ...fixes, next: rest };
}

function joinBoundaryToken(
  done: State,
  start: number,
  text: string,
  oldCost: number,
  preFrag: string,
  postFrag: string,
  q: Search,
): void {
  const joined = preFrag + text + postFrag;
  if (/^\d+$/.test(joined)) {
    if (q.vocab.has(joined)) {
      done.cost += -KNOWN_NUMBER_REWARD - oldCost;
      done.fixes = withoutFixAt(done.fixes, start);
    }
    return;
  }
  if (q.vocab.has(joined) || q.hintSet?.has(joined)) {
    done.cost += -reward(joined) - oldCost;
    done.fixes = withoutFixAt(done.fixes, start);
    return;
  }
  const lower = joined.toLowerCase();
  const word = q.index.byLower.get(lower) ?? q.hintIndex?.byLower.get(lower);
  if (word !== undefined && word.startsWith(preFrag) && word.endsWith(postFrag)) {
    const mid = word.slice(preFrag.length, word.length - postFrag.length);
    const fix: Fix = { start, text, word: mid, reward: reward(word), next: undefined };
    done.cost += confusionDistance(text, mid) - reward(word) - oldCost;
    done.fixes = withoutFixAt(done.fixes, start, fix);
  }
}

function applyBoundaryWordJoining(done: State, q: Search): void {
  if ((q.preFrag === '' && q.postFrag === '') || done.out === '') {
    return;
  }
  const leadMatch = /^[A-Za-z0-9_]+/.exec(done.out);
  const trailMatch = /[A-Za-z0-9_]+$/.exec(done.out);
  if (leadMatch && trailMatch && leadMatch[0].length === done.out.length) {
    joinBoundaryToken(done, 0, done.out, done.leadCost, q.preFrag, q.postFrag, q);
    return;
  }
  if (q.preFrag !== '' && leadMatch) {
    joinBoundaryToken(done, 0, leadMatch[0], done.leadCost, q.preFrag, '', q);
  }
  if (q.postFrag !== '' && trailMatch && done.trailEnd === done.out.length) {
    joinBoundaryToken(done, done.trailStart, trailMatch[0], done.trailCost, '', q.postFrag, q);
  }
}

/** A lone l, I, 1 or i between brackets, or any standalone 1-char candidate, is left alone (except infix swaps). */
function guardedPositions(candidate: string, pre = '', post = ''): { guarded: Set<number>; infixGuarded: Set<number> } {
  const guarded = new Set<number>();
  const infixGuarded = new Set<number>();
  const lone = candidate.trim().length === 1;
  const full = lone ? pre + candidate + post : '';
  for (const match of candidate.matchAll(/[A-Za-z0-9_]+/g)) {
    const i = match.index ?? 0;
    if (
      match[0].length === 1 &&
      (lone ||
        (/[lI1i]/.test(match[0]) && /[([{]/.test(candidate[i - 1] ?? '') && /[)\]}]/.test(candidate[i + 1] ?? '')))
    ) {
      guarded.add(i);
      if (lone && isInfixPosition(full, pre.length + i)) {
        infixGuarded.add(i);
      }
    }
  }
  return { guarded, infixGuarded };
}

function rankKey(s: State, q: Search): number {
  let estimate = 0;
  if (s.tok !== '' && !s.guard && !/^\d+$/.test(s.tok) && !isVocabPrefix(q.index, s.tok.toLowerCase(), q.hintIndex)) {
    estimate = unknownCost(s.tok);
  }
  return s.cost + MODEL_WEIGHT * s.model + estimate + 0.01 * s.subs;
}

function finish(s: State, q: Search): State {
  const done = clone(s);
  if (done.tok !== '') {
    finishToken(done, q);
  }
  applyBoundaryWordJoining(done, q);
  applyOperatorRules(done, q);
  applyPostContextModel(done, q);
  applyPostContextBrackets(done, q);
  done.cost += UNCLOSED_COST * done.own;
  done.key = rankKey(done, q);
  return done;
}

function identity(candidate: string, start: State, guarded: Set<number>, q: Search): State {
  const s = clone(start);
  for (let i = 0; i < candidate.length; i++) {
    emit(s, candidate[i], guarded.has(i), q, 'raw');
  }
  return finish(s, q);
}

function beamSearch(
  candidate: string,
  start: State,
  guarded: Set<number>,
  infixGuarded: Set<number>,
  q: Search,
): State[] {
  const n = candidate.length;
  const beams: Array<Map<string, State>> = Array.from({ length: n + 1 }, () => new Map());
  beams[0].set('', start);
  const offer = (i: number, s: State) => {
    s.key = rankKey(s, q);
    const seen = beams[i].get(s.out);
    if (!seen || s.key < seen.key) {
      beams[i].set(s.out, s);
    }
  };
  for (let i = 0; i < n; i++) {
    const states = [...beams[i].values()].sort((a, b) => a.key - b.key).slice(0, BEAM_WIDTH);
    beams[i] = new Map();
    const ch = candidate[i];
    const isGuarded = guarded.has(i);
    const infixOnly = isGuarded && infixGuarded.has(i);
    const swapOrigin: Origin = isDigit(ch) ? 'digit' : isLetter(ch) ? 'letter' : ch === '(' || ch === ')' ? 'bracket' : 'mark';
    for (const s of states) {
      const keep = clone(s);
      emit(keep, ch, isGuarded, q, 'raw');
      offer(i + 1, keep);
      if (isGuarded && !infixOnly) {
        continue;
      }
      for (const [to, cost] of swapsFrom.get(ch) ?? []) {
        if (infixOnly && !INFIX_OPS.has(to)) {
          continue;
        }
        const next = clone(s);
        next.cost += cost;
        next.subs++;
        for (const c of to) {
          const charOrigin = BINARY_OPS.has(c) || (isLetter(c) && c !== '_') ? swapOrigin : undefined;
          emit(next, c, false, q, charOrigin);
        }
        offer(i + 1, next);
      }
      if (infixOnly) {
        continue;
      }
      const pair = candidate.slice(i, i + 2);
      if (pair.length === 2) {
        for (const [to, cost] of swapsFrom.get(pair) ?? []) {
          const next = clone(s);
          next.cost += cost;
          next.subs++;
          emit(next, to, false, q, 'mark');
          offer(i + 2, next);
        }
      }
      const del = DELETE_COST[ch];
      if (del !== undefined) {
        const next = clone(s);
        next.cost += del;
        next.subs++;
        next.joining = ch === ' ' && next.tok !== '';
        offer(i + 1, next);
      }
    }
  }
  return [...beams[n].values()].map((s) => finish(s, q)).sort((a, b) => a.key - b.key);
}

/** The best score a reading could reach if every unknown word turned out to be a long document word. */
function optimistic(s: State): number {
  let best = s.cost;
  for (let f = s.fixes; f; f = f.next) {
    if (f.word === undefined) {
      best -= unknownCost(f.text) + (f.invented ? INVENTED_COST : 0) + MAX_REWARD;
    }
  }
  return best;
}

/**
 * Writes document spellings into the reading. Unknown words are only looked up
 * here, for the few readings that can still win, because the lookup scans the whole
 * vocabulary. Past the lookup budget, words not seen before stay as written.
 */
function snap(s: State, q: Search): { text: string; cost: number } {
  let text = s.out;
  let cost = s.cost;
  // Fixes are stored newest first, so earlier offsets stay valid while rewriting.
  for (let f = s.fixes; f; f = f.next) {
    let word = f.word;
    if (word === undefined) {
      let vocabMatch: Match | undefined;
      if (q.vocab.size > 0) {
        if (!q.index.closest.has(f.text)) {
          if (q.lookups > 0) {
            q.lookups--;
            q.index.closest.set(f.text, closestWord(f.text, q.vocab, q.index));
          }
        }
        vocabMatch = q.index.closest.get(f.text);
      }
      let hintMatch: Match | undefined;
      if (q.hintSet && q.hintIndex) {
        if (!q.hintIndex.closest.has(f.text) && q.lookups > 0) {
          q.lookups--;
          q.hintIndex.closest.set(f.text, closestWord(f.text, q.hintSet, q.hintIndex));
        }
        hintMatch = q.hintIndex.closest.get(f.text);
      }
      const match =
        vocabMatch && hintMatch
          ? hintMatch.cost < vocabMatch.cost - EPSILON
            ? hintMatch
            : vocabMatch
          : vocabMatch ?? hintMatch;
      if (!match) {
        continue;
      }
      word = match.word;
      cost += match.cost - reward(word) - unknownCost(f.text) - (f.invented ? INVENTED_COST : 0);
    }
    text = text.slice(0, f.start) + word + text.slice(f.start + f.text.length);
  }
  return { text, cost };
}

/** Score of a reading with its words left as written, so that respelling them counts as a change. */
function asWritten(s: State): number {
  let cost = s.cost;
  for (let f = s.fixes; f; f = f.next) {
    if (f.word !== undefined) {
      cost += unknownCost(f.text) - (confusionDistance(f.text, f.word) - (f.reward ?? reward(f.word)));
    }
  }
  return cost;
}

function normalizeCommas(text: string): string {
  let out = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    out += ch;
    if (quote) {
      if (ch === quote) {
        quote = '';
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ',' && i + 1 < text.length && !/\s/.test(text[i + 1])) {
      out += ' ';
    }
  }
  return out;
}

/** At or above this probability the recognizer is sure of its first reading. */
const SURE_SCORE = 0.85;
/** Below this probability the first reading is a guess. */
const GUESS_SCORE = 0.5;
/** Rank cost per nat by which the recognizer prefers its first reading. */
const CONFIDENCE_RANK_COST = 0.1;
const MAX_CONFIDENCE_NATS = 3;
/** Extra evidence a correction needs to replace a reading the recognizer is sure of. */
const SURE_BAR = 1;
/** How far past the original's score a correction may land when the first reading is a guess. */
const GUESS_SLACK = 0.3;
const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_]*/g;

interface Confidence {
  top: number;
  prior: number[];
}

function confidenceOf(scores: number[] | undefined, count: number): Confidence | undefined {
  if (!scores || scores.length !== count || count === 0 || !scores.every((p) => p >= 0 && p <= 1)) {
    return undefined;
  }
  const p = scores.map((x) => Math.max(x, 1e-9));
  return {
    top: p[0],
    prior: p.map((x) => CONFIDENCE_RANK_COST * Math.min(MAX_CONFIDENCE_NATS, Math.max(0, Math.log(p[0] / x)))),
  };
}

/** Engines without scores only give an order, so every step down costs the same. */
function rankPrior(confidence: Confidence | undefined, rank: number): number {
  return confidence ? confidence.prior[rank] : RANK_COST * rank;
}

/** Moves a reading's ceiling: down when the recognizer is sure, up when it guessed. */
function confidenceSlack(
  confidence: Confidence | undefined,
  s: State,
  topNeedsFix: boolean,
  candidate: string,
  q: Search,
): number {
  if (!confidence) {
    return 0;
  }
  if (confidence.top >= SURE_SCORE) {
    // Exact document words where the first reading has a word the document lacks are evidence enough.
    return s.fixes === undefined && topNeedsFix ? 0 : -SURE_BAR;
  }
  if (confidence.top >= GUESS_SCORE || !changedWordsKnown(s.out, candidate, q)) {
    return 0;
  }
  return (GUESS_SLACK * (GUESS_SCORE - confidence.top)) / GUESS_SCORE;
}

/**
 * True when every identifier the reading has that the candidate lacks is a
 * document or hint word, ignoring case. Splitting a word with punctuation
 * leaves unknown fragments, so a guess alone never justifies it.
 */
function changedWordsKnown(reading: string, candidate: string, q: Search): boolean {
  const written = new Set(candidate.match(IDENTIFIER) ?? []);
  return (reading.match(IDENTIFIER) ?? []).every((word) => {
    if (written.has(word) || q.vocab.has(word) || q.hintSet?.has(word)) {
      return true;
    }
    const lower = word.toLowerCase();
    return q.index.byLower.has(lower) || q.hintIndex?.byLower.has(lower) === true;
  });
}

function hasOperatorPattern(candidates: string[], pre: string, post: string): boolean {
  for (const cand of candidates) {
    const full = pre + cand + post;
    for (let i = 0; i < cand.length; i++) {
      const pos = pre.length + i;
      const ch = cand[i];
      if (BINARY_OPS.has(ch) && isLetter(full[pos - 1] ?? '') && isLetter(full[pos + 1] ?? '')) {
        return true;
      }
      if ((AMBIGUOUS_INFIX_CHARS.has(ch) || INFIX_OPS.has(ch) || ch === '(' || ch === ')') && isInfixPosition(full, pos)) {
        return true;
      }
    }
  }
  return false;
}

export function correctCandidates(
  candidates: string[],
  vocab: Set<string>,
  preContext = '',
  hints?: Iterable<string>,
  scores?: number[],
  postContext = '',
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  };
  const builtHints = hints ? buildHintIndex(hints, vocab) : undefined;
  const pre = preContext.slice(-CORRECTION_CONTEXT_LENGTH);
  const post = postContext.slice(0, CORRECTION_CONTEXT_LENGTH);
  if ((vocab.size > 0 || builtHints !== undefined || hasOperatorPattern(candidates, pre, post)) && candidates.length > 0) {
    const preFrag = /[A-Za-z0-9_]+$/.exec(pre)?.[0] ?? '';
    const postFrag = /^[A-Za-z0-9_]+/.exec(post)?.[0] ?? '';
    const q: Search = {
      vocab,
      index: indexFor(vocab),
      hintSet: builtHints?.set,
      hintIndex: builtHints?.index,
      model: vocab instanceof Vocabulary ? vocab.model : undefined,
      lookups: MAX_LOOKUPS,
      commaSpace: vocab instanceof Vocabulary && vocab.commaSpace,
      preTail: pre.slice(-64),
      post,
      postHead: post.slice(0, 64),
      preFrag,
      postFrag,
      postClosers: unmatchedClosers(post),
    };
    const start = startState(pre);
    const originals = new Set(candidates);
    const pending: Array<{ s: State; rank: number; ceiling: number; extra: number; bound: number }> = [];
    let topOriginal = Infinity;
    const confidence = confidenceOf(scores, candidates.length);
    let topNeedsFix = false;
    candidates.forEach((candidate, rank) => {
      const { guarded, infixGuarded } = guardedPositions(candidate, pre, post);
      const base = identity(candidate, start, guarded, q);
      const baseScore = asWritten(base) + MODEL_WEIGHT * base.model;
      if (rank === 0) {
        topOriginal = baseScore;
        topNeedsFix = base.fixes !== undefined;
      }
      const own = baseScore + rankPrior(confidence, rank);
      const ceiling = Math.min(own, topOriginal);
      const states =
        candidate.length <= MAX_SEARCH_LENGTH ? beamSearch(candidate, start, guarded, infixGuarded, q).slice(0, FINAL_READINGS) : [];
      states.push(base);
      for (const s of states) {
        const extra = MODEL_WEIGHT * s.model + rankPrior(confidence, rank) + 0.01 * s.subs;
        const limit = ceiling + confidenceSlack(confidence, s, topNeedsFix, candidate, q);
        pending.push({ s, rank, ceiling: limit, extra, bound: optimistic(s) + extra });
      }
    });
    // Most promising first, so that hopeless readings are skipped before any vocabulary scan.
    pending.sort((a, b) => a.bound - b.bound);
    const slack = CORRECTION_MARGIN + VOTE_REWARD * (candidates.length - 1);
    const readings = new Map<string, { cost: number; sources: Set<number> }>();
    let best = Infinity;
    for (const { s, rank, ceiling, extra, bound } of pending) {
      if (bound >= Math.min(ceiling - EPSILON, best + slack)) {
        continue;
      }
      const snapped = snap(s, q);
      const cost = snapped.cost + extra;
      if (originals.has(snapped.text) || cost >= ceiling - EPSILON) {
        continue;
      }
      best = Math.min(best, cost);
      const entry = readings.get(snapped.text);
      if (!entry) {
        readings.set(snapped.text, { cost, sources: new Set([rank]) });
      } else {
        entry.cost = Math.min(entry.cost, cost);
        entry.sources.add(rank);
      }
    }
    const ranked = [...readings.entries()]
      .map(([text, { cost, sources }]) => ({ text, cost: cost - VOTE_REWARD * (sources.size - 1) }))
      .sort((a, b) => a.cost - b.cost);
    ranked
      .filter(({ cost }) => cost <= ranked[0].cost + CORRECTION_MARGIN)
      .slice(0, MAX_CORRECTIONS)
      .forEach(({ text }) => push(q.commaSpace ? normalizeCommas(text) : text));
  }
  candidates.forEach(push);
  return result.slice(0, MAX_RESULTS);
}
