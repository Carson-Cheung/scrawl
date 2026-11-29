/**
 * Learning from everyday use, without VS Code: which accepted drawings are
 * worth keeping, when an insertion has settled, and when to retrain.
 */
import type { DocChange } from '../history';
import type { Trace } from './ink';
import type { ModelJson } from './model';
import { MAX_USE_TEXT, UseLabel } from './store';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** How long an insertion can still be undone, edited or swapped before it is trusted. */
export const SETTLE_MS = 10_000;
/** Turbo's note with alternatives shows for about 4 s, longer while hovered. */
export const TURBO_SWAP_MS = 10_000;
/** The same text drawn with the same strokes again within this time is not stored twice. */
export const DEDUPE_MS = 60_000;

const MAX_STROKES = 200;
const MAX_POINTS = 4000;
const MIN_STROKES_PER_CHAR = 0.3;
const MAX_STROKES_PER_CHAR = 6;

/** A drawing that was just inserted, with the text it became. */
export interface UseCapture {
  strokes: Trace[];
  width: number;
  height: number;
  text: string;
  engine: string;
  label: UseLabel;
}

/** A capture that settled: the text is final and nothing undid it. */
export interface SettledUse extends UseCapture {
  created: number;
}

/**
 * Who settled the text: picking the first candidate unchanged (or Turbo
 * inserting it) only confirms the machine's guess; editing it or picking
 * another one is the user's own label.
 */
export function labelFor(text: string, candidates: readonly string[]): UseLabel {
  return candidates.length > 0 && text === candidates[0] ? 'machine' : 'user';
}

/** Why a capture is not worth learning from, or undefined when it is. */
export function rejectReason(text: string, strokes: readonly Trace[]): string | undefined {
  const chars = [...text].filter((c) => !/\s/.test(c)).length;
  if (chars === 0) return 'no text';
  if (text.length > MAX_USE_TEXT) return 'text too long';
  if (strokes.length === 0 || strokes.length > MAX_STROKES) return 'stroke count';
  if (strokes.some((t) => t.x.length === 0 || t.x.length > MAX_POINTS)) return 'stroke size';
  const ratio = strokes.length / chars;
  if (ratio < MIN_STROKES_PER_CHAR || ratio > MAX_STROKES_PER_CHAR) return 'strokes do not fit the text';
  return undefined;
}

/** Drops points closer than `minDistance` px to the last kept one; shape is unchanged, the file shrinks. */
export function thinStrokes(strokes: readonly Trace[], minDistance = 1): Trace[] {
  return strokes.map((t) => {
    const out: Trace = { x: [t.x[0]], y: [t.y[0]] };
    for (let i = 1; i < t.x.length; i++) {
      const last = out.x.length - 1;
      const isEnd = i === t.x.length - 1;
      if (isEnd || Math.hypot(t.x[i] - out.x[last], t.y[i] - out.y[last]) >= minDistance) {
        out.x.push(t.x[i]);
        out.y.push(t.y[i]);
      }
    }
    return out;
  });
}

/** Where inserted text sits in a document, in current offsets. */
export interface TextRange {
  offset: number;
  length: number;
}

/**
 * Ranges of edits once applied: `edits` use pre-edit offsets and lengths, as
 * handed to the editor, and come back in post-edit offsets.
 */
export function appliedRanges(edits: readonly { offset: number; length: number; text: string }[]): TextRange[] {
  let shift = 0;
  return [...edits]
    .sort((a, b) => a.offset - b.offset)
    .map((e) => {
      const range = { offset: e.offset + shift, length: e.text.length };
      shift += e.text.length - e.length;
      return range;
    });
}

interface Pending {
  id: number;
  uri: string;
  ranges: TextRange[];
  capture: UseCapture;
  turbo: boolean;
  start: number;
  timer: unknown;
  swap?: { from: string; to: string };
}

/**
 * Holds each captured insertion until it settles. An undo, or any edit inside
 * the inserted text, drops it; a Turbo alternative picked in time replaces its
 * text. Whatever is left after `SETTLE_MS` is committed.
 */
export class UseTracker {
  private readonly pending = new Map<number, Pending>();
  private readonly recent: { key: string; time: number }[] = [];
  private nextId = 1;

  constructor(
    private readonly clock: Clock,
    private readonly commit: (use: SettledUse) => void,
  ) {}

  get size(): number {
    return this.pending.size;
  }

  /** Starts watching an insertion that was just applied. Ranges are in post-edit offsets. */
  begin(uri: string, ranges: readonly TextRange[], capture: UseCapture, turbo = false): number | undefined {
    if (ranges.length === 0 || ranges.every((r) => r.length === 0) || rejectReason(capture.text, capture.strokes)) {
      return undefined;
    }
    const id = this.nextId++;
    const entry: Pending = {
      id,
      uri,
      ranges: ranges.map((r) => ({ ...r })),
      capture: { ...capture },
      turbo,
      start: this.clock.now(),
      timer: undefined,
    };
    entry.timer = this.clock.setTimeout(() => this.settle(id), SETTLE_MS);
    this.pending.set(id, entry);
    return id;
  }

