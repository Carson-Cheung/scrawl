import * as vscode from 'vscode';
import { PersonalModel } from './model';
import {
  capUseLines,
  deleteModelFile,
  emptySampleFile,
  readModelFile,
  readSampleFile,
  SampleFile,
  StoredPractice,
  StoredSample,
  StoredUseLine,
  toTrainingData,
  writeModelFile,
  writeSampleFile,
} from './store';
import { NoSamplesError, trainPersonalModel } from './train';

/** Quiet time after the last new sample before retraining starts. */
const TRAIN_DELAY_MS = 5000;
const SAVE_DELAY_MS = 1000;
const DONE_MESSAGE_MS = 6000;

export interface TrainOptions {
  /** Started by learning from use: shown briefly in the status bar, failures stay quiet. */
  background?: boolean;
  /** Status bar text for a background run. */
  label?: string;
}

export interface TrainingState {
  active: boolean;
  fraction: number;
  message: string;
}

/**
 * Owns the samples file and the model: saves samples as they come in,
 * retrains in the background when they change and shows progress in the
 * status bar. Training yields to the event loop every few milliseconds, so
 * the extension host stays responsive without a worker.
 */
export class PersonalTrainer implements vscode.Disposable {
  private file: SampleFile = emptySampleFile();
  private loading: Promise<void> | undefined;
  private loadError: Error | undefined;
  private current: PersonalModel | undefined;
  private saveTimer: NodeJS.Timeout | undefined;
  private trainTimer: NodeJS.Timeout | undefined;
  private hideTimer: NodeJS.Timeout | undefined;
  private abort: AbortController | undefined;
  private running: Promise<void> | undefined;
  private dirty = false;
  private disposed = false;
  private saving: Promise<void> = Promise.resolve();
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly trained = new vscode.EventEmitter<PersonalModel | undefined>();
  private readonly progress = new vscode.EventEmitter<TrainingState>();
  readonly onDidChangeSamples = this.changed.event;
  readonly onDidTrain = this.trained.event;
  readonly onDidProgress = this.progress.event;

  constructor(readonly dir: string) {
    this.status.name = 'Scrawl personal engine';
  }

  /** Reads the samples and model the first time anything needs them. */
  ready(): Promise<void> {
    this.loading ??= (async () => {
      try {
        this.file = await readSampleFile(this.dir);
      } catch (err) {
        this.loadError = err instanceof Error ? err : new Error(String(err));
      }
      const json = await readModelFile(this.dir);
      this.current = json ? new PersonalModel(json) : undefined;
    })();
    return this.loading;
  }

  get model(): PersonalModel | undefined {
    return this.current;
  }

  get samples(): readonly StoredSample[] {
    return this.file.samples;
  }

  get practice(): readonly StoredPractice[] {
    return this.file.practice;
  }

  get useLines(): readonly StoredUseLine[] {
    return this.file.useLines;
  }

  get snapshot(): SampleFile {
    return { ...this.file, samples: [...this.file.samples], practice: [...this.file.practice], useLines: [...this.file.useLines] };
  }

