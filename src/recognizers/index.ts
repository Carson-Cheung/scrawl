import * as vscode from 'vscode';
import { getConfig } from '../config';
import { createPersonalRecognizer } from '../personal/recognizer';
import { createEnsembleRecognizer } from './ensemble';
import { createGoogleRecognizer } from './google';
import { Recognition, RecognitionRequest, Recognizer, recognizeWithScores } from './types';
import { createWindowsRecognizer } from './windows';

/** How much text before the insertion point is worth sending as context. */
export const PRE_CONTEXT_LENGTH = 20;

export type EngineId = Recognizer['id'];

export interface RecognizerContext {
  extensionPath: string;
  /** Where the personal engine keeps its samples and model. */
  storagePath: string;
}

export function createRecognizer(id: EngineId, ctx: RecognizerContext): Recognizer {
  if (id === 'auto') {
    const engines: Recognizer[] = [createPersonalRecognizer(ctx.storagePath), createGoogleRecognizer()];
    if (process.platform === 'win32') {
      engines.push(createWindowsRecognizer(ctx));
    }
    return createEnsembleRecognizer(engines);
  }
  if (id === 'personal') {
    return createPersonalRecognizer(ctx.storagePath);
  }
  return id === 'windows' ? createWindowsRecognizer(ctx) : createGoogleRecognizer();
}

export function personalStoragePath(context: vscode.ExtensionContext): string {
  return vscode.Uri.joinPath(context.globalStorageUri, 'personal').fsPath;
}

const NOTICE_KEY = 'scrawl.googleNoticeShown';

/** Owns the active recognizer and swaps it when `scrawl.engine` changes. */
export class RecognizerService implements vscode.Disposable {
  private current: Recognizer | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {}

  async recognize(
    strokes: RecognitionRequest['strokes'],
    width: number,
    height: number,
    preContext: string,
    signal?: AbortSignal,
    xHeightHint?: number,
  ): Promise<Recognition> {
    const config = getConfig();
    if (this.current && this.current.id !== config.engine) {
      this.reset();
    }
    if (!this.current) {
      this.current = createRecognizer(config.engine, {
        extensionPath: this.context.extensionPath,
        storagePath: personalStoragePath(this.context),
      });
    }
    if (config.engine === 'google' || config.engine === 'auto') {
      this.showGoogleNotice();
    }
    return recognizeWithScores(
      this.current,
      { strokes, width, height, language: config.language, preContext, xHeightHint },
      signal,
    );
  }

  reset(): void {
    this.current?.dispose();
    this.current = undefined;
  }

  dispose(): void {
    this.reset();
  }

  private showGoogleNotice(): void {
    if (this.context.globalState.get<boolean>(NOTICE_KEY)) {
      return;
    }
    void this.context.globalState.update(NOTICE_KEY, true);
    const offline = 'Use Windows (offline)';
    void vscode.window
      .showInformationMessage(
        'Scrawl sends your drawings to Google to recognize them. Switch to the offline Windows engine to keep them on this machine.',
        offline,
      )
      .then((choice) => {
        if (choice === offline) {
          return vscode.workspace.getConfiguration('scrawl').update('engine', 'windows', vscode.ConfigurationTarget.Global);
        }
        return undefined;
      });
  }
}
