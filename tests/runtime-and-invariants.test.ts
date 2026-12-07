import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InferenceUIError,
  InteractionRuntime,
  type InteractionEvent,
} from '../src/index.ts';

function makeClock() {
  let n = 0;
  return () => {
    n += 1;
    return new Date(Date.UTC(2026, 11, 7, 14, 0, n)).toISOString();
  };
}

const user = { kind: 'user' as const, id: 'thomas' };
const agent = { kind: 'agent' as const, id: 'agent-ui' };
const bridge = { kind: 'runtime' as const, id: 'connect-bridge' };

test('non-chatbot workflow operates end-to-end with zero chat_turn nodes and N:M cardinality', () => {
  const rt = InteractionRuntime.create({
    title: 'Zero-Chat Interaction Graph',
    goal: 'Operate surfaces, multiple runs, and artifacts without chat_turn',
    actor: user,
    now: makeClock(),
  });
  const branchId = rt.getState().defaultBranchId;

  // All 3 UI modes on the same branch (non-1:1 cardinality).
  const sComp = rt.createSurface({
    branchId,
    surfaceKind: 'inspector',
    title: 'Component Surface',
    descriptor: { mode: 'component-based', componentId: 'Inspector', props: { tab: 'diff' } },
    actor: user,
  });
  const sDecl = rt.createSurface({
    branchId,
    surfaceKind: 'a2ui-card',
    title: 'Declarative Surface',
    descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { nodes: [] } },
    actor: agent,
  });
  const sCode = rt.createSurface({
    branchId,
    surfaceKind: 'sandbox-view',
    title: 'Code Surface',
    descriptor: {
      mode: 'code-based',
      runtime: 'sandbox-js',
      sandboxPolicy: 'isolated',
      entryRef: 'blob://app.js',
    },
    actor: agent,
  });

  // Single interaction triggers 2 simultaneous runs.
  const dispatch = rt.recordInteraction({
    branchId,
    payload: {
      kind: 'inference_dispatch',
      intent: 'Evaluate declarative and code surfaces',
      dispatchedRunIds: ['r-decl', 'r-code'],
    },
    actor: user,
  });

  rt.registerInferenceRun({
    branchId,
    sourceNodeId: dispatch.id,
    runId: 'r-decl',
    executionId: 'exec-1',
    targetSurfaceId: sDecl.id,
    actor: bridge,
  });
  rt.registerInferenceRun({
    branchId,
    sourceNodeId: dispatch.id,
    runId: 'r-code',
    executionId: 'exec-2',
    targetSurfaceId: sCode.id,
    actor: bridge,
  });

  // Multiple artifacts attached to same branch & run.
  rt.attachArtifact({
    branchId,
    runId: 'r-code',
    artifactKind: 'code',
    title: 'Generated Widget',
    mediaType: 'application/javascript',
    contentRef: 'blob://app.js',
    origin: 'inference-run',
    actor: bridge,
  });
  rt.attachArtifact({
    branchId,
    runId: 'r-code',
    artifactKind: 'data',
    title: 'Benchmark Metrics',
    mediaType: 'application/json',
    contentRef: 'blob://metrics.json',
    origin: 'inference-run',
    actor: bridge,
  });

  const state = rt.getState();
  const branch = state.branches[branchId];
  assert.equal(branch.surfaceIds.length, 3);
  assert.equal(branch.runIds.length, 2);
  assert.equal(branch.artifactIds.length, 2);
  assert.equal(sComp.mode, 'component-based');
  assert.equal(
    Object.values(state.nodes).filter((n) => n.kind === 'chat_turn').length,
    0,
  );
});

test('INV-05: local surface mutation updates surface without triggering any inference', () => {
  const rt = InteractionRuntime.create({
    title: 'Local Mutation',
    goal: 'Mutate surface locally',
    actor: user,
    now: makeClock(),
  });
  const branchId = rt.getState().defaultBranchId;
  const surface = rt.createSurface({
    branchId,
    surfaceKind: 'controls',
    title: 'Controls',
    descriptor: { mode: 'component-based', componentId: 'Sliders', props: { min: 0 } },
    initialState: { threshold: 10 },
    actor: user,
  });

  const updated = rt.mutateSurface({
    branchId,
    surfaceId: surface.id,
    statePatch: { threshold: 42 },
    recordNode: true,
    actor: user,
    expectedSurfaceRevision: surface.revision,
  });

  assert.equal(updated.revision, 2);
  assert.deepEqual(updated.state, { threshold: 42 });
  assert.equal(Object.keys(rt.getState().runs).length, 0);
});

