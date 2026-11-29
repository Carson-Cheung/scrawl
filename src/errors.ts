import * as vscode from 'vscode';

/** Shows each distinct error message in a notification only once. */
export class ErrorReporter {
  private readonly shown = new Set<string>();

  report(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (!this.shown.has(message)) {
      this.shown.add(message);
      const action = (error as { action?: { title: string; command: string } } | null)?.action;
      if (action) {
        void vscode.window.showErrorMessage(`Scrawl: ${message}`, action.title).then((choice) => {
          if (choice === action.title) {
            void vscode.commands.executeCommand(action.command);
          }
        });
      } else {
        void vscode.window.showErrorMessage(`Scrawl: ${message}`);
      }
    }
    return message;
  }
}
