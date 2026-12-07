import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InferenceUIError,
  InteractionRuntime,
  createConnectBridge,
  projectContextSnapshotToConversation,
  type ConnectActivation,
  type ConnectEvent,
  type ConnectExecutionPort,
  type ConnectInvocation,
  type ConnectReceipt,
} from '../src/index.ts';

function makeClock() {
  let n = 0;
  return () => {
    n += 1;
    return new Date(Date.UTC(2026, 11, 7, 19, 10, n)).toISOString();
  };
}

const user = { kind: 'user' as const, id: 'thomas' };
const agent = { kind: 'agent' as const, id: 'assistant' };

function makeInvocation(id: string): ConnectInvocation {
  return {
    schemaVersion: 'invocation/v1',
    id,
    binding: {
      schemaVersion: 'execution-binding/v1',
      id: `bind-${id}`,
      consumerRef: 'ui-test',
      connectorId: 'fixture-connect',
      activationId: 'act-1',
      engineId: 'fixture',
      modelId: 'fixture-model',
      accountRef: null,
      profileRef: 'prof-1',
      workspaceRef: null,
      sessionRef: null,
      fingerprint: 'fp-1',
    },
    prompt: 'Current prompt',
    contextRefs: [],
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
  };
}

const activation: ConnectActivation = {
  schemaVersion: 'activation/v1',
  id: 'act-1',
  connectorId: 'fixture-connect',
  kind: 'manual',
  transport: 'fixture',
  protocol: 'fixture/v1',
  ownership: 'borrowed',
  lifecycle: 'one-shot',
};

test('projectContextSnapshotToConversation enforces INV-01 isolation, alternating pairs, NUL rejection, and IC-3C2 caps', () => {
  const rt = InteractionRuntime.create({
    title: 'Context Projection',
    goal: 'Project branch-isolated conversation context',
    actor: user,
    now: makeClock(),
  });
  const root = rt.getState().rootNodeId;
  const branchA = rt.createBranch({ name: 'A', fromNodeId: root, actor: user });
  const branchB = rt.createBranch({ name: 'B', fromNodeId: root, actor: user });

  const u1 = rt.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'Q1' },
    actor: user,
  });
  const a1 = rt.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'chat_turn', role: 'assistant', content: 'A1' },
    actor: agent,
  });
  const u2 = rt.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'Q2-very-long-payload' },
    actor: user,
  });
  const a2 = rt.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'chat_turn', role: 'assistant', content: 'A2-very-long-payload' },
    actor: agent,
  });
  // Unpaired trailing user turn should be dropped from history.
  const u3Unpaired = rt.recordInteraction({
    branchId: branchA.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'Unpaired' },
    actor: user,
  });

  // Sibling branch secret must never appear.
  rt.recordInteraction({
    branchId: branchB.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'SIBLING_SECRET' },
    actor: user,
  });

  const snapA = rt.captureContextSnapshot({ branchId: branchA.id });
  const full = projectContextSnapshotToConversation(rt.getState(), snapA, {
    system: 'Sys',
    currentPrompt: 'Now',
  });
  assert.deepEqual(full.conversation.history, [
    { role: 'user', content: 'Q1' },
    { role: 'assistant', content: 'A1' },
    { role: 'user', content: 'Q2-very-long-payload' },
    { role: 'assistant', content: 'A2-very-long-payload' },
  ]);
  assert.deepEqual(full.includedNodeIds, [u1.id, a1.id, u2.id, a2.id]);
  assert.ok(full.droppedNodeIds.includes(u3Unpaired.id));

  // Byte cap truncates oldest pair explicitly.
  const capped = projectContextSnapshotToConversation(rt.getState(), snapA, {
    system: 'Sys',
    currentPrompt: 'Now',
    maxTotalUtf8Bytes: 48,
  });
  assert.equal(capped.truncatedByByteLimit, true);
  assert.deepEqual(capped.conversation.history, [
    { role: 'user', content: 'Q2-very-long-payload' },
    { role: 'assistant', content: 'A2-very-long-payload' },
  ]);

  // NUL in prompt rejected.
  assert.throws(
    () =>
      projectContextSnapshotToConversation(rt.getState(), snapA, {
        currentPrompt: 'bad\0prompt',
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );
});

