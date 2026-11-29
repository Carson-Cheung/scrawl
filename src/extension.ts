import * as vscode from 'vscode';
import { ErrorReporter } from './errors';
import { HistoryService } from './historyService';
import { PadViewProvider } from './pad';
import { registerPersonalEngine } from './personal/commands';
import { RecognizerService } from './recognizers';
import { WriteOnFileManager } from './writeOnFile';

export function activate(context: vscode.ExtensionContext): void {
  const service = new RecognizerService(context);
  const errors = new ErrorReporter();
  const history = new HistoryService();
  const files = new WriteOnFileManager(context, service, errors, history);
  const pad = new PadViewProvider(context.extensionUri, service, errors, history);

  context.subscriptions.push(
    service,
    history,
    files,
    pad,
    registerPersonalEngine(context),
    vscode.window.registerWebviewViewProvider(PadViewProvider.viewType, pad, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('scrawl.writeOnFile', () => files.open(vscode.window.activeTextEditor)),
    vscode.commands.registerCommand('scrawl.openPad', () => vscode.commands.executeCommand('scrawl.pad.focus')),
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

export function deactivate(): void {}