test('INV-03 & INV-04: simultaneous runs evolve independently and branch/run errors do not block siblings', () => {
  const rt = InteractionRuntime.create({
    title: 'Async & Error Isolation',
    goal: 'Parallel runs and fault isolation',
    actor: user,
    now: makeClock(),
  });
  const root = rt.getState().rootNodeId;
  const branchA = rt.createBranch({ name: 'A', fromNodeId: root, actor: user });
  const branchB = rt.createBranch({ name: 'B', fromNodeId: root, actor: user });

  const runA1 = rt.registerInferenceRun({
    branchId: branchA.id,
    runId: 'run-a1',
    executionId: 'exec-a1',
    actor: bridge,
  });
  const runA2 = rt.registerInferenceRun({
    branchId: branchA.id,
    runId: 'run-a2',
    executionId: 'exec-a2',
    actor: bridge,
  });
  const runB1 = rt.registerInferenceRun({
    branchId: branchB.id,
    runId: 'run-b1',
    executionId: 'exec-b1',
    actor: bridge,
  });

  for (const id of [runA1.id, runA2.id, runB1.id]) {
    rt.applyRunEvent({ runId: id, executionSeq: 1, status: 'authorizing', actor: bridge });
    rt.applyRunEvent({ runId: id, executionSeq: 2, status: 'running', actor: bridge });
  }

  // runA1 pauses for approval; runA2 keeps streaming and completes; branchB fails.
  rt.applyRunEvent({
    runId: runA1.id,
    executionSeq: 3,
    status: 'awaiting_approval',
    pendingApproval: {
      id: 'apr-a1',
      executionId: 'exec-a1',
      nativeRequestRef: 'req-1',
      description: 'Approve write',
      expiresAt: '2026-12-08T00:00:00Z',
      options: ['approve', 'reject'],
    },
    actor: bridge,
  });
  rt.applyRunEvent({
    runId: runA2.id,
    executionSeq: 3,
    status: 'running',
    textDelta: 'chunk-1 ',
    actor: bridge,
  });
  rt.applyRunEvent({
    runId: runB1.id,
    executionSeq: 3,
    status: 'failed',
    error: { code: 'PROVIDER_500', message: 'Upstream failure', at: '2026-12-07T14:00:20Z' },
    markBranchFailed: true,
    actor: bridge,
  });

  // branchA is completely unaffected by branchB failure.
  rt.applyRunEvent({
    runId: runA2.id,
    executionSeq: 4,
    status: 'completed',
    servedModel: 'ollama/qwen',
    actor: bridge,
  });
  rt.applyRunEvent({
    runId: runA1.id,
    executionSeq: 4,
    status: 'running',
    approvalDecision: { approvalId: 'apr-a1', decision: 'approve' },
    actor: user,
  });
  rt.applyRunEvent({
    runId: runA1.id,
    executionSeq: 5,
    status: 'completed',
    actor: bridge,
  });

  const state = rt.getState();
  assert.equal(state.branches[branchB.id].status, 'failed');
  assert.equal(state.branches[branchA.id].status, 'active');
  assert.equal(state.runs[runA1.id].status, 'completed');
  assert.equal(state.runs[runA2.id].outputText, 'chunk-1 ');
});

