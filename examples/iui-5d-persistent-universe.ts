import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { AgentUniverse, openEventStore } from '../src/index.ts';

const human = { kind: 'user' as const, id: 'human' };
const agent = { kind: 'agent' as const, id: 'agent-resume' };
const phase = process.env.IUI_5D_PHASE;
const dbPath = process.env.IUI_5D_DB;

if (phase === 'seed' && dbPath) {
  const store = openEventStore(dbPath);
  const universe = new AgentUniverse({ store });
  const workspace = universe.createWorkspace({ id: 'restartable-workspace', title: 'Restartable workspace', goal: 'Resume an authorized exploration', actor: human });
  const branch = universe.createBranch(workspace.id, { id: 'restartable-branch', name: 'Exploration', actor: human });
  const surface = universe.createSurface(workspace.id, branch.id, {
    title: 'Comparison',
    kind: 'comparison',
    descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { criteria: ['latency'] } },
    actor: human,
  });
  const surfaceId = (surface.value as { id: string }).id;
  const selection = universe.selectSurface(surfaceId, { kind: 'slot', value: 'comparison.criteria' }, human, 'restartable-selection');
  universe.grant({ id: 'restartable-grant', actorId: agent.id, objectId: selection.id, actions: ['modify'], scope: 'selection', mode: 'shared', grantedBy: human });
  store.close();
  console.log('Seed process closed with graph, surface, selection and scoped grant persisted.');
} else if (phase === 'verify' && dbPath) {
  const store = openEventStore(dbPath);
  const universe = AgentUniverse.restore(store);
  const graph = universe.getGraph('restartable-workspace');
  const surface = Object.values(graph.surfaces)[0]!;
  const selection = universe.objects.get('restartable-selection')!;
  const result = universe.modifySelection(selection.id, {
    actor: agent,
    expectedRevision: selection.revision,
    expectedSurfaceRevision: surface.revision,
    patch: { criteria: ['latency', 'cost'] },
    intent: 'deepen',
  });
  assert.equal(result.status, 'applied');
  assert.deepEqual((universe.getGraph('restartable-workspace').surfaces[surface.id].state.comparison as { criteria: string[] }).criteria, ['latency', 'cost']);
  store.close();
  console.log('Fresh process restored the authorized scope and resumed the comparison.');
} else {
  const dir = mkdtempSync(join(tmpdir(), 'iui5d-example-'));
  const db = join(dir, 'universe.sqlite');
  const scriptPath = fileURLToPath(import.meta.url);
  try {
    for (const childPhase of ['seed', 'verify']) {
      const child = spawnSync(process.execPath, ['--experimental-strip-types', scriptPath], {
        encoding: 'utf8',
        env: { ...process.env, IUI_5D_PHASE: childPhase, IUI_5D_DB: db },
      });
      if (child.stdout) process.stdout.write(child.stdout);
      if (child.stderr) process.stderr.write(child.stderr);
      if (child.status !== 0) throw new Error(`IUI-5D ${childPhase} process exited with status ${child.status}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
