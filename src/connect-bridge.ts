import {
  InferenceUIError,
  type Actor,
  type ContextSnapshot,
  type ISOTimestamp,
  type InferenceRunReference,
  type InferenceRunStatus,
  type InteractionGraph,
  type PendingApprovalRef,
  type Ref,
  type SurfaceDescriptor,
} from './contracts.ts';
import { InteractionRuntime } from './runtime.ts';
import {
  assertNonEmptyString,
  assertPlainObject,
  assertSha256OrNull,
} from './validation.ts';

export const IC_MAX_HISTORY_MESSAGES = 128;
export const IC_MAX_CONVERSATION_UTF8_BYTES = 262144;

export interface ConnectBinding {
  schemaVersion: 'execution-binding/v1';
  id: Ref;
  consumerRef: Ref;
  connectorId: Ref;
  activationId: Ref;
  engineId: Ref;
  modelId: Ref | null;
  accountRef: Ref | null;
  profileRef: Ref;
  workspaceRef: Ref | null;
  sessionRef: Ref | null;
  fingerprint: string;
}

export interface ConnectUseContext {
  trigger: 'user' | 'programmatic' | 'scheduled' | 'event';
  execution: 'interactive' | 'headless' | 'batch';
  authentication: 'native' | 'api-key' | 'oauth' | 'none';
  billing: 'subscription' | 'metered-api' | 'local';
  integration: 'personal' | 'third-party' | 'shared-service';
  distribution: 'private' | 'open-source' | 'commercial';
  purpose: 'agent-task' | 'model-inference';
}

export interface ConnectActivation {
  schemaVersion: 'activation/v1';
  id: Ref;
  connectorId: Ref;
  kind: 'spawn' | 'attach' | 'cli' | 'remote' | 'sdk' | 'manual';
  transport: string;
  protocol: string;
  ownership: 'owned' | 'borrowed';
  lifecycle: 'one-shot' | 'persistent';
}

export interface ConnectConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ConnectConversationContext {
  system?: string;
  history?: readonly ConnectConversationMessage[];
}

export type ConnectReasoningValue = boolean | string | null;

export interface ConnectInferenceControls {
  reasoning?: ConnectReasoningValue;
  temperature?: number;
  topK?: number;
  topP?: number;
  minP?: number;
  seed?: number;
  contextTokens?: number;
  maxOutputTokens?: number;
  repeatPenalty?: number;
  repeatLastN?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  stopSequences?: readonly string[];
}

export interface ConnectInvocation {
  schemaVersion: 'invocation/v1';
  id: Ref;
  binding: ConnectBinding;
  prompt: string;
  contextRefs: readonly Ref[];
  requiredCapabilities: readonly string[];
  use: ConnectUseContext;
  controls?: ConnectInferenceControls;
  conversation?: ConnectConversationContext;
  outputFormat?: unknown;
  generation?: unknown;
  images?: readonly unknown[];
  embedding?: unknown;
}

export interface ConnectArtifact {
  schemaVersion: 'artifact/v1';
  id: Ref;
  executionId: Ref;
  nativeTurnRef: Ref | null;
  mediaType: string;
  bytes: number;
  sha256: string;
  origin: 'native-event' | 'download' | 'workspace' | 'response';
  attribution: 'verified' | 'unverified';
  contentRef: Ref;
}

export interface ConnectApproval {
  schemaVersion: 'approval/v1';
  id: Ref;
  executionId: Ref;
  nativeRequestRef: Ref;
  description: string;
  expiresAt: ISOTimestamp;
  options: readonly ('approve' | 'reject')[];
}

export interface ConnectGenerationUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  totalDurationNs?: number;
  loadDurationNs?: number;
  inputDurationNs?: number;
  outputDurationNs?: number;
}

export interface ConnectGenerationResult {
  servedModel: Ref;
  finishReason: string | null;
  usage: ConnectGenerationUsage;
  reasoningTraceObserved: boolean;
  outputValidation?: unknown;
}

export interface ConnectEmbeddingBatch {
  servedModel: Ref;
  dimensions: number;
  vectors: readonly (readonly number[])[];
  usage: ConnectGenerationUsage;
}

