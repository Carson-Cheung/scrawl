export interface InkBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface InkPoint {
  x: number;
  y: number;
}

export interface PlacementMetrics {
  lineHeight: number;
  charWidth: number;
  /** Distance from the top of the content to the first line. */
  paddingTop: number;
  /** Distance from the left of the content to the first character column. */
  textLeft: number;
}

/** A cell on the panel's grid: a line (possibly past the end of the document) and a visual column. */
export interface Placement {
  line: number;
  column: number;
}

/**
 * Maps a drawing to a grid cell. The line comes from the vertical midpoint of
 * the bounding box (falling back to the starting point when bounds are absent)
 * so tall strokes whose top pokes into the line above still land where most of
 * the ink sits; the column comes from the left edge of the bounding box. The
 * cell is not limited to the document: `planInsertion` decides how to reach it.
 */
export function placeInk(bounds: InkBounds, start: InkPoint, metrics: PlacementMetrics): Placement {
  const { lineHeight, charWidth, paddingTop, textLeft } = metrics;

  const hasBounds = Number.isFinite(bounds.minY) && Number.isFinite(bounds.maxY) && bounds.minY <= bounds.maxY;
  const anchorY = hasBounds ? (bounds.minY + bounds.maxY) / 2 : start.y;

  let line = 0;
  if (lineHeight > 0) {
    const raw = Math.floor((anchorY - paddingTop) / lineHeight);
    line = Number.isFinite(raw) ? Math.max(raw, 0) : 0;
  }

  let column = 0;
  if (charWidth > 0) {
    const raw = Math.round((bounds.minX - textLeft) / charWidth);
    column = Number.isFinite(raw) ? Math.max(raw, 0) : 0;
  }

  return { line, column };
}

export interface IndentStyle {
  insertSpaces: boolean;
  tabSize: number;
  indentSize: number;
}

export interface InsertPlan {
  /** Document position to insert at. */
  line: number;
  character: number;
  /** Line breaks, indentation or a space to put before the text. */
  prefix: string;
}

/** Writing further than this many columns past the end of a line gets a separating space. */
export const GAP_FOR_SPACE = 2;

