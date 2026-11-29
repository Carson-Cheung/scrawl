import { promises as fs } from 'fs';
import * as path from 'path';
import { RecognitionError, RecognitionRequest, Recognizer, ScoredCandidate } from '../recognizers/types';
import { recognizeInkScored } from './decode';
import { PersonalModel } from './model';
import { MODEL_FILE, readModelFile } from './store';

export const TRAIN_COMMAND = 'scrawl.trainPersonal';
const MAX_CANDIDATES = 8;

/** A recognition error with a button that runs a command. */
export class ActionableRecognitionError extends RecognitionError {
  constructor(
    message: string,
    readonly action: { title: string; command: string },
  ) {
    super(message);
  }
}

export function notTrainedError(): ActionableRecognitionError {
  return new ActionableRecognitionError("Your personal engine isn't trained yet. Run 'Scrawl: Train Personal Handwriting'.", {
    title: 'Train Personal Handwriting',
    command: TRAIN_COMMAND,
  });
}

/**
 * The offline engine trained on the user's own samples. It reads the model
 * the trainer saved and reloads it whenever the file changes.
 */
export function createPersonalRecognizer(storageDir: string): Recognizer {
  const file = path.join(storageDir, MODEL_FILE);
  let cache: { mtime: number; model: PersonalModel } | undefined;

  async function load(): Promise<PersonalModel | undefined> {
    let mtime: number;
    try {
      mtime = (await fs.stat(file)).mtimeMs;
    } catch {
      cache = undefined;
      return undefined;
    }
    if (cache?.mtime !== mtime) {
      const json = await readModelFile(storageDir);
      cache = json ? { mtime, model: new PersonalModel(json) } : undefined;
    }
    return cache?.model;
  }

  async function recognizeScored(request: RecognitionRequest, signal?: AbortSignal): Promise<ScoredCandidate[]> {
    const model = await load();
    if (!model) {
      throw notTrainedError();
    }
    if (signal?.aborted) {
      return [];
    }
    return recognizeInkScored(
      model,
      request.strokes.map((s) => ({ x: s.x, y: s.y })),
      MAX_CANDIDATES,
      request.xHeightHint,
    );
  }

  return {
    id: 'personal',
    async recognize(request: RecognitionRequest, signal?: AbortSignal): Promise<string[]> {
      return (await recognizeScored(request, signal)).map((c) => c.text);
    },
    recognizeScored,
    dispose(): void {
      cache = undefined;
    },
  };
}
