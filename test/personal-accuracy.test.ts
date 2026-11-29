import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readyToSwitch } from '../src/personal/learn';
import { CharSources, ModelJson, parseModel } from '../src/personal/model';
import { accuracyReport, weakCharacters } from '../src/personal/report';
import { createRng } from '../src/personal/math';
import { PracticeInk, trainPersonalModel } from '../src/personal/train';
import { SYNTH_CHARS, synthSamples, writeLine } from './personal-synth';

const src = (deliberate: number, practice: number, use: number): CharSources => ({ deliberate, practice, use });

test('the report counts samples per source and marks characters learned only from use', () => {
  const model = {
    samplesPerChar: { a: 12, b: 8, c: 3, d: 6 },
    sourcesPerChar: { a: src(4, 0, 8), b: src(0, 0, 8), c: src(1, 1, 1), d: src(2, 4, 0) },
    accuracy: { heldOut: 0.8, perChar: { a: { correct: 2, total: 2 }, b: { correct: 1, total: 2 }, d: { correct: 1, total: 1 } } },
  };
  const rows = accuracyReport(model, new Map([['a', 4]]));
  assert.deepEqual(
    rows.map((r) => r.char),
    ['b', 'd', 'a', 'c'],
    'evaluated first, worst first, then the rest',
  );
  const byChar = Object.fromEntries(rows.map((r) => [r.char, r]));
  assert.deepEqual(byChar.a.sources, src(4, 0, 8));
  assert.equal(byChar.a.samples, 12);
  assert.equal(byChar.a.useOnly, false);
  assert.equal(byChar.b.useOnly, true);
  assert.equal(byChar.d.useOnly, false);
  assert.equal(byChar.c.evaluated, false);
  assert.equal(byChar.c.samples, 3);
  assert.equal(byChar.b.evaluated, true);
});

test('deliberate samples added since training show up and models without sources fall back to them', () => {
  const rows = accuracyReport({ samplesPerChar: { a: 6 }, accuracy: undefined, sourcesPerChar: undefined }, new Map([['a', 6], ['q', 2]]));
  const byChar = Object.fromEntries(rows.map((r) => [r.char, r]));
  assert.deepEqual(byChar.a.sources, src(6, 0, 0));
  assert.deepEqual(byChar.q.sources, src(2, 0, 0));
  assert.ok(rows.every((r) => !r.evaluated && !r.useOnly));
  const grown = accuracyReport({ samplesPerChar: { a: 4 }, sourcesPerChar: { a: src(4, 0, 2) } }, new Map([['a', 7]]));
  assert.deepEqual(grown[0].sources, src(7, 0, 2));
  assert.deepEqual(accuracyReport(undefined, new Map()), []);
});

test('weak characters include weak use-only ones, worst first, and skip unevaluated ones', () => {
  const rows = accuracyReport(
    {
      samplesPerChar: { a: 10, b: 10, c: 2 },
      sourcesPerChar: { a: src(10, 0, 0), b: src(0, 0, 10), c: src(0, 0, 2) },
      accuracy: { heldOut: 0.5, perChar: { a: { correct: 2, total: 2 }, b: { correct: 0, total: 2 } } },
    },
    new Map(),
  );
  assert.deepEqual(
    weakCharacters(rows, 0.9, 8).map((r) => r.char),
    ['b'],
  );
  assert.deepEqual(weakCharacters(rows, 0.9, 0), []);
});

const SOLO = SYNTH_CHARS.find((c) => /[a-z]/.test(c)) as string;

function soloLines(char: string, count: number, seed: number): PracticeInk[] {
  const rng = createRng(seed);
  const others = SYNTH_CHARS.filter((c) => c !== char && /[a-z]/.test(c));
  return Array.from({ length: count }, () => {
    const text = char + others[Math.floor(rng() * others.length)] + char;
    return { text, strokes: writeLine(text, rng), fromUse: true, weight: 1 };
  });
}

