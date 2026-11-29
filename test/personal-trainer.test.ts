import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import Module from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type { Clock } from '../src/personal/learn';
import { SETTLE_MS } from '../src/personal/learn';
import { DEFAULT_MAX_USE_LINES, emptySampleFile, readSampleFile, writeSampleFile } from '../src/personal/store';
import { SYNTH_CHARS, synthSamples } from './personal-synth';

let configuredMaxUse: unknown = DEFAULT_MAX_USE_LINES;
let configuredLearnFromUse = true;

class MockEventEmitter<T> {
  private listeners: ((e: T) => void)[] = [];
  readonly event = (listener: (e: T) => void) => {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter((l) => l !== listener);
      },
    };
  };
  fire(data: T): void {
    for (const l of [...this.listeners]) l(data);
  }
  dispose(): void {
    this.listeners = [];
  }
}

const vscodeMock = {
  EndOfLine: { LF: 1, CRLF: 2 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  EventEmitter: MockEventEmitter,
  workspace: {
    getConfiguration: () => ({
      get: <T>(key: string): T | undefined => {
        if (key === 'personal.maxUseSamples') return configuredMaxUse as T;
        if (key === 'personal.learnFromUse') return configuredLearnFromUse as T;
        if (key === 'engine') return 'google' as T;
        return undefined;
      },
      update: async () => undefined,
    }),
    onDidChangeTextDocument: () => ({ dispose: () => undefined }),
    onDidCloseTextDocument: () => ({ dispose: () => undefined }),
  },
  window: {
    createStatusBarItem: () => ({
      name: '',
      text: '',
      tooltip: '',
      show: () => undefined,
      hide: () => undefined,
      dispose: () => undefined,
    }),
    showInformationMessage: async () => undefined,
    showErrorMessage: async () => undefined,
  },
};

const mod = Module as unknown as { _load: (request: string, parent: NodeModule, isMain: boolean) => unknown };
const originalLoad = mod._load;
mod._load = function (request: string, parent: NodeModule, isMain: boolean): unknown {
  if (request === 'vscode') return vscodeMock;
  return originalLoad.call(this, request, parent, isMain);
};

const { UseLearner, maxUseLines } = require('../src/personal/learner') as typeof import('../src/personal/learner');
const { PersonalTrainer } = require('../src/personal/trainer') as typeof import('../src/personal/trainer');

class FakeClock implements Clock {
  time = 1_000_000;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.push({ at: this.time + ms, fn, id });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((t) => t.id !== handle);
  }

  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const t = this.timers[0];
      if (!t || t.at > end) break;
      this.timers.shift();
      this.time = t.at;
      t.fn();
    }
    this.time = end;
  }
}

test('maxUseLines guards NaN and non-finite configuration values', () => {
  configuredMaxUse = Number.NaN;
  assert.equal(maxUseLines(), DEFAULT_MAX_USE_LINES);
  configuredMaxUse = Number.POSITIVE_INFINITY;
  assert.equal(maxUseLines(), DEFAULT_MAX_USE_LINES);
  configuredMaxUse = 0;
  assert.equal(maxUseLines(), 0);
  configuredMaxUse = DEFAULT_MAX_USE_LINES;
});

