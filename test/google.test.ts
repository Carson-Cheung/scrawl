import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGoogleBody, parseGoogleResponse } from '../src/recognizers/google';
import { RecognitionError } from '../src/recognizers/types';

test('buildGoogleBody shapes the request', () => {
  const body = buildGoogleBody({
    strokes: [
      { x: [1, 2.456], y: [3, 4], t: [0, 15.4] },
      { x: [5], y: [6], t: [30] },
    ],
    width: 400.4,
    height: 200,
    language: 'en',
  });
  assert.equal(body.options, 'enable_pre_space');
  assert.equal(body.requests.length, 1);
  const r = body.requests[0];
  assert.deepEqual(r.writing_guide, { writing_area_width: 400, writing_area_height: 200 });
  assert.equal(r.language, 'en');
  assert.deepEqual(r.ink, [
    [[1, 2.46], [3, 4], [0, 15]],
    [[5], [6], [30]],
  ]);
});

test('buildGoogleBody drops empty strokes and trims ragged arrays', () => {
  const body = buildGoogleBody({
    strokes: [
      { x: [], y: [], t: [] },
      { x: [1, 2, 3], y: [1, 2], t: [0, 1, 2] },
    ],
    width: 10,
    height: 10,
    language: 'de',
  });
  assert.deepEqual(body.requests[0].ink, [[[1, 2], [1, 2], [0, 1]]]);
});

test('parseGoogleResponse returns candidates', () => {
  const json = ['SUCCESS', [['abc', ['hello', 'hallo', 'hello', ''], [], { is_html_escaped: false }]]];
  assert.deepEqual(parseGoogleResponse(json), ['hello', 'hallo']);
});

test('parseGoogleResponse tolerates garbage', () => {
  for (const json of [null, undefined, 42, 'x', {}, [], ['SUCCESS'], ['SUCCESS', []], ['SUCCESS', [[]]], ['SUCCESS', [['id', 'no']]], [1, 2]]) {
    assert.deepEqual(parseGoogleResponse(json), []);
  }
});

test('parseGoogleResponse ignores non-string candidates', () => {
  assert.deepEqual(parseGoogleResponse(['SUCCESS', [['id', ['a', 3, null, 'b']]]]), ['a', 'b']);
});

test('parseGoogleResponse throws on a failure status', () => {
  assert.throws(() => parseGoogleResponse(['FAILED_TO_PARSE_REQUEST_BODY']), RecognitionError);
});
