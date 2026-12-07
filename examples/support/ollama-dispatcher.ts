import { randomUUID } from 'node:crypto';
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
  createConnectBridge, projectContextSnapshotToConversation,
  type InteractionRuntime, type ConnectInvocation, type RunDispatcher,
} from '../../src/index.ts';

export function createOllamaDispatcher(
  runtime: InteractionRuntime,
  model: string,
  port: number,
): { dispatcher: RunDispatcher; dispose(): Promise<void> } {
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
  const manager = createExecutionManager(connectors, async (request) => {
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

