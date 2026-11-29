import * as path from 'path';
import * as vscode from 'vscode';
import { completionHints } from './completions';
import { getConfig, getEditorFont, getIndentStyle, setWriteZoom, toggleTurbo } from './config';
import { CORRECTION_CONTEXT_LENGTH, correctCandidates, VocabularyCache } from './correct';
import { ErrorReporter } from './errors';
import { HistoryService } from './historyService';
import type { AppliedEdit, Drawing, UseLearner } from './personal/learner';
import { WRITE_ON_FILE_BODY, webviewHtml } from './html';
import { FileHostMessage, FileWebviewMessage, finiteOr, sanitizeStrokes, SyntaxColors } from './messages';
import { DEFAULT_ZOOM, InsertPlan, placeInk, planInsertion, resolveCaretPosition, shiftOffset, visualWidth } from './placement';
import { RecognizerService, PRE_CONTEXT_LENGTH } from './recognizers';
import { DeletePlan, planScribbleDelete } from './scribble';
import { SyntaxHighlighter } from './syntax/highlighter';
import { DEFAULT_COLOR, LineTokenizer } from './syntax/tokens';
import { TURBO_ALTERNATIVES } from './turbo';

/** Ignore editor scroll events this long after we moved the editor ourselves. */
const SCROLL_GUARD_MS = 250;
/** Larger files are shown without syntax colors to keep every edit cheap. */
const MAX_HIGHLIGHT_LINES = 5000;

export function setInputFocusContext(focused: boolean): void {
  void vscode.commands.executeCommand('setContext', 'scrawl.textInputFocus', focused);
}

class WriteOnFilePanel implements vscode.Disposable {
  readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private abort: AbortController | undefined;
  private renderTimer: NodeJS.Timeout | undefined;
  private guardUntil = 0;
  private ready = false;
  private readonly vocabulary = new VocabularyCache();
  private tokenizer: LineTokenizer | undefined;
  private tokenizerVersion = -1;
  private highlightFailed = false;
  /** Offset just after the last text Scrawl inserted; Enter adds a line there. */
  private caret: number | undefined;
  /** The drawing whose candidates are showing, to learn from once one is inserted. */
  private drawing: Drawing | undefined;

