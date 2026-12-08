import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  AgentUniverse,
  InferenceUIError,
  ScriptedAgentAdapter,
  openEventStore,
  type AgentProposal,
} from '../src/index.ts';

const human = { kind: 'user' as const, id: 'human' };
const agent = { kind: 'agent' as const, id: 'agent-1' };

test('AgentUniverse restores graph, addressables, exact grants, revocations and proposal decisions without adapter effects', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui5d-restart-'));
  const dbPath = join(dir, 'universe.sqlite');
  const adapter = new ScriptedAgentAdapter();
  try {
    let store = openEventStore(dbPath);
    const universe = new AgentUniverse({ store });
    const workspace = universe.createWorkspace({ id: 'workspace-persistent', title: 'Persistent', goal: 'Resume work', actor: human });
    const branchA = universe.createBranch(workspace.id, { id: 'branch-persistent-a', name: 'A', actor: human });
    const branchB = universe.createBranch(workspace.id, { id: 'branch-persistent-b', name: 'B', actor: human });
    const proposed = adapter.proposeComparison(universe, workspace.id, branchA.id, agent);
    const proposalId = (proposed.value as unknown as AgentProposal).id;
    const approved = universe.approveSurfaceProposal(proposalId, human);
    assert.equal(approved.status, 'applied');
    const surfaceId = (approved.value as { id: string }).id;
    const canvas = universe.createCanvas(workspace.id, human, 'canvas-persistent');
    const window = universe.createWindow(workspace.id, canvas.id, human, 'window-persistent');
    universe.addressConversation(workspace.id, branchB.id);
    universe.addressTool(workspace.id, 'profile-persistent', agent);
    const selection = universe.selectSurface(surfaceId, { kind: 'slot', value: 'comparison.criteria' }, human, 'selection-persistent');
    const active = universe.grant({ id: 'grant-active', actorId: agent.id, objectId: selection.id, actions: ['modify'], scope: 'selection', mode: 'shared', grantedBy: human });
    const revoked = universe.grant({ id: 'grant-revoked', actorId: agent.id, objectId: selection.id, actions: ['observe'], scope: 'selection:read-only', mode: 'autonomous', grantedBy: human });
    assert.deepEqual([active.actorId, active.objectId, active.actions, active.scope, active.mode, active.issuedBy], [agent.id, selection.id, ['modify'], 'selection', 'shared', 'user']);
    assert.equal(universe.revokeGrant(revoked.id, human).status, 'applied');
    const initialSurface = universe.getGraph(workspace.id).surfaces[surfaceId];
    const initialSelection = universe.objects.get(selection.id)!;
    assert.equal(universe.modifySelection(selection.id, {
      actor: agent,
      expectedRevision: initialSelection.revision,
      expectedSurfaceRevision: initialSurface.revision,
      patch: { criteria: ['latency'] },
      intent: 'correct',
    }).status, 'applied');

    const siblingSurface = universe.createSurface(workspace.id, branchB.id, {
      actor: human,
      title: 'Exploration B notes',
      kind: 'note',
      descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { note: 'branch B' } },
    });
    assert.equal(siblingSurface.status, 'applied');

    const stale = universe.createSurface(workspace.id, branchB.id, {
      actor: agent,
      proposedByAgent: true,
      title: 'Stale idea',
      kind: 'note',
      descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { note: 'stale' } },
    });
    const staleId = (stale.value as unknown as AgentProposal).id;
    universe.createBranch(workspace.id, { name: 'Change after proposal', actor: human });
    assert.equal(universe.approveSurfaceProposal(staleId, human).code, 'STALE_PROPOSAL');

    const decided = universe.proposeExtension(workspace.id, workspace.id, {
      name: 'Reviewed extension', purpose: 'qualification', surfaces: [], actions: [], data: [], invariants: [], triggers: [],
    }, agent);
    const decidedId = decided.value!.id;
    assert.equal(universe.decideProposal(decidedId, human, false).status, 'applied');
    const savedSurfaceRevision = universe.getGraph(workspace.id).surfaces[surfaceId].revision;
    const emittedBeforeRestore = adapter.proposalsEmitted;
    store.close();

    store = openEventStore(dbPath);
    const restored = AgentUniverse.restore(store);
    assert.equal(adapter.proposalsEmitted, emittedBeforeRestore, 'restore must not call the scripted adapter');
    assert.equal(restored.getGraph(workspace.id).surfaces[surfaceId].revision, savedSurfaceRevision);
    assert.equal(Object.keys(restored.getGraph(workspace.id).surfaces).length, 2);
    assert.equal(restored.objects.get(window.id)?.data.targetId, canvas.id, 'logical window relation is restored');
    assert.equal(restored.objects.get('conversation:branch-persistent-b')?.authority.branchId, branchB.id);
    assert.equal(restored.objects.get('tool:profile-persistent')?.data.profileRef, 'profile-persistent');
    assert.deepEqual((restored.getGraph(workspace.id).surfaces[surfaceId].state.comparison as { criteria: string[] }).criteria, ['latency']);
    assert.deepEqual(restored.grants.get(active.id), active);
    assert.equal(restored.grants.get(revoked.id)?.revoked, true);
    assert.equal(restored.proposals.get(proposalId)?.status, 'approved');
    assert.equal(restored.proposals.get(staleId)?.status, 'stale');
    assert.equal(restored.proposals.get(decidedId)?.status, 'rejected');

    const restoredSelection = restored.objects.get(selection.id)!;
    const resumed = restored.modifySelection(selection.id, {
      actor: agent,
      expectedRevision: restoredSelection.revision,
      expectedSurfaceRevision: savedSurfaceRevision,
      patch: { criteria: ['latency', 'cost'] },
      intent: 'deepen',
    });
    assert.equal(resumed.status, 'applied', 'the already-authorized agent resumes within the persisted scope');
    assert.equal(restored.observe(selection.id, agent).code, 'AUTHORITY_DENIED', 'revoked permission stays revoked after restart');
    assert.equal(restored.observe(selection.id, { kind: 'agent', id: 'agent-outsider' }).code, 'AUTHORITY_DENIED', 'an unrelated agent does not inherit the restored grant');
    assert.equal(restored.approveSurfaceProposal(staleId, human).code, 'INVALID_PROPOSAL', 'a stale proposal cannot be reapplied');
    assert.equal(restored.decideProposal(decidedId, human, true).code, 'INVALID_PROPOSAL', 'a decided proposal cannot be reapplied');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed composite graph and universe write rolls back both journals on reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui5d-interrupt-'));
  const dbPath = join(dir, 'universe.sqlite');
  try {
    let store = openEventStore(dbPath);
    const universe = new AgentUniverse({ store });
    const workspace = universe.createWorkspace({ id: 'workspace-atomic', title: 'Atomic', goal: 'No partial writes', actor: human });
    const branch = universe.createBranch(workspace.id, { id: 'branch-atomic', name: 'A', actor: human });
    const raw = new DatabaseSync(dbPath);
    raw.exec(`CREATE TRIGGER interrupt_universe_insert BEFORE INSERT ON universe_events
      WHEN json_extract(NEW.payload, '$.kind') = 'addressable_upsert'
      BEGIN SELECT RAISE(ABORT, 'injected universe write interruption'); END;`);
    raw.close();

    assert.throws(() => universe.createSurface(workspace.id, branch.id, {
      actor: human,
      title: 'Must roll back',
      kind: 'panel',
      descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { value: 1 } },
    }));
    store.close();

    store = openEventStore(dbPath);
    const restored = AgentUniverse.restore(store);
    assert.equal(Object.values(restored.getGraph(workspace.id).surfaces).length, 0);
    assert.equal([...restored.objects.values()].some(object => object.type === 'surface'), false);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('schema version 1 migrates to 2 without losing a persisted graph', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui5d-migration-'));
  const dbPath = join(dir, 'universe.sqlite');
  try {
    let store = openEventStore(dbPath);
    const universe = new AgentUniverse({ store });
    const workspace = universe.createWorkspace({ id: 'workspace-v1', title: 'V1', goal: 'Migrate', actor: human });
    store.close();
    const raw = new DatabaseSync(dbPath);
    raw.exec('DROP TABLE universe_events; PRAGMA user_version=1;');
    raw.close();

    store = openEventStore(dbPath);
    const migrated = new DatabaseSync(dbPath);
    assert.equal(Number(migrated.prepare('PRAGMA user_version').get()?.user_version), 2);
    migrated.close();
    assert.ok(store.loadGraph(workspace.graphId));
    assert.deepEqual(store.loadUniverseEvents(), []);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restore fails closed when an addressable graph reference is missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui5d-reference-'));
  const dbPath = join(dir, 'universe.sqlite');
  try {
    let store = openEventStore(dbPath);
    const universe = new AgentUniverse({ store });
    universe.createWorkspace({ id: 'workspace-missing-graph', title: 'Broken', goal: 'Fail closed', actor: human });
    store.close();
    const raw = new DatabaseSync(dbPath);
    raw.exec('PRAGMA foreign_keys=OFF; DELETE FROM graphs;');
    raw.close();
    store = openEventStore(dbPath);
    assert.throws(() => AgentUniverse.restore(store), (error: unknown) => error instanceof InferenceUIError && error.code === 'INTEGRITY_ERROR');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the universe journal rejects payload tampering by canonical checksum', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui5d-checksum-'));
  const dbPath = join(dir, 'universe.sqlite');
  try {
    let store = openEventStore(dbPath);
    const universe = new AgentUniverse({ store });
    universe.createWorkspace({ id: 'workspace-checksum', title: 'Checksum', goal: 'Detect tampering', actor: human });
    store.close();
    const raw = new DatabaseSync(dbPath);
    raw.prepare("UPDATE universe_events SET payload = '{}' WHERE seq = 1").run();
    raw.close();
    store = openEventStore(dbPath);
    assert.throws(() => store.loadUniverseEvents(), (error: unknown) => error instanceof InferenceUIError && error.code === 'INTEGRITY_ERROR');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