export type ConnectEvent = {
  schemaVersion: 'execution-event/v1';
  executionId: Ref;
  seq: number;
  at: ISOTimestamp;
  nativeRef?: Ref;
} & (
  | { kind: 'authorizing' | 'started' | 'disconnected' | 'cancel_requested' | 'failed' | 'cancelled' }
  | { kind: 'completed'; result?: ConnectGenerationResult; embedding?: never }
  | { kind: 'completed'; result?: never; embedding: ConnectEmbeddingBatch }
  | { kind: 'approval_required'; approval: ConnectApproval }
  | { kind: 'approval_decided'; approvalId: Ref; decision: 'approve' | 'reject' }
  | {
      kind: 'reconciled';
      remoteState:
        | 'running'
        | 'awaiting_approval'
        | 'cancelling'
        | 'completed'
        | 'failed'
        | 'cancelled';
    }
  | { kind: 'text_delta' | 'reasoning_delta'; text: string }
  | { kind: 'artifact'; artifact: ConnectArtifact }
);

export interface ConnectReceipt {
  schemaVersion: 'execution-receipt/v1';
  executionId: Ref;
  bindingId: Ref;
  policyId: Ref;
  requestedModel: Ref | null;
  servedModel: Ref | null;
  nativeSessionRef: Ref | null;
  nativeTurnRef: Ref | null;
  state: InferenceRunStatus;
  lastSequence: number;
  artifactRefs: readonly Ref[];
  generationResult?: ConnectGenerationResult;
  requestedControls?: ConnectInferenceControls;
  embeddingResult?: unknown;
}

export interface ConnectExecutionPort {
  start(
    request: ConnectInvocation,
    activation: ConnectActivation,
    signal: AbortSignal,
  ): Promise<ConnectReceipt>;
  status(executionId: Ref): ConnectReceipt;
  stream(executionId: Ref, signal: AbortSignal): AsyncIterable<ConnectEvent>;
  decide(
    executionId: Ref,
    approvalId: Ref,
    decision: 'approve' | 'reject',
    signal: AbortSignal,
  ): Promise<ConnectReceipt>;
  interrupt(executionId: Ref, signal: AbortSignal): Promise<ConnectReceipt>;
  reconcile(executionId: Ref, signal: AbortSignal): Promise<ConnectReceipt>;
  release(executionId: Ref): Promise<void>;
}

export interface ProjectConversationOptions {
  system?: string;
  currentPrompt?: string;
  maxHistoryMessages?: number;
  maxTotalUtf8Bytes?: number;
  includeConvergenceSummaries?: boolean;
}

export interface ProjectedConversation {
  conversation: ConnectConversationContext;
  includedNodeIds: readonly Ref[];
  droppedNodeIds: readonly Ref[];
  truncatedByMessageLimit: boolean;
  truncatedByByteLimit: boolean;
  totalUtf8Bytes: number;
}

interface CandidateTurn {
  nodeId: Ref;
  role: 'user' | 'assistant';
  content: string;
}

function utf8Length(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function assertNoNulNonEmpty(text: string, label: string): void {
  if (text.length === 0 || text.includes('\0')) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `${label} must be non-empty and must not contain NUL bytes`,
    );
  }
}

/**
 * Pure Context Projector: builds an IC-3C2 caller-owned `ConversationContext`
 * strictly from `snapshot.ancestorNodeIds` (never sibling branches — INV-01),
 * enforcing completed alternating user/assistant pairs, 128-message and
 * 262,144-UTF-8-byte limits with explicit loss reporting.
 */
