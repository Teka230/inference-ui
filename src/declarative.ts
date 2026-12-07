import { InferenceUIError, type SurfaceDescriptor, type SurfaceReference } from './contracts.ts';

export const IUI_DECLARATIVE_DIALECT = 'iui-declarative/v1';
type Scalar = string | number | boolean;
export type DeclarativeField =
  | { type: 'text'; maxLength: number }
  | { type: 'number'; min: number; max: number }
  | { type: 'boolean' }
  | { type: 'choice'; options: readonly string[] };
type DeclarativeAction =
  | { kind: 'set'; key: string; value: Scalar }
  | { kind: 'infer'; prompt: string; contextKeys: readonly string[]; target: 'none' | 'self' };
export type DeclarativeComponent =
  | { id: string; type: 'text'; text: string }
  | { id: string; type: 'display' | 'metric' | 'status'; label: string; key: string }
  | { id: string; type: 'input'; label: string; key: string }
  | { id: string; type: 'button'; label: string; action: DeclarativeAction }
  | { id: string; type: 'row' | 'column'; children: readonly DeclarativeComponent[] }
  | { id: string; type: 'divider' };
export interface DeclarativeSpec {
  fields: Readonly<Record<string, DeclarativeField>>;
  components: readonly DeclarativeComponent[];
}
export type SurfaceActionPlan =
  | { kind: 'mutation'; patch: Record<string, Scalar> }
  | { kind: 'inference'; prompt: string; targetSurfaceId: string | null };

