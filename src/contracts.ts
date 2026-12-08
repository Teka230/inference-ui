/**
 * Inference UI — Core Headless Contracts (IUI-1).
 *
 * Provider-neutral, renderer-agnostic interaction graph, branch isolation,
 * multi-surface, multi-inference, artifact, and event-sourced replay contracts.
 *
 * Strictly erasable TypeScript syntax (compatible with Node `--experimental-strip-types`).
 */

export type Ref = string;
export type ISOTimestamp = string;
export type SchemaVersion = 'inference-ui/v1';

export type ActorKind = 'user' | 'agent' | 'system' | 'runtime';

export interface Actor {
  kind: ActorKind;
  id: Ref;
  label?: string;
}

export interface Provenance {
  graphId: Ref;
  branchId: Ref;
  nodeId?: Ref;
  runId?: Ref;
  sourceBranchIds?: readonly Ref[];
  sourceNodeIds?: readonly Ref[];
  actor: Actor;
  eventId: Ref;
  eventSeq: number;
  at: ISOTimestamp;
}

export type InteractionNodeKind =
  | 'root'
  | 'chat_turn'
  | 'surface_mutation'
  | 'surface_projection'
  | 'inference_dispatch'
  | 'approval_request'
  | 'approval_decision'
  | 'artifact_emission'
  | 'convergence'
  | 'system_note';

export interface PendingApprovalRef {
  schemaVersion?: 'approval/v1';
  id: Ref;
  executionId: Ref;
  nativeRequestRef: Ref;
  description: string;
  expiresAt: ISOTimestamp;
  options: readonly ('approve' | 'reject')[];
}

export type SurfaceMode = 'component-based' | 'declarative' | 'code-based';

export type SurfaceDescriptor =
  | {
      mode: 'component-based';
      componentId: string;
      props: Readonly<Record<string, unknown>>;
    }
  | {
      mode: 'declarative';
      dialect: string;
      spec: Readonly<Record<string, unknown>>;
    }
  | {
      mode: 'code-based';
      runtime: string;
      sandboxPolicy: string;
      entryRef: string;
      digest?: string;
    };

export type ConvergenceStrategy = 'synthesis' | 'comparison' | 'selection' | 'custom';

export type InteractionNodePayload =
  | {
      kind: 'root';
      goal: string;
      metadata?: Readonly<Record<string, unknown>>;
    }
  | {
      kind: 'chat_turn';
      role: 'user' | 'assistant' | 'system';
      content: string;
    }
  | {
      kind: 'surface_mutation';
      surfaceId: Ref;
      patch: Readonly<Record<string, unknown>>;
      triggerInference: false;
    }
  | {
      kind: 'surface_projection';
      surfaceId: Ref;
      mode: SurfaceMode;
    }
  | {
      kind: 'inference_dispatch';
      intent: string;
      dispatchedRunIds: readonly Ref[];
    }
  | {
      kind: 'approval_request';
      runId: Ref;
      approval: PendingApprovalRef;
    }
  | {
      kind: 'approval_decision';
      runId: Ref;
      approvalId: Ref;
      decision: 'approve' | 'reject';
    }
  | {
      kind: 'artifact_emission';
      artifactId: Ref;
      runId?: Ref;
    }
  | {
      kind: 'convergence';
      strategy: ConvergenceStrategy;
      summary: string;
      sourceBranchIds: readonly Ref[];
      sourceNodeIds: readonly Ref[];
    }
  | {
      kind: 'system_note';
      message: string;
      metadata?: Readonly<Record<string, unknown>>;
    };

export interface InteractionNode {
  schemaVersion: 'interaction-node/v1';
  id: Ref;
  graphId: Ref;
  branchId: Ref;
  kind: InteractionNodeKind;
  parentIds: readonly Ref[];
  createdSeq: number;
  createdAt: ISOTimestamp;
  payload: InteractionNodePayload;
  runIds: readonly Ref[];
  surfaceIds: readonly Ref[];
  artifactIds: readonly Ref[];
  provenance: Provenance;
}

export type InteractionEdgeKind =
  | 'sequence'
  | 'branch_fork'
  | 'convergence_input'
  | 'reference';

export interface InteractionEdge {
  schemaVersion: 'interaction-edge/v1';
  id: Ref;
  graphId: Ref;
  fromNodeId: Ref;
  toNodeId: Ref;
  kind: InteractionEdgeKind;
  createdSeq: number;
  createdAt: ISOTimestamp;
  metadata?: Readonly<Record<string, unknown>>;
}

export type BranchStatus = 'active' | 'paused' | 'failed' | 'converged' | 'archived';

export interface NativeSessionBinding {
  mode: 'none' | 'ephemeral' | 'attached';
  providerSessionRef: Ref | null;
  connectorId?: Ref;
}

export interface BranchError {
  code: string;
  message: string;
  at: ISOTimestamp;
  runId?: Ref;
}

