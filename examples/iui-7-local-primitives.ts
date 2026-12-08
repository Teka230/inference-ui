import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentUniverse, openEventStore } from '../src/index.ts';

const dbPath = process.env.IUI_7_DB;
const phase = process.env.IUI_7_PHASE;
if (!dbPath || (phase !== 'seed' && phase !== 'restore')) {
  const dir = mkdtempSync(join(tmpdir(), 'iui7-example-'));
  const db = join(dir, 'universe.sqlite');
  const scriptPath = fileURLToPath(import.meta.url);
  try {
    for (const childPhase of ['seed', 'restore'] as const) {
      const child = spawnSync(process.execPath, ['--experimental-strip-types', scriptPath], {
        encoding: 'utf8',
        env: { ...process.env, IUI_7_DB: db, IUI_7_PHASE: childPhase },
      });
      if (child.stdout) process.stdout.write(child.stdout);
      if (child.stderr) process.stderr.write(child.stderr);
      if (child.status !== 0) throw new Error(`IUI-7 ${childPhase} process exited with status ${child.status}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(0);
}
const human = { kind: 'user' as const, id: 'human-iui7' };

const store = openEventStore(dbPath);
try {
  if (phase === 'seed') {
    const universe = new AgentUniverse({ store });
    const workspace = universe.createWorkspace({ id: 'iui7-workspace', title: 'Local primitives', goal: 'Restore local effects', actor: human });
    const branch = universe.createBranch(workspace.id, { id: 'iui7-branch', name: 'Exploration', actor: human });
    const branchB = universe.createBranch(workspace.id, { id: 'iui7-branch-b', name: 'Second exploration', actor: human });
    const a = universe.createSurface(workspace.id, branch.id, { actor: human, title: 'Surface A', kind: 'panel', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'A' } } }).value!;
    const b = universe.createSurface(workspace.id, branchB.id, { actor: human, title: 'Surface B', kind: 'panel', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'B' } } }).value!;
    const c = universe.createSurface(workspace.id, branch.id, { actor: human, title: 'Removed surface', kind: 'panel', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 'C' } } }).value!;
    const canvas = universe.createCanvas(workspace.id, human, 'iui7-canvas');
    const composeGrant = universe.grant({ id: 'iui7-compose-manual', actorId: 'iui7-agent', objectId: canvas.id, actions: ['compose'], scope: 'canvas', mode: 'manual', grantedBy: human });
    assert.ok(composeGrant);
    const manualCanvas = universe.objects.get(canvas.id)!;
    assert.equal(universe.compose({ actor: { kind: 'agent', id: 'iui7-agent' }, canvasId: canvas.id, surfaceIds: [a.id, b.id], expectedRevision: manualCanvas.revision }).status, 'proposed');
    assert.deepEqual(universe.objects.get(canvas.id)?.data.surfaceIds, [], 'manual mode records a proposal without applying it');
    const subscribeGrant = universe.grant({ id: 'iui7-subscribe-manual', actorId: 'iui7-agent', objectId: canvas.id, actions: ['subscribe'], scope: 'canvas', mode: 'manual', grantedBy: human });
    assert.ok(subscribeGrant);
    const afterGrantCanvas = universe.objects.get(canvas.id)!;
    assert.equal(universe.subscribeDurable({ actor: { kind: 'agent', id: 'iui7-agent' }, objectId: canvas.id, expectedRevision: afterGrantCanvas.revision, correlationId: 'iui7-manual-sub-corr' }).status, 'proposed');
    assert.equal(universe.connect({ actor: human, fromId: a.id, toId: b.id, type: 'related-to', expectedFromRevision: a.revision, expectedToRevision: b.revision, id: 'iui7-link', correlationId: 'iui7-link-corr' }).status, 'applied');
    const currentCanvas = universe.objects.get(canvas.id)!;
    assert.equal(universe.compose({ actor: human, canvasId: canvas.id, surfaceIds: [a.id, b.id], expectedRevision: currentCanvas.revision, correlationId: 'iui7-compose-corr' }).status, 'applied');
    assert.equal(universe.subscribeDurable({ actor: human, objectId: canvas.id, expectedRevision: currentCanvas.revision + 1, correlationId: 'iui7-sub-corr', id: 'iui7-subscription' }).status, 'applied');
    assert.equal(universe.remove({ actor: human, objectId: c.id, expectedRevision: c.revision, correlationId: 'iui7-remove-corr' }).status, 'applied');
    const selection = universe.selectSurface(b.id, { kind: 'slot', value: 'value' }, human, 'iui7-selection');
    const grant = universe.grant({ id: 'iui7-agent-grant', actorId: 'iui7-agent', objectId: selection.id, actions: ['modify'], scope: 'selection', mode: 'shared', grantedBy: human });
    const steering = universe.openSteering({ id: 'iui7-steering', actor: human, actorId: 'iui7-agent', targetId: selection.id, expectedRevision: selection.revision, intent: 'correct', mode: 'shared', grantId: grant.id, correlationId: 'iui7-steering-corr' });
    assert.equal(steering.status, 'applied');
    assert.equal(universe.requestSteeringAction('iui7-steering', { actor: { kind: 'agent', id: 'iui7-agent' }, action: 'remove', payload: { targetId: b.id } }).status, 'proposed');
    assert.equal(universe.decideSteeringCheckpoint('iui7-steering', human, 'resume').status, 'applied');
    assert.equal(universe.removedObjects.has(b.id), false, 'resuming the IUI-6 checkpoint does not execute remove');
    assert.equal(universe.remove({ actor: human, objectId: b.id, expectedRevision: b.revision, correlationId: 'iui7-remove-b-corr' }).status, 'applied');
    console.log('Seed process stored a typed link, canvas order and durable subscription.');
  } else {
    const universe = AgentUniverse.restore(store);
    let replayNotifications = 0;
    const stop = universe.subscribe('iui7-canvas', () => { replayNotifications += 1; });
    assert.equal(replayNotifications, 0, 'restoring durable subscriptions never dispatches notifications');
    const restoredLink = universe.links.get('iui7-link')!;
    assert.equal(restoredLink.workspaceId, 'iui7-workspace');
    assert.equal(restoredLink.type, 'related-to');
    assert.equal(universe.objects.get(restoredLink.fromId)?.type, 'surface');
    assert.equal(universe.objects.get(restoredLink.toId)?.type, 'surface');
    assert.deepEqual(universe.objects.get('iui7-canvas')?.data.surfaceIds, [restoredLink.fromId, restoredLink.toId]);
    assert.equal(universe.subscriptions.get('iui7-subscription')?.objectId, 'iui7-canvas');
    assert.equal(universe.localProposals.size, 2, 'manual compose and subscribe proposals are restored without being applied');
    const [tombstonedId] = [...universe.removedObjects];
    assert.ok(tombstonedId && universe.objects.get(tombstonedId)?.type === 'surface', 'the tombstone is restored from the universe journal');
    assert.equal(universe.removedObjects.size, 2);
    assert.ok(universe.removedObjects.has(restoredLink.toId));
    assert.ok(Object.values(universe.getGraph('iui7-workspace').surfaces).length >= 3, 'removal leaves graph history intact');
    const restoredBranches = universe.getGraph('iui7-workspace').branches;
    assert.ok(restoredBranches['iui7-branch'] && restoredBranches['iui7-branch-b'], 'both explorations are restored');
    assert.equal(universe.steerings.get('iui7-steering')?.checkpoint?.status, 'resumed');
    const canvas = universe.objects.get('iui7-canvas')!;
    assert.equal(universe.compose({ actor: human, canvasId: canvas.id, surfaceIds: [restoredLink.fromId], expectedRevision: canvas.revision }).status, 'applied');
    assert.equal(replayNotifications, 1, 'a listener attached in this process sees subsequent committed events');
    const agent = { kind: 'agent' as const, id: 'unauthorized-agent' };
    assert.equal(universe.remove({ actor: agent, objectId: restoredLink.fromId, expectedRevision: 1 }).code, 'HUMAN_DECISION_REQUIRED');
    assert.equal(universe.requestDeclared({ actor: agent, targetId: 'iui7-canvas', intent: 'invoke', action: 'invoke', correlationId: 'iui7-invoke' }).code, 'DECLARED_ONLY');
    assert.equal(universe.removedObjects.has(restoredLink.fromId), false);
    stop();
    console.log('Fresh process restored all effects silently; later local notification worked; remove and invoke remained unauthorized.');
  }
} finally {
  store.close();
}
