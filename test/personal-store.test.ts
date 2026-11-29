import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { describeChar, nextPrompt, TIERS, TRAINING_CHARS } from '../src/personal/charset';
import { ActionableRecognitionError, createPersonalRecognizer } from '../src/personal/recognizer';
import { BUILTIN_SNIPPETS, pickSnippet, snippetsFromText } from '../src/personal/snippets';
import {
  emptySampleFile,
  mergeSampleFiles,
  parseSampleFile,
  readModelFile,
  readSampleFile,
  SAMPLES_VERSION,
  writeSampleFile,
} from '../src/personal/store';

const stroke = { x: [1, 2, 3], y: [4, 5, 6] };
const sample = (id: string, char = 'C') => ({ id, char, strokes: [stroke], guide: { baseline: 60, xHeight: 20 }, created: 1 });

test('the training set covers letters, digits and code symbols, lookalikes first', () => {
  for (const c of ['a', 'Z', '0', '9', '(', '}', '\\', '|', '~', '$', '`', '"', "'"]) {
    assert.ok(TRAINING_CHARS.includes(c), c);
  }
  assert.equal(new Set(TRAINING_CHARS).size, TRAINING_CHARS.length);
  assert.equal(TRAINING_CHARS.length, 26 + 26 + 10 + 32);
  assert.deepEqual(TRAINING_CHARS.slice(0, 3), ['C', '(', 'c']);
  assert.equal(TIERS.flat().length, TRAINING_CHARS.length);
  assert.equal(describeChar('l'), 'lowercase L');
  assert.equal(describeChar('I'), 'capital i');
});

test('prompts fill lookalikes evenly, then move on; skipped and weak characters', () => {
  const counts = new Map<string, number>();
  assert.equal(nextPrompt(counts, 2), 'C');
  counts.set('C', 1);
  assert.equal(nextPrompt(counts, 2), '(');
  for (const c of TIERS[0]) counts.set(c, 2);
  assert.equal(nextPrompt(counts, 2), 'a');
  assert.equal(nextPrompt(counts, 2, new Set(['a'])), 'b');
  assert.equal(nextPrompt(counts, 2, new Set(), [{ char: 'S', remaining: 3 }]), 'S');
  for (const c of TRAINING_CHARS) if (c !== 'q') counts.set(c, 2);
  assert.equal(nextPrompt(counts, 2, new Set(['q'])), 'q', 'skipped comes back at the end');
  counts.set('q', 2);
  assert.equal(nextPrompt(counts, 2), undefined);
});

test('samples files are validated and keep only well-formed entries', () => {
  const file = parseSampleFile({
    version: 1,
    samples: [sample('a'), { id: 'b', char: 'xy', strokes: [stroke], guide: { baseline: 1, xHeight: 1 } }, { id: 'c', char: 'x', strokes: [{ x: [1], y: [] }], guide: { baseline: 1, xHeight: 1 } }],
    practice: [{ id: 'p', text: 'f(x).', strokes: [stroke], created: 2 }, { id: 'q', text: '  ', strokes: [stroke] }],
  });
  assert.deepEqual(
    file.samples.map((s) => s.id),
    ['a'],
  );
  assert.deepEqual(
    file.practice.map((p) => p.text),
    ['f(x).'],
  );
  assert.throws(() => parseSampleFile({ version: SAMPLES_VERSION + 1, samples: [] }), /version/);
  assert.throws(() => parseSampleFile([1, 2]), /not a Scrawl/);
});

test('merging samples skips entries that are already there', () => {
  const a = { ...emptySampleFile(), samples: [sample('1'), sample('2')] };
  const b = { ...emptySampleFile(), samples: [sample('2'), sample('3', 'S')] };
  assert.deepEqual(
    mergeSampleFiles(a, b).samples.map((s) => s.id),
    ['1', '2', '3'],
  );
});

test('samples are saved and read back; a missing model means untrained', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scrawl-test-'));
  try {
    assert.deepEqual(await readSampleFile(dir), emptySampleFile());
    const file = { ...emptySampleFile(), samples: [sample('x')] };
    await writeSampleFile(path.join(dir, 'personal'), file);
    assert.deepEqual(await readSampleFile(path.join(dir, 'personal')), file);
    assert.equal(await readModelFile(dir), undefined);
    const recognizer = createPersonalRecognizer(dir);
    await assert.rejects(
      recognizer.recognize({ strokes: [{ ...stroke, t: [0, 1, 2] }], width: 100, height: 100, language: 'en' }),
      (err: unknown) => err instanceof ActionableRecognitionError && err.action.command === 'scrawl.trainPersonal' && /isn't trained yet/.test(err.message),
    );
    assert.equal(recognizer.id, 'personal');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('practice snippets come from the document, cut at spaces, or fall back to built-ins', () => {
  const accented = String.fromCharCode(0xe9);
  const text = `cash(Cash, [sell(C,G)|S]) :- Cash is OldC - 1, foo(Bar).\n\n  x = 1;\nnon-ascii ${accented}\n`;
  const snippets = snippetsFromText(text);
  assert.ok(snippets.includes('x = 1;'));
  assert.ok(snippets.every((s) => s.length >= 3 && s.length <= 22 && !s.startsWith(' ')));
  assert.ok(!snippets.some((s) => s.includes(accented)));
  assert.ok(BUILTIN_SNIPPETS.includes(pickSnippet([], [])));
  assert.equal(pickSnippet(['a', 'b'], ['a'], () => 0), 'b');
});
