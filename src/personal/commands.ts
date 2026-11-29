import * as vscode from 'vscode';
import { personalStoragePath } from '../recognizers';
import { TrainingPanel } from './panel';
import { TRAIN_COMMAND } from './recognizer';
import { emptySampleFile, mergeSampleFiles, parseSampleFile } from './store';
import { PersonalTrainer } from './trainer';

const JSON_FILTER = { 'Scrawl handwriting samples': ['json'] };

/** Registers the training panel and the sample management commands. */
export function registerPersonalEngine(context: vscode.ExtensionContext): vscode.Disposable {
  const trainer = new PersonalTrainer(personalStoragePath(context));
  const run = (fn: () => Promise<void>) => () =>
    fn().catch((err) => void vscode.window.showErrorMessage(`Scrawl: ${err instanceof Error ? err.message : String(err)}`));

  return vscode.Disposable.from(
    vscode.commands.registerCommand(
      TRAIN_COMMAND,
      run(async () => {
        await trainer.ready();
        TrainingPanel.show(context.extensionUri, trainer);
      }),
    ),
    vscode.commands.registerCommand(
      'scrawl.exportSamples',
      run(async () => {
        await trainer.ready();
        const file = trainer.snapshot;
        if (file.samples.length === 0 && file.practice.length === 0) {
          void vscode.window.showInformationMessage('Scrawl: there are no handwriting samples to export yet.');
          return;
        }
        const target = await vscode.window.showSaveDialog({
          title: 'Export Handwriting Samples',
          filters: JSON_FILTER,
          defaultUri: vscode.Uri.file('scrawl-handwriting-samples.json'),
        });
        if (!target) {
          return;
        }
        await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify(file), 'utf8'));
        void vscode.window.showInformationMessage(
          `Scrawl: exported ${file.samples.length} samples and ${file.practice.length} practice lines.`,
        );
      }),
    ),
    vscode.commands.registerCommand(
      'scrawl.importSamples',
      run(async () => {
        const picked = await vscode.window.showOpenDialog({ title: 'Import Handwriting Samples', filters: JSON_FILTER, canSelectMany: false });
        if (!picked?.[0]) {
          return;
        }
        const incoming = parseSampleFile(JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(picked[0])).toString('utf8')));
        await trainer.ready();
        const current = trainer.snapshot;
        let mode = 'Merge';
        if (current.samples.length > 0 || current.practice.length > 0) {
          const choice = await vscode.window.showQuickPick(
            [
              { label: 'Merge', description: 'Add the imported samples to the ones you have' },
              { label: 'Replace', description: `Delete your ${current.samples.length} current samples first` },
            ],
            { title: `Import ${incoming.samples.length} samples and ${incoming.practice.length} practice lines` },
          );
          if (!choice) {
            return;
          }
          mode = choice.label;
        }
        const next = mode === 'Replace' ? incoming : mergeSampleFiles(current, incoming);
        await trainer.replaceAll(next);
        void vscode.window.showInformationMessage(`Scrawl: you now have ${next.samples.length} handwriting samples.`);
      }),
    ),
    vscode.commands.registerCommand(
      'scrawl.resetPersonal',
      run(async () => {
        await trainer.ready();
        const count = trainer.samples.length + trainer.practice.length;
        const reset = 'Delete Samples';
        const exportFirst = 'Export First';
        const choice = await vscode.window.showWarningMessage(
          `Delete all ${count} handwriting samples and the trained personal model? This cannot be undone.`,
          { modal: true },
          reset,
          exportFirst,
        );
        if (choice === exportFirst) {
          await vscode.commands.executeCommand('scrawl.exportSamples');
          return;
        }
        if (choice !== reset) {
          return;
        }
        TrainingPanel.disposeInstance();
        await trainer.replaceAll(emptySampleFile());
        void vscode.window.showInformationMessage('Scrawl: handwriting samples deleted.');
      }),
    ),
    trainer,
  );
}