  constructor(
    private readonly document: vscode.TextDocument,
    extensionUri: vscode.Uri,
    private readonly service: RecognizerService,
    private readonly errors: ErrorReporter,
    private readonly history: HistoryService,
    private readonly highlighter: SyntaxHighlighter,
    private readonly learner: UseLearner | undefined,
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
          if (this.caret !== undefined) {
            this.caret = shiftOffset(
              this.caret,
              e.contentChanges.map((c) => ({ offset: c.rangeOffset, length: c.rangeLength, text: c.text })),
            );
          }
          this.scheduleRender();
        }
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
        if (e.textEditor.document === this.document && Date.now() > this.guardUntil) {
          this.post({ type: 'scroll', line: e.visibleRanges[0]?.start.line ?? 0 });
        }
      }),
      this.highlighter.onDidChange(() => {
        this.tokenizer = undefined;
        void this.highlighter.prepare(this.document.languageId).then(() => this.scheduleRender());
      }),
      this.panel.onDidDispose(() => {
        this.release();
        onDispose();
      }),
    );
    void this.highlighter.prepare(document.languageId).then((ok) => ok && this.scheduleRender());
  }

  reveal(): void {
    this.panel.reveal(this.panel.viewColumn, true);
  }

  sendRender(): void {
    if (!this.ready) {
      return;
    }
    const lines = this.documentLines();
    const config = getConfig();
    const font = getEditorFont(this.document);
    let caret: { line: number; column: number } | null = null;
    if (this.caret !== undefined) {
      const pos = this.document.positionAt(this.caret);
      caret = { line: pos.line, column: visualWidth(lines[pos.line].slice(0, pos.character), font.tabSize) };
    }
    this.post({
      type: 'render',
      lines,
      font,
      engine: config.engine,
      delay: config.recognizeDelay,
      turbo: config.turbo,
      zoom: config.writeZoom,
      syntax: this.highlight(lines),
      caret,
    });
  }

  dispose(): void {
    this.panel.dispose();
  }

  private highlight(lines: string[]): SyntaxColors | null {
    if (this.highlightFailed || lines.length > MAX_HIGHLIGHT_LINES) {
      return null;
    }
    try {
      if (!this.tokenizer || this.tokenizerVersion !== this.highlighter.version) {
        this.tokenizer = this.highlighter.createTokenizer(this.document.languageId);
        this.tokenizerVersion = this.highlighter.version;
      }
      if (!this.tokenizer) {
        return null;
      }
      return { colors: this.highlighter.colors(), defaultColor: DEFAULT_COLOR, tokens: this.tokenizer.update(lines) };
    } catch (err) {
      // A broken grammar should not take the panel down; show plain text from now on.
      this.highlightFailed = true;
      this.tokenizer = undefined;
      this.highlighter.log(`tokenizing ${this.document.fileName} failed`, err);
      return null;
    }
  }

  private release(): void {
    this.abort?.abort();
    this.learner?.setDrawing(this, false);
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
    }
    this.disposables.forEach((d) => d.dispose());
    this.disposables.length = 0;
    setInputFocusContext(false);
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
      case 'insert': {
        const text = String(message.text ?? '');
        const drawing = this.drawing && this.drawing.requestId === message.requestId ? this.drawing : undefined;
        this.drawing = undefined;
        const applied = await this.insert(text, finiteOr(message.line, 0), finiteOr(message.column, 0));
        if (applied && drawing) {
          this.learner?.capture(this.document, [applied], drawing, text, false);
        }
        break;
      }
      case 'newline':
        await this.newline();
        break;
      case 'setCaret':
        this.setCaretAt(finiteOr(message.line, 0), finiteOr(message.column, 0));
        break;
      case 'newlineAt':
        await this.newlineAt(finiteOr(message.line, 0), finiteOr(message.column, 0));
        break;
      case 'backspace':
        await this.backspace();
        break;
      case 'replaceInsert': {
        const from = String(message.from ?? '');
        const to = String(message.to ?? '');
        const replace = () => this.history.replaceLast(this.document, from, to);
        const result = await (this.learner ? this.learner.swap(this.document, from, to, replace) : replace());
        this.post({ type: 'status', ...result });
        break;
      }
      case 'toggleTurbo':
        await toggleTurbo();
        break;
      case 'setZoom':
        await setWriteZoom(finiteOr(message.zoom, DEFAULT_ZOOM));
        break;
      case 'inputFocus':
        setInputFocusContext(message.focused === true);
        break;
      case 'activity':
        if (typeof message.drawing === 'boolean') {
          this.learner?.setDrawing(this, message.drawing);
        } else {
          this.learner?.noteActivity();
        }
        break;
    }
  }

  private eol(): string {
    return this.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  }

  private documentLines(): string[] {
    const lines: string[] = [];
    for (let i = 0; i < this.document.lineCount; i++) {
      lines.push(this.document.lineAt(i).text);
    }
    return lines;
  }

  private plan(line: number, column: number, inserted?: string): InsertPlan {
    return planInsertion({ line, column }, this.documentLines(), this.eol(), getIndentStyle(this.document), inserted);
  }

  private async recognize(message: Extract<FileWebviewMessage, { type: 'recognize' }>): Promise<void> {
    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;
    const requestId = message.requestId;
    this.drawing = undefined;
    this.learner?.noteActivity();
    try {
      const strokes = sanitizeStrokes(message.strokes);
      const b = message.bounds;
      const p = message.start;
      const m = message.metrics;
      const bounds = {
        minX: finiteOr(b?.minX, 0),
        minY: finiteOr(b?.minY, 0),
        maxX: finiteOr(b?.maxX, 0),
        maxY: finiteOr(b?.maxY, 0),
      };
      const metrics = {
        lineHeight: finiteOr(m?.lineHeight, 0),
        charWidth: finiteOr(m?.charWidth, 0),
        paddingTop: finiteOr(m?.paddingTop, 0),
        textLeft: finiteOr(m?.textLeft, 0),
      };
      const deletePlan = planScribbleDelete(strokes, bounds, metrics, this.documentLines(), getEditorFont(this.document).tabSize);
      if (deletePlan) {
        await this.deleteRange(deletePlan, requestId);
        return;
      }
      const engine = getConfig().engine;
      const target = placeInk(bounds, { x: finiteOr(p?.x, 0), y: finiteOr(p?.y, 0) }, metrics);
      const plan = this.plan(target.line, target.column);
      const position = new vscode.Position(plan.line, plan.character);
      const before = this.document.offsetAt(position);
      const textBefore = (length: number) =>
        this.document.getText(new vscode.Range(this.document.positionAt(Math.max(0, before - length)), position)) + plan.prefix;
      const lineHeight = finiteOr(m?.lineHeight, 0);
      const xHeightHint = lineHeight > 0 ? lineHeight * 0.75 : undefined;
      const { candidates: recognized, scores } = await this.service.recognize(
        strokes,
        finiteOr(message.width, 0),
        finiteOr(message.height, 0),
        textBefore(PRE_CONTEXT_LENGTH).slice(-PRE_CONTEXT_LENGTH),
        controller.signal,
        xHeightHint,
      );
      if (controller.signal.aborted) {
        return;
      }
      const vocab = this.vocabulary.get(
        this.document.uri.toString(),
        this.document.version,
        () => this.document.getText(),
        this.document.languageId,
      );
      const hints = await completionHints(this.document, position);
      if (controller.signal.aborted) {
        return;
      }
      const postContext = this.document.getText(
        new vscode.Range(position, this.document.positionAt(before + CORRECTION_CONTEXT_LENGTH)),
      );
      const candidates = correctCandidates(
        recognized,
        vocab,
        textBefore(CORRECTION_CONTEXT_LENGTH),
        hints,
        scores,
        postContext,
      ).slice(0, 5);
      const drawing: Drawing = {
        requestId,
        strokes,
        width: finiteOr(message.width, 0),
        height: finiteOr(message.height, 0),
        engine,
        candidates,
      };
      if (getConfig().turbo && candidates.length > 0) {
        const applied = await this.insert(candidates[0], target.line, target.column);
        if (applied) {
          this.learner?.capture(this.document, [applied], drawing, candidates[0], true);
          this.post({
            type: 'inserted',
            requestId,
            text: candidates[0],
            alternatives: candidates.slice(1, 1 + TURBO_ALTERNATIVES),
          });
        }
        return;
      }
      this.drawing = drawing;
      this.post({ type: 'candidates', requestId, candidates, line: target.line, column: target.column });
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      this.post({ type: 'error', message: this.errors.report(err) });
    }
  }

  /** Inserts `text` at a grid cell, adding the line breaks, indentation or space the cell needs. */
  private async insert(text: string, line: number, column: number): Promise<AppliedEdit | undefined> {
    if (!text) {
      return undefined;
    }
    const plan = this.plan(Math.max(0, Math.round(line)), Math.max(0, Math.round(column)), text);
    return this.insertAt(new vscode.Position(plan.line, plan.character), plan.prefix + text);
  }

  private async deleteRange(plan: DeletePlan, requestId: number): Promise<void> {
    const range = new vscode.Range(plan.startLine, plan.startCharacter, plan.endLine, plan.endCharacter);
    const edit = new vscode.WorkspaceEdit();
    edit.delete(this.document.uri, range);
    const record = this.history.prepare(this.document, [{ range, text: '' }]);
    const start = this.document.offsetAt(range.start);
    if (await vscode.workspace.applyEdit(edit)) {
      record();
      this.caret = start;
      this.scheduleRender();
      const raw = plan.deletedText.replace(/\r?\n/g, ' ').trim();
      const label = raw.length > 24 ? `${raw.slice(0, 24)}...` : raw;
      this.post({ type: 'deleted', requestId, text: label });
      return;
    }
    this.post({ type: 'error', message: this.errors.report(new Error('Could not edit the document.')) });
  }

  private resolveCaretOffset(line: number, column: number): number {
    const lines = this.documentLines();
    const { tabSize } = getEditorFont(this.document);
    const pos = resolveCaretPosition(line, column, lines, tabSize);
    return this.document.offsetAt(new vscode.Position(pos.line, pos.character));
  }

  private setCaretAt(line: number, column: number): void {
    this.caret = this.resolveCaretOffset(line, column);
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = undefined;
    }
    this.sendRender();
  }

  private async newlineAt(line: number, column: number): Promise<void> {
    this.caret = this.resolveCaretOffset(line, column);
    await this.newline();
  }

  private async newline(): Promise<void> {
    if (this.caret === undefined) {
      this.post({
        type: 'status',
        message: 'Right-click to place the cursor first, or write something before pressing Enter',
        error: false,
      });
      return;
    }
    const position = this.document.positionAt(this.caret);
    const indent = /^[ \t]*/.exec(this.document.lineAt(position.line).text)?.[0] ?? '';
    await this.insertAt(position, this.eol() + indent);
  }

  private async backspace(): Promise<void> {
    if (this.caret === undefined) {
      this.post({ type: 'status', message: 'Right-click to place the cursor first', error: false });
      return;
    }
    const pos = this.document.positionAt(this.caret);
    if (pos.line === 0 && pos.character === 0) {
      return;
    }
    const prevPos =
      pos.character > 0
        ? new vscode.Position(pos.line, pos.character - 1)
        : new vscode.Position(pos.line - 1, this.document.lineAt(pos.line - 1).text.length);
    const range = new vscode.Range(prevPos, pos);
    const edit = new vscode.WorkspaceEdit();
    edit.delete(this.document.uri, range);
    const record = this.history.prepare(this.document, [{ range, text: '' }]);
    const prevOffset = this.document.offsetAt(prevPos);
    if (await vscode.workspace.applyEdit(edit)) {
      record();
      this.caret = prevOffset;
      this.scheduleRender();
      return;
    }
    this.post({ type: 'error', message: this.errors.report(new Error('Could not edit the document.')) });
  }

  /** Returns the edit that was applied, or undefined when the editor refused it. */
  private async insertAt(position: vscode.Position, text: string): Promise<AppliedEdit | undefined> {
    const edit = new vscode.WorkspaceEdit();
    edit.insert(this.document.uri, position, text);
    const record = this.history.prepare(this.document, [{ range: new vscode.Range(position, position), text }]);
    const start = this.document.offsetAt(position);
    if (await vscode.workspace.applyEdit(edit)) {
      record();
      // Set after the edit: its change event has already moved the old caret.
      this.caret = start + text.replace(/\r?\n/g, this.eol()).length;
      this.scheduleRender();
      return { offset: start, length: 0, text };
    }
    this.post({ type: 'error', message: this.errors.report(new Error('Could not edit the document.')) });
    return undefined;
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
    private readonly highlighter: SyntaxHighlighter,
    private readonly learner?: UseLearner,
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
    const panel = new WriteOnFilePanel(
      editor.document,
      this.context.extensionUri,
      this.service,
      this.errors,
      this.history,
      this.highlighter,
      this.learner,
      () => this.panels.delete(key),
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
