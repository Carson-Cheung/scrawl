import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignLabel, recognizeInk } from '../src/personal/decode';
import { createRng } from '../src/personal/math';
import { PersonalModel } from '../src/personal/model';
import { trainPersonalModel } from '../src/personal/train';
import { editDistance, synthSamples, writeLine } from './personal-synth';

const LINES = ['cash(OldC, S),', 'Sold(c, 50).', 'll1|i:5;', 'ColdC(S5).', 'dash(io, Oil);', 'c(C), s(S).'];

test('recognizes synthetic handwriting after training on synthetic samples', async () => {
  const json = await trainPersonalModel(synthSamples(10, 3), [], { seed: 5 });
  assert.ok(json.mlp, 'enough samples to train the network');
  assert.ok(json.accuracy && json.accuracy.heldOut >= 0.9, `held-out accuracy ${json.accuracy?.heldOut}`);
  const model = new PersonalModel(JSON.parse(JSON.stringify(json)));
  const rng = createRng(99);
  let errors = 0;
  let chars = 0;
  let exact = 0;
  for (let round = 0; round < 2; round++) {
    for (const line of LINES) {
      const candidates = recognizeInk(model, writeLine(line, rng));
      assert.ok(candidates.length > 0 && candidates.length <= 8);
      const best = candidates[0];
      errors += editDistance(best, line);
      chars += line.length;
      if (best === line) exact++;
      if (process.env.SCRAWL_DEBUG) console.log(JSON.stringify(line), '->', JSON.stringify(best));
    }
  }
  const accuracy = 1 - errors / chars;
  if (process.env.SCRAWL_DEBUG) console.log('char accuracy', accuracy, 'exact', exact);
  assert.ok(accuracy >= 0.9, `character accuracy ${accuracy.toFixed(3)}`);
});

test('practice lines are aligned with their text and teach the word spacing', async () => {
  const rng = createRng(21);
  const texts = ['cash(c, S).', 'Old(i, l).', 'so: dash;', 'C(5, 0).'];
  const practice = texts.map((text) => ({ text, strokes: writeLine(text, rng) }));
  const json = await trainPersonalModel(synthSamples(4, 8), practice, { seed: 2 });
  const model = new PersonalModel(json);
  const alignment = alignLabel(model, practice[0].strokes, practice[0].text);
  assert.ok(alignment);
  assert.equal(alignment.chars.map((c) => c.char).join(''), 'cash(c,S).');
  assert.equal(alignment.wordGaps.length, 1);
  // Synthetic letter gaps are 0.22-0.4 x-heights and word gaps 1.0-1.3.
  assert.ok(json.geometry.spaceGap > 0.45 && json.geometry.spaceGap < 1.0, `space gap ${json.geometry.spaceGap}`);
  assert.equal(json.practiceCount, texts.length);
  assert.equal(alignLabel(model, practice[0].strokes, 'cash(c, S).' + String.fromCharCode(0xe9)), undefined);
});
