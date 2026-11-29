import { InkBounds, PlacementMetrics, visualWidth } from './placement';
import type { Stroke } from './recognizers/types';

export interface DeletePlan {
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
  deletedText: string;
}

interface AxisStats {
  reversals: number;
  travel: number;
  midCrossings: number;
}

function strokeBounds(s: Stroke): InkBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < s.x.length; i++) {
    if (s.x[i] < minX) minX = s.x[i];
    if (s.x[i] > maxX) maxX = s.x[i];
    if (s.y[i] < minY) minY = s.y[i];
    if (s.y[i] > maxY) maxY = s.y[i];
  }
  return { minX, minY, maxX, maxY };
}

function axisStats(values: readonly number[], minVal: number, maxVal: number): AxisStats {
  if (values.length < 2) {
    return { reversals: 0, travel: 0, midCrossings: 0 };
  }
  const span = maxVal - minVal;
  const mid = (minVal + maxVal) / 2;
  // Require movement past 12% of the span (min 4px) so pointer jitter never counts as a reversal.
  const minStep = Math.max(4, span * 0.12);

  let dir = 0;
  let anchor = values[0];
  let ext = values[0];
  let reversals = 0;
  let travel = 0;
  let side = values[0] < mid ? -1 : values[0] > mid ? 1 : 0;
  let midCrossings = 0;

  for (let i = 1; i < values.length; i++) {
    const v = values[i];
    travel += Math.abs(v - values[i - 1]);

    const s = v < mid ? -1 : v > mid ? 1 : 0;
    if (s !== 0) {
      if (side !== 0 && s !== side) {
        midCrossings++;
      }
      side = s;
    }

    if (dir === 0) {
      if (v - anchor >= minStep) {
        dir = 1;
        ext = v;
      } else if (anchor - v >= minStep) {
        dir = -1;
        ext = v;
      }
    } else if (dir === 1) {
      if (v > ext) {
        ext = v;
      } else if (ext - v >= minStep) {
        reversals++;
        dir = -1;
        ext = v;
      }
    } else if (v < ext) {
      ext = v;
    } else if (v - ext >= minStep) {
      reversals++;
      dir = 1;
      ext = v;
    }
  }

  return { reversals, travel, midCrossings };
}

function isSingleStrokeScribble(s: Stroke, charWidth: number, strict = false): boolean {
  if (s.x.length < 4) {
    return false;
  }
  const b = strokeBounds(s);
  const width = b.maxX - b.minX;
  const height = b.maxY - b.minY;
  if (!Number.isFinite(width) || width < Math.max(charWidth * 0.8, 10)) {
    return false;
  }
  const xs = axisStats(s.x, b.minX, b.maxX);
  if (strict) {
    return xs.reversals >= 4 && xs.midCrossings >= 5 && xs.travel / width >= 3.2;
  }
  if (xs.reversals >= 3 && xs.midCrossings >= 4 && xs.travel / width >= 2.8) {
    return true;
  }
  if (height >= 6) {
    const ys = axisStats(s.y, b.minY, b.maxY);
    if (
      xs.reversals >= 3 &&
      ys.reversals >= 3 &&
      xs.midCrossings >= 3 &&
      xs.travel / width >= 2.2 &&
      ys.travel / height >= 2.2
    ) {
      return true;
    }
  }
  return false;
}

/** True when `strokes` look like an Apple-style scratch-out gesture rather than written text. */
export function isScribbleGesture(strokes: readonly Stroke[], bounds: InkBounds, metrics: PlacementMetrics): boolean {
  if (strokes.length === 0 || strokes.length > 2) {
    return false;
  }
  const width = bounds.maxX - bounds.minX;
  if (!Number.isFinite(width) || !Number.isFinite(bounds.minX) || !Number.isFinite(bounds.maxX)) {
    return false;
  }
  if (width < Math.max(metrics.charWidth * 0.8, 10)) {
    return false;
  }
  if (strokes.length === 1) {
    return isSingleStrokeScribble(strokes[0], metrics.charWidth);
  }
  if (isSingleStrokeScribble(strokes[0], metrics.charWidth) || isSingleStrokeScribble(strokes[1], metrics.charWidth)) {
    return true;
  }
  const b0 = strokeBounds(strokes[0]);
  const b1 = strokeBounds(strokes[1]);
  const overlap = Math.min(b0.maxX, b1.maxX) - Math.max(b0.minX, b1.minX);
  const narrower = Math.min(b0.maxX - b0.minX, b1.maxX - b1.minX);
  if (narrower <= 0 || overlap / narrower < 0.5) {
    return false;
  }
  const combined: Stroke = {
    x: [...strokes[0].x, ...strokes[1].x],
    y: [...strokes[0].y, ...strokes[1].y],
    t: [...strokes[0].t, ...strokes[1].t],
  };
  return isSingleStrokeScribble(combined, metrics.charWidth, true);
}

