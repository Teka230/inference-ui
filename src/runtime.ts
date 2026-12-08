import {
  InferenceUIError,
  type Actor,
  type ArtifactKind,
  type ArtifactOrigin,
  type ArtifactReference,
  type Branch,
  type BranchError,
  type BranchStatus,
  type ContextSnapshot,
  type ConvergenceStrategy,
  type ISOTimestamp,
  type InferenceRunReference,
  type InferenceRunStatus,
  type InteractionEvent,
  type InteractionEventBody,
  type InteractionGraph,
  type InteractionNode,
  type InteractionNodePayload,
  type NativeSessionBinding,
  type PendingApprovalRef,
  type ProvenanceTrace,
  type Ref,
  type RunError,
  type SurfaceDescriptor,
  type SurfaceReference,
  type SurfaceStatus,
} from './contracts.ts';
import {
  buildContextSnapshot,
  resolveAncestors,
  traceProvenance,
} from './graph.ts';
import { applyEvent, replayEvents } from './reducer.ts';
import { restoreGraph, serializeGraph } from './serialization.ts';

export type RuntimeListener = (
  event: InteractionEvent,
  graph: InteractionGraph,
) => void;

export interface CreateGraphOptions {
  graphId?: Ref;
  title: string;
  goal: string;
  defaultBranchId?: Ref;
  defaultBranchName?: string;
  rootNodeId?: Ref;
  contextScopeId?: Ref;
  metadata?: Readonly<Record<string, unknown>>;
  actor?: Actor;
  now?: () => ISOTimestamp;
  nextId?: (prefix: string) => Ref;
}

export interface HydrateRuntimeOptions {
  now?: () => ISOTimestamp;
  nextId?: (prefix: string) => Ref;
}

export interface CreateBranchInput {
  branchId?: Ref;
  name: string;
  fromNodeId: Ref;
  parentBranchId?: Ref | null;
  contextScopeId?: Ref;
  nativeSessionBinding?: NativeSessionBinding;
  actor: Actor;
  expectedGraphRevision?: number;
  causationEventId?: Ref;
}

export interface RecordInteractionInput {
  branchId: Ref;
  nodeId?: Ref;
  parentNodeIds?: readonly Ref[];
  payload: InteractionNodePayload;
  actor: Actor;
  expectedGraphRevision?: number;
  expectedBranchRevision?: number;
  causationEventId?: Ref;
}

export interface CreateSurfaceInput {
  branchId: Ref;
  originNodeId?: Ref;
  surfaceId?: Ref;
  surfaceKind: string;
  title: string;
  descriptor: SurfaceDescriptor;
  initialState?: Readonly<Record<string, unknown>>;
  actor: Actor;
  expectedGraphRevision?: number;
  expectedBranchRevision?: number;
  causationEventId?: Ref;
}

export interface MutateSurfaceInput {
  branchId: Ref;
  surfaceId: Ref;
  originNodeId?: Ref;
  sourceRunId?: Ref;
  statePatch?: Readonly<Record<string, unknown>>;
  descriptor?: SurfaceDescriptor;
  status?: SurfaceStatus;
  activeRunId?: Ref | null;
  recordNode?: boolean;
  actor: Actor;
  expectedGraphRevision?: number;
  expectedBranchRevision?: number;
  expectedSurfaceRevision?: number;
  causationEventId?: Ref;
}

export interface RegisterRunInput {
  branchId: Ref;
  sourceNodeId?: Ref;
  runId?: Ref;
  executionId: Ref;
  bindingRef?: Ref | null;
  profileRef?: Ref | null;
  connectorId?: Ref | null;
  requestedModel?: Ref | null;
  nativeSessionRef?: Ref | null;
  targetSurfaceId?: Ref | null;
  targetSurfaceRevision?: number | null;
  bindSurfaceActiveRun?: boolean;
  actor: Actor;
  expectedGraphRevision?: number;
  expectedBranchRevision?: number;
  causationEventId?: Ref;
}

