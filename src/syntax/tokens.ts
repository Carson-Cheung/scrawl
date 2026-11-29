import { INITIAL, type IGrammar, type StateStack } from 'vscode-textmate';

/** Font style bits as the tokenizer encodes them. */
export const FONT_ITALIC = 1;
export const FONT_BOLD = 2;
export const FONT_UNDERLINE = 4;
export const FONT_STRIKETHROUGH = 8;

/** The theme's default foreground is always the first color the tokenizer registers. */
export const DEFAULT_COLOR = 1;

const FONT_STYLE_MASK = 0x00007800;
const FONT_STYLE_OFFSET = 11;
const FOREGROUND_MASK = 0x00ff8000;
const FOREGROUND_OFFSET = 15;

export function foregroundOf(metadata: number): number {
  return (metadata & FOREGROUND_MASK) >>> FOREGROUND_OFFSET;
}

export function fontStyleOf(metadata: number): number {
  return (metadata & FONT_STYLE_MASK) >>> FONT_STYLE_OFFSET;
}

/**
 * Turns binary tokens (start offset, metadata pairs) into flat
 * `[length, color, fontStyle, ...]` triples, merging neighbours that look the
 * same. A line drawn entirely in the default style becomes an empty array.
 */
export function encodeLine(tokens: ArrayLike<number>, lineLength: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const start = tokens[i];
    const end = i + 2 < tokens.length ? Math.min(tokens[i + 2], lineLength) : lineLength;
    const length = end - start;
    if (length <= 0) {
      continue;
    }
    const color = foregroundOf(tokens[i + 1]);
    const style = fontStyleOf(tokens[i + 1]);
    const n = out.length;
    if (n > 0 && out[n - 2] === color && out[n - 1] === style) {
      out[n - 3] += length;
    } else {
      out.push(length, color, style);
    }
  }
  if (out.length === 3 && out[1] === DEFAULT_COLOR && out[2] === 0) {
    return [];
  }
  return out;
}

/** Lines longer than this are shown plain, as the editor does. */
export const MAX_TOKENIZED_LINE = 20000;
// Generous because the first lines also pay for compiling the grammar's patterns.
const LINE_TIME_LIMIT_MS = 500;

/**
 * Keeps tokens and end-of-line states for a document. On update only the lines
 * that changed are tokenized again, plus the ones after them until the
 * tokenizer state matches what it was before the change.
 */
export class LineTokenizer {
  private texts: string[] = [];
  private ends: StateStack[] = [];
  private spans: number[][] = [];
  /** Lines tokenized by the last update, for tests and diagnostics. */
  lastTokenized = 0;

  constructor(private readonly grammar: IGrammar) {}

  update(lines: string[]): number[][] {
    const old = this.texts;
    const n = lines.length;
    const m = old.length;
    let prefix = 0;
    while (prefix < n && prefix < m && lines[prefix] === old[prefix]) {
      prefix++;
    }
    let suffix = 0;
    while (suffix < n - prefix && suffix < m - prefix && lines[n - 1 - suffix] === old[m - 1 - suffix]) {
      suffix++;
    }

    const ends: StateStack[] = this.ends.slice(0, prefix);
    const spans: number[][] = this.spans.slice(0, prefix);
    let state = prefix > 0 ? this.ends[prefix - 1] : INITIAL;
    let tokenized = 0;
    let i = prefix;
    for (; i < n; i++) {
      if (i >= n - suffix) {
        const oi = i - n + m;
        const before = oi > 0 ? this.ends[oi - 1] : INITIAL;
        if (state.equals(before)) {
          break;
        }
      }
      const text = lines[i];
      let line: number[] = [];
      if (text.length <= MAX_TOKENIZED_LINE) {
        const r = this.grammar.tokenizeLine2(text, state, LINE_TIME_LIMIT_MS);
        if (!r.stoppedEarly) {
          line = encodeLine(r.tokens, text.length);
          state = r.ruleStack;
        }
      }
      tokenized++;
      ends.push(state);
      spans.push(line);
    }
    for (; i < n; i++) {
      const oi = i - n + m;
      ends.push(this.ends[oi]);
      spans.push(this.spans[oi]);
    }

    this.texts = lines.slice();
    this.ends = ends;
    this.spans = spans;
    this.lastTokenized = tokenized;
    return spans;
  }
}
