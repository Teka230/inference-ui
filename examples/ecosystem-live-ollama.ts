import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createConnectorRegistry,
  createExecutionManager,
  createOllamaConnector,
  type Activation,
  type Binding,
  type UsagePolicy,
  type UseContext,
} from '../../../inference-connect/src/index.ts';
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
  const url = new URL('../../inference-registry/src/index.ts', import.meta.url).href;
  return (await import(url)) as unknown as RegistryModule;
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

async function main() {
  const ollamaPort = Number(process.env.OLLAMA_PORT ?? '11434');
  const model = process.env.OLLAMA_MODEL ?? 'llama3.2:latest';
  const consumerRef = 'inference-ui-live-demo';
  const fingerprint = `fp-live-${model}`;
  const token = 'live-local-registry-token-32-bytes!';

  const registryMod = await loadRegistryModule();
  const snapshotStore = registryMod.openSnapshotStore(':memory:');
  const nowMs = Date.now();
  const observedAt = new Date(nowMs - 5_000).toISOString();
  const expiresAt = new Date(nowMs + 3_600_000).toISOString();

  const qualifiedCap = {
    support: 'native',
    availability: 'available',
    authorization: 'allowed',
    qualification: 'passed',
    constraints: {},
    evidence: [
      {
        kind: 'live_probe',
        ref: 'probe://local-ollama-daemon',
        observedAt,
        scopeFingerprint: fingerprint,
        expiresAt,
      },
    ],
  };

  const trustedProfile = {
    schemaVersion: 'inference-profile/v1',
    id: 'prof-live-ollama',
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

  const registryServer = registryMod.createDiscoveryApi(
    snapshotStore,
    [
      {
        id: 'ollama-live',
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
          fingerprint: `fp-passive-${model}`,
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
  const ollamaConnector = createOllamaConnector({
    activationId: 'act-live-ollama',
    model,
    port: ollamaPort,
    localOnlyConfirmed: true,
    timeoutMs: 30_000,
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

  const executionManager = createExecutionManager(connectorRegistry, async (req) => {
    const policy: UsagePolicy = {
      schemaVersion: 'usage-policy/v1',
      id: 'pol-live-ollama',
      bindingFingerprint: req.binding.fingerprint,
      context: use,
      decision: 'allowed',
      source: 'https://policy.local.invalid/live-ollama',
      reviewedAt: observedAt,
      expiresAt,
      conditions: [],
    };
    return policy;
  });

  const workDir = mkdtempSync(join(tmpdir(), 'iui-live-'));
  const dbPath = join(workDir, 'live.sqlite');
  let eventStore = openEventStore(dbPath);

  try {
    // 1. Live passive discovery against 127.0.0.1:11434 via Inference Registry.
    const refreshRes = await fetch(
      `${registryBaseUrl}/v1/discovery/sources/ollama-live/refresh`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      },
    );
    assert.equal(refreshRes.status, 200);

    const registryBridge = createRegistryBridge(
      createHttpRegistryPort({
        baseUrl: registryBaseUrl,
        mode: 'catalog-search',
        bearerToken: token,
      }),
    );
    const query = {
      scope: { consumerRef, workspaceRef: null },
      required: ['input.text', 'output.text', 'execution.streaming'],
    };
    const passiveCheck = await registryBridge.verifyProfileEligible(query, 'ollama-live');
    const trustedCheck = await registryBridge.verifyProfileEligible(query, 'prof-live-ollama');
    assert.equal(passiveCheck.eligible, false);
    assert.equal(trustedCheck.eligible, true);

    // 2. Inference UI multi-branch graph + SQLite persistence + ConnectBridge live run.
    const user = { kind: 'user' as const, id: 'thomas' };
    const runtime = InteractionRuntime.create({
      title: 'Live Local Ollama 3-Brick Check',
      goal: 'Verify Inference UI + Registry + Connect against live Ollama daemon',
      actor: user,
    });
    const unsub = eventStore.attachRuntime(runtime, { checkpointEvery: 3 });

    const root = runtime.getState().rootNodeId;
    const branchA = runtime.createBranch({ name: 'live-branch', fromNodeId: root, actor: user });
    const branchB = runtime.createBranch({ name: 'isolated-sibling', fromNodeId: root, actor: user });
    runtime.recordInteraction({
      branchId: branchB.id,
      payload: { kind: 'chat_turn', role: 'user', content: 'SIBLING_SECRET_SHOULD_NOT_APPEAR' },
      actor: user,
    });

    const surface = runtime.createSurface({
      branchId: branchA.id,
      surfaceKind: 'a2ui-live-output',
      title: 'Live Ollama Surface',
      descriptor: { mode: 'declarative', dialect: 'a2ui/v0.8', spec: { view: 'live' } },
      initialState: { text: '' },
      actor: user,
    });

    const snap = runtime.captureContextSnapshot({ branchId: branchA.id, persist: true });
    const prompt = 'Reply with exactly: OK-IUI-LIVE';
    const projected = projectContextSnapshotToConversation(runtime.getState(), snap, {
      currentPrompt: prompt,
    });

    const connectBridge = createConnectBridge(runtime, executionManager);
    const binding: Binding = {
      schemaVersion: 'execution-binding/v1',
      id: 'bind-live',
      consumerRef,
      connectorId: 'ollama',
      activationId: 'act-live-ollama',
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
      id: 'act-live-ollama',
      connectorId: 'ollama',
      kind: 'attach',
      transport: 'http',
      protocol: 'ollama-http',
      ownership: 'borrowed',
      lifecycle: 'one-shot',
    };
    const invocation: ConnectInvocation = {
      schemaVersion: 'invocation/v1',
      id: `exec-live-${Date.now()}`,
      binding,
      prompt,
      contextRefs: [],
      requiredCapabilities: ['input.text', 'output.text', 'execution.streaming'],
      use,
      controls: { temperature: 0, maxOutputTokens: 32 },
      conversation: projected.conversation,
    };

    const started = await connectBridge.dispatchAndStart({
      branchId: branchA.id,
      invocation,
      activation,
      recordDispatchNode: true,
      targetSurfaceId: surface.id,
    });
    if (started.run.status !== 'running') {
      throw new Error(
        `Connect failed to start run for model "${model}" (status=${started.run.status}, error=${JSON.stringify(started.run.error)})`,
      );
    }

    let liveSurfaceText = '';
    const streamed = await connectBridge.consumeRunStream(started.run.id, {
      onSurfaceProjection: (evt) => {
        if (evt.kind === 'text_delta') {
          liveSurfaceText += evt.text;
          return { statePatch: { text: liveSurfaceText } };
        }
        return null;
      },
    });
    assert.equal(streamed.stopReason, 'terminal');
    assert.equal(streamed.run.status, 'completed');
    await connectBridge.releaseRun(started.run.id);

    // 3. Reload SQLite and verify exact deterministic replay.
    const expected = runtime.getState();
    unsub();
    eventStore.close();

    eventStore = openEventStore(dbPath);
    const reloaded = eventStore.loadGraph(expected.id, { verifyReplay: true });
    assert.ok(reloaded !== null);
    assert.equal(canonicalJson(reloaded), canonicalJson(expected));

    console.log(
      JSON.stringify(
        {
          status: 'OK',
          ollamaPort,
          model,
          servedModel: streamed.run.servedModel,
          passiveRegistryEligible: passiveCheck.eligible,
          trustedRegistryEligible: trustedCheck.eligible,
          eventsProcessed: streamed.eventsProcessed,
          outputText: streamed.run.outputText.trim(),
          surfaceText: String(runtime.getState().surfaces[surface.id].state.text).trim(),
          sqliteReloadMatched: canonicalJson(reloaded) === canonicalJson(expected),
        },
        null,
        2,
      ),
    );
  } finally {
    eventStore.close();
    await ollamaConnector.dispose();
    snapshotStore.close();
    await new Promise<void>((resolve) => {
      registryServer.closeAllConnections?.();
      registryServer.close(() => resolve());
    });
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