export interface Branch {
  schemaVersion: 'branch/v1';
  id: Ref;
  graphId: Ref;
  name: string;
  status: BranchStatus;
  originNodeId: Ref;
  parentBranchId: Ref | null;
  headNodeId: Ref;
  revision: number;
  contextScopeId: Ref;
  nativeSessionBinding: NativeSessionBinding;
  runIds: readonly Ref[];
  surfaceIds: readonly Ref[];
  artifactIds: readonly Ref[];
  lastError: BranchError | null;
  createdAt: ISOTimestamp;
  updatedAt: ISOTimestamp;
  provenance: Provenance;
}

export interface ContextReference {
  schemaVersion: 'context-reference/v1';
  kind: 'node' | 'surface' | 'artifact' | 'run' | 'external';
  refId: Ref;
  branchId: Ref;
  role: 'ancestor' | 'convergence_source' | 'attached';
  revision?: number;
  digest?: string;
  provenanceNodeId?: Ref;
}

export interface ContextSnapshot {
  schemaVersion: 'context-snapshot/v1';
  id: Ref;
  graphId: Ref;
  branchId: Ref;
  targetNodeId: Ref;
  branchRevision: number;
  graphRevision: number;
  ancestorNodeIds: readonly Ref[];
  includedBranchIds: readonly Ref[];
  excludedSiblingBranchIds: readonly Ref[];
  references: readonly ContextReference[];
  digest: string;
  createdAt: ISOTimestamp;
}

/**
 * Aligned 1:1 with Inference Connect `State` in `src/contracts.ts`.
 */
export type InferenceRunStatus =
  | 'created'
  | 'authorizing'
  | 'running'
  | 'awaiting_approval'
  | 'cancelling'
  | 'disconnected'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface RunError {
  code: string;
  message: string;
  at: ISOTimestamp;
}

export interface InferenceRunReference {
  schemaVersion: 'inference-run-ref/v1';
  id: Ref;
  executionId: Ref;
  graphId: Ref;
  branchId: Ref;
  sourceNodeId: Ref;
  bindingRef: Ref | null;
  profileRef: Ref | null;
  connectorId: Ref | null;
  requestedModel: Ref | null;
  servedModel: Ref | null;
  nativeSessionRef: Ref | null;
  nativeTurnRef: Ref | null;
  status: InferenceRunStatus;
  lastExecutionSeq: number;
  pendingApproval: PendingApprovalRef | null;
  targetSurfaceId: Ref | null;
  targetSurfaceRevision: number | null;
  outputText: string;
  artifactIds: readonly Ref[];
  error: RunError | null;
  createdAt: ISOTimestamp;
  updatedAt: ISOTimestamp;
  provenance: Provenance;
}

export type SurfaceStatus = 'active' | 'superseded' | 'archived';

export interface SurfaceReference {
  schemaVersion: 'surface-ref/v1';
  id: Ref;
  graphId: Ref;
  branchId: Ref;
  originNodeId: Ref;
  mode: SurfaceMode;
  kind: string;
  title: string;
  revision: number;
  status: SurfaceStatus;
  descriptor: SurfaceDescriptor;
  state: Readonly<Record<string, unknown>>;
  activeRunId: Ref | null;
  boundRunIds: readonly Ref[];
  createdAt: ISOTimestamp;
  updatedAt: ISOTimestamp;
  provenance: Provenance;
}

export type ArtifactKind = 'code' | 'document' | 'image' | 'file' | 'data' | 'other';
export type ArtifactOrigin = 'inference-run' | 'local-interaction' | 'convergence' | 'external';

export interface ArtifactReference {
  schemaVersion: 'artifact-ref/v1';
  id: Ref;
  graphId: Ref;
  branchId: Ref;
  sourceNodeId: Ref;
  kind: ArtifactKind;
  title: string;
  mediaType: string;
  contentRef: Ref;
  executionId: Ref | null;
  nativeTurnRef: Ref | null;
  bytes: number | null;
  sha256: string | null;
  origin: ArtifactOrigin;
  attribution: 'verified' | 'unverified';
  createdAt: ISOTimestamp;
  provenance: Provenance;
}