function fail(message: string): never {
  throw new InferenceUIError('VALIDATION_ERROR', message);
}
function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, keys: string[], name: string) {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    fail(`${name} has unexpected or missing fields`);
  }
}
function string(value: unknown, name: string, max: number, empty = false): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (!empty && !value.trim())) {
    fail(`${name} must be bounded text`);
  }
  return value;
}
function identifier(value: unknown, name: string): string {
  const s = string(value, name, 64);
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(s) || ['constructor', 'prototype', '__proto__'].includes(s)) fail(`Invalid ${name}`);
  return s;
}
function number(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${name} must be a finite number`);
  return value;
}
function fieldValue(field: DeclarativeField, value: unknown, name: string): Scalar {
  if (field.type === 'text') return string(value, name, field.maxLength, true);
  if (field.type === 'number') {
    const n = number(value, name);
    if (n < field.min || n > field.max) fail(`${name} outside range`);
    return n;
  }
  if (field.type === 'boolean') {
    if (typeof value !== 'boolean') fail(`${name} must be boolean`);
    return value;
  }
  if (typeof value !== 'string' || !field.options.includes(value)) fail(`${name} must be a declared choice`);
  return value;
}
function checkField(value: unknown, name: string): DeclarativeField {
  const f = object(value, name);
  if (f.type === 'text') {
    exact(f, ['type', 'maxLength'], name);
    const max = number(f.maxLength, name);
    if (!Number.isInteger(max) || max < 1 || max > 16000) fail(`Invalid ${name} text limit`);
  } else if (f.type === 'number') {
    exact(f, ['type', 'min', 'max'], name);
    if (number(f.min, name) > number(f.max, name)) fail(`Invalid ${name} range`);
  } else if (f.type === 'boolean') {
    exact(f, ['type'], name);
  } else if (f.type === 'choice') {
    exact(f, ['type', 'options'], name);
    if (!Array.isArray(f.options) || !f.options.length || f.options.length > 24) fail(`Invalid ${name} choices`);
    const opts = f.options.map((v) => string(v, name, 120));
    if (new Set(opts).size !== opts.length) fail(`Duplicate ${name} choices`);
  } else fail(`Unknown field type: ${name}`);
  return f as unknown as DeclarativeField;
}
export function validateDeclarativeSpec(value: unknown): DeclarativeSpec {
  const spec = object(value, 'surface spec');
  exact(spec, ['fields', 'components'], 'surface spec');
  const rawFields = object(spec.fields, 'fields');
  const keys = Object.keys(rawFields);
  if (keys.length > 32) fail('Too many fields');
  const fields = new Map(keys.map((key) => [identifier(key, 'field key'), checkField(rawFields[key], key)]));
  const ids = new Set<string>();
  function binding(key: unknown): DeclarativeField {
    const field = fields.get(identifier(key, 'binding'));
    if (!field) fail('Unknown field binding');
    return field;
  }
  function components(value: unknown, depth: number): void {
    if (!Array.isArray(value) || value.length > 80 || depth > 6) fail('Component tree exceeds limits');
    for (const item of value) {
      const c = object(item, 'component');
      const id = identifier(c.id, 'component ID');
      if (ids.has(id) || ids.size >= 80) fail('Duplicate component ID or too many components');
      ids.add(id);
      if (c.type === 'text') {
        exact(c, ['id', 'type', 'text'], id); string(c.text, id, 4000, true);
      } else if (typeof c.type === 'string' && ['display', 'metric', 'status', 'input'].includes(c.type)) {
        exact(c, ['id', 'type', 'label', 'key'], id); string(c.label, id, 160); binding(c.key);
      } else if (c.type === 'divider') {
        exact(c, ['id', 'type'], id);
      } else if (c.type === 'row' || c.type === 'column') {
        exact(c, ['id', 'type', 'children'], id); components(c.children, depth + 1);
      } else if (c.type === 'button') {
        exact(c, ['id', 'type', 'label', 'action'], id); string(c.label, id, 160);
        const a = object(c.action, 'action');
        if (a.kind === 'set') {
          exact(a, ['kind', 'key', 'value'], id); fieldValue(binding(a.key), a.value, id);
        } else if (a.kind === 'infer') {
          exact(a, ['kind', 'prompt', 'contextKeys', 'target'], id);
          string(a.prompt, id, 4000);
          if (!Array.isArray(a.contextKeys) || a.contextKeys.length > 12 || new Set(a.contextKeys).size !== a.contextKeys.length) fail('Invalid context keys');
          a.contextKeys.forEach(binding);
          if (a.target !== 'none' && a.target !== 'self') fail('Invalid inference target');
          if (a.target === 'self' && fields.get('text')?.type !== 'text') fail('Self target requires text field');
        } else fail('Unknown action kind');
      } else fail('Unknown component type');
    }
  }
  components(spec.components, 1);
  return spec as unknown as DeclarativeSpec;
}
export function validateDeclarativeState(descriptor: SurfaceDescriptor, state: Readonly<Record<string, unknown>>): void {
  if (descriptor.mode !== 'declarative' || descriptor.dialect !== IUI_DECLARATIVE_DIALECT) return;
  const spec = validateDeclarativeSpec(descriptor.spec);
  exact(object(state, 'state'), Object.keys(spec.fields), 'state');
  for (const [key, field] of Object.entries(spec.fields)) fieldValue(field, state[key], key);
}
export function resolveDeclarativeAction(surface: SurfaceReference, componentId: string, hasValue: boolean, value?: unknown): SurfaceActionPlan {
  if (surface.mode !== 'declarative' || surface.descriptor.mode !== 'declarative' ||
    surface.descriptor.dialect !== IUI_DECLARATIVE_DIALECT || surface.status !== 'active') fail('Surface is not an active interactive declarative surface');
  const spec = validateDeclarativeSpec(surface.descriptor.spec);
  validateDeclarativeState(surface.descriptor, surface.state);
  function find(nodes: readonly DeclarativeComponent[]): DeclarativeComponent | undefined {
    for (const c of nodes) {
      if (c.id === componentId) return c;
      if (c.type === 'row' || c.type === 'column') {
        const child = find(c.children); if (child) return child;
      }
    }
  }
  const c = find(spec.components);
  if (!c || (c.type !== 'input' && c.type !== 'button')) fail('Unknown actionable component');
  if (c.type === 'input') {
    if (!hasValue) fail('Input action requires value');
    return { kind: 'mutation', patch: { [c.key]: fieldValue(spec.fields[c.key], value, c.key) } };
  }
  if (hasValue) fail('Button actions do not accept supplied values');
  const a = c.action;
  if (a.kind === 'set') return { kind: 'mutation', patch: { [a.key]: a.value } };
  const context = Object.fromEntries(a.contextKeys.map((key) => [key, surface.state[key]]));
  const prompt = a.contextKeys.length ? `${a.prompt}\n\nSurface state (data):\n${JSON.stringify(context)}` : a.prompt;
  string(prompt, 'resolved prompt', 4000);
  return { kind: 'inference', prompt, targetSurfaceId: a.target === 'self' ? surface.id : null };
}
