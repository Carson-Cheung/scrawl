import * as vscode from 'vscode';

/** Shows each distinct error message in a notification only once. */
export class ErrorReporter {
  private readonly shown = new Set<string>();

  report(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (!this.shown.has(message)) {
      this.shown.add(message);
      void vscode.window.showErrorMessage(`Scrawl: ${message}`);
    }
    return message;
  }
}
