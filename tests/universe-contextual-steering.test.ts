import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { AgentUniverse, openEventStore } from '../src/index.ts';

const human = { kind: 'user' as const, id: 'human' };
const agent = { kind: 'agent' as const, id: 'context-agent' };

function fixture(mode: 'manual' | 'shared' | 'autonomous' = 'shared') {
  const universe = new AgentUniverse();
  const workspace = universe.createWorkspace({ id: `workspace-${mode}`, title: 'Steering', goal: 'Qualify contextual authority', actor: human });
  const branch = universe.createBranch(workspace.id, { id: `branch-${mode}`, name: 'A', actor: human });
  const surfaceResult = universe.createSurface(workspace.id, branch.id, { actor: human, title: 'Selection target', kind: 'comparison', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { criteria: ['latency'] } } });
  const surfaceId = (surfaceResult.value as { id: string }).id;
  const selection = universe.selectSurface(surfaceId, { kind: 'slot', value: 'comparison.criteria' }, human, `selection-${mode}`);
  const grant = universe.grant({ id: `grant-${mode}`, actorId: agent.id, objectId: selection.id, actions: ['modify'], scope: 'selection', mode, grantedBy: human });
  const current = universe.objects.get(selection.id)!;
  const opened = universe.openSteering({ id: `steering-${mode}`, actor: human, actorId: agent.id, targetId: selection.id, expectedRevision: current.revision, intent: 'correct', mode, grantId: grant.id, contextRefs: [surfaceId], correlationId: `corr-${mode}` });
  assert.equal(opened.status, 'applied');
  return { universe, workspace, surfaceId, selection, grant, steeringId: `steering-${mode}` };
}

test('manual contextual steering persists a proposal without applying it', () => {
  const { universe, workspace, surfaceId, selection, steeringId } = fixture('manual');
  const before = universe.getGraph(workspace.id).surfaces[surfaceId]!.state;
  const result = universe.applySteeringModification(steeringId, { actor: agent, expectedRevision: universe.objects.get(selection.id)!.revision, expectedSurfaceRevision: universe.getGraph(workspace.id).surfaces[surfaceId]!.revision, patch: { criteria: ['must stay proposed'] } });
  assert.equal(result.status, 'proposed');
  assert.equal(universe.steeringProposals.size, 1);
  assert.equal([...universe.steeringProposals.values()][0]!.steeringId, steeringId);
  assert.deepEqual(universe.getGraph(workspace.id).surfaces[surfaceId]!.state, before);
});

test('stale steering opening is refused and a revoked grant blocks resumed steering', () => {
  const { universe, workspace, surfaceId, selection, grant, steeringId } = fixture('shared');
  const stale = universe.openSteering({ actor: human, actorId: agent.id, targetId: selection.id, expectedRevision: selection.revision - 1, intent: 'compare', mode: 'shared', grantId: grant.id, correlationId: 'stale-steering' });
  assert.equal(stale.code, 'REVISION_CONFLICT');
  const currentSelection = universe.objects.get(selection.id)!;
  const checkpoint = universe.requestSteeringAction(steeringId, { actor: agent, action: 'connect' });
  assert.equal(checkpoint.status, 'proposed');
  assert.equal(universe.decideSteeringCheckpoint(steeringId, agent, 'resume').code, 'HUMAN_DECISION_REQUIRED');
  assert.equal(universe.decideSteeringCheckpoint(steeringId, human, 'resume').status, 'applied');
  assert.equal(universe.revokeGrant(grant.id, human).status, 'applied');
  assert.equal(universe.applySteeringModification(steeringId, { actor: agent, expectedRevision: currentSelection.revision, expectedSurfaceRevision: universe.getGraph(workspace.id).surfaces[surfaceId]!.revision, patch: { criteria: ['revoked'] } }).code, 'AUTHORITY_DENIED');
  assert.equal(universe.steerings.get(steeringId)?.effectiveMode, 'shared');
});

test('the deterministic IUI-6 example restores an open checkpoint in a fresh process', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui6-process-test-'));
  const dbPath = join(dir, 'universe.sqlite');
  const scriptPath = fileURLToPath(new URL('../examples/iui-6-contextual-steering.ts', import.meta.url));
  try {
    for (const phase of ['seed', 'verify']) {
      const child = spawnSync(process.execPath, ['--experimental-strip-types', scriptPath], { encoding: 'utf8', env: { ...process.env, IUI_6_PHASE: phase, IUI_6_DB: dbPath } });
      assert.equal(child.status, 0, `${phase} process failed:\n${child.stdout}\n${child.stderr}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restoring manual steering proposals replays state only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui6-manual-replay-'));
  const dbPath = join(dir, 'universe.sqlite');
  try {
    let store = openEventStore(dbPath);
    const universe = new AgentUniverse({ store });
    const workspace = universe.createWorkspace({ id: 'manual-replay-workspace', title: 'Manual', goal: 'Proposal replay', actor: human });
    const branch = universe.createBranch(workspace.id, { id: 'manual-replay-branch', name: 'A', actor: human });
    const surfaceId = (universe.createSurface(workspace.id, branch.id, { actor: human, title: 'Target', kind: 'comparison', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { criteria: ['latency'] } } }).value as { id: string }).id;
    const selection = universe.selectSurface(surfaceId, { kind: 'slot', value: 'comparison.criteria' }, human, 'manual-replay-selection');
    const grant = universe.grant({ id: 'manual-replay-grant', actorId: agent.id, objectId: selection.id, actions: ['modify'], scope: 'selection', mode: 'manual', grantedBy: human });
    const target = universe.objects.get(selection.id)!;
    const stateBeforeProposal = universe.getGraph(workspace.id).surfaces[surfaceId]!.state;
    universe.openSteering({ id: 'manual-replay-steering', actor: human, actorId: agent.id, targetId: selection.id, expectedRevision: target.revision, intent: 'deepen', mode: 'manual', grantId: grant.id, correlationId: 'manual-replay-correlation' });
    universe.applySteeringModification('manual-replay-steering', { actor: agent, expectedRevision: target.revision, expectedSurfaceRevision: universe.getGraph(workspace.id).surfaces[surfaceId]!.revision, patch: { criteria: ['latency', 'cost'] } });
    store.close();
    store = openEventStore(dbPath);
    const restored = AgentUniverse.restore(store);
    assert.equal(restored.steeringProposals.size, 1);
    assert.equal([...restored.steeringProposals.values()][0]!.steeringId, 'manual-replay-steering');
    assert.deepEqual(restored.getGraph(workspace.id).surfaces[surfaceId]!.state, stateBeforeProposal);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
