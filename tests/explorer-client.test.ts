import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

// A deterministic DOM double, not browser qualification. Execute the shipped
// client against controlled fetch timing and actual registered event handlers.
class Element {
  tagName: string;
  value = '';
  textContent = '';
  hidden = false;
  children: Element[] = [];
  attrs = new Map<string, string>();
  handlers = new Map<string, ((event: any) => unknown)[]>();
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  setAttribute(key: string, value: string) { this.attrs.set(key, value); }
  getAttribute(key: string) { return this.attrs.get(key) ?? null; }
  append(...children: Element[]) { this.children.push(...children); }
  replaceChildren(...children: Element[]) { this.children = children; }
  contains(node: Element): boolean { return this === node || this.children.some((child) => child.contains(node)); }
  querySelectorAll(_selector: string): Element[] {
    return this.children.flatMap((child) => [
      ...(child.getAttribute('data-focus-key') ? [child] : []), ...child.querySelectorAll(_selector),
    ]);
  }
  addEventListener(type: string, fn: (event: any) => unknown) {
    const handlers = this.handlers.get(type) ?? [];
    handlers.push(fn);
    this.handlers.set(type, handlers);
  }
  send(type: string, event: any = {}) { for (const fn of this.handlers.get(type) ?? []) fn(event); }
  all(): Element[] { return [this, ...this.children.flatMap((child) => child.all())]; }
  text(): string { return this.textContent + this.children.map((child) => child.text()).join(''); }
}

const source = readFileSync(new URL('../explorer/app.js', import.meta.url), 'utf8');
const lane = (branchId: string, laneIndex: number) => ({ branchId, laneIndex, name: branchId, status: 'active', revision: 1, nativeSessionMode: 'none' });
const projection = { title: 'test', revision: 1, lanes: [lane('A', 0), lane('B', 1)], edges: [], nodes: [
  { id: 'nA', branchId: 'A', branchName: 'A', kind: 'root', headOfBranchIds: [], depth: 0, position: { x: 0, y: 0 }, label: 'Root', summary: 'first' },
] };
const surface = { id: 'surface-A', title: 'Summary', mode: 'declarative', revision: 3, status: 'active',
  descriptor: { dialect: 'iui-minimal/v1', spec: { blocks: [] } }, state: { text: 'generated' } };
const workspace = (branch: string) => ({
  lane: lane(branch, branch === 'A' ? 0 : 1),
  isolation: { ancestorCount: 1, includedBranchIds: [branch], excludedSiblingBranchIds: [], snapshotDigest: 'digest' },
  surfaces: branch === 'A' ? [surface] : [], runs: [], artifacts: [], timeline: [],
});
const response = (body: unknown) => ({ ok: true, json: async () => body });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness(fetch: (path: string, init: any) => unknown) {
  const ids = new Map<string, Element>();
  const doc = {
    activeElement: null as Element | null,
    createElement: (tag: string) => new Element(tag),
    createElementNS: (_ns: string, tag: string) => new Element(tag),
    createTextNode: (text: string) => Object.assign(new Element('#text'), { textContent: text }),
    getElementById: (id: string) => {
      if (!ids.has(id)) ids.set(id, new Element('div'));
      return ids.get(id)!;
    },
    addEventListener() {},
  };
  const context = createContext({ document: doc, Node: Element, fetch, setTimeout, console,
    EventSource: class { addEventListener() {} } });
  // Withhold boot so tests control when requests are made.
  assert.ok(source.endsWith('boot();\n'));
  runInContext(source.slice(0, -'boot();\n'.length), context);
  const evaluate = (code: string) => runInContext(code, context);
  return { evaluate, doc, get: doc.getElementById };
}

test('Explorer discards out-of-order branch workspaces and immediately removes old actions', async () => {
  let delayed: ((value: unknown) => void) | undefined;
  let delayA = false;
  const h = harness(async (path) => {
    if (path === '/api/projection') return response(projection);
    if (path.endsWith('/A/workspace') && delayA) return new Promise((resolve) => { delayed = resolve; });
    return response(workspace(path.includes('/B/') ? 'B' : 'A'));
  });
  await h.evaluate('refresh()');
  assert.match(h.get('workspace').text(), /Summary/);
  delayA = true;
  const old = h.evaluate('refresh()');
  await tick();
  assert.ok(delayed);
  const newer = h.evaluate("selectBranch('B')");
  assert.match(h.get('workspace').text(), /Loading branch/);
  assert.doesNotMatch(h.get('workspace').text(), /Summary/);
  await newer;
  delayed(response(workspace('A')));
  await old;
  assert.equal(h.evaluate('state.workspace.lane.branchId'), 'B');
  assert.equal(h.evaluate('state.branchId'), 'B');
  assert.doesNotMatch(h.get('workspace').text(), /Summary/);
});

