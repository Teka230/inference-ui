import assert from 'node:assert/strict';
import {
  InferenceUIError,
  InteractionRuntime,
  restoreGraph,
  type InteractionEvent,
} from '../src/index.ts';

let tick = 0;
const deterministicNow = () => {
  tick += 1;
  return new Date(Date.UTC(2026, 11, 7, 18, 0, tick)).toISOString();
};

const actorUser = { kind: 'user' as const, id: 'thomas' };
const actorAgent = { kind: 'agent' as const, id: 'planner-agent' };
const actorConnect = { kind: 'runtime' as const, id: 'inference-connect-bridge' };

const runtime = InteractionRuntime.create({
  title: 'Architecture Exploration — Multi-Branch',
  goal: 'Evaluate declarative vs sandboxed UI architecture without a chat-first constraint',
  actor: actorUser,
  now: deterministicNow,
});

const observedEvents: InteractionEvent[] = [];
runtime.subscribe((event) => {
  observedEvents.push(event);
});

const initial = runtime.getState();

// 1. Fork two isolated branches from the root node (INV-10: no native provider session required).
const branchA = runtime.createBranch({
  name: 'branch-declarative-ui',
  fromNodeId: initial.rootNodeId,
  nativeSessionBinding: { mode: 'none', providerSessionRef: null },
  actor: actorUser,
});

const branchB = runtime.createBranch({
  name: 'branch-code-sandbox',
  fromNodeId: initial.rootNodeId,
  nativeSessionBinding: { mode: 'none', providerSessionRef: null },
  actor: actorUser,
});

// 2. Create two different surfaces on branchA (non-1:1 cardinality + 3 UI modes).
const filterSurface = runtime.createSurface({
  branchId: branchA.id,
  surfaceKind: 'filter-panel',
  title: 'Constraint Filter Panel',
  descriptor: {
    mode: 'component-based',
    componentId: 'ConstraintFilterPanel',
    props: { density: 'compact', allowExperimental: false },
  },
  initialState: { maxLatencyMs: 800, strictIsolation: true },
  actor: actorUser,
});

const declarativeSurface = runtime.createSurface({
  branchId: branchA.id,
  surfaceKind: 'a2ui-preview',
  title: 'Declarative Architecture View',
  descriptor: {
    mode: 'declarative',
    dialect: 'a2ui/v0.8',
    spec: { root: 'column-main', components: [] },
  },
  initialState: { status: 'draft' },
  actor: actorAgent,
});

// 3. Local UI mutation without triggering any inference (INV-05).
const mutatedFilter = runtime.mutateSurface({
  branchId: branchA.id,
  surfaceId: filterSurface.id,
  statePatch: { maxLatencyMs: 500 },
  recordNode: true,
  actor: actorUser,
  expectedSurfaceRevision: filterSurface.revision,
});
assert.equal(mutatedFilter.revision, 2);
assert.equal(Object.keys(runtime.getState().runs).length, 0);

// 4. Create a code-based surface on branchB.
const sandboxSurface = runtime.createSurface({
  branchId: branchB.id,
  surfaceKind: 'sandbox-widget',
  title: 'Isolated Sandbox Widget',
  descriptor: {
    mode: 'code-based',
    runtime: 'web-worker-v1',
    sandboxPolicy: 'no-network-no-fs',
    entryRef: 'artifact://widget-v1.js',
  },
  initialState: { compiled: false },
  actor: actorAgent,
});

// 5. One interaction on branchA dispatches 2 simultaneous runs (INV-03).
const dispatchNode = runtime.recordInteraction({
  branchId: branchA.id,
  payload: {
    kind: 'inference_dispatch',
    intent: 'Generate declarative layout and analyze edge cases in parallel',
    dispatchedRunIds: ['run-a1', 'run-a2'],
  },
  actor: actorUser,
});

