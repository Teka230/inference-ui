import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InferenceUIError,
  InteractionRuntime,
  buildContextSnapshot,
  resolveAncestors,
} from '../src/index.ts';

function makeClock() {
  let n = 0;
  return () => {
    n += 1;
    return new Date(Date.UTC(2026, 11, 7, 12, 0, n)).toISOString();
  };
}

const user = { kind: 'user' as const, id: 'thomas' };
const agent = { kind: 'agent' as const, id: 'agent-1' };

test('branching from an exact historical node excludes later parent nodes', () => {
  const rt = InteractionRuntime.create({
    title: 'Historical Fork',
    goal: 'Fork from intermediate node',
    actor: user,
    now: makeClock(),
  });
  const root = rt.getState().rootNodeId;
  const mainId = rt.getState().defaultBranchId;

  const n1 = rt.recordInteraction({
    branchId: mainId,
    payload: { kind: 'system_note', message: 'shared-baseline' },
    actor: user,
  });
  const n2AfterFork = rt.recordInteraction({
    branchId: mainId,
    payload: { kind: 'system_note', message: 'main-only-later' },
    actor: user,
  });

  const forked = rt.createBranch({
    name: 'fork-at-n1',
    fromNodeId: n1.id,
    actor: user,
  });
  const forkNode = rt.recordInteraction({
    branchId: forked.id,
    payload: { kind: 'system_note', message: 'fork-exploration' },
    actor: agent,
  });

  const ancestors = resolveAncestors(rt.getState(), forkNode.id);
  assert.deepEqual(ancestors, [root, n1.id, forkNode.id]);
  assert.ok(!ancestors.includes(n2AfterFork.id));

  const snap = rt.captureContextSnapshot({ branchId: forked.id });
  assert.ok(snap.excludedSiblingBranchIds.includes(mainId) === false);
  assert.ok(!snap.references.some((r) => r.refId === n2AfterFork.id));
});

test('INV-01: sibling branches maintain strict context isolation', () => {
  const rt = InteractionRuntime.create({
    title: 'Sibling Isolation',
    goal: 'Verify zero leakage across sibling branches',
    actor: user,
    now: makeClock(),
  });
  const root = rt.getState().rootNodeId;

  const branchA = rt.createBranch({ name: 'alpha', fromNodeId: root, actor: user });
  const branchB = rt.createBranch({ name: 'beta', fromNodeId: root, actor: user });

  const nodeA = rt.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'secret-alpha' },
    actor: user,
  });
  const surfA = rt.createSurface({
    branchId: branchA.id,
    originNodeId: nodeA.id,
    surfaceKind: 'form',
    title: 'Alpha Surface',
    descriptor: { mode: 'component-based', componentId: 'AlphaForm', props: {} },
    actor: user,
  });
  const artA = rt.attachArtifact({
    branchId: branchA.id,
    sourceNodeId: nodeA.id,
    artifactKind: 'document',
    title: 'Alpha Doc',
    mediaType: 'text/plain',
    contentRef: 'blob://alpha.txt',
    origin: 'local-interaction',
    actor: user,
  });

  const nodeB = rt.recordInteraction({
    branchId: branchB.id,
    payload: { kind: 'system_note', message: 'beta-work' },
    actor: agent,
  });

  const snapA = rt.captureContextSnapshot({ branchId: branchA.id });
  const snapB = rt.captureContextSnapshot({ branchId: branchB.id });

  assert.deepEqual(snapA.excludedSiblingBranchIds, [branchB.id]);
  assert.deepEqual(snapB.excludedSiblingBranchIds, [branchA.id]);

  assert.ok(snapB.ancestorNodeIds.includes(root));
  assert.ok(snapB.ancestorNodeIds.includes(nodeB.id));
  assert.ok(!snapB.ancestorNodeIds.includes(nodeA.id));
  assert.ok(!snapB.references.some((r) => r.refId === surfA.id || r.refId === artA.id));

  assert.throws(
    () =>
      buildContextSnapshot(rt.getState(), {
        branchId: branchB.id,
        targetNodeId: nodeA.id,
        snapshotId: 'illegal-snap',
        at: '2026-12-07T12:10:00Z',
      }),
    (err: unknown) =>
      err instanceof InferenceUIError && err.code === 'CONTEXT_ISOLATION_VIOLATION',
  );
});

test('INV-02 & INV-07: explicit convergence is non-destructive, deduplicates diamond DAG, and preserves provenance', () => {
  const rt = InteractionRuntime.create({
    title: 'Non-Destructive Convergence',
    goal: 'Converge two branches without losing source history',
    actor: user,
    now: makeClock(),
  });
  const root = rt.getState().rootNodeId;

  const branchA = rt.createBranch({ name: 'left', fromNodeId: root, actor: user });
  const branchB = rt.createBranch({ name: 'right', fromNodeId: root, actor: user });

  const left1 = rt.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'system_note', message: 'left-step-1' },
    actor: agent,
  });
  const right1 = rt.recordInteraction({
    branchId: branchB.id,
    payload: { kind: 'system_note', message: 'right-step-1' },
    actor: agent,
  });

  const converged = rt.convergeBranches({
    createTargetBranch: { name: 'merged-view' },
    sourceBranchIds: [branchA.id, branchB.id],
    sourceNodeIds: [left1.id, right1.id],
    strategy: 'synthesis',
    summary: 'Merge left and right conclusions',
    actor: user,
  });

  // Source branches must retain exact headNodeId and status.
  const midState = rt.getState();
  assert.equal(midState.branches[branchA.id].headNodeId, left1.id);
  assert.equal(midState.branches[branchB.id].headNodeId, right1.id);
  assert.equal(midState.branches[branchA.id].status, 'active');
  assert.equal(midState.branches[branchB.id].status, 'active');

  // Diamond DAG resolution deduplicates shared `root`.
  const ancestors = resolveAncestors(midState, converged.convergenceNode.id);
  assert.equal(ancestors.filter((id) => id === root).length, 1);
  assert.deepEqual(new Set(ancestors), new Set([root, left1.id, right1.id, converged.convergenceNode.id]));

  // Source branches can continue evolving independently after convergence.
  const left2 = rt.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'system_note', message: 'left-post-convergence' },
    actor: user,
  });
  assert.equal(rt.getState().branches[branchA.id].headNodeId, left2.id);

  // Convergence node provenance identifies both source branches and nodes (INV-07).
  const trace = rt.traceProvenance({
    kind: 'node',
    id: converged.convergenceNode.id,
  });
  assert.deepEqual(trace.convergenceSources.branchIds, [branchA.id, branchB.id].sort());
  assert.deepEqual(trace.convergenceSources.nodeIds, [left1.id, right1.id].sort());
  assert.equal(trace.originatingEvent?.kind, 'branch_converged');
});
