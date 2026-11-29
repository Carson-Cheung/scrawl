export interface InkBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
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
 * Maps the bounding box of a drawing to a document position. The line is the
 * one whose vertical center is closest to the center of the box; the column
 * comes from its left edge.
 */
export function placeInk(bounds: InkBounds, metrics: PlacementMetrics, lines: number[]): Placement {
  const lastLine = Math.max(lines.length - 1, 0);
  const { lineHeight, charWidth, paddingTop, textLeft } = metrics;

  let line = 0;
  if (lineHeight > 0) {
    const centerY = (bounds.minY + bounds.maxY) / 2;
    const raw = Math.round((centerY - paddingTop) / lineHeight - 0.5);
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
