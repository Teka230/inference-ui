import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  InteractionRuntime,
  canonicalJson,
  createConnectBridge,
  createRegistryBridge,
  openEventStore,
  projectContextSnapshotToConversation,
  type ConnectActivation,
  type ConnectEvent,
  type ConnectExecutionPort,
  type ConnectInvocation,
  type ConnectReceipt,
  type RegistryPort,
} from '../src/index.ts';

let tick = 0;
const deterministicNow = () => {
  tick += 1;
  return new Date(Date.UTC(2026, 11, 7, 19, 0, tick)).toISOString();
};

const user = { kind: 'user' as const, id: 'thomas' };

async function main() {
  // 1. Registry Bridge: verify profile eligibility (read-only, fail-closed).
  const registryPort: RegistryPort = {
    async search() {
      return {
        schemaVersion: 'compatibility-search/v1',
        asOf: '2026-12-07T19:00:00Z',
        results: [
          {
            profileId: 'prof-codex-qualified',
            origin: 'trusted',
            status: 'eligible',
            eligible: true,
            required: [{ kind: 'capability', id: 'execution.streaming', state: 'satisfied', reason: 'qualified' }],
            preferred: [],
          },
          {
            profileId: 'prof-experimental-candidate',
            origin: 'discovery',
            status: 'candidate',
            eligible: false,
            required: [{ kind: 'capability', id: 'execution.streaming', state: 'satisfied', reason: 'untested' }],
            preferred: [],
          },
        ],
      };
    },
  };

  const registry = createRegistryBridge(registryPort);
  const query = {
    scope: { consumerRef: 'inference-ui-example', workspaceRef: null },
    required: ['execution.streaming'],
  };
  const candidateCheck = await registry.verifyProfileEligible(query, 'prof-experimental-candidate');
  const qualifiedCheck = await registry.verifyProfileEligible(query, 'prof-codex-qualified');
  assert.equal(candidateCheck.eligible, false);
  assert.equal(qualifiedCheck.eligible, true);

  // 2. Initialize runtime + durable SQLite store in a temp directory.
  const workDir = mkdtempSync(join(tmpdir(), 'iui2-example-'));
  const dbPath = join(workDir, 'events.sqlite');
  let store = openEventStore(dbPath);

  const runtime = InteractionRuntime.create({
    title: 'IUI-2 Bridges & SQLite Demo',
    goal: 'Exercise RegistryBridge, ConnectBridge, INV-06, reconciliation, and durable SQLite replay',
    actor: user,
    now: deterministicNow,
  });
  const unsubStore = store.attachRuntime(runtime, { checkpointEvery: 5 });

  const root = runtime.getState().rootNodeId;
  const branchA = runtime.createBranch({ name: 'branch-a', fromNodeId: root, actor: user });
  const branchB = runtime.createBranch({ name: 'branch-b', fromNodeId: root, actor: user });

  runtime.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'Analyze branch A schema' },
    actor: user,
  });
  runtime.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'chat_turn', role: 'assistant', content: 'Branch A schema uses strict DAG lineage.' },
    actor: { kind: 'agent', id: 'assistant-a' },
  });
  // Sibling secret on branchB must never enter branchA's projected conversation.
  runtime.recordInteraction({
    branchId: branchB.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'TOP SECRET SIBLING B' },
    actor: user,
  });

  const surfaceA = runtime.createSurface({
    branchId: branchA.id,
    surfaceKind: 'a2ui-panel',
    title: 'Architecture Summary Surface',
    descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { panel: 'summary' } },
    initialState: { progress: 0 },
    actor: user,
  });

  const snapA = runtime.captureContextSnapshot({ branchId: branchA.id, persist: true });
  const projected = projectContextSnapshotToConversation(runtime.getState(), snapA, {
    system: 'Be concise.',
    currentPrompt: 'Produce the summary artifact.',
  });
  assert.equal(
    projected.conversation.history?.some((m) => m.content.includes('TOP SECRET SIBLING B')),
    false,
  );

  // 3. Fixture ConnectExecutionPort simulating approval, disconnection, reconcile, artifact, completion.
  let phase = 0;
  let portCalls = 0;
  let released = false;
  const connectPort: ConnectExecutionPort = {
    async start(req) {
      portCalls += 1;
      return {
        schemaVersion: 'execution-receipt/v1',
        executionId: req.id,
        bindingId: req.binding.id,
        policyId: 'pol-1',
        requestedModel: req.binding.modelId,
        servedModel: 'gpt-5-codex',
        nativeSessionRef: null,
        nativeTurnRef: 'turn-1',
        state: 'running',
        lastSequence: 2,
        artifactRefs: [],
      };
    },
    status(executionId): ConnectReceipt {
      return {
        schemaVersion: 'execution-receipt/v1',
        executionId,
        bindingId: 'bind-1',
        policyId: 'pol-1',
        requestedModel: 'gpt-5-codex',
        servedModel: 'gpt-5-codex',
        nativeSessionRef: null,
        nativeTurnRef: 'turn-1',
        state: 'running',
        lastSequence: 2,
        artifactRefs: [],
      };
    },
    async *stream(executionId): AsyncIterable<ConnectEvent> {
      portCalls += 1;
      if (phase === 0) {
        phase = 1;
        yield {
          schemaVersion: 'execution-event/v1',
          executionId,
          seq: 3,
          at: deterministicNow(),
          kind: 'text_delta',
          text: 'Drafting summary... ',
        };
        yield {
          schemaVersion: 'execution-event/v1',
          executionId,
          seq: 4,
          at: deterministicNow(),
          kind: 'approval_required',
          approval: {
            schemaVersion: 'approval/v1',
            id: 'apr-1',
            executionId,
            nativeRequestRef: 'native-apr-1',
            description: 'Publish summary artifact',
            expiresAt: '2026-12-08T00:00:00Z',
            options: ['approve', 'reject'],
          },
        };
        return;
      }
      if (phase === 1) {
        phase = 2;
        yield {
          schemaVersion: 'execution-event/v1',
          executionId,
          seq: 5,
          at: deterministicNow(),
          kind: 'approval_decided',
          approvalId: 'apr-1',
          decision: 'approve',
        };
        // Stream drops unexpectedly -> ConnectBridge records disconnected.
        return;
      }
      yield {
        schemaVersion: 'execution-event/v1',
        executionId,
        seq: 8,
        at: deterministicNow(),
        kind: 'artifact',
        artifact: {
          schemaVersion: 'artifact/v1',
          id: 'art-summary',
          executionId,
          nativeTurnRef: 'turn-1',
          mediaType: 'text/markdown',
          bytes: 512,
          sha256: 'b'.repeat(64),
          origin: 'native-event',
          attribution: 'verified',
          contentRef: 'blob://summary.md',
        },
      };
      yield {
        schemaVersion: 'execution-event/v1',
        executionId,
        seq: 9,
        at: deterministicNow(),
        kind: 'completed',
        result: {
          servedModel: 'gpt-5-codex',
          finishReason: 'stop',
          usage: { outputTokens: 42 },
          reasoningTraceObserved: false,
        },
      };
    },
    async decide(executionId) {
      portCalls += 1;
      return {
        schemaVersion: 'execution-receipt/v1',
        executionId,
        bindingId: 'bind-1',
        policyId: 'pol-1',
        requestedModel: 'gpt-5-codex',
        servedModel: 'gpt-5-codex',
        nativeSessionRef: null,
        nativeTurnRef: 'turn-1',
        state: 'awaiting_approval',
        lastSequence: 4,
        artifactRefs: [],
      };
    },
    async interrupt(executionId) {
      portCalls += 1;
      return this.status(executionId);
    },
    async reconcile(executionId) {
      portCalls += 1;
      return {
        schemaVersion: 'execution-receipt/v1',
        executionId,
        bindingId: 'bind-1',
        policyId: 'pol-1',
        requestedModel: 'gpt-5-codex',
        servedModel: 'gpt-5-codex',
        nativeSessionRef: null,
        nativeTurnRef: 'turn-1',
        state: 'running',
        lastSequence: 6,
        artifactRefs: [],
      };
    },
    async release() {
      portCalls += 1;
      released = true;
    },
  };

  const connect = createConnectBridge(runtime, connectPort);
  const invocation: ConnectInvocation = {
    schemaVersion: 'invocation/v1',
    id: 'exec-iui2-1',
    binding: {
      schemaVersion: 'execution-binding/v1',
      id: 'bind-1',
      consumerRef: 'inference-ui-example',
      connectorId: 'codex-acp',
      activationId: 'act-1',
      engineId: 'codex',
      modelId: 'gpt-5-codex',
      accountRef: null,
      profileRef: qualifiedCheck.profileId,
      workspaceRef: null,
      sessionRef: null,
      fingerprint: 'fp-1',
    },
    prompt: 'Produce the summary artifact.',
    contextRefs: [snapA.id],
    requiredCapabilities: ['execution.streaming'],
    use: {
      trigger: 'user',
      execution: 'headless',
      authentication: 'none',
      billing: 'local',
      integration: 'personal',
      distribution: 'private',
      purpose: 'agent-task',
    },
    conversation: projected.conversation,
  };
  const activation: ConnectActivation = {
    schemaVersion: 'activation/v1',
    id: 'act-1',
    connectorId: 'codex-acp',
    kind: 'manual',
    transport: 'fixture',
    protocol: 'fixture/v1',
    ownership: 'borrowed',
    lifecycle: 'one-shot',
  };

  const started = await connect.dispatchAndStart({
    branchId: branchA.id,
    invocation,
    activation,
    recordDispatchNode: true,
    targetSurfaceId: surfaceA.id,
  });

  // Stream pauses at approval_required.
  const stream1 = await connect.consumeRunStream(started.run.id, {
    recordLifecycleNodes: true,
    onSurfaceProjection: (evt) =>
      evt.kind === 'text_delta' ? { statePatch: { progress: 50 } } : null,
  });
  assert.equal(stream1.stopReason, 'awaiting_approval');

  // Submit approval decision (still awaiting_approval until Connect stream acknowledges it).
  await connect.submitApprovalDecision(started.run.id, 'apr-1', 'approve');
  assert.equal(runtime.getState().runs[started.run.id].status, 'awaiting_approval');

  // User edits surface locally while run is paused -> future run projection will be rejected (INV-06).
  runtime.mutateSurface({
    branchId: branchA.id,
    surfaceId: surfaceA.id,
    statePatch: { userLocked: true },
    actor: user,
  });

  // Stream resumes, acknowledges approval, then drops -> disconnected.
  const stream2 = await connect.consumeRunStream(started.run.id, {
    recordLifecycleNodes: true,
  });
  assert.equal(stream2.stopReason, 'disconnected');

  // Reconcile and finish stream (late surface projection gets cleanly rejected via INV-06).
  const reconciled = await connect.reconcileRun(started.run.id);
  assert.equal(reconciled.status, 'running');

  const stream3 = await connect.consumeRunStream(started.run.id, {
    recordLifecycleNodes: true,
    onSurfaceProjection: (evt) =>
      evt.kind === 'artifact' ? { statePatch: { progress: 100 } } : null,
  });
  assert.equal(stream3.stopReason, 'terminal');
  assert.equal(stream3.run.status, 'completed');
  assert.equal(stream3.artifactsAttached, 1);
  assert.equal(stream3.rejectedSurfaceUpdates.length, 1);
  assert.equal(stream3.rejectedSurfaceUpdates[0].code, 'STALE_SURFACE_UPDATE');

  await connect.releaseRun(started.run.id);
  assert.equal(released, true);

  // 4. Close SQLite, reopen from disk, verify exact state & zero bridge calls on replay (INV-09).
  const expectedGraph = runtime.getState();
  unsubStore();
  store.close();

  const callsBeforeReplay = portCalls;
  store = openEventStore(dbPath);
  const reloaded = store.loadGraph(expectedGraph.id, { verifyReplay: true });
  assert.ok(reloaded !== null);
  assert.equal(canonicalJson(reloaded), canonicalJson(expectedGraph));
  assert.equal(portCalls, callsBeforeReplay);
  store.close();
  rmSync(workDir, { recursive: true, force: true });

  console.log(
    JSON.stringify(
      {
        status: 'OK',
        registryCandidateEligible: candidateCheck.eligible,
        registryQualifiedEligible: qualifiedCheck.eligible,
        projectedHistoryPairs: (projected.conversation.history?.length ?? 0) / 2,
        finalRunStatus: stream3.run.status,
        artifactsAttached: stream3.artifactsAttached,
        rejectedStaleSurfaceUpdates: stream3.rejectedSurfaceUpdates.length,
        sqliteReloadMatched: canonicalJson(reloaded) === canonicalJson(expectedGraph),
        bridgeCallsDuringSqliteReplay: portCalls - callsBeforeReplay,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
