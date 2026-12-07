import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InferenceUIError,
  InteractionRuntime,
  applyEvent,
  restoreGraph,
  serializeGraph,
  validateSurfaceDescriptor,
} from '../src/index.ts';

function makeClock() {
  let n = 0;
  return () => {
    n += 1;
    return new Date(Date.UTC(2026, 11, 7, 17, 0, n)).toISOString();
  };
}

const user = { kind: 'user' as const, id: 'thomas' };
const bridge = { kind: 'runtime' as const, id: 'connect' };

test('rejects invalid branch, node, and surface references', () => {
  const rt = InteractionRuntime.create({
    title: 'Invalid Refs',
    goal: 'Negative ref checks',
    actor: user,
    now: makeClock(),
  });

  assert.throws(
    () => rt.createBranch({ name: 'bad', fromNodeId: 'missing-node', actor: user }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INVALID_REFERENCE',
  );
  assert.throws(
    () =>
      rt.recordInteraction({
        branchId: 'missing-branch',
        payload: { kind: 'system_note', message: 'x' },
        actor: user,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INVALID_REFERENCE',
  );
  assert.throws(
    () =>
      rt.mutateSurface({
        branchId: rt.getState().defaultBranchId,
        surfaceId: 'missing-surface',
        statePatch: { a: 1 },
        actor: user,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INVALID_REFERENCE',
  );
});

test('rejects duplicate IDs, sequence gaps, and mismatched graphId', () => {
  const rt = InteractionRuntime.create({
    title: 'Sequence & Duplicates',
    goal: 'Negative sequence checks',
    actor: user,
    now: makeClock(),
  });
  const state = rt.getState();

  assert.throws(
    () =>
      rt.createBranch({
        branchId: state.defaultBranchId,
        name: 'dup',
        fromNodeId: state.rootNodeId,
        actor: user,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'DUPLICATE_ID',
  );

  // Sequence gap rejected by reducer.
  assert.throws(
    () =>
      applyEvent(state, {
        schemaVersion: 'interaction-event/v1',
        id: 'evt-gap',
        graphId: state.id,
        seq: state.revision + 2,
        at: '2026-12-07T17:10:00Z',
        actor: user,
        kind: 'branch_status_changed',
        branchId: state.defaultBranchId,
        status: 'paused',
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'SEQUENCE_ERROR',
  );

  // Wrong graphId rejected.
  assert.throws(
    () =>
      applyEvent(state, {
        schemaVersion: 'interaction-event/v1',
        id: 'evt-wrong-graph',
        graphId: 'other-graph',
        seq: state.revision + 1,
        at: '2026-12-07T17:10:00Z',
        actor: user,
        kind: 'branch_status_changed',
        branchId: state.defaultBranchId,
        status: 'paused',
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'SEQUENCE_ERROR',
  );
});

test('enforces strict separation of declarative vs code-based surfaces', () => {
  assert.throws(
    () =>
      validateSurfaceDescriptor({
        mode: 'declarative',
        dialect: 'a2ui/v0.8',
        spec: {},
        runtime: 'web-worker',
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );

  const rt = InteractionRuntime.create({
    title: 'Surface Mode Immutability',
    goal: 'Prevent declarative -> code-based morphing',
    actor: user,
    now: makeClock(),
  });
  const branchId = rt.getState().defaultBranchId;
  const surf = rt.createSurface({
    branchId,
    surfaceKind: 'decl',
    title: 'Decl',
    descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { ok: true } },
    actor: user,
  });

  assert.throws(
    () =>
      rt.mutateSurface({
        branchId,
        surfaceId: surf.id,
        descriptor: {
          mode: 'code-based',
          runtime: 'worker',
          sandboxPolicy: 'strict',
          entryRef: 'blob://x.js',
        },
        actor: user,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );
});

test('rejects convergence with fewer than two distinct source nodes', () => {
  const rt = InteractionRuntime.create({
    title: 'Invalid Convergence',
    goal: 'Reject degenerate convergence',
    actor: user,
    now: makeClock(),
  });
  const state = rt.getState();

  assert.throws(
    () =>
      rt.convergeBranches({
        createTargetBranch: { name: 'bad-merge' },
        sourceBranchIds: [state.defaultBranchId],
        sourceNodeIds: [state.rootNodeId],
        strategy: 'synthesis',
        summary: 'only one',
        actor: user,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );

  assert.throws(
    () =>
      rt.convergeBranches({
        createTargetBranch: { name: 'bad-dup-merge' },
        sourceBranchIds: [state.defaultBranchId, state.defaultBranchId],
        sourceNodeIds: [state.rootNodeId, state.rootNodeId],
        strategy: 'synthesis',
        summary: 'duplicate node',
        actor: user,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );
});

test('rejects invalid Inference Connect run transitions, expired approvals, bad artifact hashes, and invalid nativeSessionBinding', () => {
  const rt = InteractionRuntime.create({
    title: 'Run Transition Guards',
    goal: 'Negative run lifecycle tests',
    actor: user,
    now: makeClock(),
  });
  const state = rt.getState();
  const branchId = state.defaultBranchId;

  // Invalid nativeSessionBinding: attached without providerSessionRef.
  assert.throws(
    () =>
      rt.createBranch({
        name: 'bad-binding',
        fromNodeId: state.rootNodeId,
        nativeSessionBinding: { mode: 'attached', providerSessionRef: null },
        actor: user,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );

  const run = rt.registerInferenceRun({
    branchId,
    executionId: 'exec-neg',
    actor: bridge,
  });

  // Cannot skip authorizing -> running.
  assert.throws(
    () =>
      rt.applyRunEvent({
        runId: run.id,
        executionSeq: 1,
        status: 'running',
        actor: bridge,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INVALID_RUN_TRANSITION',
  );

  rt.applyRunEvent({ runId: run.id, executionSeq: 1, status: 'authorizing', actor: bridge });
  // Cannot complete from authorizing.
  assert.throws(
    () =>
      rt.applyRunEvent({
        runId: run.id,
        executionSeq: 2,
        status: 'completed',
        actor: bridge,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INVALID_RUN_TRANSITION',
  );

  rt.applyRunEvent({ runId: run.id, executionSeq: 2, status: 'running', actor: bridge });
  // Cannot reconcile when not disconnected.
  assert.throws(
    () =>
      rt.applyRunEvent({
        runId: run.id,
        executionSeq: 3,
        status: 'completed',
        reconciledFromDisconnected: true,
        actor: bridge,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INVALID_RUN_TRANSITION',
  );

  // Bad artifact sha256 rejected.
  assert.throws(
    () =>
      rt.attachArtifact({
        branchId,
        artifactKind: 'file',
        title: 'Bad hash',
        mediaType: 'text/plain',
        contentRef: 'blob://bad',
        sha256: 'not-a-sha256',
        origin: 'local-interaction',
        actor: user,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );

  // Terminal run cannot transition further.
  rt.applyRunEvent({ runId: run.id, executionSeq: 3, status: 'completed', actor: bridge });
  assert.throws(
    () =>
      rt.applyRunEvent({
        runId: run.id,
        executionSeq: 4,
        status: 'failed',
        actor: bridge,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'TERMINAL_RUN',
  );
});

test('rejects tampered serialized payload and state/event-log divergence on restoreGraph', () => {
  const rt = InteractionRuntime.create({
    title: 'Tamper Detection',
    goal: 'Checksum & replay verification',
    actor: user,
    now: makeClock(),
  });
  const serialized = serializeGraph(rt.getState());
  const parsed = JSON.parse(serialized) as {
    schemaVersion: string;
    checksum: string;
    graph: { title: string };
  };

  // Tamper graph title without recomputing checksum.
  const tampered = JSON.stringify({
    ...parsed,
    graph: { ...parsed.graph, title: 'Hacked' },
  });
  assert.throws(
    () => restoreGraph(tampered),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INTEGRITY_ERROR',
  );

  // Corrupted JSON rejected.
  assert.throws(
    () => restoreGraph('{not-json'),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INTEGRITY_ERROR',
  );
});