const runA1 = runtime.registerInferenceRun({
  branchId: branchA.id,
  sourceNodeId: dispatchNode.id,
  runId: 'run-a1',
  executionId: 'exec-ic-101',
  profileRef: 'profile://ollama-local-qwen',
  connectorId: 'ollama-http',
  requestedModel: 'qwen2.5:14b',
  targetSurfaceId: declarativeSurface.id,
  actor: actorConnect,
});

const runA2 = runtime.registerInferenceRun({
  branchId: branchA.id,
  sourceNodeId: dispatchNode.id,
  runId: 'run-a2',
  executionId: 'exec-ic-102',
  profileRef: 'profile://codex-app-server',
  connectorId: 'codex-acp',
  requestedModel: 'gpt-5-codex',
  targetSurfaceId: null,
  actor: actorConnect,
});

// Register an independent run on branchB.
const runB1 = runtime.registerInferenceRun({
  branchId: branchB.id,
  runId: 'run-b1',
  executionId: 'exec-ic-201',
  profileRef: 'profile://ollama-local-qwen',
  connectorId: 'ollama-http',
  requestedModel: 'qwen2.5:14b',
  targetSurfaceId: sandboxSurface.id,
  actor: actorConnect,
});

// Advance async run lifecycles independently (INV-03).
runtime.applyRunEvent({ runId: runA1.id, executionSeq: 1, status: 'authorizing', actor: actorConnect });
runtime.applyRunEvent({ runId: runA1.id, executionSeq: 2, status: 'running', actor: actorConnect });
runtime.applyRunEvent({ runId: runA2.id, executionSeq: 1, status: 'authorizing', actor: actorConnect });
runtime.applyRunEvent({ runId: runA2.id, executionSeq: 2, status: 'running', actor: actorConnect });
runtime.applyRunEvent({ runId: runB1.id, executionSeq: 1, status: 'authorizing', actor: actorConnect });
runtime.applyRunEvent({ runId: runB1.id, executionSeq: 2, status: 'running', actor: actorConnect });

// Run A2 requires approval while Run A1 streams onto declarativeSurface.
runtime.applyRunEvent({
  runId: runA2.id,
  executionSeq: 3,
  status: 'awaiting_approval',
  pendingApproval: {
    schemaVersion: 'approval/v1',
    id: 'apr-1',
    executionId: 'exec-ic-102',
    nativeRequestRef: 'native-apr-1',
    description: 'Emit architecture summary artifact',
    expiresAt: '2026-12-08T00:00:00Z',
    options: ['approve', 'reject'],
  },
  recordLifecycleNode: true,
  actor: actorConnect,
});

runtime.mutateSurface({
  branchId: branchA.id,
  surfaceId: declarativeSurface.id,
  sourceRunId: runA1.id,
  statePatch: { status: 'streaming', sectionCount: 2 },
  actor: actorAgent,
});

// User manually overrides declarativeSurface locally; runA1's next late update MUST fail (INV-06).
runtime.mutateSurface({
  branchId: branchA.id,
  surfaceId: declarativeSurface.id,
  statePatch: { status: 'user-edited', pinnedByUser: true },
  recordNode: true,
  actor: actorUser,
});

let lateUpdateRejected = false;
try {
  runtime.mutateSurface({
    branchId: branchA.id,
    surfaceId: declarativeSurface.id,
    sourceRunId: runA1.id,
    statePatch: { status: 'stale-overwrite' },
    actor: actorAgent,
  });
} catch (err) {
  if (err instanceof InferenceUIError && err.code === 'STALE_SURFACE_UPDATE') {
    lateUpdateRejected = true;
  } else {
    throw err;
  }
}
assert.equal(lateUpdateRejected, true);

// Branch B encounters a failed run, without blocking Branch A (INV-04).
runtime.applyRunEvent({
  runId: runB1.id,
  executionSeq: 3,
  status: 'failed',
  error: {
    code: 'SANDBOX_POLICY_REJECTED',
    message: 'Fixture error on branch B',
    at: deterministicNow(),
  },
  markBranchFailed: true,
  actor: actorConnect,
});

