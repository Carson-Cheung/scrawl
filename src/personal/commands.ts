import * as vscode from 'vscode';
import { personalStoragePath } from '../recognizers';
import { UseLearner } from './learner';
import { TrainingPanel } from './panel';
import { TRAIN_COMMAND } from './recognizer';
import { emptySampleFile, mergeSampleFiles, parseSampleFile } from './store';
import { PersonalTrainer } from './trainer';

const JSON_FILTER = { 'Scrawl handwriting samples': ['json'] };

export const CLEAR_USE_COMMAND = 'scrawl.clearUseSamples';

/** Registers the training panel and the sample management commands. */
export function registerPersonalEngine(context: vscode.ExtensionContext): { learner: UseLearner; disposable: vscode.Disposable } {
  const trainer = new PersonalTrainer(personalStoragePath(context));
  const learner = new UseLearner(trainer, context.globalState);
  const run = (fn: () => Promise<void>) => () =>
    fn().catch((err) => void vscode.window.showErrorMessage(`Scrawl: ${err instanceof Error ? err.message : String(err)}`));

  const disposable = vscode.Disposable.from(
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
        if (file.samples.length === 0 && file.practice.length === 0 && file.useLines.length === 0) {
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
          `Scrawl: exported ${file.samples.length} samples, ${file.practice.length} practice lines and ${file.useLines.length} lines learned from use.`,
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
        if (current.samples.length > 0 || current.practice.length > 0 || current.useLines.length > 0) {
          const choice = await vscode.window.showQuickPick(
            [
              { label: 'Merge', description: 'Add the imported samples to the ones you have' },
              { label: 'Replace', description: `Delete your ${current.samples.length} current samples first` },
            ],
            {
              title: `Import ${incoming.samples.length} samples, ${incoming.practice.length} practice lines and ${incoming.useLines.length} lines learned from use`,
            },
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
        const count = trainer.samples.length + trainer.practice.length + trainer.useLines.length;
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
        learner.reset();
        await trainer.replaceAll(emptySampleFile());
        void vscode.window.showInformationMessage('Scrawl: handwriting samples deleted.');
      }),
    ),
    vscode.commands.registerCommand(
      CLEAR_USE_COMMAND,
      run(async () => {
        await trainer.ready();
        const count = trainer.useLines.length;
        if (count === 0) {
          void vscode.window.showInformationMessage('Scrawl: there are no samples learned from use.');
          return;
        }
        const clear = 'Clear';
        const choice = await vscode.window.showWarningMessage(
          `Delete the ${count} lines Scrawl learned from your everyday writing? Samples from the training panel are kept. This cannot be undone.`,
          { modal: true },
          clear,
        );
        if (choice !== clear) {
          return;
        }
        learner.reset();
        await trainer.clearUseLines();
        void vscode.window.showInformationMessage('Scrawl: samples learned from use deleted.');
      }),
    ),
    learner,
    trainer,
  );
  return { learner, disposable };
}