test('Explorer declarative editor sends local patch with captured branch and expected revision', async () => {
  const calls: { path: string; body: any }[] = [];
  const h = harness(async (path, init) => {
    if (init.method === 'POST') { calls.push({ path, body: JSON.parse(init.body) }); return response({}); }
    return response(path === '/api/projection' ? projection : workspace('A'));
  });
  await h.evaluate('refresh()');
  const card = h.get('workspace').all().find((e) => e.getAttribute('aria-label') === 'Summary: text');
  assert.ok(card);
  card.value = '123'; // literal string, not coerced to number
  const apply = h.get('workspace').all().find((e) => e.tagName === 'BUTTON' && e.text() === 'Apply');
  assert.ok(apply);
  // Even if the selected branch changes before the old callback executes, only
  // the branch captured at render time can receive the mutation.
  h.evaluate("state.branchId = 'B'");
  apply.send('click');
  await tick();
  assert.deepEqual(calls, [{ path: '/api/branches/A/surfaces/surface-A/mutate',
    body: { statePatch: { text: '123' }, expectedSurfaceRevision: 3, recordNode: true } }]);
});

test('Explorer graph exposes keyboard activation and ignores key repeat', async () => {
  const h = harness(async (path) => response(path === '/api/projection' ? projection : workspace(path.includes('/B/') ? 'B' : 'A')));
  await h.evaluate('refresh()');
  const find = (key: string) => h.get('dag').querySelectorAll('').find((e) => e.getAttribute('data-focus-key') === key)!;
  const branch = find('lane:B');
  assert.equal(branch.getAttribute('tabindex'), '0');
  assert.equal(branch.getAttribute('role'), 'button');
  let prevented = 0;
  branch.send('keydown', { key: ' ', repeat: true, preventDefault() { prevented += 1; } });
  assert.equal(h.evaluate('state.branchId'), 'A');
  branch.send('keydown', { key: 'Enter', repeat: false, preventDefault() { prevented += 1; } });
  await tick();
  assert.equal(h.evaluate('state.branchId'), 'B');
  assert.equal(find('lane:B').getAttribute('aria-pressed'), 'true');
  assert.equal(find('node:nA').getAttribute('role'), 'button');
  assert.equal(prevented, 2);
});

test('Explorer drops provenance returned after another branch is selected', async () => {
  let delayed: ((value: unknown) => void) | undefined;
  const h = harness(async (path) => {
    if (path.startsWith('/api/provenance')) return new Promise((resolve) => { delayed = resolve; });
    return response(path === '/api/projection' ? projection : workspace(path.includes('/B/') ? 'B' : 'A'));
  });
  await h.evaluate('refresh()');
  const old = h.evaluate("inspect('node', 'nA')");
  await tick();
  assert.ok(delayed);
  await h.evaluate("selectBranch('B')");
  delayed(response({ targetKind: 'node', targetId: 'nA' }));
  await old;
  assert.equal(h.evaluate('state.inspect'), null);
});

test('Explorer holds the editor during keyboard transition from field to Apply', async () => {
  const h = harness(async (path) => response(path === '/api/projection' ? projection : workspace('A')));
  await h.evaluate('refresh()');
  const getField = () => h.get('workspace').all().find((e) => e.getAttribute('aria-label') === 'Summary: text')!;
  const field = getField();
  field.value = 'draft';
  h.doc.activeElement = field;
  h.get('workspace').send('focusin');
  await h.evaluate('refresh()');
  assert.equal(getField(), field);
  const apply = h.get('workspace').all().find((e) => e.tagName === 'BUTTON' && e.text() === 'Apply')!;
  h.doc.activeElement = apply;
  h.evaluate('flushWorkspace()');
  assert.equal(getField(), field);
  assert.equal(getField().value, 'draft');
});
