import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentUniverse,
  createExplorerServer,
  openEventStore,
  projectUniverse,
  type ExplorerAsset,
} from '../src/index.ts';

const human = { kind: 'user' as const, id: 'projection-human' };
const assets: Record<string, ExplorerAsset> = {
  '/': { body: '<!doctype html><title>fixture</title>', contentType: 'text/html; charset=utf-8' },
};

function seed() {
  const dir = mkdtempSync(join(tmpdir(), 'iui8-projection-'));
  const store = openEventStore(join(dir, 'universe.sqlite'));
  const universe = new AgentUniverse({ store });
  const workspace = universe.createWorkspace({ id: 'projection-workspace', title: 'Projection', goal: 'Show the universe', actor: human });
  const branch = universe.createBranch(workspace.id, { id: 'projection-branch', name: 'Exploration', actor: human });
  const first = universe.createSurface(workspace.id, branch.id, {
    actor: human, title: 'First', kind: 'panel',
    descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'first' } },
  }).value!;
  const second = universe.createSurface(workspace.id, branch.id, {
    actor: human, title: 'Second', kind: 'panel',
    descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'second' } },
  }).value!;
  const retired = universe.createSurface(workspace.id, branch.id, {
    actor: human, title: 'Retired', kind: 'panel',
    descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'retired' } },
  }).value!;
  const canvas = universe.createCanvas(workspace.id, human, 'projection-canvas');
  assert.equal(universe.compose({ actor: human, canvasId: canvas.id, surfaceIds: [first.id, second.id], expectedRevision: canvas.revision, correlationId: 'projection-compose' }).status, 'applied');
  assert.equal(universe.connect({ actor: human, fromId: first.id, toId: second.id, type: 'informs', expectedFromRevision: first.revision, expectedToRevision: second.revision, id: 'projection-link', correlationId: 'projection-link' }).status, 'applied');
  const selection = universe.selectSurface(second.id, { kind: 'slot', value: 'value' }, human, 'projection-selection');
  universe.grant({ id: 'projection-grant', actorId: 'projection-agent', objectId: selection.id, actions: ['modify'], scope: 'selection', mode: 'shared', grantedBy: human });
  assert.equal(universe.openSteering({ id: 'projection-steering', actor: human, actorId: 'projection-agent', targetId: selection.id, expectedRevision: selection.revision, intent: 'compare', mode: 'autonomous', grantId: 'projection-grant', correlationId: 'projection-steering' }).status, 'applied');
  assert.equal(universe.requestSteeringAction('projection-steering', { actor: { kind: 'agent', id: 'projection-agent' }, action: 'remove' }).status, 'proposed');
  assert.equal(universe.remove({ actor: human, objectId: retired.id, expectedRevision: retired.revision, correlationId: 'projection-remove' }).status, 'applied');
  return { dir, store, universe, runtime: universe.runtimeFor(workspace.id) };
}

test('projectUniverse is deterministic, read-only and free of layout coordinates', () => {
  const { dir, store, universe } = seed();
  try {
    const first = projectUniverse(universe);
    const second = projectUniverse(universe);
    assert.deepEqual(first, second);
    assert.equal(first.readOnly, true);
    assert.equal(first.kind, 'universe-projection');
    assert.equal(first.workspaces[0]?.id, 'projection-workspace');
    assert.deepEqual(first.objects.find((object) => object.id === 'projection-canvas')?.surfaceOrder, [
      first.links[0]?.fromId,
      first.links[0]?.toId,
    ]);
    assert.equal(first.links[0]?.type, 'informs');
    assert.equal(first.grants[0]?.mode, 'shared');
    assert.equal(first.steerings[0]?.effectiveMode, 'shared');
    assert.deepEqual(first.steerings[0]?.checkpoint, { status: 'open', action: 'remove', decidedBy: null });
    assert.deepEqual(first.tombstones, [first.objects.find((object) => object.removed)?.id]);
    const encoded = JSON.stringify(first);
    assert.equal(encoded.includes('"position"'), false);
    assert.equal(encoded.includes('"x"'), false);
    assert.equal(encoded.includes('"y"'), false);
    assert.equal(encoded.includes('"width"'), false);
    assert.equal(encoded.includes('"height"'), false);
    assert.equal(universe.journal.length > 0, true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GET /api/universe projects the universe and POST does not change it', async () => {
  const { dir, store, universe, runtime } = seed();
  const explorer = createExplorerServer({ runtime, universe, assets, mode: 'test' });
  const port = await explorer.listen(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const before = {
      journal: universe.journal.length,
      revisions: [...universe.objects.values()].map((object) => [object.id, object.revision]),
      removed: [...universe.removedObjects],
    };
    const caps = await fetch(`${base}/api/capabilities`);
    assert.equal((await caps.json()).universe, true);
    const response = await fetch(`${base}/api/universe`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.readOnly, true);
    assert.equal(body.tombstones.length, 1);
    assert.equal(body.steerings[0].checkpoint.status, 'open');
    const denied = await fetch(`${base}/api/universe`, {
      method: 'POST',
      headers: { origin: base, 'x-iui-explorer': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'remove' }),
    });
    assert.equal(denied.status, 405);
    assert.equal((await denied.json()).error, 'read_only');
    assert.equal(universe.journal.length, before.journal);
    assert.deepEqual([...universe.objects.values()].map((object) => [object.id, object.revision]), before.revisions);
    assert.deepEqual([...universe.removedObjects], before.removed);
  } finally {
    await explorer.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an explorer without a universe keeps the projection unavailable', async () => {
  const { dir, store, runtime } = seed();
  const explorer = createExplorerServer({ runtime, assets, mode: 'test' });
  const port = await explorer.listen(0);
  try {
    const caps = await fetch(`http://127.0.0.1:${port}/api/capabilities`);
    assert.equal((await caps.json()).universe, false);
    const response = await fetch(`http://127.0.0.1:${port}/api/universe`);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error, 'universe_unavailable');
  } finally {
    await explorer.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
