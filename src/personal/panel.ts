import * as vscode from 'vscode';
import { webviewHtml } from '../html';
import { sanitizeStrokes } from '../messages';
import { resolveLineHeight } from '../placement';
import { getConfig } from '../config';
import { describeChar, FocusItem, isTrainingChar, nextPrompt, TRAINING_CHARS } from './charset';
import { recognizeInk } from './decode';
import { commonAccuracy, readyToSwitch } from './learn';
import { usePersonalEngine } from './learner';
import { panelBody } from './panelHtml';
import { pickSnippet, snippetsFromText } from './snippets';
import { compactStrokes, newId } from './store';
import { PersonalTrainer } from './trainer';

const WEAK_THRESHOLD = 0.9;
const WEAK_LIMIT = 8;
const EXTRA_SAMPLES = 5;
const RECENT_SNIPPETS = 5;

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

type WebviewMessage =
  | { type: 'ready' }
  | { type: 'sample'; char: string; strokes: unknown; guide: { baseline: unknown; xHeight: unknown } }
  | { type: 'redo' }
  | { type: 'skip' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'trainNow' }
  | { type: 'trainWeak' }
  | { type: 'useEngine' }
  | { type: 'practiceNext' }
  | { type: 'practiceRecognize'; requestId: number; strokes: unknown }
  | { type: 'practiceSave'; text: string; strokes: unknown };

export interface AccuracyRow {
  char: string;
  name: string;
  samples: number;
  correct: number;
  total: number;
}

function samplesPerChar(): number {
  const value = vscode.workspace.getConfiguration('scrawl').get<number>('personal.samplesPerChar') ?? 10;
  return Math.min(50, Math.max(3, Math.round(value)));
}

/** The guide x-height: about the size people write at over the Write on File panel. */
function guideXHeight(): number {
  const e = vscode.workspace.getConfiguration('editor');
  const size = e.get<number>('fontSize') ?? 14;
  const lineHeight = resolveLineHeight(size, e.get<number>('lineHeight') ?? 0);
  return Math.round(Math.min(56, Math.max(20, lineHeight * 1.5)));
}

/** The training webview: prompts characters, collects practice lines and shows accuracy. */
export class TrainingPanel implements vscode.Disposable {
  private static instance: TrainingPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private prompt: string | undefined;
  private readonly skipped = new Set<string>();
  private focus: FocusItem[] = [];
  /** Samples written while this panel was open, newest last, for Redo last. */
  private readonly written: { id: string; char: string }[] = [];
  private readonly recentSnippets: string[] = [];
  private lastEditor: vscode.TextEditor | undefined;

  static show(extensionUri: vscode.Uri, trainer: PersonalTrainer): void {
    if (TrainingPanel.instance) {
      TrainingPanel.instance.panel.reveal();
      return;
    }
    TrainingPanel.instance = new TrainingPanel(extensionUri, trainer);
  }

  static disposeInstance(): void {
    TrainingPanel.instance?.dispose();
  }

