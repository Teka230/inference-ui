import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { AgentUniverse, openEventStore } from '../src/index.ts';

const human = { kind: 'user' as const, id: 'human' };
const agent = { kind: 'agent' as const, id: 'agent-iui6' };
const phase = process.env.IUI_6_PHASE;
const dbPath = process.env.IUI_6_DB;

if (phase === 'seed' && dbPath) {
  const store = openEventStore(dbPath);
  const universe = new AgentUniverse({ store });
  const workspace = universe.createWorkspace({ id: 'iui6-workspace', title: 'Two explorations', goal: 'Contextual steering', actor: human });
  const branchA = universe.createBranch(workspace.id, { id: 'iui6-branch-a', name: 'Exploration A', actor: human });
  const branchB = universe.createBranch(workspace.id, { id: 'iui6-branch-b', name: 'Exploration B', actor: human });
  const surfaceA = universe.createSurface(workspace.id, branchA.id, { actor: human, title: 'Criteria A', kind: 'comparison', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { criteria: ['latency'] } } });
  const surfaceB = universe.createSurface(workspace.id, branchB.id, { actor: human, title: 'Criteria B', kind: 'comparison', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { criteria: ['cost'] } } });
  const surfaceAId = (surfaceA.value as { id: string }).id;
  const surfaceBId = (surfaceB.value as { id: string }).id;
  const selectionA = universe.selectSurface(surfaceAId, { kind: 'slot', value: 'comparison.criteria' }, human, 'iui6-selection-a');
  const selectionB = universe.selectSurface(surfaceBId, { kind: 'slot', value: 'comparison.criteria' }, human, 'iui6-selection-b');
  const grant = universe.grant({ id: 'iui6-grant-a', actorId: agent.id, objectId: selectionA.id, actions: ['modify'], scope: 'selection', mode: 'shared', grantedBy: human });
  const currentSelectionA = universe.objects.get(selectionA.id)!;
  const steeringResult = universe.openSteering({ id: 'iui6-steering-a', actor: human, actorId: agent.id, targetId: selectionA.id, expectedRevision: currentSelectionA.revision, intent: 'correct', mode: 'autonomous', grantId: grant.id, contextRefs: [surfaceAId], correlationId: 'iui6-correlation-a' });
  assert.equal(steeringResult.status, 'applied');
  assert.equal(steeringResult.value?.effectiveMode, 'shared', 'the grant caps the requested mode');
  const applied = universe.applySteeringModification('iui6-steering-a', { actor: agent, expectedRevision: currentSelectionA.revision, expectedSurfaceRevision: universe.getGraph(workspace.id).surfaces[surfaceAId]!.revision, patch: { criteria: ['latency', 'reliability'] } });
  assert.equal(applied.status, 'applied');
  assert.throws(() => universe.grant({ actorId: agent.id, objectId: selectionA.id, actions: ['remove'], scope: 'selection', mode: 'autonomous', grantedBy: agent }), { code: 'AUTHORITY_DENIED' });
  assert.equal(universe.requestSteeringModeChange('iui6-steering-a', agent, 'autonomous').status, 'proposed');
  assert.equal(universe.decideSteeringCheckpoint('iui6-steering-a', human, 'resume').status, 'applied');
  assert.equal(universe.steerings.get('iui6-steering-a')?.effectiveMode, 'shared', 'human checkpoint resumption does not elevate the mode');
  assert.equal(universe.requestSteeringAction('iui6-steering-a', { actor: agent, action: 'remove', payload: { reason: 'sensitive' } }).status, 'proposed');
  assert.equal(universe.applySteeringModification('iui6-steering-a', { actor: agent, expectedRevision: universe.objects.get(selectionA.id)!.revision, expectedSurfaceRevision: universe.getGraph(workspace.id).surfaces[surfaceAId]!.revision, patch: { criteria: ['must stay blocked'] } }).code, 'CHECKPOINT_OPEN');
  assert.equal(universe.modifySelection(selectionB.id, { actor: agent, expectedRevision: selectionB.revision, expectedSurfaceRevision: universe.getGraph(workspace.id).surfaces[surfaceBId]!.revision, patch: { criteria: ['outside grant'] }, intent: 'correct' }).code, 'AUTHORITY_DENIED');
  assert.equal(Object.values(universe.getGraph(workspace.id).nodes).filter(node => node.kind === 'chat_turn').length, 0);
  store.close();
  console.log('Seed process closed: scoped edit applied; autonomy capped; sensitive action suspended at an open checkpoint.');
} else if (phase === 'verify' && dbPath) {
  const store = openEventStore(dbPath);
  const universe = AgentUniverse.restore(store);
  const steering = universe.steerings.get('iui6-steering-a')!;
  assert.equal(steering.intent, 'correct');
  assert.equal(steering.effectiveMode, 'shared');
  assert.equal(steering.checkpoint?.status, 'open');
  assert.equal(universe.grants.get('iui6-grant-a')?.mode, 'shared');
  const graph = universe.getGraph('iui6-workspace');
  const restoredSurface = Object.values(graph.surfaces).find(surface => surface.branchId === 'iui6-branch-a')!;
  assert.deepEqual((restoredSurface.state.comparison as { criteria: string[] }).criteria, ['latency', 'reliability']);
  assert.equal(Object.values(graph.nodes).filter(node => node.kind === 'chat_turn').length, 0, 'opening and restoring steering adds no chat turn');
  assert.equal(universe.steerings.size, 1, 'the second exploration does not receive a duplicate steering');
  assert.equal(universe.applySteeringModification(steering.id, { actor: agent, expectedRevision: universe.objects.get(steering.targetId)!.revision, expectedSurfaceRevision: restoredSurface.revision, patch: { criteria: ['must remain blocked'] } }).code, 'CHECKPOINT_OPEN');
  store.close();
  console.log('Fresh process restored the steering and open checkpoint without adapter, network or chat effects.');
} else {
  const dir = mkdtempSync(join(tmpdir(), 'iui6-steering-'));
  const db = join(dir, 'universe.sqlite');
  const scriptPath = fileURLToPath(import.meta.url);
  try {
    for (const childPhase of ['seed', 'verify']) {
      const child = spawnSync(process.execPath, ['--experimental-strip-types', scriptPath], { encoding: 'utf8', env: { ...process.env, IUI_6_PHASE: childPhase, IUI_6_DB: db } });
      if (child.stdout) process.stdout.write(child.stdout);
      if (child.stderr) process.stderr.write(child.stderr);
      if (child.status !== 0) throw new Error(`IUI-6 ${childPhase} process exited with status ${child.status}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
