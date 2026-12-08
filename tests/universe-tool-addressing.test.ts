import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentUniverse, openEventStore, projectUniverse } from '../src/index.ts';

const human = { kind: 'user' as const, id: 'tool-human' };

test('a registered run profile becomes an opaque tool and is restored without invocation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui11-tool-'));
  const dbPath = join(dir, 'universe.sqlite');
  const store = openEventStore(dbPath);
  const universe = new AgentUniverse({ store });
  const workspace = universe.createWorkspace({ id: 'tool-workspace', title: 'Tools', goal: 'Address profiles', actor: human });
  const runtime = universe.runtimeFor(workspace.id);
  const branchId = runtime.getState().defaultBranchId;
  const named = runtime.registerInferenceRun({ branchId, runId: 'run-named', executionId: 'exec-named', profileRef: 'profile-compare', actor: human });
  const anonymous = runtime.registerInferenceRun({ branchId, runId: 'run-anonymous', executionId: 'exec-anonymous', actor: human });
  const again = runtime.registerInferenceRun({ branchId, runId: 'run-again', executionId: 'exec-again', profileRef: 'profile-compare', actor: human });
  const tool = universe.objects.get('tool:profile-compare');
  assert.equal(tool?.type, 'tool');
  assert.equal(tool?.data.opaque, true);
  assert.deepEqual(tool?.data.runIds, [named.id, again.id]);
  assert.equal(universe.objects.has(`tool:${anonymous.id}`), false);
  assert.equal(projectUniverse(universe).objects.find((object) => object.id === 'tool:profile-compare')?.label, 'profile-compare');
  const refused = universe.requestDeclared({ actor: { kind: 'agent', id: 'tool-agent' }, targetId: 'tool:profile-compare', intent: 'invoke', action: 'invoke', correlationId: 'no-invoke' });
  assert.equal(refused.status, 'refused');
  assert.equal(refused.code, 'DECLARED_ONLY');
  assert.equal(universe.journal.some((event) => event.kind.includes('invoke') && event.kind !== 'action_rejected'), false);
  store.close();

  const restoredStore = openEventStore(dbPath);
  try {
    const restored = AgentUniverse.restore(restoredStore);
    const restoredTool = restored.objects.get('tool:profile-compare');
    assert.equal(restoredTool?.data.opaque, true);
    assert.deepEqual(restoredTool?.data.runIds, [named.id, again.id]);
    assert.equal(restored.getGraph(workspace.id).runs[anonymous.id].profileRef, null);
  } finally {
    restoredStore.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
