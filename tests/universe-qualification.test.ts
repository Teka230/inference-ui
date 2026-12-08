import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentUniverse, ScriptedAgentAdapter } from '../src/universe.ts';
import { canonicalJson } from '../src/graph.ts';
import { InferenceUIError } from '../src/contracts.ts';

test('IUI-5C agent-native workspace scenario is isolated, authorized and replayable', () => {
  const u = new AgentUniverse(); const human = { kind: 'user' as const, id: 'thomas' }; const agent = { kind: 'agent' as const, id: 'agent-1' };
  const w = u.createWorkspace({ id: 'w', title: 'Qualification', goal: 'Compare explorations', actor: human });
  const a = u.createBranch(w.id, { id: 'branch-a', name: 'Exploration A', actor: human });
  const b = u.createBranch(w.id, { id: 'branch-b', name: 'Exploration B', actor: human });
  const adapter = new ScriptedAgentAdapter(); const proposal = adapter.proposeComparison(u, w.id, a.id, agent);
  assert.equal(proposal.status, 'proposed'); assert.equal(proposal.evidence, 'simulated'); assert.equal(adapter.proposalsEmitted, 1);
  assert.equal(Object.keys(u.getGraph(w.id).surfaces).length, 0, 'manual mode leaves the proposal unapplied until human approval');
  const proposalId = (proposal.value as unknown as { id: string }).id;
  assert.throws(() => u.grant({ actorId: agent.id, objectId: w.id, actions: ['modify'], scope: 'workspace', mode: 'autonomous', grantedBy: agent }), (e: unknown) => e instanceof InferenceUIError && e.code === 'AUTHORITY_DENIED');
  assert.equal(u.journal.some(e => e.kind === 'action_rejected' && e.payload.code === 'AUTHORITY_DENIED'), true);
  const created = u.approveSurfaceProposal(proposalId, human); assert.equal(created.status, 'applied');
  const surfaceId = (created.value as { id: string }).id; const initial = u.getGraph(w.id).surfaces[surfaceId];
  assert.equal(u.objects.get(surfaceId)?.type, 'surface'); assert.equal(u.objects.get(surfaceId)?.revision, initial.revision);
  const selection = u.selectSurface(surfaceId, { kind: 'slot', value: 'comparison.criteria' }, human, 'selection-1');
  u.grant({ actorId: agent.id, objectId: selection.id, actions: ['modify'], scope: 'selection', mode: 'shared', grantedBy: human });
  const changed = u.modifySelection(selection.id, { actor: agent, expectedRevision: selection.revision, expectedSurfaceRevision: initial.revision, patch: { criteria: ['latency', 'cost'] }, intent: 'correct', correlationId: 'steer-no-chat' });
  assert.equal(changed.status, 'applied'); assert.equal(changed.evidence, 'qualified');
  const after = u.getGraph(w.id).surfaces[surfaceId]; assert.equal(after.revision, initial.revision + 1);
  assert.deepEqual((after.state.comparison as Record<string, unknown>).criteria, ['latency', 'cost']);
  assert.equal(Object.values(u.getGraph(w.id).surfaces).some(s => s.branchId === b.id), false);
  const sibling = u.createSurface(w.id, b.id, {
    title: 'Exploration B notes',
    kind: 'note',
    descriptor: { mode: 'component-based', componentId: 'note', props: {} },
    actor: human,
  });
  assert.equal(sibling.status, 'applied');
  assert.equal(sibling.evidence, 'qualified');
  assert.equal(u.getGraph(w.id).surfaces[(sibling.value as { id: string }).id].branchId, b.id);
  assert.equal(u.getGraph(w.id).surfaces[surfaceId].revision, after.revision);
  assert.deepEqual(u.getGraph(w.id).surfaces[surfaceId].state, after.state);
  const stale = u.modifySelection(selection.id, { actor: agent, expectedRevision: selection.revision + 1, expectedSurfaceRevision: initial.revision, patch: { criteria: ['stale'] }, intent: 'correct' });
  assert.equal(stale.status, 'refused'); assert.equal(stale.code, 'STALE_SURFACE_UPDATE');
  assert.deepEqual(u.getGraph(w.id).surfaces[surfaceId].state, after.state);
  const runCount = adapter.proposalsEmitted; const replay = u.replay(w.id); assert.equal(canonicalJson(replay), canonicalJson(u.getGraph(w.id))); assert.equal(adapter.proposalsEmitted, runCount);
  const addressableReplay = u.replayAddressables(); assert.deepEqual([...addressableReplay.objects], [...u.objects]); assert.deepEqual([...addressableReplay.grants], [...u.grants]); assert.deepEqual([...addressableReplay.proposals], [...u.proposals]);
});

test('declared-only primitives refuse without claiming success', () => {
  const u = new AgentUniverse(); const w = u.createWorkspace({ id: 'w2', title: 'T', goal: 'G' }); const actor = { kind: 'user' as const, id: 'u' };
  const result = u.requestDeclared({ actor, targetId: w.id, intent: 'connect', action: 'connect', correlationId: 'c' });
  assert.deepEqual([result.status, result.evidence, result.code], ['refused', 'qualified', 'DECLARED_ONLY']);
});
