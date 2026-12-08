import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const testDir = dirname(fileURLToPath(import.meta.url));
const externalRoot = existsSync(resolve(testDir, '../../inference-connect'))
  ? resolve(testDir, '../../')
  : resolve(testDir, '../../../');
const connectModule = await import(pathToFileURL(resolve(externalRoot, 'inference-connect/src/index.ts')).href);
const { createConnectorRegistry, createExecutionManager, createOllamaConnector } = connectModule;
import type { Activation, Binding, Invocation, UsagePolicy, UseContext } from '../../../inference-connect/src/contracts.ts';
import {
  InteractionRuntime,
  canonicalJson,
  createConnectBridge,
  createHttpRegistryPort,
  createRegistryBridge,
  openEventStore,
  projectContextSnapshotToConversation,
  type ConnectInvocation,
} from '../src/index.ts';

interface RegistryModule {
  openSnapshotStore(path: string): { close(): void };
  ollamaAdapter(options?: { port?: number }): { id: string };
  createDiscoveryApi(
    store: { close(): void },
    configured: {
      id: string;
      adapter: { id: string };
      scope: Record<string, unknown>;
      ttlMs: number;
    }[],
    token: string,
    options?: { trustedProfiles?: readonly unknown[] },
  ): Server;
}

async function loadRegistryModule(): Promise<RegistryModule> {
  const url = pathToFileURL(resolve(externalRoot, 'inference-registry/src/index.ts')).href;
  return (await import(url)) as unknown as RegistryModule;
}

function makeClock() {
  let n = 0;
  return () => {
    n += 1;
    return new Date(Date.UTC(2026, 11, 7, 19, 40, n)).toISOString();
  };
}

function listenLoopback(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr !== 'object') {
        reject(new Error('Expected TCP address'));
        return;
      }
      resolve(addr.port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(() => resolve()));
}

