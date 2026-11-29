import type { InkBounds, InkPoint, PlacementMetrics } from './placement';
import type { Stroke } from './recognizers/types';

export interface FontSettings {
  family: string;
  size: number;
  lineHeight: number;
  tabSize: number;
}

/** Messages sent by the Write on File webview. */
export type FileWebviewMessage =
  | { type: 'ready' }
  | {
      type: 'recognize';
      requestId: number;
      strokes: Stroke[];
      width: number;
      height: number;
      bounds: InkBounds;
      start: InkPoint;
      metrics: PlacementMetrics;
    }
  /** `requestId` is set when the text was accepted for a drawing, absent otherwise. */
  | { type: 'insert'; text: string; line: number; column: number; requestId?: number }
  | { type: 'scroll'; line: number }
  | { type: 'undoInsert' }
  | { type: 'redoInsert' }
  | { type: 'newline' }
  | { type: 'setCaret'; line: number; column: number }
  | { type: 'newlineAt'; line: number; column: number }
  | { type: 'backspace' }
  | { type: 'replaceInsert'; from: string; to: string }
  | { type: 'toggleTurbo' }
  | { type: 'setZoom'; zoom: number }
  | { type: 'inputFocus'; focused: boolean }
  | { type: 'activity'; drawing?: boolean };

/** Token colors for the rendered lines: per line, flat [length, color, fontStyle] triples. */
export interface SyntaxColors {
  colors: string[];
  defaultColor: number;
  tokens: number[][];
}

/** Messages sent to the Write on File webview. */
export type FileHostMessage =
  | {
      type: 'render';
      lines: string[];
      font: FontSettings;
      engine: string;
      delay: number;
      turbo: boolean;
      zoom: number;
      syntax: SyntaxColors | null;
      /** Where Enter adds a line: the end of the last text Scrawl inserted, as a visual column. */
      caret: { line: number; column: number } | null;
    }
  | { type: 'scroll'; line: number }
  | { type: 'candidates'; requestId: number; candidates: string[]; line: number; column: number }
  | { type: 'inserted'; requestId: number; text: string; alternatives: string[] }
  | { type: 'deleted'; requestId: number; text: string }
  | { type: 'status'; message: string; error: boolean }
  | { type: 'error'; message: string };

export type PadKey = 'space' | 'newline' | 'backspace';

/** Messages sent by the Quick Pad webview. */
export type PadWebviewMessage =
  | { type: 'ready' }
  | { type: 'recognize'; requestId: number; strokes: Stroke[]; width: number; height: number }
  /** `requestId` is set when the text was accepted for a drawing; symbol buttons leave it out. */
  | { type: 'insert'; text: string; requestId?: number }
  | { type: 'key'; key: PadKey }
  | { type: 'undoInsert' }
  | { type: 'redoInsert' }
  | { type: 'replaceInsert'; from: string; to: string }
  | { type: 'toggleTurbo' }
  | { type: 'inputFocus'; focused: boolean }
  | { type: 'activity'; drawing?: boolean };

/** Messages sent to the Quick Pad webview. */
export type PadHostMessage =
  | { type: 'init'; symbols: string[]; engine: string; delay: number; turbo: boolean }
  | { type: 'candidates'; requestId: number; candidates: string[] }
  | { type: 'inserted'; requestId: number; text: string; alternatives: string[] }
  | { type: 'status'; message: string; error: boolean }
  | { type: 'error'; message: string };

const MAX_STROKES = 500;
const MAX_POINTS = 5000;

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= MAX_POINTS && value.every((n) => typeof n === 'number' && Number.isFinite(n));
}

/** Webview messages are untrusted input; drop anything that is not a well-formed stroke. */
export function sanitizeStrokes(value: unknown): Stroke[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: Stroke[] = [];
  for (const item of value.slice(0, MAX_STROKES)) {
    const s = item as Partial<Stroke> | null;
    if (s && isNumberArray(s.x) && isNumberArray(s.y) && isNumberArray(s.t)) {
      const n = Math.min(s.x.length, s.y.length, s.t.length);
      if (n > 0) {
        result.push({ x: s.x.slice(0, n), y: s.y.slice(0, n), t: s.t.slice(0, n) });
      }
    }
  }
  return result;
}

export function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
