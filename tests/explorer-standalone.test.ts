import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('simulated Explorer starts from standalone snapshot without sibling repos', { timeout: 15000 }, async () => {
  const parent = mkdtempSync(join(tmpdir(), 'iui-standalone-'));
  const root = join(parent, 'inference-ui');
  const source = fileURLToPath(new URL('../', import.meta.url));
  for (const name of ['src', 'examples', 'explorer', 'package.json']) cpSync(join(source, name), join(root, name), { recursive: true });
  const child = spawn(process.execPath, ['--experimental-strip-types', 'examples/explorer-demo.ts'], {
    cwd: root, env: { ...process.env, PORT: '0', IUI_CONNECT_MODE: 'simulated', IUI_DB_PATH: join(parent, 'test.sqlite') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = once(child, 'exit');
  try {
    const port = await new Promise<number>((resolve, reject) => {
      child.stdout.on('data', (chunk) => {
        output += chunk;
        const match = output.match(/127\.0\.0\.1:(\d+)/);
        if (match) resolve(Number(match[1]));
      });
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`Explorer exited ${code}: ${output}`)));
    });
    const res = await fetch(`http://127.0.0.1:${port}/api/capabilities`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { mode: 'simulated', runs: true, approvals: true });
    const viewResponse = await fetch(`http://127.0.0.1:${port}/api/workspace`);
    assert.equal(viewResponse.status, 200);
    const view = await viewResponse.json() as any;
    assert.equal(view.schemaVersion, 'interactive-workspace/v1');
    assert.equal(view.graphRevision, view.projection.revision);
    assert.deepEqual(view.panels.map((p: any) => p.workspace.lane.name), ['architecture', 'prototype']);
  } finally {
    child.kill('SIGTERM');
    await exited;
    rmSync(parent, { recursive: true, force: true });
  }
});
