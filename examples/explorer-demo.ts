import { randomUUID } from 'node:crypto';
import { readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type {
  Activation,
  Binding,
  UsagePolicy,
  UseContext,
} from '../../inference-connect/src/index.ts';
import {
  AgentUniverse,
  InteractionRuntime,
  createConnectBridge,
  createExplorerServer,
  openEventStore,
  projectContextSnapshotToConversation,
  type Actor,
  type ConnectInvocation,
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

function seedUniverse(store: ReturnType<typeof openEventStore>): { universe: AgentUniverse; runtime: InteractionRuntime } {
  const universe = new AgentUniverse({ store });
  const workspace = universe.createWorkspace({
    id: 'explorer-workspace',
    title: 'Declarative vs sandboxed UI — exploration',
    goal: 'Compare surface generation modes without a chat-first constraint',
    actor: user,
  });
  const runtime = universe.runtimeFor(workspace.id);
  const architecture = universe.createBranch(workspace.id, { id: 'architecture', name: 'architecture', actor: user });
  const prototype = universe.createBranch(workspace.id, { id: 'prototype', name: 'prototype', actor: user });
  runtime.recordInteraction({
    branchId: architecture.id,
    payload: { kind: 'system_note', message: 'Explore a declarative-first interface' },
    actor: user,
  });
  runtime.recordInteraction({
    branchId: architecture.id,
    payload: { kind: 'chat_turn', role: 'user', content: 'Which surface mode should the first prototype use?' },
    actor: user,
  });
  const constraints = universe.createSurface(workspace.id, architecture.id, {
    actor: user, title: 'Constraints', kind: 'constraints',
    descriptor: { mode: 'component-based', componentId: 'ConstraintPanel', props: {} },
  }).value;
  const summary = universe.createSurface(workspace.id, architecture.id, {
    actor: user, title: 'Analysis summary', kind: 'summary',
    descriptor: { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { blocks: [{ type: 'text', text: 'Run an inference on this branch to fill the summary.' }, { type: 'status', label: 'draft' }] } },
  }).value;
  runtime.recordInteraction({
    branchId: prototype.id,
    payload: { kind: 'system_note', message: 'Prototype a sandboxed widget (metadata only for now)' },
    actor: user,
  });
  universe.createSurface(workspace.id, prototype.id, {
    actor: user, title: 'Widget (metadata only)', kind: 'widget',
    descriptor: { mode: 'code-based', runtime: 'web-worker-v1', sandboxPolicy: 'no-network-no-fs', entryRef: 'artifact://widget-v1.js' },
  });
  universe.createSurface(workspace.id, prototype.id, {
    actor: user, title: 'Prototype notes', kind: 'draft',
    descriptor: { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { blocks: [{ type: 'text', text: 'Prototype output appears here.' }] } },
  });
  const discarded = universe.createSurface(workspace.id, prototype.id, {
    actor: user, title: 'Discarded draft', kind: 'draft',
    descriptor: { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { blocks: [{ type: 'text', text: 'This draft was retired.' }] } },
  }).value;
  if (!constraints || !summary || !discarded) throw new Error('Explorer universe seed could not address its surfaces');
  const canvas = universe.createCanvas(workspace.id, user, 'explorer-canvas');
  const composed = universe.compose({ actor: user, canvasId: canvas.id, surfaceIds: [constraints.id, summary.id], expectedRevision: canvas.revision, correlationId: 'explorer-compose' });
  if (composed.status !== 'applied') throw new Error(composed.message ?? 'Explorer canvas composition failed');
  const linked = universe.connect({ actor: user, fromId: constraints.id, toId: summary.id, type: 'informs', expectedFromRevision: constraints.revision, expectedToRevision: summary.revision, id: 'explorer-link', correlationId: 'explorer-link' });
  if (linked.status !== 'applied') throw new Error(linked.message ?? 'Explorer local link failed');
  const selection = universe.selectSurface(summary.id, { kind: 'slot', value: 'text' }, user, 'explorer-selection');
  universe.grant({ id: 'explorer-grant', actorId: 'explorer-agent', objectId: selection.id, actions: ['modify'], scope: 'selection', mode: 'shared', grantedBy: user });
  const steering = universe.openSteering({ id: 'explorer-steering', actor: user, actorId: 'explorer-agent', targetId: selection.id, expectedRevision: selection.revision, intent: 'correct', mode: 'shared', grantId: 'explorer-grant', correlationId: 'explorer-steering' });
  if (steering.status !== 'applied') throw new Error(steering.message ?? 'Explorer steering failed');
  const checkpoint = universe.requestSteeringAction('explorer-steering', { actor: { kind: 'agent', id: 'explorer-agent' }, action: 'remove', payload: { targetId: discarded.id } });
  if (checkpoint.status !== 'proposed') throw new Error(checkpoint.message ?? 'Explorer checkpoint failed');
  const removed = universe.remove({ actor: user, objectId: discarded.id, expectedRevision: discarded.revision, correlationId: 'explorer-remove' });
  if (removed.status !== 'applied') throw new Error(removed.message ?? 'Explorer tombstone failed');
  return { universe, runtime };
}

async function createOllamaDispatcher(
  runtime: InteractionRuntime,
  model: string,
  port: number,
): Promise<{ dispatcher: RunDispatcher; dispose(): Promise<void> }> {
  const connectModuleUrl = new URL('../../inference-connect/src/index.ts', import.meta.url).href;
  const {
    createConnectorRegistry,
    createExecutionManager,
    createOllamaConnector,
  } = await import(connectModuleUrl);
  const consumerRef = 'inference-ui-explorer';
  const fingerprint = `fp-explorer-${model}`;
  const use: UseContext = {
    trigger: 'user',
    execution: 'interactive',
    authentication: 'none',
    billing: 'local',
    integration: 'personal',
    distribution: 'private',
    purpose: 'model-inference',
  };
  const connector = createOllamaConnector({
    activationId: 'act-explorer-ollama',
    model,
    port,
    localOnlyConfirmed: true,
    timeoutMs: 120_000,
  });
  const connectors = createConnectorRegistry();
  connectors.register(connector);
  const manager = createExecutionManager(connectors, async (request: { binding: Binding }) => {
    const now = Date.now();
    const policy: UsagePolicy = {
      schemaVersion: 'usage-policy/v1',
      id: 'pol-explorer-local-ollama',
      bindingFingerprint: request.binding.fingerprint,
      context: use,
      decision: 'allowed',
      source: 'https://policy.local.invalid/explorer',
      reviewedAt: new Date(now - 1000).toISOString(),
      expiresAt: new Date(now + 3_600_000).toISOString(),
      conditions: [],
    };
    return policy;
  });
  const bridge = createConnectBridge(runtime, manager);
  const activation: Activation = {
    schemaVersion: 'activation/v1',
    id: 'act-explorer-ollama',
    connectorId: 'ollama',
    kind: 'attach',
    transport: 'http',
    protocol: 'ollama-http',
    ownership: 'borrowed',
    lifecycle: 'one-shot',
  };

  const dispatcher: RunDispatcher = {
    async start({ branchId, prompt, targetSurfaceId }) {
      const snapshot = runtime.captureContextSnapshot({ branchId });
      const projected = projectContextSnapshotToConversation(runtime.getState(), snapshot, {
        currentPrompt: prompt,
      });
      const executionId = `exec-explorer-${randomUUID().slice(0, 8)}`;
      const binding: Binding = {
        schemaVersion: 'execution-binding/v1',
        id: `bind-${executionId}`,
        consumerRef,
        connectorId: 'ollama',
        activationId: 'act-explorer-ollama',
        engineId: 'ollama',
        modelId: model,
        accountRef: null,
        profileRef: 'profile-explorer-local',
        workspaceRef: null,
        sessionRef: null,
        fingerprint,
      };
      const invocation: ConnectInvocation = {
        schemaVersion: 'invocation/v1',
        id: executionId,
        binding,
        prompt,
        contextRefs: [],
        requiredCapabilities: ['input.text', 'output.text', 'execution.streaming'],
        use,
        controls: { temperature: 0.2, maxOutputTokens: 256 },
        conversation: projected.conversation,
      };
      const started = await bridge.dispatchAndStart({
        branchId,
        invocation,
        activation,
        recordDispatchNode: true,
        targetSurfaceId,
      });
      if (started.run.status !== 'running') {
        throw new Error(
          `Run did not start (status ${started.run.status}); check that model "${model}" is healthy`,
        );
      }
      const runId = started.run.id;
      let accumulated = '';
      void (async () => {
        try {
          await bridge.consumeRunStream(runId, {
            onSurfaceProjection: (event) => {
              if (event.kind !== 'text_delta') return null;
              accumulated += event.text;
              return { statePatch: { text: accumulated } };
            },
          });
          await bridge.releaseRun(runId);
        } catch (err) {
          console.error('Ollama run failed:', err instanceof Error ? err.message : err);
        }
      })();
      return { runId };
    },
  };
  return { dispatcher, dispose: () => connector.dispose() };
}

async function main() {
  const port = Number(process.env.PORT ?? '8790');
  const mode = process.env.IUI_CONNECT_MODE === 'ollama-live' ? 'ollama-live' : 'simulated';
  const dbPath = process.env.IUI_DB_PATH ?? join(mkdtempSync(join(tmpdir(), 'iui-explorer-')), 'explorer.sqlite');
  const store = openEventStore(dbPath);

  const persistedUniverse = store.loadUniverseEvents().length > 0;
  const existing = store.listGraphs()[0];
  let universe: AgentUniverse | undefined;
  let runtime: InteractionRuntime;
  if (persistedUniverse) {
    universe = AgentUniverse.restore(store);
    const workspaceId = [...universe.objects.values()].find((object) => object.type === 'workspace')?.id;
    if (!workspaceId) throw new Error('Persisted universe has no workspace');
    runtime = universe.runtimeFor(workspaceId);
  } else if (existing) {
    runtime = InteractionRuntime.fromGraph(store.loadGraph(existing.graphId)!, { nextId });
    store.attachRuntime(runtime, { checkpointEvery: 25 });
  } else {
    const seeded = seedUniverse(store);
    universe = seeded.universe;
    runtime = seeded.runtime;
  }

  let dispatcher: RunDispatcher;
  let dispose: () => Promise<void> = async () => {};
  if (mode === 'ollama-live') {
    const model = process.env.OLLAMA_MODEL ?? 'llama3.2:latest';
    const ollama = await createOllamaDispatcher(runtime, model, Number(process.env.OLLAMA_PORT ?? '11434'));
    dispatcher = ollama.dispatcher;
    dispose = ollama.dispose;
  } else {
    dispatcher = createSimulatedDispatcher(runtime);
  }

  const explorer = createExplorerServer({ runtime, assets: loadAssets(), runDispatcher: dispatcher, mode, ...(universe ? { universe } : {}) });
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