  counts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const s of this.file.samples) {
      counts.set(s.char, (counts.get(s.char) ?? 0) + 1);
    }
    return counts;
  }

  addSample(sample: StoredSample): void {
    this.file.samples.push(sample);
    this.onEdit();
  }

  removeSample(id: string): StoredSample | undefined {
    const i = this.file.samples.findIndex((s) => s.id === id);
    if (i < 0) {
      return undefined;
    }
    const [removed] = this.file.samples.splice(i, 1);
    this.onEdit();
    return removed;
  }

  addPractice(entry: StoredPractice): void {
    this.file.practice.push(entry);
    this.onEdit();
  }

  /** Stores a line learned from use, keeping the `max` most recent. Retraining is left to the caller's schedule. */
  addUseLine(line: StoredUseLine, max: number): void {
    this.assertWritable();
    this.file.useLines = capUseLines([...this.file.useLines, line], max);
    this.onEdit(false);
  }

  /** Deletes the lines learned from use and retrains on what is left. */
  async clearUseLines(): Promise<void> {
    await this.ready();
    await this.replaceAll({ ...this.snapshot, useLines: [] });
  }

  /** Replaces every sample (import or reset), saves at once and retrains. */
  async replaceAll(file: SampleFile): Promise<void> {
    await this.ready();
    this.loadError = undefined;
    this.file = file;
    await this.flush();
    this.changed.fire();
    await this.trainNow();
  }

  /** Writes pending changes to disk now. */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    await this.persist();
  }

  /** Flushes unsaved changes or awaits an in-flight write without overwriting clean disk state. */
  async flushPending(): Promise<void> {
    if (this.dirty) {
      await this.flush();
      return;
    }
    await this.saving.catch(() => undefined);
  }

  scheduleTraining(delay = TRAIN_DELAY_MS): void {
    if (this.trainTimer) {
      clearTimeout(this.trainTimer);
    }
    this.trainTimer = setTimeout(() => void this.trainNow(), delay);
  }

  /** Trains on the current samples, cancelling a run that is still going. */
  async trainNow(options: TrainOptions = {}): Promise<void> {
    if (this.trainTimer) {
      clearTimeout(this.trainTimer);
      this.trainTimer = undefined;
    }
    while (this.running) {
      this.abort?.abort();
      await this.running.catch(() => undefined);
    }
    if (this.trainTimer) {
      clearTimeout(this.trainTimer);
      this.trainTimer = undefined;
    }
    const controller = new AbortController();
    this.abort = controller;
    const run = this.train(controller.signal, options).finally(() => {
      if (this.running === run) {
        this.running = undefined;
      }
    });
    this.running = run;
    await run;
  }

  dispose(): void {
    this.disposed = true;
    this.abort?.abort();
    const unsaved = this.dirty;
    [this.saveTimer, this.trainTimer, this.hideTimer].forEach((t) => t && clearTimeout(t));
    this.saveTimer = undefined;
    this.trainTimer = undefined;
    this.hideTimer = undefined;
    if (unsaved && !this.loadError) {
      void this.flush().catch(() => undefined);
    }
    this.status.dispose();
    this.changed.dispose();
    this.trained.dispose();
    this.progress.dispose();
  }

  private assertWritable(): void {
    if (this.loadError) {
      throw new Error(`Scrawl could not read the saved handwriting samples, so it will not overwrite them: ${this.loadError.message}`);
    }
  }

  private persist(): Promise<void> {
    this.assertWritable();
    const snapshot = this.snapshot;
    this.dirty = false;
    const next = this.saving.catch(() => undefined).then(() => writeSampleFile(this.dir, snapshot));
    this.saving = next;
    return next;
  }

  private onEdit(retrain = true): void {
    this.assertWritable();
    this.dirty = true;
    if (this.disposed) {
      return;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.persist().catch((err) => this.showError(err));
    }, SAVE_DELAY_MS);
    this.changed.fire();
    if (retrain) {
      this.scheduleTraining();
    }
  }

  private async train(signal: AbortSignal, options: TrainOptions): Promise<void> {
    await this.ready();
    if (this.file.samples.length === 0 && this.file.useLines.length === 0) {
      await deleteModelFile(this.dir);
      this.current = undefined;
      this.trained.fire(undefined);
      this.status.hide();
      return;
    }
    const { samples, practice } = toTrainingData(this.snapshot);
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
    }
    const background = options.background === true;
    const show = (fraction: number, message: string) => {
      this.status.text = background
        ? `$(sync~spin) Scrawl: ${options.label ?? 'learning'}`
        : `$(sync~spin) Scrawl: training handwriting ${Math.round(fraction * 100)}%`;
      this.status.tooltip = message;
      this.status.show();
      this.progress.fire({ active: true, fraction, message });
    };
    show(0, 'Preparing');
    try {
      const json = await trainPersonalModel(samples, practice, { signal, onProgress: show });
      if (signal.aborted) {
        return;
      }
      await writeModelFile(this.dir, json);
      this.current = new PersonalModel(json);
      const accuracy = json.accuracy ? ` (${Math.round(json.accuracy.heldOut * 100)}% on held-out samples)` : '';
      this.progress.fire({ active: false, fraction: 1, message: `Trained on ${json.sampleCount} samples${accuracy}.` });
      this.trained.fire(this.current);
      if (background) {
        this.status.hide();
        return;
      }
      this.status.text = `$(check) Scrawl: handwriting model ready${accuracy}`;
      this.status.tooltip = `${json.sampleCount} samples, ${json.classes.length} characters`;
      this.hideTimer = setTimeout(() => this.status.hide(), DONE_MESSAGE_MS);
    } catch (err) {
      this.status.hide();
      if (signal.aborted) {
        return;
      }
      this.progress.fire({ active: false, fraction: 0, message: 'Training failed.' });
      if (background || err instanceof NoSamplesError) {
        // Lines learned from use often cannot train a model yet; that is expected, not an error.
        return;
      }
      this.showError(err);
    }
  }

  private showError(err: unknown): void {
    void vscode.window.showErrorMessage(`Scrawl: ${err instanceof Error ? err.message : String(err)}`);
  }
}