  /**
   * Announces that the newest insertion in `uri` ending in `from` is about to
   * be swapped for `to` (a Turbo alternative). Call `endSwap` once the edit
   * is done or failed.
   */
  beginSwap(uri: string, from: string, to: string): void {
    const now = this.clock.now();
    const candidates = [...this.pending.values()].filter(
      (p) => p.uri === uri && p.turbo && p.capture.text.endsWith(from) && now - p.start <= TURBO_SWAP_MS,
    );
    const target = candidates[candidates.length - 1];
    if (target && from) {
      // Pause settling while the async document edit runs so the timer cannot fire mid-swap.
      if (target.timer !== undefined) {
        this.clock.clearTimeout(target.timer);
        target.timer = undefined;
      }
      target.swap = { from, to };
    }
  }

  endSwap(): void {
    const now = this.clock.now();
    for (const p of this.pending.values()) {
      if (!p.swap) {
        continue;
      }
      p.swap = undefined;
      if (p.timer === undefined) {
        p.timer = this.clock.setTimeout(() => this.settle(p.id), Math.max(0, p.start + SETTLE_MS - now));
      }
    }
  }

  /** Follows a document edit; `changes` are in pre-change offsets. */
  onDocumentChange(uri: string, changes: readonly DocChange[]): void {
    if (changes.length === 0) {
      return;
    }
    for (const p of [...this.pending.values()]) {
      if (p.uri === uri && !this.apply(p, changes)) {
        this.drop(p.id);
      }
    }
  }

  /** Forgets everything for a closed document. */
  forget(uri: string): void {
    [...this.pending.values()].filter((p) => p.uri === uri).forEach((p) => this.drop(p.id));
  }

  /** Cancels all pending captures without committing them, and clears repeat history. */
  clear(): void {
    [...this.pending.keys()].forEach((id) => this.drop(id));
    this.recent.length = 0;
  }

  /** Commits nothing that is still pending; for shutdown. */
  dispose(): void {
    this.clear();
  }

  /** Commits pending captures immediately (for shutdown), dropping swaps still in flight. */
  flush(): void {
    for (const id of [...this.pending.keys()]) {
      const p = this.pending.get(id);
      if (!p) {
        continue;
      }
      if (p.swap !== undefined) {
        this.drop(id);
      } else {
        this.settle(id);
      }
    }
  }

  /** Shifts the entry's ranges; false when the change touched the inserted text in a way that voids it. */
  private apply(p: Pending, changes: readonly DocChange[]): boolean {
    const next: TextRange[] = [];
    let swapped = false;
    for (const r of p.ranges) {
      const end = r.offset + r.length;
      let shift = 0;
      let grow = 0;
      for (const d of changes) {
        if (d.offset + d.length <= r.offset) {
          shift += d.text.length - d.length;
        } else if (d.offset < end) {
          const swap = p.swap;
          const isSwap =
            swap !== undefined &&
            d.offset >= r.offset &&
            d.offset + d.length === end &&
            d.length === swap.from.length &&
            d.text.replace(/\r\n/g, '\n') === swap.to.replace(/\r\n/g, '\n');
          if (!isSwap) {
            return false;
          }
          grow += swap.to.length - swap.from.length;
          swapped = true;
        }
      }
      next.push({ offset: r.offset + shift, length: r.length + grow });
    }
    p.ranges = next;
    if (swapped && p.swap) {
      const { from, to } = p.swap;
      p.capture.text = p.capture.text.slice(0, p.capture.text.length - from.length) + to;
      p.capture.label = 'user';
      p.swap = undefined;
      if (p.timer !== undefined) {
        this.clock.clearTimeout(p.timer);
      }
      p.start = this.clock.now();
      p.timer = this.clock.setTimeout(() => this.settle(p.id), SETTLE_MS);
    }
    return true;
  }

  private drop(id: number): void {
    const p = this.pending.get(id);
    if (p) {
      if (p.timer !== undefined) {
        this.clock.clearTimeout(p.timer);
      }
      this.pending.delete(id);
    }
  }

  private settle(id: number): void {
    const p = this.pending.get(id);
    if (!p) {
      return;
    }
    if (p.timer !== undefined) {
      this.clock.clearTimeout(p.timer);
    }
    this.pending.delete(id);
    const now = this.clock.now();
    const { capture } = p;
    if (rejectReason(capture.text, capture.strokes)) {
      return;
    }
    const key = dedupeKey(capture);
    while (this.recent.length > 0 && now - this.recent[0].time > DEDUPE_MS) {
      this.recent.shift();
    }
    if (this.recent.some((r) => r.key === key)) {
      return;
    }
    this.recent.push({ key, time: now });
    this.commit({ ...capture, created: now });
  }
}

