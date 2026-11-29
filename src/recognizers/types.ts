/**
 * Shared contract between the webview, the extension host and every
 * handwriting recognition engine. Keep this file dependency-free.
 */

/** One pen stroke: parallel arrays of canvas coordinates (CSS px) and timestamps (ms since the first point of the drawing). */
export interface Stroke {
  x: number[];
  y: number[];
  t: number[];
}

/** Everything an engine needs to recognize one drawing. */
export interface RecognitionRequest {
  strokes: Stroke[];
  /** Size of the drawing area in CSS px. */
  width: number;
  height: number;
  /** BCP-47 language tag, e.g. "en" or "en-US". */
  language: string;
  /** Text just before the insertion point. Engines that cannot use it ignore it. */
  preContext?: string;
  /** Expected x-height in canvas px when the drawing surface sets the line size. */
  xHeightHint?: number;
}

export interface Recognizer {
  /** Stable id used in the `scrawl.engine` setting. */
  readonly id: 'google' | 'windows' | 'personal';
  /**
   * Returns candidate texts, best first. Empty array when nothing was recognized.
   * Throws a RecognitionError for anything the user should see.
   */
  recognize(request: RecognitionRequest, signal?: AbortSignal): Promise<string[]>;
  /** Releases any helper process or resources. */
  dispose(): void;
}

export class RecognitionError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'RecognitionError';
  }
}