export type InteractionEventBody =
  | {
      kind: 'graph_created';
      title: string;
      rootNodeId: Ref;
      defaultBranchId: Ref;
      defaultBranchName: string;
      contextScopeId: Ref;
      goal: string;
      metadata?: Readonly<Record<string, unknown>>;
    }
  | {
      kind: 'branch_created';
      branchId: Ref;
      name: string;
      originNodeId: Ref;
      parentBranchId: Ref | null;
      contextScopeId: Ref;
      nativeSessionBinding: NativeSessionBinding;
      forkEdgeId: Ref;
    }
  | {
      kind: 'branch_status_changed';
      branchId: Ref;
      status: BranchStatus;
      error?: BranchError | null;
    }
  | {
      kind: 'interaction_recorded';
      branchId: Ref;
      nodeId: Ref;
      parentNodeIds: readonly Ref[];
      edgeIds: readonly Ref[];
      payload: InteractionNodePayload;
    }
  | {
      kind: 'branch_converged';
      targetBranchId: Ref;
      createTargetBranch?: {
        name: string;
        contextScopeId: Ref;
        nativeSessionBinding: NativeSessionBinding;
      };
      convergenceNodeId: Ref;
      sourceBranchIds: readonly Ref[];
      sourceNodeIds: readonly Ref[];
      convergenceEdgeIds: readonly Ref[];
      sequenceEdgeId?: Ref;
      strategy: ConvergenceStrategy;
      summary: string;
    }
  | {
      kind: 'surface_created';
      branchId: Ref;
      originNodeId: Ref;
      surfaceId: Ref;
      surfaceKind: string;
      title: string;
      descriptor: SurfaceDescriptor;
      initialState: Readonly<Record<string, unknown>>;
    }
  | {
      kind: 'surface_mutated';
      branchId: Ref;
      surfaceId: Ref;
      originNodeId?: Ref;
      sourceRunId?: Ref;
      expectedSurfaceRevision?: number;
      statePatch?: Readonly<Record<string, unknown>>;
      descriptor?: SurfaceDescriptor;
      status?: SurfaceStatus;
      activeRunId?: Ref | null;
    }
  | {
      kind: 'inference_run_registered';
      branchId: Ref;
      sourceNodeId: Ref;
      runId: Ref;
      executionId: Ref;
      bindingRef: Ref | null;
      profileRef: Ref | null;
      connectorId: Ref | null;
      requestedModel: Ref | null;
      nativeSessionRef: Ref | null;
      targetSurfaceId: Ref | null;
      targetSurfaceRevision: number | null;
      bindSurfaceActiveRun?: boolean;
    }
  | {
      kind: 'inference_run_updated';
      runId: Ref;
      executionSeq: number;
      status: InferenceRunStatus;
      servedModel?: Ref | null;
      nativeSessionRef?: Ref | null;
      nativeTurnRef?: Ref | null;
      textDelta?: string;
      pendingApproval?: PendingApprovalRef | null;
      approvalDecision?: {
        approvalId: Ref;
        decision: 'approve' | 'reject';
      };
      reconciledFromDisconnected?: boolean;
      error?: RunError | null;
      markBranchFailed?: boolean;
      targetSurfaceId?: Ref | null;
      targetSurfaceRevision?: number | null;
    }
  | {
      kind: 'artifact_attached';
      branchId: Ref;
      sourceNodeId: Ref;
      artifactId: Ref;
      artifactKind: ArtifactKind;
      title: string;
      mediaType: string;
      contentRef: Ref;
      executionId: Ref | null;
      nativeTurnRef: Ref | null;
      runId?: Ref | null;
      bytes: number | null;
      sha256: string | null;
      origin: ArtifactOrigin;
      attribution: 'verified' | 'unverified';
    }
  | {
      kind: 'context_snapshot_captured';
      snapshot: ContextSnapshot;
    };

export type InteractionEvent = {
  schemaVersion: 'interaction-event/v1';
  id: Ref;
  graphId: Ref;
  seq: number;
  at: ISOTimestamp;
  actor: Actor;
  causationEventId?: Ref;
} & InteractionEventBody;

export interface InteractionGraph {
  schemaVersion: SchemaVersion;
  id: Ref;
  title: string;
  rootNodeId: Ref;
  defaultBranchId: Ref;
  revision: number;
  createdAt: ISOTimestamp;
  updatedAt: ISOTimestamp;
  branches: Readonly<Record<Ref, Branch>>;
  nodes: Readonly<Record<Ref, InteractionNode>>;
  edges: Readonly<Record<Ref, InteractionEdge>>;
  runs: Readonly<Record<Ref, InferenceRunReference>>;
  surfaces: Readonly<Record<Ref, SurfaceReference>>;
  artifacts: Readonly<Record<Ref, ArtifactReference>>;
  snapshots: Readonly<Record<Ref, ContextSnapshot>>;
  events: readonly InteractionEvent[];
}

export interface ProvenanceTrace {
  targetKind: 'node' | 'branch' | 'surface' | 'artifact' | 'run';
  targetId: Ref;
  branchId: Ref;
  provenance: Provenance;
  originatingEvent: InteractionEvent | null;
  ancestorNodeIds: readonly Ref[];
  convergenceSources: {
    branchIds: readonly Ref[];
    nodeIds: readonly Ref[];
  };
}

export type InferenceUIErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_REFERENCE'
  | 'CYCLE_DETECTED'
  | 'REVISION_CONFLICT'
  | 'STALE_SURFACE_UPDATE'
  | 'SURFACE_TARGET_MISMATCH'
  | 'TERMINAL_RUN'
  | 'INVALID_RUN_TRANSITION'
  | 'DUPLICATE_ID'
  | 'SEQUENCE_ERROR'
  | 'INTEGRITY_ERROR'
  | 'CONTEXT_ISOLATION_VIOLATION'
  | 'AUTHORITY_DENIED';

export class InferenceUIError extends Error {
  readonly code: InferenceUIErrorCode;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(
    code: InferenceUIErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'InferenceUIError';
    this.code = code;
    this.details = details;
  }
}
