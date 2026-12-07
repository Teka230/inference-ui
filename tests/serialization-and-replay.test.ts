import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InteractionRuntime,
  canonicalJson,
  replayEvents,
  restoreGraph,
  serializeGraph,
} from '../src/index.ts';

function makeClock() {
  let n = 0;
  return () => {
    n += 1;
    return new Date(Date.UTC(2026, 11, 7, 16, 0, n)).toISOString();
  };
}

test('serializeGraph and restoreGraph round-trip preserves state, snapshots, and provenance', () => {
  const user = { kind: 'user' as const, id: 'thomas' };
  const rt = InteractionRuntime.create({
    title: 'Persistence Round-Trip',
    goal: 'Verify lossless serialize/restore',
    actor: user,
    now: makeClock(),
  });
  const root = rt.getState().rootNodeId;
  const b1 = rt.createBranch({ name: 'design', fromNodeId: root, actor: user });
  const surf = rt.createSurface({
    branchId: b1.id,
    surfaceKind: 'a2ui',
    title: 'Layout',
    descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { cols: 2 } },
    actor: user,
  });
  rt.mutateSurface({
    branchId: b1.id,
    surfaceId: surf.id,
    statePatch: { selected: 'left' },
    recordNode: true,
    actor: user,
  });
  rt.captureContextSnapshot({ branchId: b1.id, persist: true });

  const original = rt.getState();
  const payload = serializeGraph(original);
  const restored = restoreGraph(payload, { verifyReplay: true });

  assert.equal(canonicalJson(restored), canonicalJson(original));

  const hydrated = InteractionRuntime.fromSerialized(payload, { now: makeClock() });
  assert.equal(canonicalJson(hydrated.getState()), canonicalJson(original));
});

test('INV-09: replay is deterministic and triggers zero external side effects or subscriber notifications', () => {
  const user = { kind: 'user' as const, id: 'thomas' };
  const bridge = { kind: 'runtime' as const, id: 'connect' };

  let externalExecutions = 0;
  const simulateExternalRun = (rt: InteractionRuntime, branchId: string) => {
    externalExecutions += 1;
    const run = rt.registerInferenceRun({
      branchId,
      executionId: `exec-${externalExecutions}`,
      actor: bridge,
    });
    rt.applyRunEvent({ runId: run.id, executionSeq: 1, status: 'authorizing', actor: bridge });
    rt.applyRunEvent({ runId: run.id, executionSeq: 2, status: 'running', actor: bridge });
    rt.applyRunEvent({
      runId: run.id,
      executionSeq: 3,
      status: 'completed',
      textDelta: 'done',
      actor: bridge,
    });
  };

  const rt = InteractionRuntime.create({
    title: 'Replay Determinism',
    goal: 'Ensure replay never re-runs inference or notifies listeners',
    actor: user,
    now: makeClock(),
  });
  const branchId = rt.getState().defaultBranchId;
  simulateExternalRun(rt, branchId);
  assert.equal(externalExecutions, 1);

  let listenerCallsDuringReplay = 0;
  rt.subscribe(() => {
    listenerCallsDuringReplay += 1;
  });

  const expectedCanonical = canonicalJson(rt.getState());
  const replay1 = rt.replay();
  const replay2 = replayEvents(rt.getState().events);

  assert.equal(externalExecutions, 1);
  assert.equal(listenerCallsDuringReplay, 0);
  assert.equal(canonicalJson(replay1), expectedCanonical);
  assert.equal(canonicalJson(replay2), expectedCanonical);
});
