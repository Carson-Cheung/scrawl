import { RecognitionError, RecognitionRequest, Recognizer } from './types';

const ENDPOINT = 'https://inputtools.google.com/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8';
const MAX_RESULTS = 10;
const TIMEOUT_MS = 10_000;

export interface GoogleBody {
  options: string;
  requests: Array<{
    writing_guide: { writing_area_width: number; writing_area_height: number };
    ink: number[][][];
    language: string;
    pre_context?: string;
    max_num_results: number;
  }>;
}

const round = (digits: number) => (v: number) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

export function buildGoogleBody(req: RecognitionRequest): GoogleBody {
  const ink = req.strokes
    .map((s) => {
      const n = Math.min(s.x.length, s.y.length, s.t.length);
      return [
        s.x.slice(0, n).map(round(2)),
        s.y.slice(0, n).map(round(2)),
        s.t.slice(0, n).map(round(0)),
      ];
    })
    .filter((s) => s[0].length > 0);

  return {
    options: 'enable_pre_space',
    requests: [
      {
        writing_guide: {
          writing_area_width: Math.round(req.width),
          writing_area_height: Math.round(req.height),
        },
        ink,
        language: req.language,
        ...(req.preContext ? { pre_context: req.preContext } : {}),
        max_num_results: MAX_RESULTS,
      },
    ],
  };
}

/**
 * Extracts candidates from `["SUCCESS", [[id, [cand, ...], ...]]]`.
 * Malformed payloads yield an empty list; an explicit non-SUCCESS status throws.
 */
export function parseGoogleResponse(json: unknown): string[] {
  if (!Array.isArray(json)) {
    return [];
  }
  const status = json[0];
  if (status !== 'SUCCESS') {
    if (typeof status === 'string') {
      throw new RecognitionError(`Google handwriting service replied "${status}".`);
    }
    return [];
  }
  const results = json[1];
  const first = Array.isArray(results) ? results[0] : undefined;
  const candidates = Array.isArray(first) ? first[1] : undefined;
  if (!Array.isArray(candidates)) {
    return [];
  }
  const seen = new Set<string>();
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) {
      seen.add(c);
    }
  }
  return [...seen];
}

export function createGoogleRecognizer(): Recognizer {
  return {
    id: 'google',
    async recognize(request, signal) {
      if (request.strokes.length === 0) {
        return [];
      }
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, TIMEOUT_MS);
      const onAbort = () => controller.abort();
      signal?.addEventListener('abort', onAbort);
      if (signal?.aborted) {
        controller.abort();
      }

      try {
        const response = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildGoogleBody(request)),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new RecognitionError(`Google handwriting service returned HTTP ${response.status}.`);
        }
        let json: unknown;
        try {
          json = await response.json();
        } catch (err) {
          throw new RecognitionError('Google handwriting service returned an unreadable response.', err);
        }
        return parseGoogleResponse(json);
      } catch (err) {
        if (err instanceof RecognitionError) {
          throw err;
        }
        if (timedOut) {
          throw new RecognitionError(
            'Google handwriting service did not answer within 10 seconds. Check your connection or switch scrawl.engine to "windows".',
            err,
          );
        }
        if (signal?.aborted) {
          throw new RecognitionError('Recognition cancelled.', err);
        }
        const detail = err instanceof Error ? err.message : String(err);
        throw new RecognitionError(
          `Could not reach the Google handwriting service (${detail}). Check your internet connection or switch scrawl.engine to "windows".`,
          err,
        );
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    },
    dispose() {},
  };
}