const NEVER_SPACE_AFTER = /[\s(\[.!~@'"`]$/;
const NEVER_SPACE_BEFORE = /^[\s.,;:)\]}\(\[]/;
const WORD_CHAR_END = /[A-Za-z0-9]$/;
const WORD_CHAR_START = /^[A-Za-z0-9]/;

/** Visual width of `text`, with tabs expanded to the next tab stop. */
export function visualWidth(text: string, tabSize: number): number {
  let col = 0;
  for (const ch of text) {
    col = ch === '\t' && tabSize > 0 ? (Math.floor(col / tabSize) + 1) * tabSize : col + 1;
  }
  return col;
}

/** Index of the character boundary in `text` nearest to visual `column`. */
export function charAtColumn(text: string, column: number, tabSize: number): number {
  let col = 0;
  for (let i = 0; i < text.length; i++) {
    const next = text[i] === '\t' && tabSize > 0 ? (Math.floor(col / tabSize) + 1) * tabSize : col + 1;
    if (column < next) {
      return column - col <= next - column ? i : i + 1;
    }
    col = next;
  }
  return text.length;
}

/** Whitespace that indents to visual `width` in the given style. */
export function indentText(width: number, style: IndentStyle): string {
  if (width <= 0) {
    return '';
  }
  if (style.insertSpaces || style.tabSize <= 0) {
    return ' '.repeat(width);
  }
  return '\t'.repeat(Math.floor(width / style.tabSize)) + ' '.repeat(width % style.tabSize);
}

export function snapToIndent(column: number, unit: number): number {
  return unit > 0 ? Math.round(column / unit) * unit : column;
}

/**
 * Works out where text written at `target` goes and what has to come before it.
 *
 * - Past the end of the document: line breaks up to the target line, then
 *   indentation to the written column, snapped to the indent unit.
 * - On a blank line: indentation to the snapped column, keeping any that is there.
 * - Inside a line's text: at that column.
 * - Past the end of a line: appended, adding a space when the writing was
 *   clearly apart from the text or forms a separate token/word beside it, and
 *   the line does not already end in whitespace.
 */
export function planInsertion(
  target: Placement,
  lines: string[],
  eol: string,
  style: IndentStyle,
  inserted?: string,
): InsertPlan {
  const doc = lines.length ? lines : [''];
  const last = doc.length - 1;
  const line = Math.max(0, Math.floor(target.line));
  const column = Math.max(0, Math.floor(target.column));
  const indent = indentText(snapToIndent(column, style.indentSize), style);

  if (line > last) {
    return { line: last, character: doc[last].length, prefix: eol.repeat(line - last) + indent };
  }

  const text = doc[line];
  if (text.trim() === '') {
    return { line, character: text.length, prefix: indent.startsWith(text) ? indent.slice(text.length) : '' };
  }

  const width = visualWidth(text, style.tabSize);
  if (column < width) {
    return { line, character: charAtColumn(text, column, style.tabSize), prefix: '' };
  }
  if (column === width) {
    const wordBreak =
      inserted !== undefined && WORD_CHAR_END.test(text) && WORD_CHAR_START.test(inserted);
    return { line, character: text.length, prefix: wordBreak ? ' ' : '' };
  }
  const wantsSpace =
    !/\s$/.test(text) &&
    !(inserted !== undefined && /^\s/.test(inserted)) &&
    (column - width > GAP_FOR_SPACE ||
      (inserted !== undefined && !NEVER_SPACE_AFTER.test(text) && !NEVER_SPACE_BEFORE.test(inserted)));
  return { line, character: text.length, prefix: wantsSpace ? ' ' : '' };
}

const PERCENT_COMMENT_LANGS = new Set(['prolog', 'latex', 'tex', 'bibtex', 'matlab', 'erlang']);
const HASH_COMMENT_LANGS = new Set([
  'python',
  'ruby',
  'shellscript',
  'bash',
  'sh',
  'powershell',
  'yaml',
  'toml',
  'perl',
  'r',
  'makefile',
  'dockerfile',
  'coffeescript',
  'elixir',
]);
const DASH_COMMENT_LANGS = new Set(['sql', 'haskell', 'lua', 'elm', 'ada', 'plsql']);
const SLASH_COMMENT_LANGS = new Set([
  'javascript',
  'typescript',
  'javascriptreact',
  'typescriptreact',
  'java',
  'c',
  'cpp',
  'csharp',
  'go',
  'rust',
  'swift',
  'kotlin',
  'dart',
  'php',
  'scala',
  'jsonc',
  'css',
  'scss',
  'less',
]);
const DIRECTIVE_HASH = /^#(?:include|define|ifdef|ifndef|if|else|elif|endif|pragma|region|endregion)\b/;

export interface BlankLineContext {
  character?: number;
  inserted?: string;
  languageId?: string;
}

function isPercentCommentStart(prefixBeforeMark: string, lang: string): boolean {
  if (PERCENT_COMMENT_LANGS.has(lang)) {
    return true;
  }
  return !SLASH_COMMENT_LANGS.has(lang) && !/[A-Za-z0-9_)\]]\s*$/.test(prefixBeforeMark);
}

function isHashCommentStart(prefixBeforeMark: string, fromMark: string, lang: string): boolean {
  if (HASH_COMMENT_LANGS.has(lang)) {
    return true;
  }
  if (SLASH_COMMENT_LANGS.has(lang) || DIRECTIVE_HASH.test(fromMark)) {
    return false;
  }
  return prefixBeforeMark.length === 0 || /\s$/.test(prefixBeforeMark);
}