test('INV-06: late, cross-branch, wrong-surface, and cancelled run updates are rejected', () => {
  const rt = InteractionRuntime.create({
    title: 'Late Response Guard',
    goal: 'Protect surfaces from stale/misrouted run updates',
    actor: user,
    now: makeClock(),
  });
  const root = rt.getState().rootNodeId;
  const branchA = rt.createBranch({ name: 'A', fromNodeId: root, actor: user });
  const branchB = rt.createBranch({ name: 'B', fromNodeId: root, actor: user });

  const surfA1 = rt.createSurface({
    branchId: branchA.id,
    surfaceKind: 'view',
    title: 'Surface A1',
    descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { v: 1 } },
    actor: agent,
  });
  const surfA2 = rt.createSurface({
    branchId: branchA.id,
    surfaceKind: 'view',
    title: 'Surface A2',
    descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { v: 1 } },
    actor: agent,
  });
  const surfB1 = rt.createSurface({
    branchId: branchB.id,
    surfaceKind: 'view',
    title: 'Surface B1',
    descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { v: 1 } },
    actor: agent,
  });

  const run1 = rt.registerInferenceRun({
    branchId: branchA.id,
    runId: 'run-1',
    executionId: 'exec-1',
    targetSurfaceId: surfA1.id,
    actor: bridge,
  });
  rt.applyRunEvent({ runId: run1.id, executionSeq: 1, status: 'authorizing', actor: bridge });
  rt.applyRunEvent({ runId: run1.id, executionSeq: 2, status: 'running', actor: bridge });

  // Valid streaming delta on target surface.
  const afterChunk1 = rt.mutateSurface({
    branchId: branchA.id,
    surfaceId: surfA1.id,
    sourceRunId: run1.id,
    statePatch: { step: 1 },
    actor: agent,
  });
  assert.equal(afterChunk1.revision, 2);

  // (a) Wrong surface on same branch -> SURFACE_TARGET_MISMATCH.
  assert.throws(
    () =>
      rt.mutateSurface({
        branchId: branchA.id,
        surfaceId: surfA2.id,
        sourceRunId: run1.id,
        statePatch: { step: 99 },
        actor: agent,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'SURFACE_TARGET_MISMATCH',
  );

  // (b) Cross-branch surface -> SURFACE_TARGET_MISMATCH.
  assert.throws(
    () =>
      rt.mutateSurface({
        branchId: branchB.id,
        surfaceId: surfB1.id,
        sourceRunId: run1.id,
        statePatch: { step: 99 },
        actor: agent,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'SURFACE_TARGET_MISMATCH',
  );

  // (c) Local edit bumps surfA1.revision -> late run1 update fails with STALE_SURFACE_UPDATE.
  rt.mutateSurface({
    branchId: branchA.id,
    surfaceId: surfA1.id,
    statePatch: { userOverride: true },
    actor: user,
  });
  assert.throws(
    () =>
      rt.mutateSurface({
        branchId: branchA.id,
        surfaceId: surfA1.id,
        sourceRunId: run1.id,
        statePatch: { step: 2 },
        actor: agent,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'STALE_SURFACE_UPDATE',
  );

  // (d) Cancelled run cannot mutate any surface -> TERMINAL_RUN.
  const run2 = rt.registerInferenceRun({
    branchId: branchA.id,
    runId: 'run-2',
    executionId: 'exec-2',
    targetSurfaceId: surfA2.id,
    actor: bridge,
  });
  rt.applyRunEvent({ runId: run2.id, executionSeq: 1, status: 'authorizing', actor: bridge });
  rt.applyRunEvent({ runId: run2.id, executionSeq: 2, status: 'running', actor: bridge });
  rt.applyRunEvent({ runId: run2.id, executionSeq: 3, status: 'cancelling', actor: user });
  rt.applyRunEvent({ runId: run2.id, executionSeq: 4, status: 'cancelled', actor: bridge });

  assert.throws(
    () =>
      rt.mutateSurface({
        branchId: branchA.id,
        surfaceId: surfA2.id,
        sourceRunId: run2.id,
        statePatch: { late: true },
        actor: agent,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'TERMINAL_RUN',
  );
});

test('INV-08, INV-10, & event-driven notifications: OCC prevents lost updates, clones protect state, and logical branches stay decoupled from provider sessions', () => {
  const rt = InteractionRuntime.create({
    title: 'Concurrency & Sessions',
    goal: 'OCC and session independence',
    actor: user,
    now: makeClock(),
  });
  const events: InteractionEvent[] = [];
  const unsub = rt.subscribe((e) => events.push(e));

  const root = rt.getState().rootNodeId;
  const branchA = rt.createBranch({
    name: 'no-session',
    fromNodeId: root,
    nativeSessionBinding: { mode: 'none', providerSessionRef: null },
    actor: user,
  });
  const branchB = rt.createBranch({
    name: 'attached-session',
    fromNodeId: root,
    nativeSessionBinding: {
      mode: 'attached',
      providerSessionRef: 'codex-thread-99',
      connectorId: 'codex-acp',
    },
    actor: user,
  });

  // Same logical branch can host runs from different connectors without sharing a provider session (INV-10).
  const r1 = rt.registerInferenceRun({
    branchId: branchA.id,
    executionId: 'e1',
    connectorId: 'ollama',
    requestedModel: 'llama3.3',
    nativeSessionRef: null,
    actor: bridge,
  });
  const r2 = rt.registerInferenceRun({
    branchId: branchA.id,
    executionId: 'e2',
    connectorId: 'anthropic',
    requestedModel: 'claude-sonnet',
    nativeSessionRef: 'prov-sess-1',
    actor: bridge,
  });
  assert.notEqual(r1.connectorId, r2.connectorId);
  assert.equal(rt.getState().branches[branchB.id].nativeSessionBinding.mode, 'attached');

  // OCC on branch revision prevents lost updates (INV-08).
  const revBefore = rt.getState().branches[branchA.id].revision;
  rt.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'system_note', message: 'winner' },
    actor: user,
    expectedBranchRevision: revBefore,
  });
  assert.throws(
    () =>
      rt.recordInteraction({
        branchId: branchA.id,
        payload: { kind: 'system_note', message: 'stale-concurrent-write' },
        actor: agent,
        expectedBranchRevision: revBefore,
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'REVISION_CONFLICT',
  );

  // Returned state is deeply cloned; external mutation cannot corrupt runtime state.
  const leaked = rt.getState();
  (leaked as unknown as { title: string }).title = 'TAMPERED';
  assert.equal(rt.getState().title, 'Concurrency & Sessions');

  unsub();
  assert.ok(events.length >= 5);
});
