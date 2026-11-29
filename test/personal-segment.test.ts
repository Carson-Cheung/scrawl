import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { recognizeInk } from '../src/personal/decode';
import { boxOf, cutPoints, Trace } from '../src/personal/ink';
import { createRng } from '../src/personal/math';
import { PersonalModel } from '../src/personal/model';
import { buildAtoms, initialFrame, internalGaps, joinProbability, spaceProbability } from '../src/personal/segment';
import { spacingGeometry, trainPersonalModel } from '../src/personal/train';
import { synthSamples, writeChar, writeLine } from './personal-synth';

const geometry = spacingGeometry(30, 1.2, [], [], []);

test('the stem and dot of an i overlap, so they are likely one character', () => {
  const ink = writeChar('i', 10, { baseline: 100, xHeight: 30 }, createRng(1));
  const [gap] = internalGaps(ink, 30);
  assert.ok(gap < 0, `gap ${gap}`);
  assert.ok(joinProbability(gap, geometry) > 0.7);
  assert.ok(joinProbability(0.5, geometry) < 0.1);
});

test('gaps much wider than letter gaps are spaces', () => {
  assert.ok(spaceProbability(0.3, geometry) < 0.05);
  assert.ok(spaceProbability(1.2, geometry) > 0.9);
  const learned = spacingGeometry(30, 1.2, [], [0.15, 0.2, 0.18, 0.22], [0.6, 0.7]);
  assert.ok(learned.spaceGap > 0.2 && learned.spaceGap < 0.6, `${learned.spaceGap}`);
  assert.ok(spaceProbability(0.65, learned) > 0.9);
});

test('a wide connected stroke can be cut at its valleys, a narrow one is left alone', () => {
  // A cursive "uu": down, up, down, up across about 2.4 x-heights.
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i <= 96; i++) {
    const t = i / 96;
    xs.push(t * 72);
    ys.push(100 - 30 * Math.abs(Math.cos(t * 2 * Math.PI)));
  }
  const wide: Trace = { x: xs, y: ys };
  const cuts = cutPoints(wide, 30);
  assert.ok(cuts.length >= 1 && cuts.length <= 3, `cuts ${cuts}`);
  for (const c of cuts) assert.ok(ys[c] > 95, 'cut at a valley bottom');
  assert.deepEqual(cutPoints({ x: xs.map((x) => x / 4), y: ys }, 30), []);
  const atoms = buildAtoms([wide], 30);
  assert.equal(atoms.length, cuts.length + 1);
  assert.ok(atoms.slice(1).every((a) => a.cutBefore));
});

test('the frame estimate of a written line is close to the real one', () => {
  const ink = writeLine('cash(OldC, S),', createRng(2), 30);
  const frame = initialFrame(buildAtoms(ink, 30), spacingGeometry(30, 1.25, [], [], []));
  assert.ok(Math.abs(frame.baseline - 200) < 6, `baseline ${frame.baseline}`);
  assert.ok(frame.xHeight > 20 && frame.xHeight < 42, `x-height ${frame.xHeight}`);
});

let model: PersonalModel;
before(async () => {
  const chars = ['i', 'l', 'a', 'd', '.', ',', 'o', ':'];
  model = new PersonalModel(await trainPersonalModel(synthSamples(6, 11, chars), [], { seed: 3 }));
});

test('decoding groups the dot with its stem', () => {
  const rng = createRng(7);
  for (const text of ['i', 'il', 'ail', 'i:']) {
    const ink = writeLine(text, rng);
    assert.equal(recognizeInk(model, ink)[0], text);
  }
});

test('decoding turns a wide gap into a space', () => {
  const rng = createRng(8);
  const ink = writeLine('a d', rng);
  const box = boxOf(ink);
  assert.ok(box.maxX > box.minX);
  const candidates = recognizeInk(model, ink);
  assert.equal(candidates[0], 'a d');
  assert.ok(candidates.length <= 8);
  assert.equal(recognizeInk(model, writeLine('ad', rng))[0], 'ad');
  assert.deepEqual(recognizeInk(model, []), []);
});

test('xHeightHint scales single-character recognition to a smaller line height', async () => {
  const smallModel = new PersonalModel(await trainPersonalModel(synthSamples(6, 12, ['(', 'c', 'i']), [], { seed: 9 }));
  const tallPrior = { ...smallModel.json, geometry: { ...smallModel.json.geometry, xHeightPx: 45 } };
  const tallModel = new PersonalModel(tallPrior);
  const paren = writeChar('(', 12, { baseline: 30, xHeight: 14 }, createRng(10));
  const withHint = recognizeInk(tallModel, paren, 8, 14);
  assert.equal(withHint[0], '(');
});
