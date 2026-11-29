import * as vscode from 'vscode';
import { getConfig } from './config';
import { correctCandidates, VocabularyCache } from './correct';
import { ErrorReporter } from './errors';
import { PAD_BODY, webviewHtml } from './html';
import { finiteOr, PadHostMessage, PadKey, PadWebviewMessage, sanitizeStrokes } from './messages';
import { RecognizerService, PRE_CONTEXT_LENGTH } from './recognizers';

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
    this.post({ type: 'init', symbols: config.symbols, engine: config.engine, delay: config.recognizeDelay });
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
        await this.apply((editor, builder) => {
          for (const sel of editor.selections) {
            builder.replace(sel, String(message.text ?? ''));
          }
        });
        break;
      case 'key':
        await this.pressKey(message.key);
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
      const candidates = document
        ? correctCandidates(
            recognized,
            this.vocabulary.get(document.uri.toString(), document.version, () => document.getText()),
          )
        : recognized.slice(0, 8);
      if (getConfig().autoInsert && candidates.length > 0) {
        await this.apply((editor, builder) => {
          for (const sel of editor.selections) {
            builder.replace(sel, candidates[0]);
          }
        });
        this.post({ type: 'cleared', requestId: message.requestId });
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

  private async apply(fn: (editor: vscode.TextEditor, builder: vscode.TextEditorEdit) => void): Promise<void> {
    const editor = this.target();
    if (!editor) {
      this.post({ type: 'error', message: this.errors.report(new Error('Open a text file to insert into.')) });
      return;
    }
    try {
      await editor.edit((builder) => fn(editor, builder));
    } catch (err) {
      this.post({ type: 'error', message: this.errors.report(err) });
    }
  }

  private async pressKey(key: PadKey): Promise<void> {
    await this.apply((editor, builder) => {
      const doc = editor.document;
      for (const sel of editor.selections) {
        if (key === 'space') {
          builder.replace(sel, ' ');
        } else if (key === 'newline') {
          const indent = /^[ \t]*/.exec(doc.lineAt(sel.start.line).text)?.[0] ?? '';
          builder.replace(sel, `\n${indent}`);
        } else if (!sel.isEmpty) {
          builder.delete(sel);
        } else if (sel.start.character > 0) {
          builder.delete(new vscode.Range(sel.start.line, sel.start.character - 1, sel.start.line, sel.start.character));
        } else if (sel.start.line > 0) {
          builder.delete(new vscode.Range(doc.lineAt(sel.start.line - 1).range.end, sel.start));
        }
      }
    });
  }
}
