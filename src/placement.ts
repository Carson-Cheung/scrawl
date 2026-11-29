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

export interface Placement {
  line: number;
  column: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Maps a drawing to a document position. The line is the one under the point
 * where the first stroke began, so large writing that spills over neighbouring
 * lines still lands where it was started; the column comes from the left edge
 * of the bounding box.
 */
export function placeInk(bounds: InkBounds, start: InkPoint, metrics: PlacementMetrics, lines: number[]): Placement {
  const lastLine = Math.max(lines.length - 1, 0);
  const { lineHeight, charWidth, paddingTop, textLeft } = metrics;

  let line = 0;
  if (lineHeight > 0) {
    const raw = Math.floor((start.y - paddingTop) / lineHeight);
    line = clamp(Number.isFinite(raw) ? raw : 0, 0, lastLine);
  }

  let column = 0;
  if (charWidth > 0) {
    const raw = Math.round((bounds.minX - textLeft) / charWidth);
    column = clamp(Number.isFinite(raw) ? raw : 0, 0, lines[line] ?? 0);
  }

  return { line, column };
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
