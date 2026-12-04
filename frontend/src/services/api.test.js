import test from 'node:test';
import assert from 'node:assert/strict';
import { clearFormDataContentType } from './api.ts';

test('API request preparation clears JSON content type for FormData', () => {
  const config = { data: new FormData(), headers: { 'Content-Type': 'application/json' } };
  clearFormDataContentType(config);
  assert.equal(config.headers['Content-Type'], undefined);
});

test('API request preparation preserves JSON content type for non-FormData', () => {
  const config = { data: { title: 'Holiday' }, headers: { 'Content-Type': 'application/json' } };
  clearFormDataContentType(config);
  assert.equal(config.headers['Content-Type'], 'application/json');
});
