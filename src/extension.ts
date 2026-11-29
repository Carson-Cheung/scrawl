import * as vscode from 'vscode';
import { toggleTurbo } from './config';
import { ErrorReporter } from './errors';
import { HistoryService } from './historyService';
import { PadViewProvider } from './pad';
import { registerPersonalEngine } from './personal/commands';
import type { UseLearner } from './personal/learner';
import { RecognizerService } from './recognizers';
import { SyntaxHighlighter } from './syntax/highlighter';
import { WriteOnFileManager } from './writeOnFile';

let activeLearner: UseLearner | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const service = new RecognizerService(context);
  const errors = new ErrorReporter();
  const history = new HistoryService();
  const highlighter = new SyntaxHighlighter(context.extensionPath);
  const personal = registerPersonalEngine(context);
  activeLearner = personal.learner;
  const files = new WriteOnFileManager(context, service, errors, history, highlighter, personal.learner);
  const pad = new PadViewProvider(context.extensionUri, service, errors, history, personal.learner);

  context.subscriptions.push(
    service,
    history,
    highlighter,
    files,
    pad,
    personal.disposable,
    vscode.window.registerWebviewViewProvider(PadViewProvider.viewType, pad, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('scrawl.writeOnFile', () => files.open(vscode.window.activeTextEditor)),
    vscode.commands.registerCommand('scrawl.openPad', () => vscode.commands.executeCommand('scrawl.pad.focus')),
    vscode.commands.registerCommand('scrawl.toggleTurbo', async () => {
      const on = await toggleTurbo();
      void vscode.window.setStatusBarMessage(`Scrawl Turbo ${on ? 'on' : 'off'}`, 2000);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('scrawl.engine')) {
        service.reset();
      }
      if (e.affectsConfiguration('scrawl')) {
        pad.refresh();
      }
      if (e.affectsConfiguration('scrawl') || e.affectsConfiguration('editor')) {
        files.refresh();
      }
    }),
  );
}

export function deactivate(): Promise<void> | undefined {
  const learner = activeLearner;
  activeLearner = undefined;
  return learner?.flush();
}
