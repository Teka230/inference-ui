import {
  InferenceUIError,
  sha256Hex,
  type Actor,
  type InteractionRuntime,
  type Ref,
  type RunDispatcher,
} from '../../src/index.ts';

const connectActor: Actor = { kind: 'runtime', id: 'simulated-connect', label: 'Simulated Connect' };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface SimulatedDispatcherOptions {
  stepMs?: number;
  answer?: string;
}

/**
 * Deterministic in-memory run simulator for the Explorer demo and tests.
 * It talks to the runtime exactly like ConnectBridge does (consecutive execution
 * sequences, mutations guarded by sourceRunId), so INV-06 is exercised for real.
 * A prompt containing "approve" pauses the run on a simulated approval request.
 */
export function createSimulatedDispatcher(
  runtime: InteractionRuntime,
  options: SimulatedDispatcherOptions = {},
): RunDispatcher {
  const stepMs = options.stepMs ?? 250;
  const answer =
    options.answer ?? 'Declarative surfaces keep the interface auditable and branch-isolated.';
  const approvals = new Map<Ref, (decision: 'approve' | 'reject') => void>();
  let counter = 0;

  async function execute(
    runId: Ref,
    branchId: Ref,
    executionId: Ref,
    targetSurfaceId: Ref | null,
    needsApproval: boolean,
  ): Promise<void> {
    let seq = 0;
    const apply = (input: {
      status: 'authorizing' | 'running' | 'awaiting_approval' | 'completed' | 'cancelled';
      textDelta?: string;
      approvalId?: Ref;
      decision?: 'approve' | 'reject';
      servedModel?: Ref;
    }) =>
      runtime.applyRunEvent({
        runId,
        executionSeq: ++seq,
        status: input.status,
        ...(input.textDelta !== undefined ? { textDelta: input.textDelta } : {}),
        ...(input.servedModel !== undefined ? { servedModel: input.servedModel } : {}),
        ...(input.status === 'awaiting_approval'
          ? {
              pendingApproval: {
                id: input.approvalId!,
                executionId,
                nativeRequestRef: `native-${input.approvalId}`,
                description: 'Publish the generated summary artifact',
                expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
                options: ['approve', 'reject'] as const,
              },
            }
          : {}),
        ...(input.decision
          ? { approvalDecision: { approvalId: input.approvalId!, decision: input.decision } }
          : {}),
        actor: connectActor,
      });

    let accumulated = '';
    let surfaceRejected = false;
    try {
      apply({ status: 'authorizing' });
      apply({ status: 'running' });
      const words = answer.split(' ');
      for (let i = 0; i < words.length; i += 1) {
        await sleep(stepMs);
        const delta = `${i === 0 ? '' : ' '}${words[i]}`;
        accumulated += delta;
        apply({ status: 'running', textDelta: delta });
        if (targetSurfaceId && !surfaceRejected) {
          try {
            runtime.mutateSurface({
              branchId,
              surfaceId: targetSurfaceId,
              sourceRunId: runId,
              statePatch: { text: accumulated },
              actor: connectActor,
            });
          } catch (err) {
            if (!(err instanceof InferenceUIError)) throw err;
            // INV-06: a late run response must never overwrite a surface the user changed.
            surfaceRejected = true;
            runtime.recordInteraction({
              branchId,
              payload: {
                kind: 'system_note',
                message: `Run ${runId} surface update rejected (${err.code}); the surface was changed elsewhere.`,
              },
              actor: connectActor,
            });
          }
        }
        if (needsApproval && i === 1) {
          const approvalId = `apr-${runId}`;
          const decided = new Promise<'approve' | 'reject'>((resolve) =>
            approvals.set(runId, resolve),
          );
          apply({ status: 'awaiting_approval', approvalId });
          const decision = await decided;
          apply({ status: 'running', approvalId, decision });
          if (decision === 'reject') {
            apply({ status: 'cancelled' });
            return;
          }
        }
      }
      runtime.attachArtifact({
        branchId,
        runId,
        artifactKind: 'document',
        title: 'Generated summary',
        mediaType: 'text/markdown',
        contentRef: `blob://${runId}.md`,
        executionId,
        bytes: Buffer.byteLength(accumulated, 'utf8'),
        sha256: sha256Hex(accumulated),
        origin: 'inference-run',
        attribution: 'unverified',
        actor: connectActor,
      });
      apply({ status: 'completed', servedModel: 'simulated-model' });
    } catch (err) {
      console.error('Simulated run failed:', err instanceof Error ? err.message : err);
    }
  }

  return {
    async start({ branchId, prompt, targetSurfaceId }) {
      counter += 1;
      const runId = `sim-run-${Date.now().toString(36)}-${counter}`;
      const executionId = `sim-exec-${counter}`;
      runtime.registerInferenceRun({
        branchId,
        runId,
        executionId,
        connectorId: 'simulated',
        requestedModel: 'simulated-model',
        targetSurfaceId,
        actor: connectActor,
      });
      void execute(runId, branchId, executionId, targetSurfaceId, /approve/i.test(prompt));
      return { runId };
    },
    async decide(runId, approvalId, decision) {
      const resolve = approvals.get(runId);
      if (!resolve || approvalId !== `apr-${runId}`) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          `Run "${runId}" is not awaiting approval "${approvalId}"`,
        );
      }
      approvals.delete(runId);
      resolve(decision);
    },
  };
}
