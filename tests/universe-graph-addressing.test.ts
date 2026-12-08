import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentUniverse,
  createExplorerServer,
  openEventStore,
  type ExplorerAsset,
} from '../src/index.ts';

const human = { kind: 'user' as const, id: 'address-human' };
const assets: Record<string, ExplorerAsset> = {
  '/': { body: '<!doctype html><title>fixture</title>', contentType: 'text/html; charset=utf-8' },
};

test('graph branches, chat turns and artifacts become addressable and survive restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui10-address-'));
  const dbPath = join(dir, 'universe.sqlite');
  const store = openEventStore(dbPath);
  const universe = new AgentUniverse({ store });
  const workspace = universe.createWorkspace({ id: 'address-workspace', title: 'Addressable graph', goal: 'Follow graph objects', actor: human });
  const runtime = universe.runtimeFor(workspace.id);
  const graph = runtime.getState();
  const root = universe.objects.get(graph.defaultBranchId);
  assert.equal(root?.type, 'branch');
  assert.equal(root?.data.name, graph.branches[graph.defaultBranchId].name);
  assert.equal(root?.revision, graph.branches[graph.defaultBranchId].revision);

  const created = runtime.createBranch({ branchId: 'address-branch', name: 'Second exploration', fromNodeId: graph.rootNodeId, actor: human });
  runtime.recordInteraction({ branchId: created.id, payload: { kind: 'system_note', message: 'not a conversation' }, actor: human });
  assert.equal(universe.objects.has('conversation:address-branch'), false);
  const turn = runtime.recordInteraction({
    branchId: created.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'Compare the two explorations' },
    actor: human,
  });
  const artifact = runtime.attachArtifact({
    branchId: created.id,
    artifactId: 'address-artifact',
    artifactKind: 'document',
    title: 'Comparison note',
    mediaType: 'text/plain',
    contentRef: 'blob://comparison.txt',
    origin: 'local-interaction',
    actor: human,
  });
  const sibling = runtime.createBranch({ branchId: 'address-sibling', name: 'Sibling', fromNodeId: graph.rootNodeId, actor: human });
  const left = runtime.recordInteraction({ branchId: created.id, payload: { kind: 'system_note', message: 'left' }, actor: human });
  const right = runtime.recordInteraction({ branchId: sibling.id, payload: { kind: 'system_note', message: 'right' }, actor: human });
  const converged = runtime.convergeBranches({
    createTargetBranch: { name: 'Merged' },
    sourceBranchIds: [created.id, sibling.id],
    sourceNodeIds: [left.id, right.id],
    strategy: 'comparison',
    summary: 'Keep both lines',
    actor: human,
  });

  assert.equal(universe.objects.get(created.id)?.type, 'branch');
  assert.equal(universe.objects.get(created.id)?.revision, runtime.getState().branches[created.id].revision);
  assert.equal(universe.objects.get(created.id)?.data.status, 'active');
  assert.deepEqual(universe.objects.get('conversation:address-branch')?.data.chatTurnNodeIds, [turn.id]);
  assert.equal(universe.objects.get(artifact.id)?.type, 'artifact');
  assert.equal(universe.objects.get(artifact.id)?.data.title, 'Comparison note');
  assert.equal(universe.objects.get(converged.targetBranch.id)?.type, 'branch');
  assert.equal(universe.objects.get(converged.targetBranch.id)?.data.name, 'Merged');
  store.close();

  const restoredStore = openEventStore(dbPath);
  try {
    const restored = AgentUniverse.restore(restoredStore);
    const restoredGraph = restored.getGraph(workspace.id);
    assert.equal(restored.objects.get(created.id)?.revision, restoredGraph.branches[created.id].revision);
    assert.deepEqual(restored.objects.get('conversation:address-branch')?.data.chatTurnNodeIds, [turn.id]);
    assert.equal(restored.objects.get(artifact.id)?.authority.branchId, created.id);
    assert.equal(restored.objects.get(converged.targetBranch.id)?.data.name, 'Merged');
    assert.equal(restored.objects.has('conversation:address-sibling'), false);
  } finally {
    restoredStore.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an Explorer branch command is projected read-only and POST /api/universe stays refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui10-explorer-'));
  const store = openEventStore(join(dir, 'universe.sqlite'));
  const universe = new AgentUniverse({ store });
  const workspace = universe.createWorkspace({ id: 'explorer-address-workspace', title: 'Explorer', goal: 'Project a branch', actor: human });
  const runtime = universe.runtimeFor(workspace.id);
  const explorer = createExplorerServer({ runtime, universe, assets, mode: 'test' });
  const port = await explorer.listen(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const created = await fetch(`${base}/api/branches`, {
      method: 'POST',
      headers: { origin: base, 'x-iui-explorer': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'From Explorer', fromNodeId: runtime.getState().rootNodeId }),
    });
    assert.equal(created.status, 200);
    const branchId = (await created.json()).branch.id as string;
    const denied = await fetch(`${base}/api/universe`, {
      method: 'POST',
      headers: { origin: base, 'x-iui-explorer': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'create' }),
    });
    assert.equal(denied.status, 405);
    const projection = await (await fetch(`${base}/api/universe`)).json();
    const projected = projection.objects.find((object: { id: string }) => object.id === branchId);
    assert.equal(projected.type, 'branch');
    assert.equal(projected.label, 'From Explorer');
    assert.equal(projected.revision, runtime.getState().branches[branchId].revision);
    assert.equal(JSON.stringify(projection).includes('"x"'), false);
  } finally {
    await explorer.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
