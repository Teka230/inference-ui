import { randomUUID } from 'node:crypto';
import { readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  InteractionRuntime,
  createExplorerServer,
  openEventStore,
  type Actor,
  type ExplorerAsset,
  type RunDispatcher,
} from '../src/index.ts';
import { createSimulatedDispatcher } from './support/simulated-dispatcher.ts';

const user: Actor = { kind: 'user', id: 'explorer-seed', label: 'Seed' };
const nextId = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

function loadAssets(): Record<string, ExplorerAsset> {
  const read = (name: string) =>
    readFileSync(new URL(`../explorer/${name}`, import.meta.url), 'utf8');
  return {
    '/': { body: read('index.html'), contentType: 'text/html; charset=utf-8' },
    '/app.js': { body: read('app.js'), contentType: 'text/javascript; charset=utf-8' },
    '/style.css': { body: read('style.css'), contentType: 'text/css; charset=utf-8' },
  };
}

function seedRuntime(): InteractionRuntime {
  const runtime = InteractionRuntime.create({
    title: 'Declarative vs sandboxed UI — exploration',
    goal: 'Compare surface generation modes without a chat-first constraint',
    actor: user,
    nextId,
  });
  const root = runtime.getState().rootNodeId;
  const architecture = runtime.createBranch({ name: 'architecture', fromNodeId: root, actor: user });
  const prototype = runtime.createBranch({ name: 'prototype', fromNodeId: root, actor: user });

  runtime.recordInteraction({
    branchId: architecture.id,
    payload: { kind: 'system_note', message: 'Explore a declarative-first interface' },
    actor: user,
  });
  runtime.recordInteraction({
    branchId: architecture.id,
    payload: {
      kind: 'chat_turn',
      role: 'user',
      content: 'Which surface mode should the first prototype use?',
    },
    actor: user,
  });
  runtime.createSurface({
    branchId: architecture.id,
    surfaceKind: 'constraints',
    title: 'Constraints',
    descriptor: { mode: 'component-based', componentId: 'ConstraintPanel', props: {} },
    initialState: { maxLatencyMs: 800, strictIsolation: true },
    actor: user,
  });
  runtime.createSurface({
    branchId: architecture.id,
    surfaceKind: 'summary',
    title: 'Analysis summary',
    descriptor: {
      mode: 'declarative',
      dialect: 'iui-minimal/v1',
      spec: {
        blocks: [
          { type: 'text', text: 'Run an inference on this branch to fill the summary.' },
          { type: 'status', label: 'draft' },
        ],
      },
    },
    initialState: { text: '' },
    actor: user,
  });

  runtime.recordInteraction({
    branchId: prototype.id,
    payload: { kind: 'system_note', message: 'Prototype a sandboxed widget (metadata only for now)' },
    actor: user,
  });
  runtime.createSurface({
    branchId: prototype.id,
    surfaceKind: 'widget',
    title: 'Widget (metadata only)',
    descriptor: {
      mode: 'code-based',
      runtime: 'web-worker-v1',
      sandboxPolicy: 'no-network-no-fs',
      entryRef: 'artifact://widget-v1.js',
    },
    initialState: {},
    actor: user,
  });
  runtime.createSurface({
    branchId: prototype.id,
    surfaceKind: 'draft',
    title: 'Prototype notes',
    descriptor: {
      mode: 'declarative',
      dialect: 'iui-minimal/v1',
      spec: { blocks: [{ type: 'text', text: 'Prototype output appears here.' }] },
    },
    initialState: { text: '' },
    actor: user,
  });
  return runtime;
}

async function main() {
  const port = Number(process.env.PORT ?? '8790');
  const mode = process.env.IUI_CONNECT_MODE === 'ollama-live' ? 'ollama-live' : 'simulated';
  const dbPath = process.env.IUI_DB_PATH ?? join(mkdtempSync(join(tmpdir(), 'iui-explorer-')), 'explorer.sqlite');
  const store = openEventStore(dbPath);

  const existing = store.listGraphs()[0];
  const runtime = existing
    ? InteractionRuntime.fromGraph(store.loadGraph(existing.graphId)!, { nextId })
    : seedRuntime();
  store.attachRuntime(runtime, { checkpointEvery: 25 });

  let dispatcher: RunDispatcher;
  let dispose: () => Promise<void> = async () => {};
  if (mode === 'ollama-live') {
    const { createOllamaDispatcher } = await import('./support/ollama-dispatcher.ts');
    const model = process.env.OLLAMA_MODEL ?? 'llama3.2:latest';
    const ollama = createOllamaDispatcher(runtime, model, Number(process.env.OLLAMA_PORT ?? '11434'));
    dispatcher = ollama.dispatcher;
    dispose = ollama.dispose;
  } else {
    dispatcher = createSimulatedDispatcher(runtime);
  }

  const explorer = createExplorerServer({ runtime, assets: loadAssets(), runDispatcher: dispatcher, mode });
  const actualPort = await explorer.listen(port);
  console.log(`Inference UI Explorer (${mode}) → http://127.0.0.1:${actualPort}`);
  console.log(`Event store: ${dbPath}`);

  const shutdown = async () => {
    await explorer.close();
    await dispose();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
