import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognizeInk } from '../src/personal/decode';
import { createRng, Rng } from '../src/personal/math';
import { PersonalModel } from '../src/personal/model';
import { splitByOverlap } from '../src/personal/segment';
import { readyToSwitch } from '../src/personal/learn';
import { NoSamplesError, PracticeInk, trainPersonalModel } from '../src/personal/train';
import { editDistance, SYNTH_CHARS, synthSamples, writeLine } from './personal-synth';

function randomText(rng: Rng): string {
  const words = 1 + Math.floor(rng() * 2);
  const out: string[] = [];
  for (let w = 0; w < words; w++) {
    const len = 2 + Math.floor(rng() * 4);
    let word = '';
    for (let i = 0; i < len; i++) word += SYNTH_CHARS[Math.floor(rng() * SYNTH_CHARS.length)];
    out.push(word);
  }
  return out.join(' ');
}

function useLines(count: number, seed: number, weight = 0.5): PracticeInk[] {
  const rng = createRng(seed);
  return Array.from({ length: count }, () => {
    const text = randomText(rng);
    return { text, strokes: writeLine(text, rng), fromUse: true, weight };
  });
}

test('lines with one stroke cluster per character split without a model', () => {
  const rng = createRng(4);
  const split = splitByOverlap(writeLine('cash(i, S5);', rng), 'cash(i, S5);');
  assert.ok(split);
  assert.equal(split.chars.map((c) => c.char).join(''), 'cash(i,S5);');
  assert.equal(split.wordGaps.length, 1);
  assert.ok(split.frame.xHeight > 15 && split.frame.xHeight < 50, `x-height ${split.frame.xHeight}`);
  assert.equal(splitByOverlap(writeLine('cash', rng), 'cas'), undefined, 'count mismatch');
});

test('a first model grows from lines learned from use alone', async () => {
  await assert.rejects(trainPersonalModel([], useLines(3, 1).map((l) => ({ ...l, text: l.text + 'x' }))), NoSamplesError);
  const json = await trainPersonalModel([], useLines(70, 7), { seed: 3 });
  assert.ok(json.useLineCount && json.useLineCount >= 60, `lines used ${json.useLineCount}`);
  assert.ok(json.useCharCount && json.useCharCount > 200, `chars ${json.useCharCount}`);
  assert.equal(json.practiceCount, 0);
  assert.ok(json.accuracy && json.accuracy.heldOut >= 0.85, `held-out ${json.accuracy?.heldOut}`);
  const model = new PersonalModel(JSON.parse(JSON.stringify(json)));
  const rng = createRng(77);
  let errors = 0;
  let chars = 0;
  for (let i = 0; i < 10; i++) {
    const text = randomText(rng);
    const best = recognizeInk(model, writeLine(text, rng))[0] ?? '';
    errors += editDistance(best, text);
    chars += text.length;
  }
  const accuracy = 1 - errors / chars;
  assert.ok(accuracy >= 0.8, `character accuracy ${accuracy.toFixed(3)}`);
});

test('with a trained base, lines learned from use are aligned and add weighted samples', async () => {
  const json = await trainPersonalModel(synthSamples(3, 5), useLines(12, 9, 1), { seed: 4 });
  assert.ok(json.useLineCount && json.useLineCount >= 8, `aligned lines ${json.useLineCount}`);
  assert.ok(json.useCharCount && json.useCharCount >= 30, `chars ${json.useCharCount}`);
  assert.equal(json.sampleCount, 3 * SYNTH_CHARS.length);
});

test('everyday use pushes held-out evidence over the readiness threshold when deliberate samples are few', async () => {
  const json = await trainPersonalModel(synthSamples(3, 5), useLines(80, 11, 1), { seed: 6 });
  assert.ok(json.accuracy, 'held-out accuracy should be measured once aligned use samples join');
  const totalChecked = Object.values(json.accuracy.perChar).reduce((n, v) => n + v.total, 0);
  assert.ok(totalChecked >= 60, `expected at least 60 held-out checks, got ${totalChecked}`);
  assert.equal(readyToSwitch(json), true);
});

test('useLineCount stops growing once per-character saturation is reached', async () => {
  const rng = createRng(13);
  const singleCharLines: PracticeInk[] = Array.from({ length: 75 }, () => ({
    text: 'o',
    strokes: writeLine('o', rng),
    fromUse: true,
    weight: 1,
  }));
  const json = await trainPersonalModel([], singleCharLines, { seed: 2 });
  assert.equal(json.useCharCount, 60);
  assert.equal(json.useLineCount, 60);
});