let trained: Promise<ModelJson> | undefined;
function mixedModel(): Promise<ModelJson> {
  // Deliberate samples for everything but SOLO, which only use lines teach.
  trained ??= trainPersonalModel(
    synthSamples(8, 5, SYNTH_CHARS.filter((c) => c !== SOLO)),
    soloLines(SOLO, 40, 21),
    { seed: 4 },
  );
  return trained;
}

test('training records the source of every sample and evaluates use-only characters', async () => {
  const json = await mixedModel();
  const sources = json.sourcesPerChar;
  assert.ok(sources, 'sources recorded');
  assert.deepEqual(sources[SOLO].deliberate, 0);
  assert.ok(sources[SOLO].use >= 20, `use samples ${sources[SOLO].use}`);
  assert.equal(sources[SOLO].practice, 0);
  for (const [char, s] of Object.entries(sources)) {
    assert.equal(s.deliberate + s.practice + s.use, json.samplesPerChar[char], `total for ${char}`);
  }
  const useTotal = Object.values(sources).reduce((n, s) => n + s.use, 0);
  assert.equal(useTotal, json.useCharCount);
  assert.equal(Object.values(sources).reduce((n, s) => n + s.deliberate, 0), 8 * (SYNTH_CHARS.length - 1));
  const rows = accuracyReport(json, new Map());
  const solo = rows.find((r) => r.char === SOLO);
  assert.ok(solo?.useOnly && solo.evaluated, 'use-only character appears with held-out accuracy');
  assert.ok((json.accuracy?.perChar[SOLO]?.total ?? 0) >= 1);
});

test('a character with too few samples is reported as not evaluated', async () => {
  const few = await trainPersonalModel(
    [...synthSamples(8, 5, SYNTH_CHARS.slice(1)), ...synthSamples(3, 6, SYNTH_CHARS.slice(0, 1))],
    [],
    { seed: 2 },
  );
  const rows = accuracyReport(few, new Map());
  const first = rows.find((r) => r.char === SYNTH_CHARS[0]);
  assert.ok(first && !first.evaluated && first.samples === 3);
  assert.equal(rows[rows.length - 1].char, SYNTH_CHARS[0], 'sorted after the evaluated ones');
});

test('models saved without sources still load and report deliberate counts', async () => {
  const json = JSON.parse(JSON.stringify(await mixedModel())) as ModelJson;
  delete json.sourcesPerChar;
  const parsed = parseModel(json);
  assert.ok(parsed, 'older model parses');
  const rows = accuracyReport(parsed, new Map());
  assert.ok(rows.length > 0 && rows.every((r) => r.sources.deliberate === r.samples));
  assert.ok(parseModel(JSON.parse(JSON.stringify(await mixedModel()))));
});

test('readiness counts held-out checks from every source with the same thresholds', () => {
  const perChar: Record<string, { correct: number; total: number }> = {};
  const samplesPerChar: Record<string, number> = {};
  const sourcesPerChar: Record<string, CharSources> = {};
  for (let i = 0; i < 40; i++) {
    const c = String.fromCharCode(97 + (i % 26)) + (i >= 26 ? '2' : '');
    const useOnly = i % 2 === 1;
    samplesPerChar[c] = 100 - i;
    sourcesPerChar[c] = useOnly ? src(0, 0, 100 - i) : src(50 - i, 0, 50);
    perChar[c] = { correct: 3, total: 3 };
  }
  const model = { accuracy: { heldOut: 1, perChar }, samplesPerChar, sourcesPerChar };
  assert.equal(readyToSwitch(model), true);
  for (const c of Object.keys(sourcesPerChar)) {
    if (sourcesPerChar[c].deliberate === 0) perChar[c] = { correct: 0, total: 3 };
  }
  assert.equal(readyToSwitch(model), false, 'weak use-only characters count against readiness');
});