export function projectContextSnapshotToConversation(
  graph: InteractionGraph,
  snapshot: ContextSnapshot,
  options?: ProjectConversationOptions,
): ProjectedConversation {
  if (snapshot.graphId !== graph.id) {
    throw new InferenceUIError(
      'CONTEXT_ISOLATION_VIOLATION',
      `Snapshot "${snapshot.id}" belongs to graph "${snapshot.graphId}", not "${graph.id}"`,
    );
  }

  const maxHistoryMessages = options?.maxHistoryMessages ?? IC_MAX_HISTORY_MESSAGES;
  const maxTotalUtf8Bytes =
    options?.maxTotalUtf8Bytes ?? IC_MAX_CONVERSATION_UTF8_BYTES;

  if (!Number.isSafeInteger(maxHistoryMessages) || maxHistoryMessages < 0) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'maxHistoryMessages must be a non-negative safe integer',
    );
  }
  if (!Number.isSafeInteger(maxTotalUtf8Bytes) || maxTotalUtf8Bytes < 1) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'maxTotalUtf8Bytes must be a positive safe integer',
    );
  }

  if (options?.system !== undefined) {
    assertNoNulNonEmpty(options.system, 'system');
  }
  if (options?.currentPrompt !== undefined) {
    assertNoNulNonEmpty(options.currentPrompt, 'currentPrompt');
  }

  const fixedBytes =
    (options?.system ? utf8Length(options.system) : 0) +
    (options?.currentPrompt ? utf8Length(options.currentPrompt) : 0);
  if (fixedBytes > maxTotalUtf8Bytes) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `System + currentPrompt UTF-8 bytes (${fixedBytes}) exceed limit (${maxTotalUtf8Bytes})`,
    );
  }

  const includedBranches = new Set(snapshot.includedBranchIds);
  const excludedBranches = new Set(snapshot.excludedSiblingBranchIds);
  const droppedNodeIds: Ref[] = [];
  const rawTurns: CandidateTurn[] = [];

  for (const nodeId of snapshot.ancestorNodeIds) {
    const node = graph.nodes[nodeId];
    if (!node) {
      throw new InferenceUIError(
        'INVALID_REFERENCE',
        `Snapshot "${snapshot.id}" references missing node "${nodeId}"`,
      );
    }
    if (excludedBranches.has(node.branchId) || !includedBranches.has(node.branchId)) {
      throw new InferenceUIError(
        'CONTEXT_ISOLATION_VIOLATION',
        `Node "${nodeId}" on branch "${node.branchId}" violates snapshot isolation`,
      );
    }

    if (node.payload.kind === 'chat_turn') {
      if (node.payload.role === 'system') {
        droppedNodeIds.push(node.id);
        continue;
      }
      if (
        node.payload.content.trim().length === 0 ||
        node.payload.content.includes('\0')
      ) {
        droppedNodeIds.push(node.id);
        continue;
      }
      rawTurns.push({
        nodeId: node.id,
        role: node.payload.role,
        content: node.payload.content,
      });
    } else if (
      options?.includeConvergenceSummaries &&
      node.payload.kind === 'convergence'
    ) {
      const summary = `[Convergence (${node.payload.strategy})] ${node.payload.summary}`;
      if (!summary.includes('\0')) {
        rawTurns.push({
          nodeId: node.id,
          role: 'assistant',
          content: summary,
        });
      }
    }
  }

  // Collapse consecutive identical roles into alternating turns while tracking contributing nodes.
  const collapsed: { nodeIds: Ref[]; role: 'user' | 'assistant'; content: string }[] =
    [];
  for (const turn of rawTurns) {
    const prev = collapsed[collapsed.length - 1];
    if (prev && prev.role === turn.role) {
      prev.content = `${prev.content}\n\n${turn.content}`;
      prev.nodeIds.push(turn.nodeId);
    } else {
      collapsed.push({
        nodeIds: [turn.nodeId],
        role: turn.role,
        content: turn.content,
      });
    }
  }

  // Enforce completed user/assistant pairs (must start with 'user' and end with 'assistant').
  if (collapsed.length > 0 && collapsed[0].role === 'assistant') {
    const dropped = collapsed.shift()!;
    droppedNodeIds.push(...dropped.nodeIds);
  }
  if (collapsed.length % 2 === 1) {
    const dropped = collapsed.pop()!;
    droppedNodeIds.push(...dropped.nodeIds);
  }

  let truncatedByMessageLimit = false;
  const maxPairs = Math.floor(maxHistoryMessages / 2) * 2;
  while (collapsed.length > maxPairs && collapsed.length >= 2) {
    truncatedByMessageLimit = true;
    const u = collapsed.shift()!;
    const a = collapsed.shift()!;
    droppedNodeIds.push(...u.nodeIds, ...a.nodeIds);
  }

  const computeTotalBytes = () =>
    fixedBytes + collapsed.reduce((acc, m) => acc + utf8Length(m.content), 0);

  let truncatedByByteLimit = false;
  while (computeTotalBytes() > maxTotalUtf8Bytes && collapsed.length >= 2) {
    truncatedByByteLimit = true;
    const u = collapsed.shift()!;
    const a = collapsed.shift()!;
    droppedNodeIds.push(...u.nodeIds, ...a.nodeIds);
  }

  const history: ConnectConversationMessage[] = collapsed.map((m) => ({
    role: m.role,
    content: m.content,
  }));
  const includedNodeIds = collapsed.flatMap((m) => m.nodeIds);

  const conversation: ConnectConversationContext = {
    ...(options?.system !== undefined ? { system: options.system } : {}),
    ...(history.length > 0 ? { history } : {}),
  };

  return {
    conversation,
    includedNodeIds,
    droppedNodeIds,
    truncatedByMessageLimit,
    truncatedByByteLimit,
    totalUtf8Bytes: computeTotalBytes(),
  };
}