test('UseLearner.reset cancels pending captures so cleared samples do not return', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scrawl-learner-'));
  try {
    configuredMaxUse = DEFAULT_MAX_USE_LINES;
    configuredLearnFromUse = true;
    const trainer = new PersonalTrainer(dir);
    await trainer.ready();
    const clock = new FakeClock();
    const state = {
      get: () => undefined,
      update: async () => undefined,
      keys: () => [],
    };
    const learner = new UseLearner(trainer, state as never, clock);
    const doc = { uri: { toString: () => 'file:///a.ts' }, eol: vscodeMock.EndOfLine.LF } as never;
    learner.capture(
      doc,
      [{ offset: 0, length: 0, text: 'ab' }],
      {
        requestId: 1,
        strokes: [
          { x: [0, 10], y: [0, 10] },
          { x: [20, 30], y: [0, 10] },
        ],
        width: 100,
        height: 40,
        engine: 'google',
        candidates: ['ab'],
      },
      'ab',
      false,
    );
    learner.reset();
    clock.advance(SETTLE_MS * 2);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(trainer.useLines.length, 0);
    learner.dispose();
    trainer.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('concurrent PersonalTrainer.trainNow calls serialize without overlapping runs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scrawl-trainer-'));
  try {
    const samples = synthSamples(4, 1, SYNTH_CHARS.slice(0, 3)).map((s, i) => ({
      id: `s${i}`,
      char: s.char,
      strokes: s.strokes,
      guide: s.frame,
      created: i,
    }));
    await writeSampleFile(dir, { ...emptySampleFile(), samples });
    const trainer = new PersonalTrainer(dir);
    await trainer.ready();

    let active = 0;
    let maxActive = 0;
    const origTrain = (trainer as unknown as { train: (signal: AbortSignal, options: unknown) => Promise<void> }).train;
    (trainer as unknown as { train: (signal: AbortSignal, options: unknown) => Promise<void> }).train = async function (
      signal: AbortSignal,
      options: unknown,
    ) {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise((r) => setTimeout(r, 25));
        if (!signal.aborted) {
          await origTrain.call(this, signal, options as never);
        }
      } finally {
        active--;
      }
    };

    await Promise.all([trainer.trainNow(), trainer.trainNow(), trainer.trainNow()]);
    assert.equal(maxActive, 1, 'train runs must never overlap');
    assert.ok(trainer.model, 'final serialized train run should produce a model');
    trainer.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('UseLearner.flush saves unsettled captures to disk immediately without triggering retrain', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scrawl-learner-flush-'));
  try {
    configuredMaxUse = DEFAULT_MAX_USE_LINES;
    configuredLearnFromUse = true;
    await writeSampleFile(dir, {
      ...emptySampleFile(),
      samples: [
        {
          id: 'existing',
          char: 'a',
          strokes: [{ x: [0, 10], y: [0, 10] }],
          guide: { baseline: 40, xHeight: 20 },
          created: 1,
        },
      ],
    });
    const trainer = new PersonalTrainer(dir);
    let trainedCount = 0;
    const sub = trainer.onDidTrain(() => {
      trainedCount++;
    });
    const clock = new FakeClock();
    const state = {
      get: () => undefined,
      update: async () => undefined,
      keys: () => [],
    };
    const learner = new UseLearner(trainer, state as never, clock);
    const doc = { uri: { toString: () => 'file:///a.ts' }, eol: vscodeMock.EndOfLine.LF } as never;

    // Flushing before any capture preserves existing samples without loading or overwriting them.
    await learner.flush();
    assert.equal((await readSampleFile(dir)).samples.length, 1);

    learner.capture(
      doc,
      [{ offset: 0, length: 0, text: 'ab' }],
      {
        requestId: 1,
        strokes: [
          { x: [0, 10], y: [0, 10] },
          { x: [20, 30], y: [0, 10] },
        ],
        width: 100,
        height: 40,
        engine: 'google',
        candidates: ['ab'],
      },
      'ab',
      false,
    );

    // Neither SETTLE_MS nor SAVE_DELAY_MS has elapsed yet.
    await learner.flush();
    await learner.flush();
    clock.advance(SETTLE_MS * 2);

    const saved = await readSampleFile(dir);
    assert.equal(saved.samples.length, 1);
    assert.equal(saved.useLines.length, 1);
    assert.equal(saved.useLines[0].text, 'ab');
    assert.equal(trainedCount, 0);

    sub.dispose();
    learner.dispose();
    trainer.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('UseLearner.dispose flushes unsettled captures when flush was not awaited first', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scrawl-learner-dispose-'));
  try {
    configuredMaxUse = DEFAULT_MAX_USE_LINES;
    configuredLearnFromUse = true;
    const trainer = new PersonalTrainer(dir);
    const clock = new FakeClock();
    const state = {
      get: () => undefined,
      update: async () => undefined,
      keys: () => [],
    };
    const learner = new UseLearner(trainer, state as never, clock);
    const doc = { uri: { toString: () => 'file:///b.ts' }, eol: vscodeMock.EndOfLine.LF } as never;

    learner.capture(
      doc,
      [{ offset: 0, length: 0, text: 'xy' }],
      {
        requestId: 2,
        strokes: [
          { x: [0, 10], y: [0, 10] },
          { x: [20, 30], y: [0, 10] },
        ],
        width: 100,
        height: 40,
        engine: 'google',
        candidates: ['xy'],
      },
      'xy',
      false,
    );

    learner.dispose();
    trainer.dispose();
    await new Promise((r) => setTimeout(r, 40));

    const saved = await readSampleFile(dir);
    assert.equal(saved.useLines.length, 1);
    assert.equal(saved.useLines[0].text, 'xy');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