test('ConnectBridge handles start, streaming, approval without local fabrication, artifact, INV-06 rejection, disconnect/reconcile, release, and INV-09 replay', async () => {
  const rt = InteractionRuntime.create({
    title: 'Connect Bridge Lifecycle',
    goal: 'Exercise ConnectExecutionPort lifecycle',
    actor: user,
    now: makeClock(),
  });
  const branchId = rt.getState().defaultBranchId;
  const surface = rt.createSurface({
    branchId,
    surfaceKind: 'view',
    title: 'Live Output Surface',
    descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { v: 1 } },
    initialState: { text: '' },
    actor: user,
  });

  let streamCall = 0;
  let portInvocations = 0;
  let releasedId: string | null = null;

  const port: ConnectExecutionPort = {
    async start(req): Promise<ConnectReceipt> {
      portInvocations += 1;
      return {
        schemaVersion: 'execution-receipt/v1',
        executionId: req.id,
        bindingId: req.binding.id,
        policyId: 'pol-1',
        requestedModel: 'fixture-model',
        servedModel: 'fixture-model',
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
        bindingId: 'bind-exec-1',
        policyId: 'pol-1',
        requestedModel: 'fixture-model',
        servedModel: 'fixture-model',
        nativeSessionRef: null,
        nativeTurnRef: 'turn-1',
        state: 'running',
        lastSequence: 2,
        artifactRefs: [],
      };
    },
    async *stream(executionId): AsyncIterable<ConnectEvent> {
      portInvocations += 1;
      streamCall += 1;
      if (streamCall === 1) {
        yield {
          schemaVersion: 'execution-event/v1',
          executionId,
          seq: 3,
          at: '2026-12-07T19:11:00Z',
          kind: 'text_delta',
          text: 'Hello ',
        };
        yield {
          schemaVersion: 'execution-event/v1',
          executionId,
          seq: 4,
          at: '2026-12-07T19:11:01Z',
          kind: 'approval_required',
          approval: {
            schemaVersion: 'approval/v1',
            id: 'apr-1',
            executionId,
            nativeRequestRef: 'n-apr-1',
            description: 'Emit artifact',
            expiresAt: '2026-12-08T00:00:00Z',
            options: ['approve', 'reject'],
          },
        };
        return;
      }
      if (streamCall === 2) {
        yield {
          schemaVersion: 'execution-event/v1',
          executionId,
          seq: 5,
          at: '2026-12-07T19:11:02Z',
          kind: 'approval_decided',
          approvalId: 'apr-1',
          decision: 'approve',
        };
        // Premature end -> bridge records disconnected (not cancelled).
        return;
      }
      yield {
        schemaVersion: 'execution-event/v1',
        executionId,
        seq: 8,
        at: '2026-12-07T19:11:04Z',
        kind: 'artifact',
        artifact: {
          schemaVersion: 'artifact/v1',
          id: 'art-1',
          executionId,
          nativeTurnRef: 'turn-1',
          mediaType: 'text/plain',
          bytes: 11,
          sha256: 'c'.repeat(64),
          origin: 'native-event',
          attribution: 'verified',
          contentRef: 'blob://art-1',
        },
      };
      yield {
        schemaVersion: 'execution-event/v1',
        executionId,
        seq: 9,
        at: '2026-12-07T19:11:05Z',
        kind: 'completed',
        result: {
          servedModel: 'fixture-model',
          finishReason: 'stop',
          usage: {},
          reasoningTraceObserved: false,
        },
      };
    },
    async decide(executionId) {
      portInvocations += 1;
      return {
        schemaVersion: 'execution-receipt/v1',
        executionId,
        bindingId: 'bind-exec-1',
        policyId: 'pol-1',
        requestedModel: 'fixture-model',
        servedModel: 'fixture-model',
        nativeSessionRef: null,
        nativeTurnRef: 'turn-1',
        state: 'awaiting_approval',
        lastSequence: 4,
        artifactRefs: [],
      };
    },
    async interrupt(executionId) {
      portInvocations += 1;
      return this.status(executionId);
    },
    async reconcile(executionId) {
      portInvocations += 1;
      return {
        schemaVersion: 'execution-receipt/v1',
        executionId,
        bindingId: 'bind-exec-1',
        policyId: 'pol-1',
        requestedModel: 'fixture-model',
        servedModel: 'fixture-model',
        nativeSessionRef: null,
        nativeTurnRef: 'turn-1',
        state: 'running',
        lastSequence: 6,
        artifactRefs: [],
      };
    },
    async release(executionId) {
      portInvocations += 1;
      releasedId = executionId;
    },
  };

  const bridge = createConnectBridge(rt, port);
  const { run } = await bridge.dispatchAndStart({
    branchId,
    invocation: makeInvocation('exec-1'),
    activation,
    recordDispatchNode: true,
    targetSurfaceId: surface.id,
  });
  assert.equal(run.status, 'running');
  assert.equal(run.lastExecutionSeq, 2);

  // Cannot release non-terminal run.
  await assert.rejects(
    () => bridge.releaseRun(run.id),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INVALID_RUN_TRANSITION',
  );

  const s1 = await bridge.consumeRunStream(run.id, {
    recordLifecycleNodes: true,
    onSurfaceProjection: (evt) =>
      evt.kind === 'text_delta' ? { statePatch: { text: evt.text } } : null,
  });
  assert.equal(s1.stopReason, 'awaiting_approval');
  assert.equal(rt.getState().surfaces[surface.id].state.text, 'Hello ');

  // Approval submission must NOT locally fabricate `approval_decided`.
  await bridge.submitApprovalDecision(run.id, 'apr-1', 'approve');
  assert.equal(rt.getState().runs[run.id].status, 'awaiting_approval');

  // Local user surface mutation bumps revision -> later run surface update rejected (INV-06).
  rt.mutateSurface({
    branchId,
    surfaceId: surface.id,
    statePatch: { locked: true },
    actor: user,
  });

  // Resumed stream acknowledges approval_decided then drops -> disconnected.
  const s2 = await bridge.consumeRunStream(run.id);
  assert.equal(s2.stopReason, 'disconnected');

  // requestInterrupt from disconnected rejected; reconcile recovers running.
  await assert.rejects(
    () => bridge.requestInterrupt(run.id),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INVALID_RUN_TRANSITION',
  );
  const reconciled = await bridge.reconcileRun(run.id);
  assert.equal(reconciled.status, 'running');

  // Final stream attaches artifact, catches stale surface update (INV-06), completes.
  const s3 = await bridge.consumeRunStream(run.id, {
    onSurfaceProjection: (evt) =>
      evt.kind === 'artifact' ? { statePatch: { text: 'stale-overwrite' } } : null,
  });
  assert.equal(s3.stopReason, 'terminal');
  assert.equal(s3.run.status, 'completed');
  assert.equal(s3.artifactsAttached, 1);
  assert.equal(s3.rejectedSurfaceUpdates.length, 1);
  assert.equal(s3.rejectedSurfaceUpdates[0].code, 'STALE_SURFACE_UPDATE');
  assert.equal(rt.getState().surfaces[surface.id].state.text, 'Hello ');

  await bridge.releaseRun(run.id);
  assert.equal(releasedId, 'exec-1');

  // INV-09: replay calls zero port methods.
  const callsBeforeReplay = portInvocations;
  const replayed = rt.replay();
  assert.equal(portInvocations, callsBeforeReplay);
  assert.equal(replayed.runs[run.id].status, 'completed');
});

