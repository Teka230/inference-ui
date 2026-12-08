import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentUniverse,
  createExplorerServer,
  openEventStore,
  type ExplorerAsset,
} from '../src/index.ts';

const human = { kind: 'user' as const, id: 'checkpoint-human' };
const agent = { kind: 'agent' as const, id: 'checkpoint-agent' };
const assets: Record<string, ExplorerAsset> = {
  '/': { body: '<!doctype html><title>fixture</title>', contentType: 'text/html; charset=utf-8' },
};

function decisions(universe: AgentUniverse) {
  return universe.journal.filter((event) => event.kind === 'steering_checkpoint_decided');
}

function seed(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), 'iui12-checkpoint-'));
  const dbPath = join(dir, 'universe.sqlite');
  const store = openEventStore(dbPath);
  const universe = new AgentUniverse({ store });
  const workspace = universe.createWorkspace({ id: `${prefix}-workspace`, title: 'Checkpoint', goal: 'Record the human decision', actor: human });
  const branch = universe.createBranch(workspace.id, { id: `${prefix}-branch`, name: 'Exploration', actor: human });
  const surface = universe.createSurface(workspace.id, branch.id, {
    actor: human, title: 'Target surface', kind: 'panel',
    descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'start' } },
  }).value!;
  const kept = universe.createSurface(workspace.id, branch.id, {
    actor: human, title: 'Kept', kind: 'panel',
    descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'kept' } },
  }).value!;
  const selection = universe.selectSurface(surface.id, { kind: 'slot', value: 'value' }, human, `${prefix}-selection`);
  universe.grant({ id: `${prefix}-grant`, actorId: agent.id, objectId: selection.id, actions: ['modify'], scope: 'selection', mode: 'shared', grantedBy: human });
  const target = universe.objects.get(selection.id)!;
  assert.equal(universe.openSteering({
    id: `${prefix}-steering`, actor: human, actorId: agent.id, targetId: selection.id, expectedRevision: target.revision,
    intent: 'correct', mode: 'shared', grantId: `${prefix}-grant`, correlationId: `${prefix}-corr`,
  }).status, 'applied');
  assert.equal(universe.requestSteeringAction(`${prefix}-steering`, {
    actor: agent, action: 'remove', payload: { targetId: kept.id },
  }).status, 'proposed');
  return {
    dir, dbPath, store, universe, runtime: universe.runtimeFor(workspace.id),
    workspaceId: workspace.id, branchId: branch.id, surface, kept, selection, steeringId: `${prefix}-steering`,
  };
}

async function post(base: string, path: string, body: unknown) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { origin: base, 'x-iui-explorer': '1', 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
}

