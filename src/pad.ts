import * as vscode from 'vscode';
import { getConfig, toggleTurbo } from './config';
import { CORRECTION_CONTEXT_LENGTH, correctCandidates, VocabularyCache } from './correct';
import { ErrorReporter } from './errors';
import { EditSpec, HistoryService } from './historyService';
import { PAD_BODY, webviewHtml } from './html';
import { finiteOr, PadHostMessage, PadKey, PadWebviewMessage, sanitizeStrokes } from './messages';
import { RecognizerService, PRE_CONTEXT_LENGTH } from './recognizers';
import { TURBO_ALTERNATIVES } from './turbo';
import { setInputFocusContext } from './writeOnFile';

const IGNORED_SCHEMES = new Set(['output', 'debug', 'vscode-scm', 'comment']);

function isEditable(editor: vscode.TextEditor | undefined): editor is vscode.TextEditor {
  return !!editor && !editor.document.isClosed && !IGNORED_SCHEMES.has(editor.document.uri.scheme);
}

export class PadViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewType = 'scrawl.pad';

  private view: vscode.WebviewView | undefined;
  private lastEditor: vscode.TextEditor | undefined;
  private abort: AbortController | undefined;
  private readonly vocabulary = new VocabularyCache();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly service: RecognizerService,
    private readonly errors: ErrorReporter,
    private readonly history: HistoryService,
  ) {
    // Focusing the webview clears activeTextEditor, so remember the last real one.
    if (isEditable(vscode.window.activeTextEditor)) {
      this.lastEditor = vscode.window.activeTextEditor;
    }
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((e) => {
        if (isEditable(e)) {
          this.lastEditor = e;
        }
      }),
    );
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };
    view.webview.html = webviewHtml(view.webview, this.extensionUri, {
      title: 'Scrawl',
      body: PAD_BODY,
      scripts: ['ink.js', 'pad.js'],
    });
    view.webview.onDidReceiveMessage((m: PadWebviewMessage) => void this.onMessage(m), undefined, this.disposables);
    view.onDidDispose(() => {
      this.abort?.abort();
      this.view = undefined;
    });
  }

  refresh(): void {
    this.sendInit();
  }

  dispose(): void {
    this.abort?.abort();
    this.disposables.forEach((d) => d.dispose());
  }

  private post(message: PadHostMessage): void {
    void this.view?.webview.postMessage(message);
  }

  private sendInit(): void {
    const config = getConfig();
    this.post({ type: 'init', symbols: config.symbols, engine: config.engine, delay: config.recognizeDelay, turbo: config.turbo });
  }

  private async onMessage(message: PadWebviewMessage): Promise<void> {
    switch (message?.type) {
      case 'ready':
        this.sendInit();
        break;
      case 'recognize':
        await this.recognize(message);
        break;
      case 'insert':
        await this.replaceSelections(String(message.text ?? ''));
        break;
      case 'key':
        await this.pressKey(message.key);
        break;
      case 'undoInsert':
      case 'redoInsert':
        await this.stepHistory(message.type === 'undoInsert');
        break;
      case 'replaceInsert': {
        const document = this.target()?.document;
        if (document) {
          const result = await this.history.replaceLast(document, String(message.from ?? ''), String(message.to ?? ''));
          this.post({ type: 'status', ...result });
        }
        break;
      }
      case 'toggleTurbo':
        await toggleTurbo();
        break;
      case 'inputFocus':
        setInputFocusContext(message.focused === true);
        break;
    }
  }

  private async recognize(message: Extract<PadWebviewMessage, { type: 'recognize' }>): Promise<void> {
    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;
    try {
      const editor = this.target();
      const document = editor?.document;
      const cursor = editor?.selection.start;
      const preContext =
        document && cursor
          ? document.getText(
              new vscode.Range(document.positionAt(Math.max(0, document.offsetAt(cursor) - PRE_CONTEXT_LENGTH)), cursor),
            )
          : '';
      const recognized = await this.service.recognize(
        sanitizeStrokes(message.strokes),
        finiteOr(message.width, 0),
        finiteOr(message.height, 0),
        preContext,
        controller.signal,
      );
      if (controller.signal.aborted) {
        return;
      }
      const candidates =
        document && cursor
          ? correctCandidates(
              recognized,
              this.vocabulary.get(document.uri.toString(), document.version, () => document.getText()),
              document.getText(
                new vscode.Range(
                  document.positionAt(Math.max(0, document.offsetAt(cursor) - CORRECTION_CONTEXT_LENGTH)),
                  cursor,
                ),
              ),
            )
          : recognized.slice(0, 8);
      if (getConfig().turbo && candidates.length > 0) {
        if (await this.replaceSelections(candidates[0])) {
          this.post({
            type: 'inserted',
            requestId: message.requestId,
            text: candidates[0],
            alternatives: candidates.slice(1, 1 + TURBO_ALTERNATIVES),
          });
        }
        return;
      }
      this.post({ type: 'candidates', requestId: message.requestId, candidates });
    } catch (err) {
      if (!controller.signal.aborted) {
        this.post({ type: 'error', message: this.errors.report(err) });
      }
    }
  }

  private target(): vscode.TextEditor | undefined {
    const visible = vscode.window.visibleTextEditors;
    if (this.lastEditor && visible.includes(this.lastEditor)) {
      return this.lastEditor;
    }
    return visible.find(isEditable);
  }

  private async apply(plan: (editor: vscode.TextEditor) => EditSpec[]): Promise<boolean> {
    const editor = this.target();
    if (!editor) {
      this.post({ type: 'error', message: this.errors.report(new Error('Open a text file to insert into.')) });
      return false;
    }
    try {
      const edits = plan(editor);
      const record = this.history.prepare(editor.document, edits);
      if (await editor.edit((builder) => edits.forEach((e) => builder.replace(e.range, e.text)))) {
        record();
        return true;
      }
    } catch (err) {
      this.post({ type: 'error', message: this.errors.report(err) });
    }
    return false;
  }

  private replaceSelections(text: string): Promise<boolean> {
    return this.apply((editor) => editor.selections.map((range) => ({ range, text })));
  }

  private async stepHistory(undo: boolean): Promise<void> {
    const document = this.target()?.document;
    if (!document) {
      this.post({ type: 'status', message: 'Open a text file first', error: true });
      return;
    }
    const result = await (undo ? this.history.undo(document) : this.history.redo(document));
    this.post({ type: 'status', ...result });
  }

  private async pressKey(key: PadKey): Promise<void> {
    await this.apply((editor) => {
      const doc = editor.document;
      const edits: EditSpec[] = [];
      for (const sel of editor.selections) {
        if (key === 'space') {
          edits.push({ range: sel, text: ' ' });
        } else if (key === 'newline') {
          const indent = /^[ 	]*/.exec(doc.lineAt(sel.start.line).text)?.[0] ?? '';
          edits.push({ range: sel, text: `
${indent}` });
        } else if (!sel.isEmpty) {
          edits.push({ range: sel, text: '' });
        } else if (sel.start.character > 0) {
          edits.push({
            range: new vscode.Range(sel.start.line, sel.start.character - 1, sel.start.line, sel.start.character),
            text: '',
          });
        } else if (sel.start.line > 0) {
          edits.push({ range: new vscode.Range(doc.lineAt(sel.start.line - 1).range.end, sel.start), text: '' });
        }
      }
      return edits;
    });
  }
}
