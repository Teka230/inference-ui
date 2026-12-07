import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InferenceUIError,
  InteractionRuntime,
  canonicalJson,
  projectBranchWorkspace,
  projectGraph,
  projectToReactFlow,
} from '../src/index.ts';

function makeClock() {
  let n = 0;
  return () => {
    n += 1;
    return new Date(Date.UTC(2026, 11, 7, 20, 0, n)).toISOString();
  };
}

const user = { kind: 'user' as const, id: 'thomas' };

function buildExploration() {
  const rt = InteractionRuntime.create({
    title: 'Projection fixture',
    goal: 'Exercise the DAG projection',
    actor: user,
    now: makeClock(),
  });
  const root = rt.getState().rootNodeId;
  const a = rt.createBranch({ name: 'alpha', fromNodeId: root, actor: user });
  const b = rt.createBranch({ name: 'beta', fromNodeId: root, actor: user });
  const a1 = rt.recordInteraction({
    branchId: a.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'Alpha question' },
    actor: user,
  });
  const surfaceA = rt.createSurface({
    branchId: a.id,
    surfaceKind: 'panel',
    title: 'Alpha panel',
    descriptor: { mode: 'component-based', componentId: 'Panel', props: {} },
    actor: user,
  });
  const artifactA = rt.attachArtifact({
    branchId: a.id,
    artifactKind: 'document',
    title: 'Alpha doc',
    mediaType: 'text/plain',
    contentRef: 'blob://alpha',
    origin: 'local-interaction',
    actor: user,
  });
  const b1 = rt.recordInteraction({
    branchId: b.id,
    payload: { kind: 'system_note', message: 'Beta note' },
    actor: user,
  });
  return { rt, root, a, b, a1, b1, surfaceA, artifactA };
}

test('projectGraph is deterministic, pure, and separates causal edges from informational ones', () => {
  const { rt, a1, b1 } = buildExploration();
  const merged = rt.convergeBranches({
    createTargetBranch: { name: 'merged' },
    sourceBranchIds: [],
    sourceNodeIds: [a1.id, b1.id],
    strategy: 'synthesis',
    summary: 'Merge alpha and beta',
    actor: user,
  });
  const graph = rt.getState();
  const before = canonicalJson(graph);

  const p1 = projectGraph(graph);
  const p2 = projectGraph(graph);
  assert.equal(canonicalJson(p1), canonicalJson(p2));
  assert.equal(canonicalJson(graph), before, 'projection must not mutate the source graph');

  assert.equal(p1.schemaVersion, 'graph-projection/v1');
  assert.equal(p1.lanes[0].branchId, graph.defaultBranchId);
  assert.deepEqual(p1.lanes.map((l) => l.laneIndex), [0, 1, 2, 3]);

  assert.ok(p1.edges.every((e) => e.source !== e.target), 'fork markers (self edges) are not projected');
  const convergenceEdges = p1.edges.filter((e) => e.kind === 'convergence_input');
  assert.equal(convergenceEdges.length, 2);
  assert.ok(convergenceEdges.every((e) => e.causal && e.animated));
  assert.ok(p1.edges.filter((e) => !e.causal).every((e) => e.kind === 'reference'));

  const nodeById = new Map(p1.nodes.map((n) => [n.id, n]));
  const convergenceNode = nodeById.get(merged.convergenceNode.id)!;
  assert.ok(convergenceNode.depth > nodeById.get(a1.id)!.depth);
  assert.ok(convergenceNode.depth > nodeById.get(b1.id)!.depth);
  assert.equal(convergenceNode.position.x, convergenceNode.depth * 170);
  assert.equal(p1.stats.chatTurns, 1);
});

test('projectBranchWorkspace exposes isolation (INV-01) and never leaks sibling objects', () => {
  const { rt, a, b, surfaceA, artifactA } = buildExploration();
  const graph = rt.getState();

  const wsB = projectBranchWorkspace(graph, b.id);
  assert.deepEqual(wsB.isolation.excludedSiblingBranchIds, [a.id]);
  assert.equal(wsB.surfaces.length, 0);
  assert.equal(wsB.artifacts.length, 0);
  assert.ok(!JSON.stringify(wsB).includes(surfaceA.id));
  assert.ok(!JSON.stringify(wsB).includes(artifactA.id));

  const wsA = projectBranchWorkspace(graph, a.id);
  assert.deepEqual(wsA.surfaces.map((s) => s.id), [surfaceA.id]);
  assert.deepEqual(wsA.artifacts.map((x) => x.id), [artifactA.id]);
  assert.ok(wsA.timeline.length >= 1);
  assert.equal(wsA.lane.nativeSessionMode, 'none');

  // Workspace data is cloned: mutating the view cannot corrupt the graph.
  (wsA.surfaces[0] as { title: string }).title = 'TAMPERED';
  assert.equal(graph.surfaces[surfaceA.id].title, 'Alpha panel');

  assert.throws(
    () => projectBranchWorkspace(graph, 'missing-branch'),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'INVALID_REFERENCE',
  );
});

test('projectToReactFlow maps the projection to nodes/edges without any framework dependency', () => {
  const { rt } = buildExploration();
  const projection = projectGraph(rt.getState());
  const flow = projectToReactFlow(projection);

  assert.equal(flow.nodes.length, projection.nodes.length);
  assert.equal(flow.edges.length, projection.edges.length);
  assert.equal(new Set(flow.edges.map((e) => e.id)).size, flow.edges.length);
  for (const node of flow.nodes) {
    assert.equal(typeof node.position.x, 'number');
    assert.equal(typeof node.position.y, 'number');
    assert.equal(typeof node.data.label, 'string');
  }
});

test('core contracts carry no layout or viewport state (projection-only coordinates)', () => {
  const { rt } = buildExploration();
  const serialized = JSON.stringify(rt.getState());
  assert.ok(!/"position"/.test(serialized));
  assert.ok(!/"viewport"/.test(serialized));
});