// Branch A continues unaffected: approve runA2, attach artifact, complete runs.
runtime.applyRunEvent({
  runId: runA2.id,
  executionSeq: 4,
  status: 'running',
  approvalDecision: { approvalId: 'apr-1', decision: 'approve' },
  recordLifecycleNode: true,
  actor: actorUser,
});

const artifactA2 = runtime.attachArtifact({
  branchId: branchA.id,
  runId: runA2.id,
  artifactKind: 'document',
  title: 'Architecture Tradeoff Report',
  mediaType: 'text/markdown',
  contentRef: 'blob://report-a2.md',
  executionId: runA2.executionId,
  nativeTurnRef: 'turn-102',
  bytes: 2048,
  sha256: 'a'.repeat(64),
  origin: 'inference-run',
  attribution: 'verified',
  recordNode: true,
  actor: actorConnect,
});

runtime.applyRunEvent({ runId: runA2.id, executionSeq: 5, status: 'completed', actor: actorConnect });
runtime.applyRunEvent({ runId: runA1.id, executionSeq: 3, status: 'completed', actor: actorConnect });

// Verify context isolation between branchA and branchB before convergence (INV-01).
const snapA = runtime.captureContextSnapshot({ branchId: branchA.id, persist: true });
const snapB = runtime.captureContextSnapshot({ branchId: branchB.id, persist: true });
assert.ok(snapA.excludedSiblingBranchIds.includes(branchB.id));
assert.ok(snapB.excludedSiblingBranchIds.includes(branchA.id));
assert.ok(snapA.references.some((r) => r.kind === 'artifact' && r.refId === artifactA2.id));
assert.ok(!snapB.references.some((r) => r.refId === artifactA2.id));

// 6. Explicit non-destructive convergence into a synthesis branch (INV-02).
const headABefore = runtime.getState().branches[branchA.id].headNodeId;
const headBBefore = runtime.getState().branches[branchB.id].headNodeId;
const converged = runtime.convergeBranches({
  createTargetBranch: {
    name: 'branch-synthesis',
    nativeSessionBinding: { mode: 'none', providerSessionRef: null },
  },
  sourceBranchIds: [branchA.id, branchB.id],
  sourceNodeIds: [headABefore, headBBefore],
  strategy: 'synthesis',
  summary: 'Combine declarative UI progress from branch A with sandbox failure diagnostics from branch B',
  actor: actorUser,
});

const finalState = runtime.getState();
assert.equal(finalState.branches[branchA.id].headNodeId, headABefore);
assert.equal(finalState.branches[branchB.id].headNodeId, headBBefore);

// 7. Serialize, restore, and verify side-effect-free deterministic replay (INV-09).
const serialized = runtime.serialize();
const restored = restoreGraph(serialized, { verifyReplay: true });
const eventsCountBeforeReplay = observedEvents.length;
const replayed = runtime.replay();
assert.equal(observedEvents.length, eventsCountBeforeReplay);
assert.equal(replayed.revision, restored.revision);

const provenance = runtime.traceProvenance({
  kind: 'node',
  id: converged.convergenceNode.id,
});

console.log(
  JSON.stringify(
    {
      status: 'OK',
      graphId: finalState.id,
      graphRevision: finalState.revision,
      branchesCount: Object.keys(finalState.branches).length,
      nodesCount: Object.keys(finalState.nodes).length,
      chatTurnNodesCount: Object.values(finalState.nodes).filter(
        (n) => n.kind === 'chat_turn',
      ).length,
      surfacesCount: Object.keys(finalState.surfaces).length,
      surfaceModes: Object.values(finalState.surfaces).map((s) => s.mode),
      runsCount: Object.keys(finalState.runs).length,
      artifactsCount: Object.keys(finalState.artifacts).length,
      lateUpdateRejected,
      branchAExcludedInSnapB: snapB.excludedSiblingBranchIds.includes(branchA.id),
      convergenceSources: provenance.convergenceSources,
      eventsObservedDuringRun: observedEvents.length,
      replayMatchedRevision: replayed.revision === finalState.revision,
    },
    null,
    2,
  ),
);
