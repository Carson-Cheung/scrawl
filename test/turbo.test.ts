import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveTurbo } from '../src/turbo';

test('an explicit turbo setting wins over the old autoInsert', () => {
  assert.equal(resolveTurbo(false, true), false);
  assert.equal(resolveTurbo(true, false), true);
});

test('autoInsert is honored when turbo is not set', () => {
  assert.equal(resolveTurbo(undefined, true), true);
  assert.equal(resolveTurbo(undefined, false), false);
  assert.equal(resolveTurbo(undefined, undefined), false);
});
