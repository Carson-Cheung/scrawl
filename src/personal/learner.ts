import * as vscode from 'vscode';
import { getConfig } from '../config';
import type { Trace } from './ink';
import {
  appliedRanges,
  Clock,
  commonAccuracy,
  labelFor,
  readyToSwitch,
  realClock,
  RetrainScheduler,
  SettledUse,
  thinStrokes,
  UseTracker,
} from './learn';
import { clampMaxUseLines, compactStrokes, newId } from './store';
import { PersonalTrainer } from './trainer';

const SUGGESTED_KEY = 'scrawl.personalSwitchSuggested';

/** A recognized drawing, kept until the user accepts a text for it or moves on. */
export interface Drawing {
  requestId: number;
  strokes: readonly Trace[];
  width: number;
  height: number;
  engine: string;
  candidates: readonly string[];
}

/** An edit as handed to the editor: pre-edit offset and length of the replaced text. */
export interface AppliedEdit {
  offset: number;
  length: number;
  text: string;
}

export function learnFromUseEnabled(): boolean {
  return vscode.workspace.getConfiguration('scrawl').get<boolean>('personal.learnFromUse') !== false;
}

export function maxUseLines(): number {
  const value = vscode.workspace.getConfiguration('scrawl').get<number>('personal.maxUseSamples');
  return clampMaxUseLines(value);
}

/** Switches `scrawl.engine` to the personal engine in the user settings. */
export function usePersonalEngine(): Thenable<void> {
  return vscode.workspace.getConfiguration('scrawl').update('engine', 'personal', vscode.ConfigurationTarget.Global);
}

/**
 * Turns text inserted from drawings, with any engine, into training lines
 * for the personal engine once it has settled, and retrains in the
 * background now and then.
 */
export class UseLearner implements vscode.Disposable {
  private readonly tracker: UseTracker;
  private readonly scheduler: RetrainScheduler;
  private readonly drawingSources = new Set<object>();
  private readonly disposables: vscode.Disposable[];
  private generation = 0;

  constructor(
    private readonly trainer: PersonalTrainer,
    private readonly globalState: vscode.Memento,
    clock: Clock = realClock,
  ) {
    this.tracker = new UseTracker(clock, (use) => void this.store(use));
    this.scheduler = new RetrainScheduler(clock, (count) => void this.retrain(count));
    this.disposables = [
      vscode.workspace.onDidChangeTextDocument((e) =>
        this.tracker.onDocumentChange(
          e.document.uri.toString(),
          e.contentChanges.map((c) => ({ offset: c.rangeOffset, length: c.rangeLength, text: c.text })),
        ),
      ),
      vscode.workspace.onDidCloseTextDocument((d) => this.tracker.forget(d.uri.toString())),
    ];
  }

  /** The user is drawing; background training waits until they pause. */
  noteActivity(): void {
    this.scheduler.noteActivity();
  }

  /** Tracks whether `source` has a stroke actively in progress. */
  setDrawing(source: object, active: boolean): void {
    if (active) {
      this.drawingSources.add(source);
    } else {
      this.drawingSources.delete(source);
    }
    this.scheduler.setDrawing(this.drawingSources.size > 0);
  }

  /**
   * Records that `text` from `drawing` was just inserted with `edits`.
   * `turbo` marks an automatic insertion, which a Turbo alternative may still replace.
   */
  capture(document: vscode.TextDocument, edits: readonly AppliedEdit[], drawing: Drawing, text: string, turbo: boolean): void {
    if (!learnFromUseEnabled() || maxUseLines() === 0) {
      return;
    }
    // The editor stores line breaks the document's way, so measure them that way.
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const ranges = appliedRanges(edits.map((e) => ({ ...e, text: e.text.replace(/\r?\n/g, eol) })));
    this.tracker.begin(
      document.uri.toString(),
      ranges,
      {
        strokes: drawing.strokes.map((t) => ({ x: t.x, y: t.y })),
        width: drawing.width,
        height: drawing.height,
        text,
        engine: drawing.engine,
        label: turbo ? 'machine' : labelFor(text, drawing.candidates),
      },
      turbo,
    );
  }

  /** Brackets a Turbo alternative replacing the last insertion. */
  async swap<T>(document: vscode.TextDocument, from: string, to: string, run: () => Promise<T>): Promise<T> {
    this.tracker.beginSwap(document.uri.toString(), from, to);
    try {
      return await run();
    } finally {
      this.tracker.endSwap();
    }
  }

  /** Cancels pending captures and forgets the waiting count after learned lines were cleared. */
  reset(): void {
    this.generation++;
    this.tracker.clear();
    this.scheduler.reset();
  }

  dispose(): void {
    this.generation++;
    this.drawingSources.clear();
    this.tracker.dispose();
    this.scheduler.dispose();
    this.disposables.forEach((d) => d.dispose());
  }

  private async store(use: SettledUse): Promise<void> {
    if (!learnFromUseEnabled()) {
      return;
    }
    const gen = this.generation;
    try {
      await this.trainer.ready();
      if (gen !== this.generation) {
        return;
      }
      this.trainer.addUseLine(
        {
          id: newId(),
          text: use.text,
          strokes: compactStrokes(thinStrokes(use.strokes)),
          width: Math.round(use.width),
          height: Math.round(use.height),
          engine: use.engine,
          label: use.label,
          source: 'use',
          created: use.created,
        },
        maxUseLines(),
      );
      this.scheduler.noteSample();
    } catch {
      // The samples file could not be read, so nothing is written; the trainer reports that elsewhere.
    }
  }

  private async retrain(count: number): Promise<void> {
    await this.trainer.trainNow({ background: true, label: `learning (${count} new)` });
    this.maybeSuggestSwitch();
  }

  private maybeSuggestSwitch(): void {
    const json = this.trainer.model?.json;
    if (getConfig().engine === 'personal' || !readyToSwitch(json) || this.globalState.get<boolean>(SUGGESTED_KEY)) {
      return;
    }
    void this.globalState.update(SUGGESTED_KEY, true);
    const percent = Math.round((json ? (commonAccuracy(json) ?? 0) : 0) * 100);
    const choice = 'Use Personal Engine';
    void vscode.window
      .showInformationMessage(
        `Scrawl has learned your handwriting from what you wrote: the personal engine reads ${percent}% of your most common characters correctly. It works offline. Switch to it?`,
        choice,
      )
      .then((picked) => (picked === choice ? usePersonalEngine() : undefined));
  }
}