export interface DispatchAndStartInput {
  branchId: Ref;
  invocation: ConnectInvocation;
  activation: ConnectActivation;
  runId?: Ref;
  recordDispatchNode?: boolean;
  dispatchIntent?: string;
  targetSurfaceId?: Ref | null;
  targetSurfaceRevision?: number | null;
  bindSurfaceActiveRun?: boolean;
  signal?: AbortSignal;
  actor?: Actor;
}

export interface ConsumeRunStreamOptions {
  signal?: AbortSignal;
  recordLifecycleNodes?: boolean;
  markBranchFailedOnError?: boolean;
  onSurfaceProjection?: (
    event: ConnectEvent,
    run: InferenceRunReference,
  ) => {
    statePatch?: Readonly<Record<string, unknown>>;
    descriptor?: SurfaceDescriptor;
  } | null;
}

export interface RejectedSurfaceUpdate {
  seq: number;
  surfaceId: Ref;
  code: string;
  message: string;
}

export interface ConsumeRunStreamResult {
  run: InferenceRunReference;
  eventsProcessed: number;
  artifactsAttached: number;
  rejectedSurfaceUpdates: readonly RejectedSurfaceUpdate[];
  stopReason: 'terminal' | 'awaiting_approval' | 'disconnected' | 'stream_ended';
}

function toPendingApproval(a: ConnectApproval): PendingApprovalRef {
  return {
    schemaVersion: a.schemaVersion,
    id: a.id,
    executionId: a.executionId,
    nativeRequestRef: a.nativeRequestRef,
    description: a.description,
    expiresAt: a.expiresAt,
    options: [...a.options],
  };
}

function assertValidConnectReceipt(raw: unknown): ConnectReceipt {
  const obj = assertPlainObject(raw, 'connectReceipt');
  if (obj.schemaVersion !== 'execution-receipt/v1') {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'ConnectReceipt schemaVersion must be "execution-receipt/v1"',
    );
  }
  assertNonEmptyString(obj.executionId, 'connectReceipt.executionId');
  assertNonEmptyString(obj.bindingId, 'connectReceipt.bindingId');
  assertNonEmptyString(obj.policyId, 'connectReceipt.policyId');
  return structuredClone(obj) as unknown as ConnectReceipt;
}

/**
 * Bridge between Inference UI Runtime and an Inference Connect ExecutionPort.
 * Inference Connect remains authoritative on execution, approvals, cancellation,
 * and reconciliation; Inference UI never fabricates acknowledged transitions.
 */
