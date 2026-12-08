import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  InteractionRuntime,
  createPlaygroundServer,
  explorePassage,
  projectContextSnapshotToConversation,
  projectPlayground,
  seedPlaygroundDocument,
  type PlaygroundAsset,
} from '../src/index.ts';

const reader = { kind: 'user' as const, id: 'playground-reader' };
const assets: Record<string, PlaygroundAsset> = {
  '/': { body: '<!doctype html><title>fixture</title>', contentType: 'text/html; charset=utf-8' },
};

function openDocument() {
  const runtime = InteractionRuntime.create({
    graphId: 'playground-test',
    title: 'Document',
    goal: 'Keep two passage contexts apart',
    actor: reader,
  });
  const seeded = seedPlaygroundDocument(runtime, reader);
  return { runtime, ...seeded };
}

function passageContext(runtime: InteractionRuntime, branchId: string, otherBranchId: string): string {
  const snapshot = runtime.captureContextSnapshot({ branchId });
  assert.equal(snapshot.excludedSiblingBranchIds.includes(otherBranchId), true);
  const graph = runtime.getState();
  const projected = projectContextSnapshotToConversation(graph, snapshot);
  return (projected.conversation.history ?? []).map((message) => message.content).join('\n');
}

test('two passages stay readable together and do not share a context', () => {
  const { runtime, branchId, surfaceId } = openDocument();
  const before = structuredClone(runtime.getState().surfaces[surfaceId].state.paragraphs);
  const first = explorePassage(runtime, { documentBranchId: branchId, documentSurfaceId: surfaceId, paragraphId: 'passage-fil', actor: reader });
  const second = explorePassage(runtime, { documentBranchId: branchId, documentSurfaceId: surfaceId, paragraphId: 'passage-deux', actor: reader });
  assert.deepEqual(runtime.getState().surfaces[surfaceId].state.paragraphs, before);
  assert.equal(second.view.paragraphs.length, 3);
  assert.equal(second.view.results.length, 2);
  assert.equal(second.view.results.every((result) => result.text.includes('sans le remplacer')), true);
  assert.notEqual(first.resultSurfaceId, surfaceId);
  assert.notEqual(second.resultSurfaceId, surfaceId);
  assert.notEqual(first.resultSurfaceId, second.resultSurfaceId);
  const firstContext = passageContext(runtime, first.branchId, second.branchId);
  const secondContext = passageContext(runtime, second.branchId, first.branchId);
  assert.match(firstContext, /seul fil/);
  assert.doesNotMatch(firstContext, /sans se mélanger/);
  assert.match(secondContext, /sans se mélanger/);
  assert.doesNotMatch(secondContext, /seul fil/);
  const encoded = JSON.stringify(projectPlayground(runtime.getState(), surfaceId));
  assert.equal(encoded.includes('branch'), false);
});

test('the playground page explores two passages without rewriting the document', async () => {
  const { runtime, branchId, surfaceId } = openDocument();
  const before = structuredClone(runtime.getState().surfaces[surfaceId].state.paragraphs);
  const server = createPlaygroundServer({ runtime, documentBranchId: branchId, documentSurfaceId: surfaceId, assets, actor: reader });
  const port = await server.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const post = (id: string) => fetch(`${base}/api/paragraphs/${id}/explore`, {
    method: 'POST',
    headers: { origin: base, 'x-iui-playground': '1', 'content-type': 'application/json', accept: 'application/json' },
    body: '{}',
  });
  try {
    const opened = await fetch(`${base}/api/document`);
    assert.equal((await opened.json()).paragraphs.length, 3);
    const one = await post('passage-fil');
    const two = await post('passage-deux');
    assert.equal(one.status, 200);
    assert.equal(two.status, 200);
    const view = await two.json();
    assert.equal(view.results.length, 2);
    assert.equal(JSON.stringify(view).includes('branch'), false);
    assert.deepEqual(runtime.getState().surfaces[surfaceId].state.paragraphs, before);
    const missing = await post('absent');
    assert.equal(missing.status, 404);
  } finally {
    await server.close();
  }
});

test('the playground client keeps the passage text separate from its result', () => {
  const html = readFileSync(new URL('../playground/index.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../playground/app.js', import.meta.url), 'utf8');
  assert.equal(js.includes('branch'), false);
  for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) {
    assert.equal(js.includes(sink), false, js);
  }
  assert.equal(/https?:\/\//.test(js), false);
  assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false);
  assert.match(js, /class: 'reading'/);
  assert.match(js, /class: 'result'/);
});