test('a human resume is journaled, restored, and does not execute the suspended action', async () => {
  const seeded = seed('resume');
  const explorer = createExplorerServer({ runtime: seeded.runtime, universe: seeded.universe, assets, actor: human, mode: 'test' });
  const port = await explorer.listen(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const before = await fetch(`${base}/api/universe`);
    const open = (await before.json()).steerings.find((item: { id: string }) => item.id === seeded.steeringId);
    assert.equal(open.checkpoint.status, 'open');
    assert.equal(open.checkpoint.action, 'remove');
    assert.equal(open.actorId, agent.id);
    assert.equal(open.intent, 'correct');
    assert.equal(open.targetId, seeded.selection.id);

    const resumed = await post(base, `/api/steerings/${seeded.steeringId}/decision`, { decision: 'resume' });
    assert.equal(resumed.status, 200);
    assert.equal((await resumed.json()).checkpoint.status, 'resumed');
    assert.equal(seeded.universe.removedObjects.has(seeded.kept.id), false);
    assert.equal(decisions(seeded.universe).length, 1);

    const again = await post(base, `/api/steerings/${seeded.steeringId}/decision`, { decision: 'resume' });
    assert.equal(again.status, 409);
    assert.equal((await again.json()).error, 'INVALID_CHECKPOINT');
    assert.equal(decisions(seeded.universe).length, 1);
    assert.equal(seeded.universe.removedObjects.has(seeded.kept.id), false);
    assert.equal(seeded.universe.requestDeclared({ actor: agent, targetId: seeded.kept.id, intent: 'invoke', action: 'invoke', correlationId: 'no-invoke' }).code, 'DECLARED_ONLY');
    assert.equal(seeded.universe.requestSteeringAction(seeded.steeringId, { actor: agent, action: 'invoke' }).code, 'DECLARED_ONLY');
    const denied = await post(base, '/api/universe', { decision: 'resume' });
    assert.equal(denied.status, 405);

    seeded.store.close();
    const restoredStore = openEventStore(seeded.dbPath);
    try {
      const restored = AgentUniverse.restore(restoredStore);
      assert.equal(restored.steerings.get(seeded.steeringId)?.checkpoint?.status, 'resumed');
      assert.equal(restored.steerings.get(seeded.steeringId)?.checkpoint?.decidedBy, human.id);
      assert.equal(restored.removedObjects.has(seeded.kept.id), false);
    } finally {
      restoredStore.close();
    }
  } finally {
    await explorer.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('a human rejection is recorded and leaves the suspended action unexecuted', async () => {
  const seeded = seed('reject');
  const explorer = createExplorerServer({ runtime: seeded.runtime, universe: seeded.universe, assets, actor: human, mode: 'test' });
  const port = await explorer.listen(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const rejected = await post(base, `/api/steerings/${seeded.steeringId}/decision`, { decision: 'reject' });
    assert.equal(rejected.status, 200);
    assert.equal((await rejected.json()).checkpoint.status, 'rejected');
    assert.equal(seeded.universe.steerings.get(seeded.steeringId)?.checkpoint?.status, 'rejected');
    assert.equal(seeded.universe.removedObjects.has(seeded.kept.id), false);
    assert.equal(decisions(seeded.universe).length, 1);
    const again = await post(base, `/api/steerings/${seeded.steeringId}/decision`, { decision: 'reject' });
    assert.equal(again.status, 409);
    assert.equal(decisions(seeded.universe).length, 1);
  } finally {
    await explorer.close();
    seeded.store.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('a stale checkpoint and an unknown decision are refused by the engine', async () => {
  const seeded = seed('stale');
  const explorer = createExplorerServer({ runtime: seeded.runtime, universe: seeded.universe, assets, actor: human, mode: 'test' });
  const port = await explorer.listen(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    assert.equal(seeded.universe.decideSteeringCheckpoint(seeded.steeringId, agent, 'resume').code, 'HUMAN_DECISION_REQUIRED');
    const unknown = await post(base, `/api/steerings/${seeded.steeringId}/decision`, { decision: 'execute' });
    assert.equal(unknown.status, 400);
    assert.equal((await unknown.json()).error, 'VALIDATION_ERROR');
    seeded.runtime.mutateSurface({
      branchId: seeded.branchId,
      surfaceId: seeded.surface.id,
      expectedSurfaceRevision: seeded.surface.revision,
      statePatch: { value: 'moved' },
      actor: human,
    });
    assert.notEqual(seeded.universe.objects.get(seeded.selection.id)?.revision, seeded.universe.steerings.get(seeded.steeringId)?.targetRevision);
    const stale = await post(base, `/api/steerings/${seeded.steeringId}/decision`, { decision: 'resume' });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error, 'STALE_CHECKPOINT');
    assert.equal(seeded.universe.steerings.get(seeded.steeringId)?.checkpoint?.status, 'open');
    assert.equal(decisions(seeded.universe).length, 0);
    assert.equal(seeded.universe.removedObjects.has(seeded.kept.id), false);
  } finally {
    await explorer.close();
    seeded.store.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('the explorer client only forwards resume or reject', () => {
  const app = readFileSync(new URL('../explorer/app.js', import.meta.url), 'utf8');
  assert.match(app, /\/api\/steerings\/\$\{encodeURIComponent\(item\.id\)\}\/decision/);
  assert.match(app, /decision: 'resume'/);
  assert.match(app, /decision: 'reject'/);
  assert.equal(app.includes('decideSteeringCheckpoint'), false);
});
