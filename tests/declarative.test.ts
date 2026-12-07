import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDeclarativeSpec, validateDeclarativeState } from '../src/index.ts';

const fields = { text: { type: 'text', maxLength: 32 }, flag: { type: 'boolean' }, mode: { type: 'choice', options: ['a', 'b'] } };
const input = { id: 'input', type: 'input', label: 'Text', key: 'text' };
const spec = { fields, components: [input] };
test('declarative schema rejects unknown components, bindings, action fields, duplicate IDs and oversized trees', () => {
  assert.deepEqual(validateDeclarativeSpec(spec), spec);
  const invalid = [
    [{ ...input, type: ['input'] }],
    [{ ...input, key: 'missing' }],
    [{ ...input, onclick: 'evil' }],
    [input, input],
    [{ id: 'bad', type: 'button', label: 'Bad', action: { kind: 'set', key: 'flag', value: 'true' } }],
    [{ id: 'bad', type: 'button', label: 'Bad', action: { kind: 'infer', prompt: 'x', contextKeys: ['missing'], target: 'none' } }],
    [{ id: 'bad', type: 'button', label: 'Bad', action: { kind: 'infer', prompt: 'x', contextKeys: [], target: 'https://example.com' } }],
    Array.from({ length: 81 }, (_, i) => ({ id: `x${i}`, type: 'divider' })),
  ];
  for (const components of invalid) assert.throws(() => validateDeclarativeSpec({ fields, components }));
  assert.throws(() => validateDeclarativeSpec({ ...spec, fields: JSON.parse('{"__proto__":{"type":"boolean"}}') }));
  assert.throws(() => validateDeclarativeSpec({ ...spec, fields: { mode: { type: 'choice', options: ['a', 'a'] } } }));
});

test('declarative state requires exactly the declared fields, compatible scalar types and limits', () => {
  const descriptor = { mode: 'declarative' as const, dialect: 'iui-declarative/v1', spec };
  const state = { text: '<b>literal</b>', flag: true, mode: 'a' };
  validateDeclarativeState(descriptor, state);
  for (const bad of [{ ...state, mode: 'c' }, { ...state, flag: 'true' }, { ...state, text: 'x'.repeat(33) },
    { ...state, extra: 1 }, { text: '', flag: false }]) {
    assert.throws(() => validateDeclarativeState(descriptor, bad));
  }
});