function charSpanForColumns(
  lineText: string,
  startCol: number,
  endCol: number,
  tabSize: number,
): { start: number; end: number } {
  let col = 0;
  let start = -1;
  let end = 0;
  for (let i = 0; i < lineText.length; i++) {
    const next = lineText[i] === '\t' && tabSize > 0 ? (Math.floor(col / tabSize) + 1) * tabSize : col + 1;
    if (next > startCol && col < endCol) {
      if (start < 0) {
        start = i;
      }
      end = i + 1;
    }
    col = next;
  }
  return start < 0 ? { start: 0, end: 0 } : { start, end };
}

/**
 * If `strokes` is a scribble over non-whitespace document text, returns the
 * range to delete; otherwise returns undefined so recognition proceeds.
 */
export function planScribbleDelete(
  strokes: readonly Stroke[],
  bounds: InkBounds,
  metrics: PlacementMetrics,
  lines: readonly string[],
  tabSize: number,
): DeletePlan | undefined {
  if (lines.length === 0 || metrics.lineHeight <= 0 || metrics.charWidth <= 0) {
    return undefined;
  }
  if (!Number.isFinite(bounds.minY) || !Number.isFinite(bounds.maxY) || bounds.minY > bounds.maxY) {
    return undefined;
  }
  if (!isScribbleGesture(strokes, bounds, metrics)) {
    return undefined;
  }

  const covered: number[] = [];
  for (let line = 0; line < lines.length; line++) {
    const top = metrics.paddingTop + line * metrics.lineHeight;
    const bottom = top + metrics.lineHeight;
    const overlap = Math.min(bounds.maxY, bottom) - Math.max(bounds.minY, top);
    if (overlap >= metrics.lineHeight * 0.45) {
      covered.push(line);
    }
  }
  if (covered.length === 0) {
    const midY = (bounds.minY + bounds.maxY) / 2;
    const midLine = Math.floor((midY - metrics.paddingTop) / metrics.lineHeight);
    if (Number.isFinite(midLine) && midLine >= 0 && midLine < lines.length) {
      covered.push(midLine);
    }
  }
  if (covered.length === 0) {
    return undefined;
  }

  // Slightly inset horizontal edges so grazing a neighboring character does not delete it.
  let startCol = Math.max(0, Math.floor((bounds.minX - metrics.textLeft + metrics.charWidth * 0.35) / metrics.charWidth));
  let endCol = Math.max(0, Math.ceil((bounds.maxX - metrics.textLeft - metrics.charWidth * 0.35) / metrics.charWidth));
  if (endCol <= startCol) {
    const midCol = Math.max(0, Math.floor(((bounds.minX + bounds.maxX) / 2 - metrics.textLeft) / metrics.charWidth));
    startCol = midCol;
    endCol = midCol + 1;
  }

  const firstLine = covered[0];
  const lastLine = covered[covered.length - 1];

  if (firstLine === lastLine) {
    const text = lines[firstLine];
    const span = charSpanForColumns(text, startCol, endCol, tabSize);
    if (span.end <= span.start || text.slice(span.start, span.end).trim() === '') {
      return undefined;
    }
    let end = span.end;
    if (span.start > 0 && end < text.length && text[span.start - 1] === ' ' && text[end] === ' ') {
      end++;
    }
    return {
      startLine: firstLine,
      startCharacter: span.start,
      endLine: firstLine,
      endCharacter: end,
      deletedText: text.slice(span.start, end),
    };
  }

  const firstText = lines[firstLine];
  const lastText = lines[lastLine];
  const start =
    startCol >= visualWidth(firstText, tabSize)
      ? firstText.length
      : charSpanForColumns(firstText, startCol, Infinity, tabSize).start;
  const end =
    endCol <= 0
      ? 0
      : endCol >= visualWidth(lastText, tabSize)
        ? lastText.length
        : charSpanForColumns(lastText, 0, endCol, tabSize).end;

  const deletedText = [
    firstText.slice(start),
    ...lines.slice(firstLine + 1, lastLine),
    lastText.slice(0, end),
  ].join('\n');
  if (deletedText.trim() === '') {
    return undefined;
  }
  return {
    startLine: firstLine,
    startCharacter: start,
    endLine: lastLine,
    endCharacter: end,
    deletedText,
  };
}
