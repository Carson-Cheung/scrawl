import * as path from 'path';
import * as vscode from 'vscode';
import { getConfig, getEditorFont } from './config';
import { CORRECTION_CONTEXT_LENGTH, correctCandidates, VocabularyCache } from './correct';
import { ErrorReporter } from './errors';
import { HistoryService } from './historyService';
import { WRITE_ON_FILE_BODY, webviewHtml } from './html';
import { FileHostMessage, FileWebviewMessage, finiteOr, sanitizeStrokes } from './messages';
import { placeInk } from './placement';
import { RecognizerService, PRE_CONTEXT_LENGTH } from './recognizers';

/** Ignore editor scroll events this long after we moved the editor ourselves. */
const SCROLL_GUARD_MS = 250;

class WriteOnFilePanel implements vscode.Disposable {
  readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private abort: AbortController | undefined;
  private renderTimer: NodeJS.Timeout | undefined;
  private guardUntil = 0;
  private ready = false;
  private readonly vocabulary = new VocabularyCache();

  constructor(
    private readonly document: vscode.TextDocument,
    extensionUri: vscode.Uri,
    private readonly service: RecognizerService,
    private readonly errors: ErrorReporter,
    private readonly history: HistoryService,
    onDispose: () => void,
  ) {
    this.panel = vscode.window.createWebviewPanel(
      'scrawl.writeOnFile',
      `Scrawl: ${path.basename(document.fileName)}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
      },
    );
    this.panel.webview.html = webviewHtml(this.panel.webview, extensionUri, {
      title: this.panel.title,
      body: WRITE_ON_FILE_BODY,
      scripts: ['ink.js', 'writeOnFile.js'],
    });

    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((m: FileWebviewMessage) => void this.onMessage(m)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document === this.document) {
          this.scheduleRender();
        }
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
        if (e.textEditor.document === this.document && Date.now() > this.guardUntil) {
          this.post({ type: 'scroll', line: e.visibleRanges[0]?.start.line ?? 0 });
        }
      }),
      this.panel.onDidDispose(() => {
        this.release();
        onDispose();
      }),
    );
  }

  reveal(): void {
    this.panel.reveal(this.panel.viewColumn, true);
  }

  sendRender(): void {
    if (!this.ready) {
      return;
    }
    const lines: string[] = [];
    for (let i = 0; i < this.document.lineCount; i++) {
      lines.push(this.document.lineAt(i).text);
    }
    const config = getConfig();
    this.post({
      type: 'render',
      lines,
      font: getEditorFont(this.document),
      engine: config.engine,
      delay: config.recognizeDelay,
    });
  }

  dispose(): void {
    this.panel.dispose();
  }

  private release(): void {
    this.abort?.abort();
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
    }
    this.disposables.forEach((d) => d.dispose());
    this.disposables.length = 0;
  }

  private post(message: FileHostMessage): void {
    void this.panel.webview.postMessage(message);
  }

  private scheduleRender(): void {
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
    }
    this.renderTimer = setTimeout(() => this.sendRender(), 50);
  }

  private visibleEditor(): vscode.TextEditor | undefined {
    return vscode.window.visibleTextEditors.find((e) => e.document === this.document);
  }

  private async onMessage(message: FileWebviewMessage): Promise<void> {
    switch (message?.type) {
      case 'ready': {
        this.ready = true;
        this.sendRender();
        const editor = this.visibleEditor();
        if (editor?.visibleRanges[0]) {
          this.post({ type: 'scroll', line: editor.visibleRanges[0].start.line });
        }
        break;
      }
      case 'scroll': {
        const editor = this.visibleEditor();
        if (editor) {
          const line = Math.min(Math.max(Math.round(finiteOr(message.line, 0)), 0), this.document.lineCount - 1);
          this.guardUntil = Date.now() + SCROLL_GUARD_MS;
          editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.AtTop);
        }
        break;
      }
      case 'recognize':
        await this.recognize(message);
        break;
      case 'undoInsert':
      case 'redoInsert': {
        const result = await (message.type === 'undoInsert' ? this.history.undo(this.document) : this.history.redo(this.document));
        this.post({ type: 'status', ...result });
        break;
      }
      case 'insert':
        await this.insert(String(message.text ?? ''), finiteOr(message.line, 0), finiteOr(message.column, 0));
        break;
    }
  }

  private async recognize(message: Extract<FileWebviewMessage, { type: 'recognize' }>): Promise<void> {
    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;
    const requestId = message.requestId;
    try {
      const strokes = sanitizeStrokes(message.strokes);
      const lengths: number[] = [];
      for (let i = 0; i < this.document.lineCount; i++) {
        lengths.push(this.document.lineAt(i).text.length);
      }
      const b = message.bounds;
      const p = message.start;
      const m = message.metrics;
      const place = placeInk(
        {
          minX: finiteOr(b?.minX, 0),
          minY: finiteOr(b?.minY, 0),
          maxX: finiteOr(b?.maxX, 0),
          maxY: finiteOr(b?.maxY, 0),
        },
        { x: finiteOr(p?.x, 0), y: finiteOr(p?.y, 0) },
        {
          lineHeight: finiteOr(m?.lineHeight, 0),
          charWidth: finiteOr(m?.charWidth, 0),
          paddingTop: finiteOr(m?.paddingTop, 0),
          textLeft: finiteOr(m?.textLeft, 0),
        },
        lengths,
      );
      const position = this.document.validatePosition(new vscode.Position(place.line, place.column));
      const before = this.document.offsetAt(position);
      const preContext = this.document.getText(
        new vscode.Range(this.document.positionAt(Math.max(0, before - PRE_CONTEXT_LENGTH)), position),
      );
      const recognized = await this.service.recognize(
        strokes,
        finiteOr(message.width, 0),
        finiteOr(message.height, 0),
        preContext,
        controller.signal,
      );
      if (controller.signal.aborted) {
        return;
      }
      const vocab = this.vocabulary.get(this.document.uri.toString(), this.document.version, () => this.document.getText());
      const localContext = this.document.getText(
        new vscode.Range(this.document.positionAt(Math.max(0, before - CORRECTION_CONTEXT_LENGTH)), position),
      );
      const candidates = correctCandidates(recognized, vocab, localContext).slice(0, 5);
      if (getConfig().autoInsert && candidates.length > 0) {
        await this.insert(candidates[0], place.line, place.column);
        this.post({ type: 'cleared', requestId });
        return;
      }
      this.post({ type: 'candidates', requestId, candidates, line: place.line, column: place.column });
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      this.post({ type: 'error', message: this.errors.report(err) });
    }
  }

  private async insert(text: string, line: number, column: number): Promise<void> {
    if (!text) {
      return;
    }
    const position = this.document.validatePosition(new vscode.Position(Math.max(0, Math.round(line)), Math.max(0, Math.round(column))));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(this.document.uri, position, text);
    const record = this.history.prepare(this.document, [{ range: new vscode.Range(position, position), text }]);
    if (await vscode.workspace.applyEdit(edit)) {
      record();
    } else {
      this.post({ type: 'error', message: this.errors.report(new Error('Could not edit the document.')) });
    }
  }
}

export class WriteOnFileManager implements vscode.Disposable {
  private readonly panels = new Map<string, WriteOnFilePanel>();
  private readonly closeListener: vscode.Disposable;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly service: RecognizerService,
    private readonly errors: ErrorReporter,
    private readonly history: HistoryService,
  ) {
    this.closeListener = vscode.workspace.onDidCloseTextDocument((doc) => {
      this.panels.get(doc.uri.toString())?.dispose();
    });
  }

  open(editor: vscode.TextEditor | undefined): void {
    if (!editor) {
      void vscode.window.showInformationMessage('Scrawl: open a text file first.');
      return;
    }
    const key = editor.document.uri.toString();
    const existing = this.panels.get(key);
    if (existing) {
      existing.reveal();
      return;
    }
    const panel = new WriteOnFilePanel(editor.document, this.context.extensionUri, this.service, this.errors, this.history, () =>
      this.panels.delete(key),
    );
    this.panels.set(key, panel);
  }

  refresh(): void {
    this.panels.forEach((p) => p.sendRender());
  }

  dispose(): void {
    this.closeListener.dispose();
    [...this.panels.values()].forEach((p) => p.dispose());
    this.panels.clear();
  }
}
