import assert from 'node:assert/strict';
import { test } from 'node:test';
import { greeting } from '../src/greeting.mjs';

test('greets a named teammate and trims whitespace', () => {
  assert.equal(greeting(' Alex '), 'Hello, Alex!');
});

test('uses the team greeting for a blank name', () => {
  assert.equal(greeting('  '), 'Hello, team!');
});