test('ConnectBridge requestInterrupt does not fabricate cancelled locally', async () => {
  const rt = InteractionRuntime.create({
    title: 'Interrupt Non-Fabrication',
    goal: 'Verify interrupt awaits remote acknowledgement',
    actor: user,
    now: makeClock(),
  });
  const branchId = rt.getState().defaultBranchId;

  const port: ConnectExecutionPort = {
    async start(req): Promise<ConnectReceipt> {
      return {
        schemaVersion: 'execution-receipt/v1',
        executionId: req.id,
        bindingId: req.binding.id,
        policyId: 'pol-1',
        requestedModel: 'fixture-model',
        servedModel: 'fixture-model',
        nativeSessionRef: null,
        nativeTurnRef: null,
        state: 'running',
        lastSequence: 2,
        artifactRefs: [],
      };
    },
    status(executionId): ConnectReceipt {
      return {
        schemaVersion: 'execution-receipt/v1',
        executionId,
        bindingId: 'bind-exec-int',
        policyId: 'pol-1',
        requestedModel: 'fixture-model',
        servedModel: 'fixture-model',
        nativeSessionRef: null,
        nativeTurnRef: null,
        state: 'running',
        lastSequence: 2,
        artifactRefs: [],
      };
    },
    async *stream() {},
    async decide(executionId) {
      return this.status(executionId);
    },
    async interrupt(executionId) {
      return this.status(executionId);
    },
    async reconcile(executionId) {
      return this.status(executionId);
    },
    async release() {},
  };

  const bridge = createConnectBridge(rt, port);
  const { run } = await bridge.dispatchAndStart({
    branchId,
    invocation: makeInvocation('exec-int'),
    activation,
  });
  await bridge.requestInterrupt(run.id);
  assert.equal(rt.getState().runs[run.id].status, 'running');
});