export interface ApplyRunEventInput {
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
  recordLifecycleNode?: boolean;
  actor: Actor;
  expectedGraphRevision?: number;
  causationEventId?: Ref;
}

export interface AttachArtifactInput {
  branchId: Ref;
  sourceNodeId?: Ref;
  artifactId?: Ref;
  artifactKind: ArtifactKind;
  title: string;
  mediaType: string;
  contentRef: Ref;
  executionId?: Ref | null;
  nativeTurnRef?: Ref | null;
  runId?: Ref | null;
  bytes?: number | null;
  sha256?: string | null;
  origin: ArtifactOrigin;
  attribution?: 'verified' | 'unverified';
  recordNode?: boolean;
  actor: Actor;
  expectedGraphRevision?: number;
  expectedBranchRevision?: number;
  causationEventId?: Ref;
}

export interface SetBranchStatusInput {
  branchId: Ref;
  status: BranchStatus;
  error?: BranchError | null;
  actor: Actor;
  expectedGraphRevision?: number;
  expectedBranchRevision?: number;
  causationEventId?: Ref;
}

export interface ConvergeBranchesInput {
  targetBranchId?: Ref;
  createTargetBranch?: {
    name: string;
    contextScopeId?: Ref;
    nativeSessionBinding?: NativeSessionBinding;
  };
  sourceBranchIds: readonly Ref[];
  sourceNodeIds: readonly Ref[];
  strategy: ConvergenceStrategy;
  summary: string;
  actor: Actor;
  expectedGraphRevision?: number;
  expectedTargetBranchRevision?: number;
  causationEventId?: Ref;
}

export interface CaptureContextSnapshotInput {
  branchId: Ref;
  targetNodeId?: Ref;
  snapshotId?: Ref;
  persist?: boolean;
  actor?: Actor;
}

