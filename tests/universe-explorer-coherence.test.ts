import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentUniverse,
  createExplorerServer,
  openEventStore,
  type ExplorerAsset,
} from '../src/index.ts';

const human = { kind: 'user' as const, id: 'coherence-human' };
const assets: Record<string, ExplorerAsset> = {
  '/': { body: '<!doctype html><title>fixture</title>', contentType: 'text/html; charset=utf-8' },
};

function seed() {
  const dir = mkdtempSync(join(tmpdir(), 'iui9-coherence-'));
  const dbPath = join(dir, 'universe.sqlite');
  const store = openEventStore(dbPath);
  const universe = new AgentUniverse({ store });
  const workspace = universe.createWorkspace({ id: 'coherence-workspace', title: 'Coherence', goal: 'Keep addressables aligned', actor: human });
  const branch = universe.createBranch(workspace.id, { id: 'coherence-branch', name: 'Exploration', actor: human });
  const surface = universe.createSurface(workspace.id, branch.id, {
    actor: human, title: 'Editable', kind: 'panel',
    descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'start' } },
  }).value!;
  const retired = universe.createSurface(workspace.id, branch.id, {
    actor: human, title: 'Retired', kind: 'panel',
    descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'old' } },
  }).value!;
  const selection = universe.selectSurface(surface.id, { kind: 'slot', value: 'value' }, human, 'coherence-selection');
  assert.equal(universe.remove({ actor: human, objectId: retired.id, expectedRevision: retired.revision, correlationId: 'coherence-remove' }).status, 'applied');
  return { dir, dbPath, store, universe, runtime: universe.runtimeFor(workspace.id), branchId: branch.id, surface, retired, selection };
}

test('a graph surface edit survives restart with the same addressable revision', () => {
  const seeded = seed();
  const runtime = seeded.runtime;
  const edited = runtime.mutateSurface({
    branchId: seeded.branchId,
    surfaceId: seeded.surface.id,
    expectedSurfaceRevision: seeded.surface.revision,
    statePatch: { value: 'edited' },
    actor: human,
    recordNode: true,
  });
  assert.equal(seeded.universe.objects.get(seeded.surface.id)?.revision, edited.revision);
  assert.equal(seeded.universe.objects.get(seeded.selection.id)?.data.surfaceRevision, edited.revision);
  runtime.mutateSurface({
    branchId: seeded.branchId,
    surfaceId: seeded.retired.id,
    expectedSurfaceRevision: seeded.retired.revision,
    statePatch: { value: 'still retired' },
    actor: human,
  });
  assert.equal(seeded.universe.removedObjects.has(seeded.retired.id), true);
  assert.equal(seeded.universe.objects.get(seeded.retired.id)?.revision, runtime.getState().surfaces[seeded.retired.id].revision);
  seeded.store.close();

  const restoredStore = openEventStore(seeded.dbPath);
  try {
    const restored = AgentUniverse.restore(restoredStore);
    const graphSurface = restored.getGraph('coherence-workspace').surfaces[seeded.surface.id];
    assert.equal(restored.objects.get(seeded.surface.id)?.revision, graphSurface.revision);
    assert.equal(graphSurface.state.value, 'edited');
    assert.equal(restored.objects.get(seeded.selection.id)?.data.surfaceRevision, graphSurface.revision);
    assert.equal(restored.removedObjects.has(seeded.retired.id), true);
    assert.equal(restored.objects.get(seeded.retired.id)?.revision, restored.getGraph('coherence-workspace').surfaces[seeded.retired.id].revision);
  } finally {
    restoredStore.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('Explorer surface commands update the read-only universe projection and restore', async () => {
  const seeded = seed();
  const explorer = createExplorerServer({ runtime: seeded.runtime, universe: seeded.universe, assets, mode: 'test' });
  const port = await explorer.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { origin: base, 'x-iui-explorer': '1', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  try {
    const before = seeded.universe.journal.length;
    const created = await post(`/api/branches/${seeded.branchId}/surfaces`, {
      surfaceKind: 'panel',
      title: 'Added from Explorer',
      descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: {} },
      initialState: { value: 'new' },
    });
    assert.equal(created.status, 200);
    const createdId = (await created.json()).surface.id as string;
    const edited = await post(`/api/branches/${seeded.branchId}/surfaces/${seeded.surface.id}/mutate`, {
      statePatch: { value: 'from-explorer' },
      expectedSurfaceRevision: seeded.runtime.getState().surfaces[seeded.surface.id].revision,
      recordNode: true,
    });
    assert.equal(edited.status, 200);
    const denied = await post('/api/universe', { action: 'remove' });
    assert.equal(denied.status, 405);
    const projection = await (await fetch(`${base}/api/universe`)).json();
    const editedObject = projection.objects.find((object: { id: string }) => object.id === seeded.surface.id);
    const addedObject = projection.objects.find((object: { id: string }) => object.id === createdId);
    assert.equal(editedObject.revision, seeded.runtime.getState().surfaces[seeded.surface.id].revision);
    assert.equal(addedObject.type, 'surface');
    assert.equal(addedObject.removed, false);
    assert.equal(seeded.universe.journal.length > before, true);
    assert.equal(projection.readOnly, true);
  } finally {
    await explorer.close();
    seeded.store.close();
  }

  const restoredStore = openEventStore(seeded.dbPath);
  try {
    const restored = AgentUniverse.restore(restoredStore);
    assert.equal(restored.getGraph('coherence-workspace').surfaces[seeded.surface.id].state.value, 'from-explorer');
    assert.equal(restored.objects.get(seeded.surface.id)?.revision, restored.getGraph('coherence-workspace').surfaces[seeded.surface.id].revision);
  } finally {
    restoredStore.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});
