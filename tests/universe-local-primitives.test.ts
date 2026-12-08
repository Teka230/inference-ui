import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentUniverse, openEventStore } from '../src/index.ts';

const human = { kind: 'user' as const, id: 'human-local-primitives' };
const agent = { kind: 'agent' as const, id: 'agent-local-primitives' };

test('IUI-7 effects restore across two processes without replay notifications or external invocation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui7-two-process-'));
  const dbPath = join(dir, 'universe.sqlite');
  const example = fileURLToPath(new URL('../examples/iui-7-local-primitives.ts', import.meta.url));
  const run = (phase: 'seed' | 'restore') => spawnSync(process.execPath, ['--experimental-strip-types', example], {
    encoding: 'utf8', env: { ...process.env, IUI_7_DB: dbPath, IUI_7_PHASE: phase },
  });
  try {
    const seed = run('seed');
    assert.equal(seed.status, 0, `${seed.stdout}\n${seed.stderr}`);
    assert.match(seed.stdout, /stored a typed link/);
    const restore = run('restore');
    assert.equal(restore.status, 0, `${restore.stdout}\n${restore.stderr}`);
    assert.match(restore.stdout, /restored all effects silently/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('agent composition and subscription require a matching active non-manual grant; connect and remove need human authorization', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui7-authority-'));
  const store = openEventStore(join(dir, 'universe.sqlite'));
  try {
    const universe = new AgentUniverse({ store });
    const { id: workspaceId } = universe.createWorkspace({ id: 'authority-workspace', title: 'Authority', goal: 'Gate local effects', actor: human });
    const branch = universe.createBranch(workspaceId, { id: 'authority-branch', name: 'A', actor: human });
    const a = universe.createSurface(workspaceId, branch.id, { actor: human, title: 'A', kind: 'panel', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: {} } }).value!;
    const b = universe.createSurface(workspaceId, branch.id, { actor: human, title: 'B', kind: 'panel', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: {} } }).value!;
    const canvas = universe.createCanvas(workspaceId, human, 'authority-canvas');
    assert.equal(universe.compose({ actor: agent, canvasId: canvas.id, surfaceIds: [a.id], expectedRevision: canvas.revision }).code, 'AUTHORITY_DENIED');
    assert.equal(universe.subscribeDurable({ actor: agent, objectId: canvas.id, expectedRevision: canvas.revision, correlationId: 'without-grant' }).code, 'AUTHORITY_DENIED');
    universe.grant({ id: 'compose-grant', actorId: agent.id, objectId: canvas.id, actions: ['compose'], scope: 'canvas', mode: 'manual', grantedBy: human });
    universe.grant({ id: 'subscribe-grant', actorId: agent.id, objectId: canvas.id, actions: ['subscribe'], scope: 'canvas', mode: 'shared', grantedBy: human });
    const manualRevision = universe.objects.get(canvas.id)!.revision;
    assert.equal(universe.compose({ actor: agent, canvasId: canvas.id, surfaceIds: [a.id], expectedRevision: manualRevision }).status, 'proposed');
    assert.equal(universe.localProposals.size, 1);
    assert.equal(universe.subscribeDurable({ actor: agent, objectId: canvas.id, expectedRevision: universe.objects.get(canvas.id)!.revision, correlationId: 'with-grant', id: 'authority-sub' }).status, 'applied');
    universe.grant({ id: 'compose-shared-grant', actorId: agent.id, objectId: canvas.id, actions: ['compose'], scope: 'canvas', mode: 'shared', grantedBy: human });
    const composed = universe.compose({ actor: agent, canvasId: canvas.id, surfaceIds: [a.id], expectedRevision: universe.objects.get(canvas.id)!.revision });
    assert.equal(composed.status, 'applied');
    const updatedA = universe.objects.get(a.id)!; const updatedB = universe.objects.get(b.id)!;
    assert.equal(universe.connect({ actor: agent, fromId: a.id, toId: b.id, type: 'related', expectedFromRevision: updatedA.revision, expectedToRevision: updatedB.revision }).code, 'HUMAN_DECISION_REQUIRED');
    assert.equal(universe.remove({ actor: agent, objectId: b.id, expectedRevision: b.revision }).code, 'HUMAN_DECISION_REQUIRED');
    assert.equal(universe.removedObjects.has(b.id), false);
    assert.equal(universe.connect({ actor: human, fromId: a.id, toId: b.id, type: 'related', expectedFromRevision: updatedA.revision, expectedToRevision: updatedB.revision }).status, 'applied');
    assert.equal(universe.remove({ actor: human, objectId: b.id, expectedRevision: b.revision }).status, 'applied');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compose, link and subscription reject stale, cross-workspace, duplicate and removed references without partial effects', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui7-validation-'));
  const store = openEventStore(join(dir, 'universe.sqlite'));
  try {
    const universe = new AgentUniverse({ store });
    const first = universe.createWorkspace({ id: 'validation-a', title: 'A', goal: 'Validate', actor: human });
    const branchA = universe.createBranch(first.id, { name: 'A', actor: human });
    const a = universe.createSurface(first.id, branchA.id, { actor: human, title: 'A', kind: 'panel', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: {} } }).value!;
    const b = universe.addressTool('other-workspace', 'foreign-tool', agent);
    const canvas = universe.createCanvas(first.id, human, 'validation-canvas');
    const before = universe.journal.length;
    assert.equal(universe.connect({ actor: human, fromId: a.id, toId: b.id, type: 'invalid', expectedFromRevision: a.revision, expectedToRevision: b.revision }).code, 'INVALID_REFERENCE');
    assert.equal(universe.compose({ actor: human, canvasId: canvas.id, surfaceIds: [b.id], expectedRevision: canvas.revision }).code, 'INVALID_REFERENCE');
    assert.equal(universe.subscribeDurable({ actor: human, objectId: canvas.id, expectedRevision: canvas.revision, correlationId: 'one', id: 'same-sub' }).status, 'applied');
    assert.equal(universe.subscribeDurable({ actor: human, objectId: canvas.id, expectedRevision: canvas.revision, correlationId: 'two', id: 'same-sub' }).code, 'DUPLICATE_ID');
    assert.equal(universe.journal.length, before + 4, 'rejections are audited and only the valid subscription changes state');
    assert.equal(universe.compose({ actor: human, canvasId: canvas.id, surfaceIds: [], expectedRevision: 0 }).code, 'REVISION_CONFLICT');
    assert.equal(universe.objects.get(canvas.id)?.revision, canvas.revision);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