  private constructor(
    extensionUri: vscode.Uri,
    private readonly trainer: PersonalTrainer,
  ) {
    this.lastEditor = vscode.window.activeTextEditor;
    this.panel = vscode.window.createWebviewPanel(
      'scrawl.trainPersonal',
      'Scrawl: Train Handwriting',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
      },
    );
    const css = this.panel.webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'train.css'));
    this.panel.webview.html = webviewHtml(this.panel.webview, extensionUri, {
      title: this.panel.title,
      body: panelBody(css.toString()),
      scripts: ['ink.js', 'train.js'],
    });
    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((m: WebviewMessage) => void this.onMessage(m).catch((err) => this.error(err))),
      this.panel.onDidDispose(() => this.release()),
      vscode.window.onDidChangeActiveTextEditor((e) => {
        if (e) this.lastEditor = e;
      }),
      trainer.onDidProgress((state) => this.post({ type: 'training', ...state })),
      trainer.onDidTrain(() => {
        this.sendAccuracy();
        this.sendProgress();
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('scrawl.engine')) this.sendAccuracy();
      }),
      trainer.onDidChangeSamples(() => this.sendProgress()),
    );
  }

  dispose(): void {
    this.panel.dispose();
  }

  private release(): void {
    TrainingPanel.instance = undefined;
    this.disposables.forEach((d) => d.dispose());
    this.disposables.length = 0;
  }

  private post(message: Record<string, unknown>): void {
    void this.panel.webview.postMessage(message);
  }

  private error(err: unknown): void {
    this.post({ type: 'status', message: err instanceof Error ? err.message : String(err), error: true });
  }

  private async onMessage(message: WebviewMessage): Promise<void> {
    switch (message?.type) {
      case 'ready':
        await this.trainer.ready();
        this.post({
          type: 'init',
          xHeight: guideXHeight(),
          delay: Math.max(500, vscode.workspace.getConfiguration('scrawl').get<number>('recognizeDelay') ?? 800),
        });
        this.advance();
        this.sendAccuracy();
        break;
      case 'sample':
        this.addSample(message);
        break;
      case 'redo':
        this.redo();
        break;
      case 'skip':
        if (this.prompt) {
          this.skipped.add(this.prompt);
          if (this.focus[0]?.char === this.prompt) this.focus.shift();
        }
        this.advance();
        break;
      case 'pause':
        await this.trainer.flush();
        this.post({ type: 'paused', samples: this.trainer.samples.length });
        await this.trainer.trainNow();
        break;
      case 'resume':
        this.advance();
        break;
      case 'trainNow':
        await this.trainer.flush();
        await this.trainer.trainNow();
        break;
      case 'trainWeak':
        this.trainWeak();
        break;
      case 'useEngine':
        await usePersonalEngine();
        void vscode.window.showInformationMessage('Scrawl: now using the personal engine.');
        break;
      case 'practiceNext':
        this.sendSnippet();
        break;
      case 'practiceRecognize':
        this.practiceRecognize(message);
        break;
      case 'practiceSave':
        this.practiceSave(message);
        break;
    }
  }

  private addSample(message: Extract<WebviewMessage, { type: 'sample' }>): void {
    const char = typeof message.char === 'string' ? message.char : '';
    const strokes = sanitizeStrokes(message.strokes);
    const baseline = finite(message.guide?.baseline);
    const xHeight = finite(message.guide?.xHeight);
    if (!isTrainingChar(char) || strokes.length === 0 || baseline === undefined || !xHeight || xHeight <= 0) {
      return;
    }
    const id = newId();
    this.trainer.addSample({ id, char, strokes: compactStrokes(strokes), guide: { baseline, xHeight }, created: Date.now() });
    this.written.push({ id, char });
    const focused = this.focus[0];
    if (focused?.char === char && --focused.remaining <= 0) {
      this.focus.shift();
    }
    this.advance();
  }

  private redo(): void {
    const last = this.written.pop();
    if (!last) {
      this.post({ type: 'status', message: 'Nothing to redo in this session.', error: false });
      return;
    }
    this.trainer.removeSample(last.id);
    this.skipped.delete(last.char);
    this.setPrompt(last.char);
  }

  private advance(): void {
    this.setPrompt(nextPrompt(this.trainer.counts(), samplesPerChar(), this.skipped, this.focus));
  }

  private setPrompt(char: string | undefined): void {
    this.prompt = char;
    const counts = this.trainer.counts();
    const target = samplesPerChar();
    if (char === undefined) {
      this.post({ type: 'prompt', char: null });
    } else {
      const have = counts.get(char) ?? 0;
      const focused = this.focus[0]?.char === char;
      this.post({
        type: 'prompt',
        char,
        name: describeChar(char),
        index: have + 1,
        target: focused ? have + this.focus[0].remaining : Math.max(target, have + 1),
      });
    }
    this.sendProgress();
  }

  private sendProgress(): void {
    const target = samplesPerChar();
    const counts = this.trainer.counts();
    let done = 0;
    for (const c of TRAINING_CHARS) {
      done += Math.min(target, counts.get(c) ?? 0);
    }
    this.post({
      type: 'progress',
      done,
      total: TRAINING_CHARS.length * target,
      samples: this.trainer.samples.length,
      practice: this.trainer.practice.length,
      useLines: this.trainer.useLines.length,
      useChars: this.trainer.model?.json.useCharCount ?? 0,
    });
  }

  private accuracyRows(): AccuracyRow[] {
    const counts = this.trainer.counts();
    const perChar = this.trainer.model?.json.accuracy?.perChar ?? {};
    return TRAINING_CHARS.filter((c) => counts.has(c)).map((char) => ({
      char,
      name: describeChar(char),
      samples: counts.get(char) ?? 0,
      correct: perChar[char]?.correct ?? 0,
      total: perChar[char]?.total ?? 0,
    }));
  }

  private sendAccuracy(): void {
    const json = this.trainer.model?.json;
    this.post({
      type: 'accuracy',
      rows: this.accuracyRows(),
      heldOut: json?.accuracy?.heldOut ?? null,
      trainedAt: json?.trainedAt ?? null,
      suggest: json && getConfig().engine !== 'personal' && readyToSwitch(json) ? Math.round((commonAccuracy(json) ?? 0) * 100) : null,
    });
  }

  private trainWeak(): void {
    if (!this.trainer.model?.json.accuracy) {
      this.post({
        type: 'status',
        message: 'No accuracy yet: train first. Characters need at least 5 samples to be checked.',
        error: false,
      });
      return;
    }
    const weak = this.accuracyRows()
      .filter((r) => r.total > 0 && r.correct / r.total < WEAK_THRESHOLD)
      .sort((a, b) => a.correct / a.total - b.correct / b.total || b.total - a.total)
      .slice(0, WEAK_LIMIT);
    if (weak.length === 0) {
      this.post({ type: 'status', message: 'No weak characters: every held-out sample was recognized.', error: false });
      return;
    }
    this.focus = weak.map((r) => ({ char: r.char, remaining: EXTRA_SAMPLES }));
    this.post({ type: 'show', view: 'chars' });
    this.advance();
  }

  private sendSnippet(): void {
    const doc = this.lastEditor && !this.lastEditor.document.isClosed ? this.lastEditor.document : undefined;
    const pool = doc ? snippetsFromText(doc.getText()) : [];
    const text = pickSnippet(pool, this.recentSnippets);
    this.recentSnippets.push(text);
    if (this.recentSnippets.length > RECENT_SNIPPETS) this.recentSnippets.shift();
    this.post({ type: 'snippet', text, fromDocument: pool.length > 0 });
  }

  private practiceRecognize(message: Extract<WebviewMessage, { type: 'practiceRecognize' }>): void {
    const model = this.trainer.model;
    const requestId = finite(message.requestId) ?? 0;
    if (!model) {
      this.post({
        type: 'practiceResult',
        requestId,
        candidates: [],
        error: 'Nothing to recognize with yet: write some characters first and let the engine train.',
      });
      return;
    }
    const strokes = sanitizeStrokes(message.strokes);
    this.post({ type: 'practiceResult', requestId, candidates: recognizeInk(model, strokes, 5) });
  }

  private practiceSave(message: Extract<WebviewMessage, { type: 'practiceSave' }>): void {
    const text = typeof message.text === 'string' ? message.text.replace(/\s+/g, ' ').trim() : '';
    const strokes = sanitizeStrokes(message.strokes);
    if (!text || text.length > 200 || strokes.length === 0) {
      return;
    }
    this.trainer.addPractice({ id: newId(), text, strokes: compactStrokes(strokes), created: Date.now() });
    this.post({ type: 'status', message: `Saved "${text}".`, error: false });
    this.sendSnippet();
  }
}