function defaultIdFactory(): (prefix: string) => Ref {
  let counter = 0;
  return (prefix: string) => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

export class InteractionRuntime {
  private state: InteractionGraph;
  private readonly clock: () => ISOTimestamp;
  private readonly idGen: (prefix: string) => Ref;
  private readonly listeners: Set<RuntimeListener>;

  constructor(
    initialGraph: InteractionGraph,
    options?: HydrateRuntimeOptions,
  ) {
    this.state = structuredClone(initialGraph);
    this.clock = options?.now ?? (() => new Date().toISOString());
    this.idGen = options?.nextId ?? defaultIdFactory();
    this.listeners = new Set<RuntimeListener>();
  }

  static create(options: CreateGraphOptions): InteractionRuntime {
    const now = options.now ?? (() => new Date().toISOString());
    const nextId = options.nextId ?? defaultIdFactory();
    const graphId = options.graphId ?? nextId('graph');
    const rootNodeId = options.rootNodeId ?? nextId('node');
    const defaultBranchId = options.defaultBranchId ?? nextId('branch');
    const defaultBranchName = options.defaultBranchName ?? 'main';
    const contextScopeId = options.contextScopeId ?? `scope:${defaultBranchId}`;
    const actor: Actor = options.actor ?? {
      kind: 'system',
      id: 'runtime',
      label: 'Inference UI Runtime',
    };
    const at = now();
    const event: InteractionEvent = {
      schemaVersion: 'interaction-event/v1',
      id: nextId('evt'),
      graphId,
      seq: 1,
      at,
      actor,
      kind: 'graph_created',
      title: options.title,
      rootNodeId,
      defaultBranchId,
      defaultBranchName,
      contextScopeId,
      goal: options.goal,
      ...(options.metadata !== undefined ? { metadata: structuredClone(options.metadata) } : {}),
    };
    const initialGraph = applyEvent(null, event);
    return new InteractionRuntime(initialGraph, { now, nextId });
  }

  static fromGraph(
    graph: InteractionGraph,
    options?: HydrateRuntimeOptions,
  ): InteractionRuntime {
    const replayed = replayEvents(graph.events);
    return new InteractionRuntime(replayed, options);
  }

  static fromSerialized(
    serialized: string,
    options?: HydrateRuntimeOptions & { verifyReplay?: boolean },
  ): InteractionRuntime {
    const restored = restoreGraph(serialized, {
      verifyReplay: options?.verifyReplay,
    });
    return new InteractionRuntime(restored, options);
  }

  getState(): InteractionGraph {
    return structuredClone(this.state);
  }

  subscribe(listener: RuntimeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private assertOcc(options: {
    expectedGraphRevision?: number;
    branchId?: Ref;
    expectedBranchRevision?: number;
    surfaceId?: Ref;
    expectedSurfaceRevision?: number;
  }): void {
    if (
      options.expectedGraphRevision !== undefined &&
      options.expectedGraphRevision !== this.state.revision
    ) {
      throw new InferenceUIError(
        'REVISION_CONFLICT',
        `Graph revision conflict: expected ${options.expectedGraphRevision}, actual ${this.state.revision}`,
        {
          expectedGraphRevision: options.expectedGraphRevision,
          actualGraphRevision: this.state.revision,
        },
      );
    }
    if (options.branchId !== undefined && options.expectedBranchRevision !== undefined) {
      const branch = this.state.branches[options.branchId];
      if (!branch) {
        throw new InferenceUIError(
          'INVALID_REFERENCE',
          `Unknown branch "${options.branchId}"`,
        );
      }
      if (options.expectedBranchRevision !== branch.revision) {
        throw new InferenceUIError(
          'REVISION_CONFLICT',
          `Branch "${options.branchId}" revision conflict: expected ${options.expectedBranchRevision}, actual ${branch.revision}`,
          {
            branchId: options.branchId,
            expectedBranchRevision: options.expectedBranchRevision,
            actualBranchRevision: branch.revision,
          },
        );
      }
    }
    if (options.surfaceId !== undefined && options.expectedSurfaceRevision !== undefined) {
      const surface = this.state.surfaces[options.surfaceId];
      if (!surface) {
        throw new InferenceUIError(
          'INVALID_REFERENCE',
          `Unknown surface "${options.surfaceId}"`,
        );
      }
      if (options.expectedSurfaceRevision !== surface.revision) {
        throw new InferenceUIError(
          'REVISION_CONFLICT',
          `Surface "${options.surfaceId}" revision conflict: expected ${options.expectedSurfaceRevision}, actual ${surface.revision}`,
          {
            surfaceId: options.surfaceId,
            expectedSurfaceRevision: options.expectedSurfaceRevision,
            actualSurfaceRevision: surface.revision,
          },
        );
      }
    }
  }

  private commit(
    bodies: readonly {
      body: InteractionEventBody;
      actor: Actor;
      causationEventId?: Ref;
    }[],
  ): readonly InteractionEvent[] {
    let draft = this.state;
    const committed: InteractionEvent[] = [];
    for (const item of bodies) {
      const seq = draft.revision + 1;
      const event = {
        schemaVersion: 'interaction-event/v1',
        id: this.idGen('evt'),
        graphId: draft.id,
        seq,
        at: this.clock(),
        actor: structuredClone(item.actor),
        ...(item.causationEventId !== undefined
          ? { causationEventId: item.causationEventId }
          : {}),
        ...item.body,
      } as InteractionEvent;
      draft = applyEvent(draft, event);
      committed.push(event);
    }
    this.state = draft;
    for (const evt of committed) {
      for (const listener of this.listeners) {
        listener(structuredClone(evt), structuredClone(this.state));
      }
    }
    return committed.map((e) => structuredClone(e));
  }

  createBranch(input: CreateBranchInput): Branch {
    this.assertOcc({ expectedGraphRevision: input.expectedGraphRevision });
    const originNode = this.state.nodes[input.fromNodeId];
    if (!originNode) {
      throw new InferenceUIError(
        'INVALID_REFERENCE',
        `Unknown fromNodeId "${input.fromNodeId}"`,
      );
    }
    const branchId = input.branchId ?? this.idGen('branch');
    const parentBranchId =
      input.parentBranchId !== undefined ? input.parentBranchId : originNode.branchId;
    const contextScopeId = input.contextScopeId ?? `scope:${branchId}`;
    const nativeSessionBinding: NativeSessionBinding = input.nativeSessionBinding ?? {
      mode: 'none',
      providerSessionRef: null,
    };

    this.commit([
      {
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'branch_created',
          branchId,
          name: input.name,
          originNodeId: originNode.id,
          parentBranchId,
          contextScopeId,
          nativeSessionBinding,
          forkEdgeId: this.idGen('edge'),
        },
      },
    ]);
    return structuredClone(this.state.branches[branchId]);
  }

  recordInteraction(input: RecordInteractionInput): InteractionNode {
    this.assertOcc({
      expectedGraphRevision: input.expectedGraphRevision,
      branchId: input.branchId,
      expectedBranchRevision: input.expectedBranchRevision,
    });
    const branch = this.state.branches[input.branchId];
    if (!branch) {
      throw new InferenceUIError(
        'INVALID_REFERENCE',
        `Unknown branch "${input.branchId}"`,
      );
    }
    const nodeId = input.nodeId ?? this.idGen('node');
    const parentNodeIds = input.parentNodeIds ?? [branch.headNodeId];
    const edgeIds = parentNodeIds.map(() => this.idGen('edge'));

    this.commit([
      {
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'interaction_recorded',
          branchId: branch.id,
          nodeId,
          parentNodeIds,
          edgeIds,
          payload: input.payload,
        },
      },
    ]);
    return structuredClone(this.state.nodes[nodeId]);
  }

  createSurface(input: CreateSurfaceInput): SurfaceReference {
    this.assertOcc({
      expectedGraphRevision: input.expectedGraphRevision,
      branchId: input.branchId,
      expectedBranchRevision: input.expectedBranchRevision,
    });
    const branch = this.state.branches[input.branchId];
    if (!branch) {
      throw new InferenceUIError(
        'INVALID_REFERENCE',
        `Unknown branch "${input.branchId}"`,
      );
    }
    const surfaceId = input.surfaceId ?? this.idGen('surface');
    const originNodeId = input.originNodeId ?? branch.headNodeId;

    this.commit([
      {
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'surface_created',
          branchId: branch.id,
          originNodeId,
          surfaceId,
          surfaceKind: input.surfaceKind,
          title: input.title,
          descriptor: input.descriptor,
          initialState: input.initialState ?? {},
        },
      },
    ]);
    return structuredClone(this.state.surfaces[surfaceId]);
  }

  mutateSurface(input: MutateSurfaceInput): SurfaceReference {
    this.assertOcc({
      expectedGraphRevision: input.expectedGraphRevision,
      branchId: input.branchId,
      expectedBranchRevision: input.expectedBranchRevision,
      surfaceId: input.sourceRunId ? undefined : input.surfaceId,
      expectedSurfaceRevision: input.sourceRunId ? undefined : input.expectedSurfaceRevision,
    });
    const branch = this.state.branches[input.branchId];
    if (!branch) {
      throw new InferenceUIError(
        'INVALID_REFERENCE',
        `Unknown branch "${input.branchId}"`,
      );
    }

    const events: {
      body: InteractionEventBody;
      actor: Actor;
      causationEventId?: Ref;
    }[] = [
      {
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'surface_mutated',
          branchId: input.branchId,
          surfaceId: input.surfaceId,
          ...(input.originNodeId !== undefined ? { originNodeId: input.originNodeId } : {}),
          ...(input.sourceRunId !== undefined ? { sourceRunId: input.sourceRunId } : {}),
          ...(input.expectedSurfaceRevision !== undefined
            ? { expectedSurfaceRevision: input.expectedSurfaceRevision }
            : {}),
          ...(input.statePatch !== undefined ? { statePatch: input.statePatch } : {}),
          ...(input.descriptor !== undefined ? { descriptor: input.descriptor } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.activeRunId !== undefined ? { activeRunId: input.activeRunId } : {}),
        },
      },
    ];

    if (input.recordNode && !input.sourceRunId) {
      const nodeId = this.idGen('node');
      events.push({
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'interaction_recorded',
          branchId: branch.id,
          nodeId,
          parentNodeIds: [branch.headNodeId],
          edgeIds: [this.idGen('edge')],
          payload: {
            kind: 'surface_mutation',
            surfaceId: input.surfaceId,
            patch: input.statePatch ?? {},
            triggerInference: false,
          },
        },
      });
    }

    this.commit(events);
    return structuredClone(this.state.surfaces[input.surfaceId]);
  }

  registerInferenceRun(input: RegisterRunInput): InferenceRunReference {
    this.assertOcc({
      expectedGraphRevision: input.expectedGraphRevision,
      branchId: input.branchId,
      expectedBranchRevision: input.expectedBranchRevision,
    });
    const branch = this.state.branches[input.branchId];
    if (!branch) {
      throw new InferenceUIError(
        'INVALID_REFERENCE',
        `Unknown branch "${input.branchId}"`,
      );
    }
    const runId = input.runId ?? this.idGen('run');
    const sourceNodeId = input.sourceNodeId ?? branch.headNodeId;
    const targetSurfaceId = input.targetSurfaceId ?? null;
    let targetSurfaceRevision: number | null =
      input.targetSurfaceRevision !== undefined ? input.targetSurfaceRevision : null;
    if (targetSurfaceId !== null && targetSurfaceRevision === null) {
      const surface = this.state.surfaces[targetSurfaceId];
      if (surface) {
        targetSurfaceRevision = surface.revision;
      }
    }

    this.commit([
      {
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'inference_run_registered',
          branchId: branch.id,
          sourceNodeId,
          runId,
          executionId: input.executionId,
          bindingRef: input.bindingRef ?? null,
          profileRef: input.profileRef ?? null,
          connectorId: input.connectorId ?? null,
          requestedModel: input.requestedModel ?? null,
          nativeSessionRef: input.nativeSessionRef ?? null,
          targetSurfaceId,
          targetSurfaceRevision,
          ...(input.bindSurfaceActiveRun !== undefined
            ? { bindSurfaceActiveRun: input.bindSurfaceActiveRun }
            : {}),
        },
      },
    ]);
    return structuredClone(this.state.runs[runId]);
  }

  applyRunEvent(input: ApplyRunEventInput): InferenceRunReference {
    this.assertOcc({ expectedGraphRevision: input.expectedGraphRevision });
    const run = this.state.runs[input.runId];
    if (!run) {
      throw new InferenceUIError('INVALID_REFERENCE', `Unknown run "${input.runId}"`);
    }
    const branch = this.state.branches[run.branchId];

    const events: {
      body: InteractionEventBody;
      actor: Actor;
      causationEventId?: Ref;
    }[] = [
      {
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'inference_run_updated',
          runId: input.runId,
          executionSeq: input.executionSeq,
          status: input.status,
          ...(input.servedModel !== undefined ? { servedModel: input.servedModel } : {}),
          ...(input.nativeSessionRef !== undefined
            ? { nativeSessionRef: input.nativeSessionRef }
            : {}),
          ...(input.nativeTurnRef !== undefined
            ? { nativeTurnRef: input.nativeTurnRef }
            : {}),
          ...(input.textDelta !== undefined ? { textDelta: input.textDelta } : {}),
          ...(input.pendingApproval !== undefined
            ? { pendingApproval: input.pendingApproval }
            : {}),
          ...(input.approvalDecision !== undefined
            ? { approvalDecision: input.approvalDecision }
            : {}),
          ...(input.reconciledFromDisconnected !== undefined
            ? { reconciledFromDisconnected: input.reconciledFromDisconnected }
            : {}),
          ...(input.error !== undefined ? { error: input.error } : {}),
          ...(input.markBranchFailed !== undefined
            ? { markBranchFailed: input.markBranchFailed }
            : {}),
          ...(input.targetSurfaceId !== undefined
            ? { targetSurfaceId: input.targetSurfaceId }
            : {}),
          ...(input.targetSurfaceRevision !== undefined
            ? { targetSurfaceRevision: input.targetSurfaceRevision }
            : {}),
        },
      },
    ];

    if (input.recordLifecycleNode && branch) {
      if (input.status === 'awaiting_approval' && input.pendingApproval) {
        events.push({
          actor: input.actor,
          causationEventId: input.causationEventId,
          body: {
            kind: 'interaction_recorded',
            branchId: branch.id,
            nodeId: this.idGen('node'),
            parentNodeIds: [branch.headNodeId],
            edgeIds: [this.idGen('edge')],
            payload: {
              kind: 'approval_request',
              runId: run.id,
              approval: input.pendingApproval,
            },
          },
        });
      } else if (input.approvalDecision) {
        events.push({
          actor: input.actor,
          causationEventId: input.causationEventId,
          body: {
            kind: 'interaction_recorded',
            branchId: branch.id,
            nodeId: this.idGen('node'),
            parentNodeIds: [branch.headNodeId],
            edgeIds: [this.idGen('edge')],
            payload: {
              kind: 'approval_decision',
              runId: run.id,
              approvalId: input.approvalDecision.approvalId,
              decision: input.approvalDecision.decision,
            },
          },
        });
      }
    }

    this.commit(events);
    return structuredClone(this.state.runs[input.runId]);
  }

  attachArtifact(input: AttachArtifactInput): ArtifactReference {
    this.assertOcc({
      expectedGraphRevision: input.expectedGraphRevision,
      branchId: input.branchId,
      expectedBranchRevision: input.expectedBranchRevision,
    });
    const branch = this.state.branches[input.branchId];
    if (!branch) {
      throw new InferenceUIError(
        'INVALID_REFERENCE',
        `Unknown branch "${input.branchId}"`,
      );
    }
    const artifactId = input.artifactId ?? this.idGen('artifact');
    let sourceNodeId = input.sourceNodeId ?? branch.headNodeId;

    const events: {
      body: InteractionEventBody;
      actor: Actor;
      causationEventId?: Ref;
    }[] = [];

    if (input.recordNode) {
      const emissionNodeId = this.idGen('node');
      events.push({
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'interaction_recorded',
          branchId: branch.id,
          nodeId: emissionNodeId,
          parentNodeIds: [branch.headNodeId],
          edgeIds: [this.idGen('edge')],
          payload: {
            kind: 'artifact_emission',
            artifactId,
            ...(input.runId ? { runId: input.runId } : {}),
          },
        },
      });
      sourceNodeId = emissionNodeId;
    }

    events.push({
      actor: input.actor,
      causationEventId: input.causationEventId,
      body: {
        kind: 'artifact_attached',
        branchId: branch.id,
        sourceNodeId,
        artifactId,
        artifactKind: input.artifactKind,
        title: input.title,
        mediaType: input.mediaType,
        contentRef: input.contentRef,
        executionId: input.executionId ?? null,
        nativeTurnRef: input.nativeTurnRef ?? null,
        ...(input.runId !== undefined ? { runId: input.runId } : {}),
        bytes: input.bytes ?? null,
        sha256: input.sha256 ?? null,
        origin: input.origin,
        attribution: input.attribution ?? 'unverified',
      },
    });

    this.commit(events);
    return structuredClone(this.state.artifacts[artifactId]);
  }

  setBranchStatus(input: SetBranchStatusInput): Branch {
    this.assertOcc({
      expectedGraphRevision: input.expectedGraphRevision,
      branchId: input.branchId,
      expectedBranchRevision: input.expectedBranchRevision,
    });
    this.commit([
      {
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'branch_status_changed',
          branchId: input.branchId,
          status: input.status,
          ...(input.error !== undefined ? { error: input.error } : {}),
        },
      },
    ]);
    return structuredClone(this.state.branches[input.branchId]);
  }

  convergeBranches(input: ConvergeBranchesInput): {
    targetBranch: Branch;
    convergenceNode: InteractionNode;
  } {
    this.assertOcc({
      expectedGraphRevision: input.expectedGraphRevision,
      ...(input.createTargetBranch
        ? {}
        : {
            branchId: input.targetBranchId,
            expectedBranchRevision: input.expectedTargetBranchRevision,
          }),
    });

    const targetBranchId = input.targetBranchId ?? this.idGen('branch');
    const convergenceNodeId = this.idGen('node');
    const convergenceEdgeIds = input.sourceNodeIds.map(() => this.idGen('edge'));
    const createTargetBranch = input.createTargetBranch
      ? {
          name: input.createTargetBranch.name,
          contextScopeId:
            input.createTargetBranch.contextScopeId ?? `scope:${targetBranchId}`,
          nativeSessionBinding: input.createTargetBranch.nativeSessionBinding ?? {
            mode: 'none' as const,
            providerSessionRef: null,
          },
        }
      : undefined;

    this.commit([
      {
        actor: input.actor,
        causationEventId: input.causationEventId,
        body: {
          kind: 'branch_converged',
          targetBranchId,
          ...(createTargetBranch ? { createTargetBranch } : {}),
          convergenceNodeId,
          sourceBranchIds: input.sourceBranchIds,
          sourceNodeIds: input.sourceNodeIds,
          convergenceEdgeIds,
          ...(createTargetBranch ? {} : { sequenceEdgeId: this.idGen('edge') }),
          strategy: input.strategy,
          summary: input.summary,
        },
      },
    ]);

    return {
      targetBranch: structuredClone(this.state.branches[targetBranchId]),
      convergenceNode: structuredClone(this.state.nodes[convergenceNodeId]),
    };
  }

  resolveAncestors(targetNodeId: Ref): readonly Ref[] {
    return resolveAncestors(this.state, targetNodeId);
  }

  captureContextSnapshot(input: CaptureContextSnapshotInput): ContextSnapshot {
    const snapshotId = input.snapshotId ?? this.idGen('snapshot');
    const snapshot = buildContextSnapshot(this.state, {
      branchId: input.branchId,
      targetNodeId: input.targetNodeId,
      snapshotId,
      at: this.clock(),
    });
    if (input.persist) {
      this.commit([
        {
          actor: input.actor ?? {
            kind: 'runtime',
            id: 'context-snapshot',
          },
          body: {
            kind: 'context_snapshot_captured',
            snapshot,
          },
        },
      ]);
      return structuredClone(this.state.snapshots[snapshotId]);
    }
    return structuredClone(snapshot);
  }

  traceProvenance(target: {
    kind: 'node' | 'branch' | 'surface' | 'artifact' | 'run';
    id: Ref;
  }): ProvenanceTrace {
    return traceProvenance(this.state, target);
  }

  /** Read-only snapshot for protocol adapters; the runtime retains ownership. */
  getGraph(): InteractionGraph {
    return structuredClone(this.state);
  }

  serialize(): string {
    return serializeGraph(this.state);
  }

  /**
   * Deterministic replay of the committed event log without invoking subscribers
   * or triggering external side effects (INV-09).
   */
  replay(): InteractionGraph {
    return replayEvents(this.state.events);
  }
}

export function createInteractionRuntime(
  options: CreateGraphOptions,
): InteractionRuntime {
  return InteractionRuntime.create(options);
}