test('3-brick vertical slice: Inference UI + real Inference Registry + real Inference Connect (ExecutionManager + OllamaConnector) + SQLite', async () => {
  const model = 'qwen2.5-coder:7b';
  const consumerRef = 'inference-ui-e2e';
  const fingerprint = 'fp-ollama-qwen-e2e';
  const token = 'test-registry-bearer-token-32bytes!!';

  const recordedChatBodies: Array<{
    model: string;
    messages: Array<{ role: string; content: string }>;
    options?: Record<string, unknown>;
  }> = [];
  let tagsCalls = 0;

  const mockOllama = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/api/tags' && req.method === 'GET') {
        tagsCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [{ name: model, model }],
          }),
        );
        return;
      }
      if (req.url === '/api/show' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            capabilities: ['completion', 'thinking'],
            model_info: { 'qwen2.context_length': 32768 },
          }),
        );
        return;
      }
      if (req.url === '/api/chat' && req.method === 'POST') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          model: string;
          messages: Array<{ role: string; content: string }>;
          options?: Record<string, unknown>;
        };
        recordedChatBodies.push(body);
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write(
          JSON.stringify({
            model,
            done: false,
            message: { role: 'assistant', content: '', thinking: 'Checking branch A...' },
          }) + '\n',
        );
        res.write(
          JSON.stringify({
            model,
            done: false,
            message: { role: 'assistant', content: 'Verified ' },
          }) + '\n',
        );
        res.write(
          JSON.stringify({
            model,
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 18,
            eval_count: 4,
            message: { role: 'assistant', content: 'branch A.' },
          }) + '\n',
        );
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  const ollamaPort = await listenLoopback(mockOllama);
  const registryMod = await loadRegistryModule();
  const snapshotStore = registryMod.openSnapshotStore(':memory:');
  const workDir = mkdtempSync(join(tmpdir(), 'iui-e2e-'));
  const dbPath = join(workDir, 'e2e.sqlite');
  let eventStore = openEventStore(dbPath);
  let registryServer: Server | undefined;
  let ollamaConnector: ReturnType<typeof createOllamaConnector> | undefined;

  try {
    const nowMs = Date.now();
    const observedAt = new Date(nowMs - 10_000).toISOString();
    const expiresAt = new Date(nowMs + 3_600_000).toISOString();
    const qualifiedCap = {
      support: 'native',
      availability: 'available',
      authorization: 'allowed',
      qualification: 'passed',
      constraints: {},
      evidence: [
        {
          kind: 'contract_test',
          ref: 'test://e2e-ollama',
          observedAt,
          scopeFingerprint: fingerprint,
          expiresAt,
        },
      ],
    };

    const trustedProfile = {
      schemaVersion: 'inference-profile/v1',
      id: 'prof-ollama-qualified',
      scope: {
        engineId: 'ollama',
        connectorId: 'ollama',
        engineVersion: null,
        protocolVersion: null,
        providerId: 'ollama-local',
        modelId: model,
        profileId: 'local-default',
        accountRef: null,
        consumerRef,
        workspaceRef: null,
        sessionRef: null,
        fingerprint,
      },
      observedAt,
      capabilities: {
        'input.text': qualifiedCap,
        'output.text': qualifiedCap,
        'execution.streaming': qualifiedCap,
      },
      resourceInventories: {},
    };

    registryServer = registryMod.createDiscoveryApi(
      snapshotStore,
      [
        {
          id: 'ollama-passive',
          adapter: registryMod.ollamaAdapter({ port: ollamaPort }),
          scope: {
            engineId: 'ollama',
            connectorId: 'ollama',
            engineVersion: null,
            protocolVersion: null,
            providerId: 'ollama-local',
            modelId: model,
            profileId: 'passive-default',
            accountRef: null,
            consumerRef,
            workspaceRef: null,
            sessionRef: null,
            fingerprint: 'fp-passive-ollama',
          },
          ttlMs: 60_000,
        },
      ],
      token,
      { trustedProfiles: [trustedProfile] },
    );
    const registryPortNum = await listenLoopback(registryServer);
    const registryBaseUrl = `http://127.0.0.1:${registryPortNum}`;

    const connectorRegistry = createConnectorRegistry();
    ollamaConnector = createOllamaConnector({
      activationId: 'act-ollama',
      model,
      port: ollamaPort,
      localOnlyConfirmed: true,
    });
    connectorRegistry.register(ollamaConnector);

    const use: UseContext = {
      trigger: 'user',
      execution: 'headless',
      authentication: 'none',
      billing: 'local',
      integration: 'personal',
      distribution: 'private',
      purpose: 'model-inference',
    };

    const executionManager = createExecutionManager(connectorRegistry, async (req: Invocation) => {
      const policy: UsagePolicy = {
        schemaVersion: 'usage-policy/v1',
        id: 'pol-local-ollama',
        bindingFingerprint: req.binding.fingerprint,
        context: use,
        decision: 'allowed',
        source: 'https://policy.local.invalid/ollama',
        reviewedAt: observedAt,
        expiresAt,
        conditions: [],
      };
      return policy;
    });

    // 1. Trigger passive discovery on real Inference Registry HTTP API.
    const refreshRes = await fetch(
      `${registryBaseUrl}/v1/discovery/sources/ollama-passive/refresh`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      },
    );
    assert.equal(refreshRes.status, 200);

    // 2. Query Inference Registry through Inference UI's RegistryBridge.
    const registryBridge = createRegistryBridge(
      createHttpRegistryPort({
        baseUrl: registryBaseUrl,
        mode: 'catalog-search',
        bearerToken: token,
      }),
    );
    const compatQuery = {
      scope: { consumerRef, workspaceRef: null },
      required: ['input.text', 'output.text', 'execution.streaming'],
    };

    const passiveCheck = await registryBridge.verifyProfileEligible(
      compatQuery,
      'ollama-passive',
    );
    assert.equal(passiveCheck.eligible, false);

    const trustedCheck = await registryBridge.verifyProfileEligible(
      compatQuery,
      'prof-ollama-qualified',
    );
    assert.equal(trustedCheck.eligible, true);
    assert.equal(trustedCheck.status, 'eligible');

    // 3. Build multi-branch Inference UI runtime backed by SQLite + ConnectBridge(real executionManager).
    const user = { kind: 'user' as const, id: 'thomas' };
    const agent = { kind: 'agent' as const, id: 'assistant-a' };
    const runtime = InteractionRuntime.create({
      title: '3-Brick E2E Exploration',
      goal: 'Verify Inference UI -> Registry -> Connect -> SQLite end-to-end',
      actor: user,
      now: makeClock(),
    });
    const unsubStore = eventStore.attachRuntime(runtime, { checkpointEvery: 3 });

    const root = runtime.getState().rootNodeId;
    const branchA = runtime.createBranch({ name: 'branch-a', fromNodeId: root, actor: user });
    const branchB = runtime.createBranch({ name: 'branch-b', fromNodeId: root, actor: user });

    runtime.recordInteraction({
      branchId: branchA.id,
      payload: { kind: 'chat_turn', role: 'user', content: 'Analyze branch A state' },
      actor: user,
    });
    runtime.recordInteraction({
      branchId: branchA.id,
      payload: { kind: 'chat_turn', role: 'assistant', content: 'Branch A is isolated.' },
      actor: agent,
    });
    // Sibling branch secret that must NEVER cross over to Ollama.
    runtime.recordInteraction({
      branchId: branchB.id,
      payload: { kind: 'chat_turn', role: 'user', content: 'SIBLING_B_SECRET_DO_NOT_LEAK' },
      actor: user,
    });

    const surfaceA = runtime.createSurface({
      branchId: branchA.id,
      surfaceKind: 'a2ui-response',
      title: 'Response Surface',
      descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { panel: 'out' } },
      initialState: { text: '' },
      actor: user,
    });

    const snapA = runtime.captureContextSnapshot({ branchId: branchA.id, persist: true });
    assert.ok(snapA.excludedSiblingBranchIds.includes(branchB.id));

    const currentPrompt = 'Summarize branch A in one sentence.';
    const projected = projectContextSnapshotToConversation(runtime.getState(), snapA, {
      system: 'Be exact and concise.',
      currentPrompt,
    });

    // Zero-cast direct wiring of real inference-connect ExecutionManager into ConnectBridge.
    const connectBridge = createConnectBridge(runtime, executionManager);
    const binding: Binding = {
      schemaVersion: 'execution-binding/v1',
      id: 'bind-e2e',
      consumerRef,
      connectorId: 'ollama',
      activationId: 'act-ollama',
      engineId: 'ollama',
      modelId: model,
      accountRef: null,
      profileRef: trustedCheck.profileId,
      workspaceRef: null,
      sessionRef: null,
      fingerprint,
    };
    const activation: Activation = {
      schemaVersion: 'activation/v1',
      id: 'act-ollama',
      connectorId: 'ollama',
      kind: 'attach',
      transport: 'http',
      protocol: 'ollama-http',
      ownership: 'borrowed',
      lifecycle: 'one-shot',
    };
    const invocation: ConnectInvocation = {
      schemaVersion: 'invocation/v1',
      id: 'exec-e2e-1',
      binding,
      prompt: currentPrompt,
      contextRefs: [],
      requiredCapabilities: ['input.text', 'output.text', 'execution.streaming'],
      use,
      controls: { temperature: 0, maxOutputTokens: 64 },
      conversation: projected.conversation,
    };

    const started = await connectBridge.dispatchAndStart({
      branchId: branchA.id,
      invocation,
      activation,
      recordDispatchNode: true,
      targetSurfaceId: surfaceA.id,
    });
    assert.equal(started.run.status, 'running');

    let accumulatedSurfaceText = '';
    const streamed = await connectBridge.consumeRunStream(started.run.id, {
      onSurfaceProjection: (evt) => {
        if (evt.kind === 'text_delta') {
          accumulatedSurfaceText += evt.text;
          return { statePatch: { text: accumulatedSurfaceText } };
        }
        return null;
      },
    });

    assert.equal(streamed.stopReason, 'terminal');
    assert.equal(streamed.run.status, 'completed');
    assert.equal(streamed.run.servedModel, model);
    assert.equal(streamed.run.outputText, 'Verified branch A.');
    assert.equal(
      runtime.getState().surfaces[surfaceA.id].state.text,
      'Verified branch A.',
    );

    await connectBridge.releaseRun(started.run.id);

    // Verify exact messages received over HTTP by Ollama (INV-01).
    assert.equal(recordedChatBodies.length, 1);
    assert.deepEqual(recordedChatBodies[0].messages, [
      { role: 'system', content: 'Be exact and concise.' },
      { role: 'user', content: 'Analyze branch A state' },
      { role: 'assistant', content: 'Branch A is isolated.' },
      { role: 'user', content: currentPrompt },
    ]);
    assert.equal(
      JSON.stringify(recordedChatBodies[0]).includes('SIBLING_B_SECRET_DO_NOT_LEAK'),
      false,
    );

    // 4. Close SQLite, reopen from disk, verify replay matches canonical state with 0 HTTP calls (INV-09).
    const expectedGraph = runtime.getState();
    unsubStore();
    eventStore.close();

    const chatCallsBeforeReload = recordedChatBodies.length;
    const tagsCallsBeforeReload = tagsCalls;
    eventStore = openEventStore(dbPath);
    const reloaded = eventStore.loadGraph(expectedGraph.id, { verifyReplay: true });
    assert.ok(reloaded !== null);
    assert.equal(canonicalJson(reloaded), canonicalJson(expectedGraph));
    assert.equal(recordedChatBodies.length, chatCallsBeforeReload);
    assert.equal(tagsCalls, tagsCallsBeforeReload);
  } finally {
    eventStore.close();
    if (ollamaConnector) {
      await ollamaConnector.dispose();
    }
    snapshotStore.close();
    if (registryServer) {
      await closeServer(registryServer);
    }
    await closeServer(mockOllama);
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('3-brick vertical slice fails closed on missing Connect UsagePolicy with zero Ollama /api/chat calls', async () => {
  const model = 'qwen2.5-coder:7b';
  let chatCalls = 0;

  const mockOllama = createServer((req, res) => {
    if (req.url === '/api/tags' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: model, model }] }));
      return;
    }
    if (req.url === '/api/show' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ capabilities: ['completion'] }));
      return;
    }
    if (req.url === '/api/chat' && req.method === 'POST') {
      chatCalls += 1;
      res.writeHead(500);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const ollamaPort = await listenLoopback(mockOllama);
  const connectorRegistry = createConnectorRegistry();
  const ollamaConnector = createOllamaConnector({
    activationId: 'act-denied',
    model,
    port: ollamaPort,
    localOnlyConfirmed: true,
  });
  connectorRegistry.register(ollamaConnector);

  // Deny policy by returning null.
  const executionManager = createExecutionManager(connectorRegistry, async () => null);
  const user = { kind: 'user' as const, id: 'thomas' };
  const runtime = InteractionRuntime.create({
    title: 'Denied Policy E2E',
    goal: 'Ensure policy denial blocks execution before Ollama HTTP call',
    actor: user,
    now: makeClock(),
  });
  const connectBridge = createConnectBridge(runtime, executionManager);

  try {
    await assert.rejects(
      () =>
        connectBridge.dispatchAndStart({
          branchId: runtime.getState().defaultBranchId,
          invocation: {
            schemaVersion: 'invocation/v1',
            id: 'exec-denied',
            binding: {
              schemaVersion: 'execution-binding/v1',
              id: 'bind-denied',
              consumerRef: 'ui-e2e',
              connectorId: 'ollama',
              activationId: 'act-denied',
              engineId: 'ollama',
              modelId: model,
              accountRef: null,
              profileRef: 'prof-denied',
              workspaceRef: null,
              sessionRef: null,
              fingerprint: 'fp-denied',
            },
            prompt: 'Should never run',
            contextRefs: [],
            requiredCapabilities: ['input.text', 'output.text'],
            use: {
              trigger: 'user',
              execution: 'headless',
              authentication: 'none',
              billing: 'local',
              integration: 'personal',
              distribution: 'private',
              purpose: 'model-inference',
            },
          },
          activation: {
            schemaVersion: 'activation/v1',
            id: 'act-denied',
            connectorId: 'ollama',
            kind: 'attach',
            transport: 'http',
            protocol: 'ollama-http',
            ownership: 'borrowed',
            lifecycle: 'one-shot',
          },
        }),
      /missing policy/,
    );
    assert.equal(chatCalls, 0);
  } finally {
    await ollamaConnector.dispose();
    await closeServer(mockOllama);
  }
});