export function createConnectBridge(
  runtime: InteractionRuntime,
  port: ConnectExecutionPort,
  options?: { actor?: Actor },
) {
  const defaultActor: Actor = options?.actor ?? {
    kind: 'runtime',
    id: 'inference-connect-bridge',
    label: 'Inference Connect Bridge',
  };

  function getRunOrThrow(runId: Ref): InferenceRunReference {
    const run = runtime.getState().runs[runId];
    if (!run) {
      throw new InferenceUIError('INVALID_REFERENCE', `Unknown run "${runId}"`);
    }
    return run;
  }

  return {
    async dispatchAndStart(input: DispatchAndStartInput): Promise<{
      run: InferenceRunReference;
      receipt: ConnectReceipt;
    }> {
      const actor = input.actor ?? defaultActor;
      const signal = input.signal ?? new AbortController().signal;
      const runId = input.runId ?? `run:${input.invocation.id}`;

      let sourceNodeId: Ref | undefined;
      if (input.recordDispatchNode) {
        const node = runtime.recordInteraction({
          branchId: input.branchId,
          payload: {
            kind: 'inference_dispatch',
            intent: input.dispatchIntent ?? input.invocation.prompt,
            dispatchedRunIds: [runId],
          },
          actor,
        });
        sourceNodeId = node.id;
      }

      runtime.registerInferenceRun({
        branchId: input.branchId,
        ...(sourceNodeId ? { sourceNodeId } : {}),
        runId,
        executionId: input.invocation.id,
        bindingRef: input.invocation.binding.id,
        profileRef: input.invocation.binding.profileRef,
        connectorId: input.invocation.binding.connectorId,
        requestedModel: input.invocation.binding.modelId,
        nativeSessionRef: input.invocation.binding.sessionRef,
        targetSurfaceId: input.targetSurfaceId ?? null,
        targetSurfaceRevision: input.targetSurfaceRevision ?? null,
        bindSurfaceActiveRun: input.bindSurfaceActiveRun,
        actor,
      });

      const receipt = assertValidConnectReceipt(
        await port.start(structuredClone(input.invocation), structuredClone(input.activation), signal),
      );
      if (receipt.executionId !== input.invocation.id) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `ConnectReceipt executionId "${receipt.executionId}" does not match "${input.invocation.id}"`,
        );
      }

      // Sync initial authorizing / started / failed / disconnected receipt state.
      runtime.applyRunEvent({
        runId,
        executionSeq: 1,
        status: 'authorizing',
        actor,
      });

      if (receipt.state === 'running') {
        runtime.applyRunEvent({
          runId,
          executionSeq: 2,
          status: 'running',
          servedModel: receipt.servedModel,
          nativeSessionRef: receipt.nativeSessionRef,
          nativeTurnRef: receipt.nativeTurnRef,
          actor,
        });
      } else if (receipt.state === 'failed') {
        runtime.applyRunEvent({
          runId,
          executionSeq: 2,
          status: 'failed',
          error: {
            code: 'CONNECT_START_FAILED',
            message: `Inference Connect failed during start of "${receipt.executionId}"`,
            at: new Date().toISOString(),
          },
          actor,
        });
      } else if (receipt.state === 'disconnected') {
        runtime.applyRunEvent({
          runId,
          executionSeq: 2,
          status: 'disconnected',
          actor,
        });
      }

      return {
        run: getRunOrThrow(runId),
        receipt,
      };
    },

    async consumeRunStream(
      runId: Ref,
      streamOptions?: ConsumeRunStreamOptions,
    ): Promise<ConsumeRunStreamResult> {
      const initialRun = getRunOrThrow(runId);
      const signal = streamOptions?.signal ?? new AbortController().signal;
      const rejectedSurfaceUpdates: RejectedSurfaceUpdate[] = [];
      let eventsProcessed = 0;
      let artifactsAttached = 0;

      try {
        for await (const rawEvent of port.stream(initialRun.executionId, signal)) {
          const event = rawEvent;
          if (event.executionId !== initialRun.executionId) {
            throw new InferenceUIError(
              'VALIDATION_ERROR',
              `ConnectEvent executionId "${event.executionId}" does not match run executionId "${initialRun.executionId}"`,
            );
          }

          const currentRun = getRunOrThrow(runId);

          switch (event.kind) {
            case 'authorizing':
            case 'started':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: event.kind === 'authorizing' ? 'authorizing' : 'running',
                actor: defaultActor,
              });
              break;

            case 'text_delta':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: currentRun.status,
                textDelta: event.text,
                actor: defaultActor,
              });
              break;

            case 'reasoning_delta':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: currentRun.status,
                actor: defaultActor,
              });
              break;

            case 'approval_required':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: 'awaiting_approval',
                pendingApproval: toPendingApproval(event.approval),
                recordLifecycleNode: streamOptions?.recordLifecycleNodes,
                actor: defaultActor,
              });
              break;

            case 'approval_decided':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: 'running',
                approvalDecision: {
                  approvalId: event.approvalId,
                  decision: event.decision,
                },
                recordLifecycleNode: streamOptions?.recordLifecycleNodes,
                actor: defaultActor,
              });
              break;

            case 'cancel_requested':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: 'cancelling',
                actor: defaultActor,
              });
              break;

            case 'disconnected':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: 'disconnected',
                actor: defaultActor,
              });
              break;

            case 'reconciled':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: event.remoteState,
                reconciledFromDisconnected: true,
                actor: defaultActor,
              });
              break;

            case 'completed': {
              const servedModel =
                event.result?.servedModel ?? event.embedding?.servedModel;
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: 'completed',
                ...(servedModel ? { servedModel } : {}),
                actor: defaultActor,
              });
              break;
            }

            case 'failed':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: 'failed',
                error: {
                  code: 'CONNECT_EXECUTION_FAILED',
                  message: `Execution "${initialRun.executionId}" failed`,
                  at: event.at,
                },
                markBranchFailed: streamOptions?.markBranchFailedOnError,
                actor: defaultActor,
              });
              break;

            case 'cancelled':
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: 'cancelled',
                actor: defaultActor,
              });
              break;

            case 'artifact': {
              assertSha256OrNull(event.artifact.sha256, 'artifact.sha256');
              runtime.applyRunEvent({
                runId,
                executionSeq: event.seq,
                status: currentRun.status,
                ...(event.artifact.nativeTurnRef
                  ? { nativeTurnRef: event.artifact.nativeTurnRef }
                  : {}),
                actor: defaultActor,
              });
              runtime.attachArtifact({
                branchId: currentRun.branchId,
                sourceNodeId: currentRun.sourceNodeId,
                artifactId: event.artifact.id,
                artifactKind: event.artifact.mediaType.startsWith('image/')
                  ? 'image'
                  : event.artifact.mediaType.includes('javascript') ||
                      event.artifact.mediaType.includes('typescript')
                    ? 'code'
                    : 'file',
                title: event.artifact.id,
                mediaType: event.artifact.mediaType,
                contentRef: event.artifact.contentRef,
                executionId: event.artifact.executionId,
                nativeTurnRef: event.artifact.nativeTurnRef,
                runId,
                bytes: event.artifact.bytes,
                sha256: event.artifact.sha256,
                origin: 'inference-run',
                attribution: event.artifact.attribution,
                recordNode: streamOptions?.recordLifecycleNodes,
                actor: defaultActor,
              });
              artifactsAttached += 1;
              break;
            }

            default:
              throw new InferenceUIError(
                'VALIDATION_ERROR',
                `Unsupported ConnectEvent kind "${String((event as { kind: unknown }).kind)}"`,
              );
          }

          eventsProcessed += 1;

          const latestRun = getRunOrThrow(runId);
          if (streamOptions?.onSurfaceProjection && latestRun.targetSurfaceId) {
            const projection = streamOptions.onSurfaceProjection(event, latestRun);
            if (projection) {
              try {
                runtime.mutateSurface({
                  branchId: latestRun.branchId,
                  surfaceId: latestRun.targetSurfaceId,
                  sourceRunId: latestRun.id,
                  ...(projection.statePatch ? { statePatch: projection.statePatch } : {}),
                  ...(projection.descriptor ? { descriptor: projection.descriptor } : {}),
                  actor: defaultActor,
                });
              } catch (err) {
                if (
                  err instanceof InferenceUIError &&
                  (err.code === 'STALE_SURFACE_UPDATE' ||
                    err.code === 'SURFACE_TARGET_MISMATCH' ||
                    err.code === 'TERMINAL_RUN')
                ) {
                  rejectedSurfaceUpdates.push({
                    seq: event.seq,
                    surfaceId: latestRun.targetSurfaceId,
                    code: err.code,
                    message: err.message,
                  });
                } else {
                  throw err;
                }
              }
            }
          }

          if (
            ['completed', 'failed', 'cancelled', 'awaiting_approval', 'disconnected'].includes(
              latestRun.status,
            )
          ) {
            break;
          }
        }
      } catch (err) {
        if (err instanceof InferenceUIError) {
          throw err;
        }
        const afterErr = getRunOrThrow(runId);
        if (['authorizing', 'running', 'cancelling'].includes(afterErr.status)) {
          runtime.applyRunEvent({
            runId,
            executionSeq: afterErr.lastExecutionSeq + 1,
            status: 'disconnected',
            actor: defaultActor,
          });
        } else {
          throw err;
        }
      }

      // If stream ended prematurely while still running/cancelling, mark disconnected (never cancelled).
      const afterStream = getRunOrThrow(runId);
      if (['running', 'cancelling'].includes(afterStream.status)) {
        runtime.applyRunEvent({
          runId,
          executionSeq: afterStream.lastExecutionSeq + 1,
          status: 'disconnected',
          actor: defaultActor,
        });
      }

      const finalRun = getRunOrThrow(runId);
      const stopReason: ConsumeRunStreamResult['stopReason'] = ['completed', 'failed', 'cancelled'].includes(
        finalRun.status,
      )
        ? 'terminal'
        : finalRun.status === 'awaiting_approval'
          ? 'awaiting_approval'
          : finalRun.status === 'disconnected'
            ? 'disconnected'
            : 'stream_ended';

      return {
        run: finalRun,
        eventsProcessed,
        artifactsAttached,
        rejectedSurfaceUpdates,
        stopReason,
      };
    },

    async submitApprovalDecision(
      runId: Ref,
      approvalId: Ref,
      decision: 'approve' | 'reject',
      signal?: AbortSignal,
    ): Promise<ConnectReceipt> {
      const run = getRunOrThrow(runId);
      if (
        run.status !== 'awaiting_approval' ||
        !run.pendingApproval ||
        run.pendingApproval.id !== approvalId
      ) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          `Run "${runId}" is not awaiting approval "${approvalId}"`,
        );
      }

      // Command acknowledgment is NOT a lifecycle transition; wait for acknowledged ConnectEvent.
      const receipt = assertValidConnectReceipt(
        await port.decide(
          run.executionId,
          approvalId,
          decision,
          signal ?? new AbortController().signal,
        ),
      );
      if (receipt.state === 'disconnected' && getRunOrThrow(runId).status !== 'disconnected') {
        runtime.applyRunEvent({
          runId,
          executionSeq: getRunOrThrow(runId).lastExecutionSeq + 1,
          status: 'disconnected',
          actor: defaultActor,
        });
      }
      return receipt;
    },

    async requestInterrupt(runId: Ref, signal?: AbortSignal): Promise<ConnectReceipt> {
      const run = getRunOrThrow(runId);
      if (!['running', 'awaiting_approval'].includes(run.status)) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          `Run "${runId}" in status "${run.status}" is not interruptible`,
        );
      }
      // Do NOT fabricate `cancelled` locally; await remote acknowledgement.
      const receipt = assertValidConnectReceipt(
        await port.interrupt(run.executionId, signal ?? new AbortController().signal),
      );
      if (receipt.state === 'disconnected' && getRunOrThrow(runId).status !== 'disconnected') {
        runtime.applyRunEvent({
          runId,
          executionSeq: getRunOrThrow(runId).lastExecutionSeq + 1,
          status: 'disconnected',
          actor: defaultActor,
        });
      }
      return receipt;
    },

    async reconcileRun(runId: Ref, signal?: AbortSignal): Promise<InferenceRunReference> {
      const run = getRunOrThrow(runId);
      if (run.status !== 'disconnected') {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          `Run "${runId}" is in status "${run.status}", expected "disconnected"`,
        );
      }
      const receipt = assertValidConnectReceipt(
        await port.reconcile(run.executionId, signal ?? new AbortController().signal),
      );
      if (
        ![
          'running',
          'awaiting_approval',
          'cancelling',
          'completed',
          'failed',
          'cancelled',
        ].includes(receipt.state)
      ) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          `Cannot reconcile run "${runId}" to remote state "${receipt.state}"`,
        );
      }
      return runtime.applyRunEvent({
        runId,
        executionSeq: run.lastExecutionSeq + 1,
        status: receipt.state,
        reconciledFromDisconnected: true,
        ...(receipt.servedModel !== null ? { servedModel: receipt.servedModel } : {}),
        ...(receipt.nativeSessionRef !== null
          ? { nativeSessionRef: receipt.nativeSessionRef }
          : {}),
        ...(receipt.nativeTurnRef !== null ? { nativeTurnRef: receipt.nativeTurnRef } : {}),
        actor: defaultActor,
      });
    },

    async releaseRun(runId: Ref): Promise<void> {
      const run = getRunOrThrow(runId);
      if (!['completed', 'failed', 'cancelled'].includes(run.status)) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          `Run "${runId}" is not terminal ("${run.status}") and cannot be released`,
        );
      }
      await port.release(run.executionId);
    },
  };
}

export type ConnectBridge = ReturnType<typeof createConnectBridge>;