function dedupeKey(c: UseCapture): string {
  const first = c.strokes[0];
  const last = c.strokes[c.strokes.length - 1];
  const points = c.strokes.reduce((n, t) => n + t.x.length, 0);
  return [c.text, c.strokes.length, points, first?.x[0], first?.y[0], last?.x[last.x.length - 1], last?.y[last.y.length - 1]].join('|');
}

export interface ScheduleOptions {
  /** Retrain once this many new samples are waiting. */
  batch: number;
  /** Or this long after the last sample or drawing, when any are waiting. */
  idleMs: number;
  /** Never start until the user has not drawn for this long. */
  quietMs: number;
}

export const DEFAULT_SCHEDULE: ScheduleOptions = { batch: 25, idleMs: 10 * 60_000, quietMs: 5000 };

/**
 * Decides when to retrain on samples learned from use: after a batch of new
 * samples or a long idle stretch, but never while the user is drawing.
 */
export class RetrainScheduler {
  private waiting = 0;
  private lastSample = 0;
  private lastActivity = Number.NEGATIVE_INFINITY;
  private drawing = false;
  private timer: unknown;

  constructor(
    private readonly clock: Clock,
    private readonly trigger: (count: number) => void,
    private readonly options: ScheduleOptions = DEFAULT_SCHEDULE,
  ) {}

  get pending(): number {
    return this.waiting;
  }

  noteSample(): void {
    this.waiting++;
    this.lastSample = this.clock.now();
    this.reschedule();
  }

  /** A recognition request: the user is drawing. */
  noteActivity(): void {
    this.lastActivity = this.clock.now();
    if (this.waiting > 0) {
      this.reschedule();
    }
  }

  /** Marks whether a stroke is actively in progress; retraining never starts mid-stroke. */
  setDrawing(active: boolean): void {
    if (active) {
      this.lastActivity = this.clock.now();
    }
    if (this.drawing === active) {
      if (active && this.waiting > 0) {
        this.reschedule();
      }
      return;
    }
    this.drawing = active;
    if (this.waiting > 0) {
      if (active) {
        this.cancel();
      } else {
        this.lastActivity = this.clock.now();
        this.reschedule();
      }
    }
  }

  /** Samples were consumed some other way (for example a full retrain, or cleared). */
  reset(): void {
    this.waiting = 0;
    this.cancel();
  }

  dispose(): void {
    this.cancel();
  }

  /** When training should start, or undefined when nothing is waiting or a stroke is active. */
  dueAt(): number | undefined {
    if (this.waiting === 0 || this.drawing) {
      return undefined;
    }
    const quietUntil = this.lastActivity + this.options.quietMs;
    if (this.waiting >= this.options.batch) {
      return Math.max(this.lastSample, quietUntil);
    }
    return Math.max(Math.max(this.lastSample, this.lastActivity) + this.options.idleMs, quietUntil);
  }

  private cancel(): void {
    if (this.timer !== undefined) {
      this.clock.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private reschedule(): void {
    this.cancel();
    const due = this.dueAt();
    if (due === undefined) {
      return;
    }
    this.timer = this.clock.setTimeout(() => this.fire(), Math.max(0, due - this.clock.now()));
  }

  private fire(): void {
    this.timer = undefined;
    const due = this.dueAt();
    if (due === undefined) {
      return;
    }
    if (due > this.clock.now()) {
      this.reschedule();
      return;
    }
    const count = this.waiting;
    this.waiting = 0;
    this.trigger(count);
  }
}

/** Characters checked by `readyToSwitch`. */
export const COMMON_CHAR_COUNT = 30;
export const SWITCH_ACCURACY = 0.9;
/** Fewer held-out samples than this over the common characters say too little. */
const MIN_CHECKED = 60;

/**
 * Held-out accuracy over the most common characters of the training data, or
 * undefined when too little was checked to say.
 */
export function commonAccuracy(model: Pick<ModelJson, 'accuracy' | 'samplesPerChar'>): number | undefined {
  const perChar = model.accuracy?.perChar;
  if (!perChar) {
    return undefined;
  }
  const common = Object.entries(model.samplesPerChar)
    .sort((a, b) => b[1] - a[1])
    .slice(0, COMMON_CHAR_COUNT)
    .map(([c]) => c);
  let correct = 0;
  let total = 0;
  for (const c of common) {
    correct += perChar[c]?.correct ?? 0;
    total += perChar[c]?.total ?? 0;
  }
  return total >= MIN_CHECKED ? correct / total : undefined;
}

/** Whether the personal engine is good enough to suggest switching to it. */
export function readyToSwitch(model: Pick<ModelJson, 'accuracy' | 'samplesPerChar'> | undefined): boolean {
  const accuracy = model ? commonAccuracy(model) : undefined;
  return accuracy !== undefined && accuracy >= SWITCH_ACCURACY;
}
