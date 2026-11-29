import * as vscode from 'vscode';
import { Change, Direction, InsertionHistory, labelFor, replaceTail, steps } from './history';

export interface EditSpec {
  range: vscode.Range;
  text: string;
}

export interface UndoResult {
  message: string;
  error: boolean;
}

/** Connects the pure insertion history to real documents. Shared by both webviews. */
export class HistoryService implements vscode.Disposable {
  private readonly history = new InsertionHistory();
  private readonly disposables: vscode.Disposable[];

  constructor() {
    this.disposables = [
      vscode.workspace.onDidChangeTextDocument((e) => {
        this.history.onDocumentChange(
          e.document.uri.toString(),
          e.contentChanges.map((c) => ({ offset: c.rangeOffset, length: c.rangeLength, text: c.text })),
        );
      }),
      vscode.workspace.onDidCloseTextDocument((d) => this.history.forget(d.uri.toString())),
    ];
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  /** Describe edits before they are applied; the returned function records them once they succeeded. */
  prepare(document: vscode.TextDocument, edits: EditSpec[]): () => void {
    // The editor rewrites line breaks to the document's own, so store them that way.
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const changes: Change[] = edits
      .map((e) => ({
        offset: document.offsetAt(e.range.start),
        before: document.getText(e.range),
        after: e.text.replace(/\r?\n/g, eol),
      }))
      .sort((a, b) => a.offset - b.offset);
    const uri = document.uri.toString();
    return () => this.history.record(uri, changes);
  }

  undo(document: vscode.TextDocument): Promise<UndoResult> {
    return this.run(document, 'undo');
  }

  redo(document: vscode.TextDocument): Promise<UndoResult> {
    return this.run(document, 'redo');
  }

  /**
   * Swaps the end of the last insertion, `from`, for `to` and files the result
   * as one history entry, so undo removes the replacement in one step.
   */
  async replaceLast(document: vscode.TextDocument, from: string, to: string): Promise<UndoResult> {
    const uri = document.uri.toString();
    const entry = this.history.take(uri, 'undo');
    if (!entry) {
      return { message: 'Nothing to replace', error: true };
    }
    const plan = replaceTail(entry, from, to);
    const ranges = plan?.steps.map(
      (s) => new vscode.Range(document.positionAt(s.offset), document.positionAt(s.offset + s.expected.length)),
    );
    if (!plan || !ranges || plan.steps.some((s, i) => document.getText(ranges[i]) !== s.expected)) {
      this.history.restore(uri, entry, 'undo');
      return { message: "Can't replace: the text was changed since", error: true };
    }
    const edit = new vscode.WorkspaceEdit();
    plan.steps.forEach((s, i) => edit.replace(document.uri, ranges[i], s.text));
    if (!(await vscode.workspace.applyEdit(edit))) {
      this.history.restore(uri, entry, 'undo');
      return { message: "Can't replace: the edit was rejected", error: true };
    }
    this.history.record(uri, plan.changes);
    return { message: `Replaced with: ${labelFor(plan.changes)}`, error: false };
  }

  private async run(document: vscode.TextDocument, dir: Direction): Promise<UndoResult> {
    const verb = dir === 'undo' ? 'undo' : 'redo';
    const uri = document.uri.toString();
    const entry = this.history.take(uri, dir);
    if (!entry) {
      return { message: `Nothing to ${verb}`, error: false };
    }
    const unsafe: UndoResult = { message: `Can't ${verb}: the text was changed since`, error: true };
    if (!entry.valid) {
      return unsafe;
    }
    const plan = steps(entry, dir);
    const ranges = plan.map((s) => new vscode.Range(document.positionAt(s.offset), document.positionAt(s.offset + s.expected.length)));
    if (plan.some((s, i) => document.getText(ranges[i]) !== s.expected)) {
      return unsafe;
    }
    const edit = new vscode.WorkspaceEdit();
    plan.forEach((s, i) => edit.replace(document.uri, ranges[i], s.text));
    if (!(await vscode.workspace.applyEdit(edit))) {
      this.history.restore(uri, entry, dir);
      return { message: `Can't ${verb}: the edit was rejected`, error: true };
    }
    this.history.complete(uri, entry, dir);
    return { message: `${dir === 'undo' ? 'Undid' : 'Redid'}: ${entry.label}`, error: false };
  }
}