function isDashCommentStart(fromMark: string, lang: string): boolean {
  if (DASH_COMMENT_LANGS.has(lang)) {
    return true;
  }
  return !SLASH_COMMENT_LANGS.has(lang) && (fromMark.length === 2 || /\s/.test(fromMark[2]));
}

/** True when inserting `inserted` at `character` sits inside or starts a line/block comment. */
export function isCommentEdit(lineText: string, character: number, inserted: string, languageId?: string): boolean {
  const lang = (languageId ?? '').toLowerCase();
  const pos = Math.max(0, Math.min(character, lineText.length));
  const before = lineText.slice(0, pos);
  let quote = '';
  let inBlockComment = false;

  for (let i = 0; i < before.length; i++) {
    const ch = before[i];
    if (inBlockComment) {
      if (ch === '*' && before[i + 1] === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && before[i + 1] === '/') {
      return true;
    }
    if (ch === '/' && before[i + 1] === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === '%' && isPercentCommentStart(before.slice(0, i), lang)) {
      return true;
    }
    if (ch === '#' && isHashCommentStart(before.slice(0, i), before.slice(i), lang)) {
      return true;
    }
    if (ch === '-' && before[i + 1] === '-' && isDashCommentStart(before.slice(i), lang)) {
      return true;
    }
  }

  if (inBlockComment || quote) {
    return inBlockComment;
  }

  const trimmed = inserted.trimStart();
  if (trimmed.startsWith('//') || trimmed.startsWith('/*')) {
    return true;
  }
  if (trimmed.startsWith('%')) {
    return isPercentCommentStart(before, lang);
  }
  if (trimmed.startsWith('#')) {
    return HASH_COMMENT_LANGS.has(lang) || (!SLASH_COMMENT_LANGS.has(lang) && !DIRECTIVE_HASH.test(trimmed));
  }
  if (trimmed.startsWith('--')) {
    return isDashCommentStart(trimmed, lang);
  }
  return false;
}

/** True when editing `targetLine` should open one blank line underneath it so there is room to keep writing. */
export function needsBlankLineBelow(targetLine: number, lines: readonly string[], context?: BlankLineContext): boolean {
  const line = Math.floor(targetLine);
  if (!Number.isFinite(line) || line < 0 || line >= lines.length) {
    return false;
  }
  if (line !== lines.length - 1 && lines[line + 1].trim() === '') {
    return false;
  }
  if (context && isCommentEdit(lines[line], context.character ?? lines[line].length, context.inserted ?? '', context.languageId)) {
    return false;
  }
  return true;
}

/** A content change reported by the editor, in pre-change coordinates. */
export interface OffsetChange {
  offset: number;
  length: number;
  text: string;
}

/**
 * Moves a document offset through edits. Text inserted exactly at the offset
 * pushes it along; an edit that covers it moves it to the end of the new text.
 */
export function shiftOffset(offset: number, changes: OffsetChange[]): number {
  let shift = 0;
  for (const c of changes) {
    if (c.offset + c.length <= offset) {
      shift += c.text.length - c.length;
    } else if (c.offset < offset) {
      let before = 0;
      for (const d of changes) {
        if (d !== c && d.offset + d.length <= c.offset) {
          before += d.text.length - d.length;
        }
      }
      return c.offset + before + c.text.length;
    }
  }
  return offset + shift;
}

/** Default and bounds for the Write on File zoom multiplier. */
export const MIN_ZOOM = 0.75;
export const MAX_ZOOM = 4;
export const DEFAULT_ZOOM = 1.5;
export const ZOOM_STEP = 0.25;

export function clampZoom(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_ZOOM;
  }
  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
  return Math.round(clamped * 100) / 100;
}

/** Mirrors how the editor interprets `editor.lineHeight`. */
export function resolveLineHeight(fontSize: number, lineHeight: number): number {
  if (lineHeight === 0) {
    return Math.round(fontSize * 1.35);
  }
  if (lineHeight < 8) {
    return Math.round(lineHeight * fontSize);
  }
  return lineHeight;
}
