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

/** A candidate with the engine's probability for it, normalized over the candidates returned together. */
export interface ScoredCandidate {
  text: string;
  score: number;
  /** Historical reliability of this engine on the candidate's characters, in 0..1. */
  reliability?: number;
}

export interface Recognizer {
  /** Stable id used in the `scrawl.engine` setting. */
  readonly id: 'google' | 'windows' | 'personal' | 'auto';
  /**
   * Returns candidate texts, best first. Empty array when nothing was recognized.
   * Throws a RecognitionError for anything the user should see.
   */
  recognize(request: RecognitionRequest, signal?: AbortSignal): Promise<string[]>;
  /**
   * Same candidates as `recognize`, with scores that sum to 1. Only engines
   * that know how sure they are implement it.
   */
  recognizeScored?(request: RecognitionRequest, signal?: AbortSignal): Promise<ScoredCandidate[]>;
  /** Releases any helper process or resources. */
  dispose(): void;
}

/** Candidates best first, with their probabilities when the engine reports them. */
export interface Recognition {
  candidates: string[];
  scores?: number[];
}

/** Asks for scores when the engine has them, so engines without them work as before. */
export async function recognizeWithScores(
  recognizer: Recognizer,
  request: RecognitionRequest,
  signal?: AbortSignal,
): Promise<Recognition> {
  if (recognizer.recognizeScored) {
    const scored = await recognizer.recognizeScored(request, signal);
    return { candidates: scored.map((c) => c.text), scores: scored.map((c) => c.score) };
  }
  return { candidates: await recognizer.recognize(request, signal) };
}

export class RecognitionError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'RecognitionError';
  }
}
