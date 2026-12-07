import { validateDeclarativeState } from './declarative.ts';
import {
  InferenceUIError,
  type ArtifactReference,
  type Branch,
  type ContextSnapshot,
  type InferenceRunReference,
  type InteractionEdge,
  type InteractionEvent,
  type InteractionGraph,
  type InteractionNode,
  type Provenance,
  type Ref,
  type SurfaceReference,
} from './contracts.ts';
import { hasCausalPath } from './graph.ts';
import {
  assertNonEmptyString,
  assertNullableString,
  assertPlainObject,
  assertSha256OrNull,
  assertTimestamp,
  assertValidRunTransition,
  validateArtifactKind,
  validateArtifactOrigin,
  validateBranchStatus,
  validateConvergenceStrategy,
  validateEventStructure,
  validateNativeSessionBinding,
  validateNodePayload,
  validatePendingApproval,
  validateRunError,
  validateRunStatus,
  validateSurfaceDescriptor,
  validateSurfaceStatus,
} from './validation.ts';

interface MutableGraph {
  schemaVersion: 'inference-ui/v1';
  id: Ref;
  title: string;
  rootNodeId: Ref;
  defaultBranchId: Ref;
  revision: number;
  createdAt: string;
  updatedAt: string;
  branches: Record<Ref, Branch>;
  nodes: Record<Ref, InteractionNode>;
  edges: Record<Ref, InteractionEdge>;
  runs: Record<Ref, InferenceRunReference>;
  surfaces: Record<Ref, SurfaceReference>;
  artifacts: Record<Ref, ArtifactReference>;
  snapshots: Record<Ref, ContextSnapshot>;
  events: InteractionEvent[];
}

function makeProvenance(
  event: InteractionEvent,
  branchId: Ref,
  extra?: {
    nodeId?: Ref;
    runId?: Ref;
    sourceBranchIds?: readonly Ref[];
    sourceNodeIds?: readonly Ref[];
  },
): Provenance {
  return {
    graphId: event.graphId,
    branchId,
    ...(extra?.nodeId !== undefined ? { nodeId: extra.nodeId } : {}),
    ...(extra?.runId !== undefined ? { runId: extra.runId } : {}),
    ...(extra?.sourceBranchIds !== undefined
      ? { sourceBranchIds: [...extra.sourceBranchIds] }
      : {}),
    ...(extra?.sourceNodeIds !== undefined
      ? { sourceNodeIds: [...extra.sourceNodeIds] }
      : {}),
    actor: structuredClone(event.actor),
    eventId: event.id,
    eventSeq: event.seq,
    at: event.at,
  };
}

function requireBranch(g: MutableGraph, branchId: Ref): Branch {
  assertNonEmptyString(branchId, 'branchId');
  const branch = g.branches[branchId];
  if (!branch) {
    throw new InferenceUIError('INVALID_REFERENCE', `Unknown branch "${branchId}"`, {
      branchId,
    });
  }
  return branch;
}

function requireNode(g: MutableGraph, nodeId: Ref): InteractionNode {
  assertNonEmptyString(nodeId, 'nodeId');
  const node = g.nodes[nodeId];
  if (!node) {
    throw new InferenceUIError('INVALID_REFERENCE', `Unknown node "${nodeId}"`, {
      nodeId,
    });
  }
  return node;
}

function requireSurface(g: MutableGraph, surfaceId: Ref): SurfaceReference {
  assertNonEmptyString(surfaceId, 'surfaceId');
  const surface = g.surfaces[surfaceId];
  if (!surface) {
    throw new InferenceUIError('INVALID_REFERENCE', `Unknown surface "${surfaceId}"`, {
      surfaceId,
    });
  }
  return surface;
}

function requireRun(g: MutableGraph, runId: Ref): InferenceRunReference {
  assertNonEmptyString(runId, 'runId');
  const run = g.runs[runId];
  if (!run) {
    throw new InferenceUIError('INVALID_REFERENCE', `Unknown run "${runId}"`, {
      runId,
    });
  }
  return run;
}

function ensureUniqueId(map: Record<string, unknown>, id: Ref, label: string): void {
  assertNonEmptyString(id, label);
  if (Object.hasOwn(map, id)) {
    throw new InferenceUIError('DUPLICATE_ID', `Duplicate ${label} "${id}"`, {
      id,
      label,
    });
  }
}

/**
 * Pure deterministic event reducer.
 * Does not mutate `current` and performs zero external side effects (INV-09).
 */
export function applyEvent(
  current: InteractionGraph | null,
  rawEvent: InteractionEvent,
): InteractionGraph {
  const event = validateEventStructure(structuredClone(rawEvent));

  if (event.kind === 'graph_created') {
    if (current !== null) {
      throw new InferenceUIError(
        'SEQUENCE_ERROR',
        'graph_created can only be applied to a null graph',
      );
    }
    if (event.seq !== 1) {
      throw new InferenceUIError(
        'SEQUENCE_ERROR',
        `graph_created must have seq=1, got ${event.seq}`,
      );
    }
    assertNonEmptyString(event.title, 'title');
    assertNonEmptyString(event.rootNodeId, 'rootNodeId');
    assertNonEmptyString(event.defaultBranchId, 'defaultBranchId');
    assertNonEmptyString(event.defaultBranchName, 'defaultBranchName');
    assertNonEmptyString(event.contextScopeId, 'contextScopeId');
    assertNonEmptyString(event.goal, 'goal');

    const rootProvenance = makeProvenance(event, event.defaultBranchId, {
      nodeId: event.rootNodeId,
    });
    const rootNode: InteractionNode = {
      schemaVersion: 'interaction-node/v1',
      id: event.rootNodeId,
      graphId: event.graphId,
      branchId: event.defaultBranchId,
      kind: 'root',
      parentIds: [],
      createdSeq: event.seq,
      createdAt: event.at,
      payload: {
        kind: 'root',
        goal: event.goal,
        ...(event.metadata !== undefined ? { metadata: structuredClone(event.metadata) } : {}),
      },
      runIds: [],
      surfaceIds: [],
      artifactIds: [],
      provenance: rootProvenance,
    };

    const defaultBranch: Branch = {
      schemaVersion: 'branch/v1',
      id: event.defaultBranchId,
      graphId: event.graphId,
      name: event.defaultBranchName,
      status: 'active',
      originNodeId: event.rootNodeId,
      parentBranchId: null,
      headNodeId: event.rootNodeId,
      revision: 1,
      contextScopeId: event.contextScopeId,
      nativeSessionBinding: { mode: 'none', providerSessionRef: null },
      runIds: [],
      surfaceIds: [],
      artifactIds: [],
      lastError: null,
      createdAt: event.at,
      updatedAt: event.at,
      provenance: makeProvenance(event, event.defaultBranchId, {
        nodeId: event.rootNodeId,
      }),
    };

    return {
      schemaVersion: 'inference-ui/v1',
      id: event.graphId,
      title: event.title,
      rootNodeId: event.rootNodeId,
      defaultBranchId: event.defaultBranchId,
      revision: 1,
      createdAt: event.at,
      updatedAt: event.at,
      branches: { [defaultBranch.id]: defaultBranch },
      nodes: { [rootNode.id]: rootNode },
      edges: {},
      runs: {},
      surfaces: {},
      artifacts: {},
      snapshots: {},
      events: [event],
    };
  }

  if (current === null) {
    throw new InferenceUIError(
      'SEQUENCE_ERROR',
      `Cannot apply "${event.kind}" to a null graph; graph_created must come first`,
    );
  }
  if (event.graphId !== current.id) {
    throw new InferenceUIError(
      'SEQUENCE_ERROR',
      `Event graphId "${event.graphId}" does not match graph "${current.id}"`,
    );
  }
  if (event.seq !== current.revision + 1) {
    throw new InferenceUIError(
      'SEQUENCE_ERROR',
      `Expected event seq ${current.revision + 1}, got ${event.seq}`,
      { expectedSeq: current.revision + 1, gotSeq: event.seq },
    );
  }
  if (current.events.some((existing) => existing.id === event.id)) {
    throw new InferenceUIError('DUPLICATE_ID', `Duplicate event id "${event.id}"`);
  }

  const next = structuredClone(current) as unknown as MutableGraph;

  switch (event.kind) {
    case 'branch_created': {
      ensureUniqueId(next.branches, event.branchId, 'branchId');
      ensureUniqueId(next.edges, event.forkEdgeId, 'forkEdgeId');
      assertNonEmptyString(event.name, 'name');
      assertNonEmptyString(event.contextScopeId, 'contextScopeId');
      const originNode = requireNode(next, event.originNodeId);
      if (event.parentBranchId !== null) {
        requireBranch(next, event.parentBranchId);
      }
      const binding = validateNativeSessionBinding(event.nativeSessionBinding);

      const branch: Branch = {
        schemaVersion: 'branch/v1',
        id: event.branchId,
        graphId: next.id,
        name: event.name,
        status: 'active',
        originNodeId: originNode.id,
        parentBranchId: event.parentBranchId,
        headNodeId: originNode.id,
        revision: 1,
        contextScopeId: event.contextScopeId,
        nativeSessionBinding: binding,
        runIds: [],
        surfaceIds: [],
        artifactIds: [],
        lastError: null,
        createdAt: event.at,
        updatedAt: event.at,
        provenance: makeProvenance(event, event.branchId, {
          nodeId: originNode.id,
        }),
      };
      next.branches[branch.id] = branch;
      next.edges[event.forkEdgeId] = {
        schemaVersion: 'interaction-edge/v1',
        id: event.forkEdgeId,
        graphId: next.id,
        fromNodeId: originNode.id,
        toNodeId: originNode.id,
        kind: 'reference',
        createdSeq: event.seq,
        createdAt: event.at,
        metadata: {
          forkedBranchId: branch.id,
          parentBranchId: event.parentBranchId,
        },
      };
      break;
    }

    case 'branch_status_changed': {
      const branch = requireBranch(next, event.branchId);
      const status = validateBranchStatus(event.status);
      branch.status = status;
      if (event.error !== undefined) {
        if (event.error === null) {
          branch.lastError = null;
        } else {
          const errObj = assertPlainObject(event.error, 'error');
          assertNonEmptyString(errObj.code, 'error.code');
          assertNonEmptyString(errObj.message, 'error.message');
          assertTimestamp(errObj.at, 'error.at');
          if (errObj.runId !== undefined) {
            requireRun(next, String(errObj.runId));
          }
          branch.lastError = structuredClone(event.error);
        }
      }
      branch.revision += 1;
      branch.updatedAt = event.at;
      break;
    }

    case 'interaction_recorded': {
      const branch = requireBranch(next, event.branchId);
      ensureUniqueId(next.nodes, event.nodeId, 'nodeId');
      const payload = validateNodePayload(event.payload);

      if (!Array.isArray(event.parentNodeIds) || event.parentNodeIds.length === 0) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'interaction_recorded requires at least one parentNodeId',
        );
      }
      const uniqueParents = [...new Set(event.parentNodeIds)];
      if (uniqueParents.length !== event.parentNodeIds.length) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'parentNodeIds must not contain duplicates',
        );
      }
      if (!Array.isArray(event.edgeIds) || event.edgeIds.length !== event.parentNodeIds.length) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'edgeIds length must match parentNodeIds length',
        );
      }
      const uniqueEdges = new Set(event.edgeIds);
      if (uniqueEdges.size !== event.edgeIds.length) {
        throw new InferenceUIError('DUPLICATE_ID', 'Duplicate edgeId inside edgeIds');
      }

      if (payload.kind === 'surface_mutation' || payload.kind === 'surface_projection') {
        const surface = requireSurface(next, payload.surfaceId);
        if (surface.branchId !== branch.id) {
          throw new InferenceUIError(
            'SURFACE_TARGET_MISMATCH',
            `Surface "${surface.id}" belongs to branch "${surface.branchId}", not "${branch.id}"`,
          );
        }
      }

      for (let i = 0; i < event.parentNodeIds.length; i += 1) {
        const parentId = event.parentNodeIds[i];
        const edgeId = event.edgeIds[i];
        const parentNode = requireNode(next, parentId);
        ensureUniqueId(next.edges, edgeId, 'edgeId');

        const isForkFirstStep =
          branch.headNodeId === branch.originNodeId &&
          parentNode.id === branch.originNodeId &&
          parentNode.branchId !== branch.id;

        next.edges[edgeId] = {
          schemaVersion: 'interaction-edge/v1',
          id: edgeId,
          graphId: next.id,
          fromNodeId: parentNode.id,
          toNodeId: event.nodeId,
          kind: isForkFirstStep ? 'branch_fork' : 'sequence',
          createdSeq: event.seq,
          createdAt: event.at,
        };
      }

      const node: InteractionNode = {
        schemaVersion: 'interaction-node/v1',
        id: event.nodeId,
        graphId: next.id,
        branchId: branch.id,
        kind: payload.kind,
        parentIds: [...event.parentNodeIds],
        createdSeq: event.seq,
        createdAt: event.at,
        payload,
        runIds:
          payload.kind === 'inference_dispatch'
            ? [...payload.dispatchedRunIds]
            : payload.kind === 'approval_request' || payload.kind === 'approval_decision'
              ? [payload.runId]
              : payload.kind === 'artifact_emission' && payload.runId
                ? [payload.runId]
                : [],
        surfaceIds:
          payload.kind === 'surface_mutation' || payload.kind === 'surface_projection'
            ? [payload.surfaceId]
            : [],
        artifactIds: payload.kind === 'artifact_emission' ? [payload.artifactId] : [],
        provenance: makeProvenance(event, branch.id, { nodeId: event.nodeId }),
      };

      next.nodes[node.id] = node;
      branch.headNodeId = node.id;
      branch.revision += 1;
      branch.updatedAt = event.at;
      break;
    }

    case 'branch_converged': {
      ensureUniqueId(next.nodes, event.convergenceNodeId, 'convergenceNodeId');
      const strategy = validateConvergenceStrategy(event.strategy);
      assertNonEmptyString(event.summary, 'summary');

      if (!Array.isArray(event.sourceNodeIds) || event.sourceNodeIds.length < 2) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'branch_converged requires at least 2 sourceNodeIds',
        );
      }
      const uniqueSourceNodeIds = [...new Set(event.sourceNodeIds)];
      if (uniqueSourceNodeIds.length < 2) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'branch_converged requires at least 2 distinct sourceNodeIds',
        );
      }
      if (
        !Array.isArray(event.convergenceEdgeIds) ||
        event.convergenceEdgeIds.length !== event.sourceNodeIds.length
      ) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'convergenceEdgeIds length must match sourceNodeIds length',
        );
      }
      if (new Set(event.convergenceEdgeIds).size !== event.convergenceEdgeIds.length) {
        throw new InferenceUIError('DUPLICATE_ID', 'Duplicate convergenceEdgeId');
      }

      for (const sbid of event.sourceBranchIds) {
        requireBranch(next, sbid);
      }
      for (const snid of event.sourceNodeIds) {
        requireNode(next, snid);
      }

      let targetBranch: Branch;
      const parentIds: Ref[] = [];

      if (event.createTargetBranch) {
        ensureUniqueId(next.branches, event.targetBranchId, 'targetBranchId');
        assertNonEmptyString(event.createTargetBranch.name, 'createTargetBranch.name');
        assertNonEmptyString(
          event.createTargetBranch.contextScopeId,
          'createTargetBranch.contextScopeId',
        );
        const binding = validateNativeSessionBinding(
          event.createTargetBranch.nativeSessionBinding,
          'createTargetBranch.nativeSessionBinding',
        );
        targetBranch = {
          schemaVersion: 'branch/v1',
          id: event.targetBranchId,
          graphId: next.id,
          name: event.createTargetBranch.name,
          status: 'active',
          originNodeId: event.convergenceNodeId,
          parentBranchId: null,
          headNodeId: event.convergenceNodeId,
          revision: 1,
          contextScopeId: event.createTargetBranch.contextScopeId,
          nativeSessionBinding: binding,
          runIds: [],
          surfaceIds: [],
          artifactIds: [],
          lastError: null,
          createdAt: event.at,
          updatedAt: event.at,
          provenance: makeProvenance(event, event.targetBranchId, {
            nodeId: event.convergenceNodeId,
            sourceBranchIds: event.sourceBranchIds,
            sourceNodeIds: event.sourceNodeIds,
          }),
        };
        next.branches[targetBranch.id] = targetBranch;
      } else {
        targetBranch = requireBranch(next, event.targetBranchId);
        if (!event.sequenceEdgeId) {
          throw new InferenceUIError(
            'VALIDATION_ERROR',
            'sequenceEdgeId is required when converging onto an existing branch',
          );
        }
        ensureUniqueId(next.edges, event.sequenceEdgeId, 'sequenceEdgeId');
        const currentHead = requireNode(next, targetBranch.headNodeId);
        parentIds.push(currentHead.id);
        next.edges[event.sequenceEdgeId] = {
          schemaVersion: 'interaction-edge/v1',
          id: event.sequenceEdgeId,
          graphId: next.id,
          fromNodeId: currentHead.id,
          toNodeId: event.convergenceNodeId,
          kind: 'sequence',
          createdSeq: event.seq,
          createdAt: event.at,
        };
        targetBranch.headNodeId = event.convergenceNodeId;
        targetBranch.revision += 1;
        targetBranch.updatedAt = event.at;
      }

      for (let i = 0; i < event.sourceNodeIds.length; i += 1) {
        const snid = event.sourceNodeIds[i];
        const edgeId = event.convergenceEdgeIds[i];
        ensureUniqueId(next.edges, edgeId, 'convergenceEdgeId');
        if (hasCausalPath(current, event.convergenceNodeId, snid)) {
          throw new InferenceUIError(
            'CYCLE_DETECTED',
            `Convergence edge from "${snid}" to "${event.convergenceNodeId}" would create a cycle`,
          );
        }
        if (!parentIds.includes(snid)) {
          parentIds.push(snid);
        }
        next.edges[edgeId] = {
          schemaVersion: 'interaction-edge/v1',
          id: edgeId,
          graphId: next.id,
          fromNodeId: snid,
          toNodeId: event.convergenceNodeId,
          kind: 'convergence_input',
          createdSeq: event.seq,
          createdAt: event.at,
        };
      }

      const convergenceNode: InteractionNode = {
        schemaVersion: 'interaction-node/v1',
        id: event.convergenceNodeId,
        graphId: next.id,
        branchId: targetBranch.id,
        kind: 'convergence',
        parentIds,
        createdSeq: event.seq,
        createdAt: event.at,
        payload: {
          kind: 'convergence',
          strategy,
          summary: event.summary,
          sourceBranchIds: [...event.sourceBranchIds],
          sourceNodeIds: [...event.sourceNodeIds],
        },
        runIds: [],
        surfaceIds: [],
        artifactIds: [],
        provenance: makeProvenance(event, targetBranch.id, {
          nodeId: event.convergenceNodeId,
          sourceBranchIds: event.sourceBranchIds,
          sourceNodeIds: event.sourceNodeIds,
        }),
      };

      next.nodes[convergenceNode.id] = convergenceNode;
      // INV-02: Source branches retain their exact headNodeId, nodes, surfaces, artifacts, and status.
      break;
    }

    case 'surface_created': {
      const branch = requireBranch(next, event.branchId);
      const originNode = requireNode(next, event.originNodeId);
      if (originNode.branchId !== branch.id && originNode.id !== branch.originNodeId) {
        throw new InferenceUIError(
          'INVALID_REFERENCE',
          `originNodeId "${originNode.id}" belongs to branch "${originNode.branchId}", not "${branch.id}"`,
        );
      }
      ensureUniqueId(next.surfaces, event.surfaceId, 'surfaceId');
      assertNonEmptyString(event.surfaceKind, 'surfaceKind');
      assertNonEmptyString(event.title, 'title');
      const descriptor = validateSurfaceDescriptor(event.descriptor);
      const initialState = assertPlainObject(event.initialState, 'initialState');
      validateDeclarativeState(descriptor, initialState);

      const surface: SurfaceReference = {
        schemaVersion: 'surface-ref/v1',
        id: event.surfaceId,
        graphId: next.id,
        branchId: branch.id,
        originNodeId: originNode.id,
        mode: descriptor.mode,
        kind: event.surfaceKind,
        title: event.title,
        revision: 1,
        status: 'active',
        descriptor: structuredClone(descriptor),
        state: structuredClone(initialState),
        activeRunId: null,
        boundRunIds: [],
        createdAt: event.at,
        updatedAt: event.at,
        provenance: makeProvenance(event, branch.id, { nodeId: originNode.id }),
      };

      next.surfaces[surface.id] = surface;
      branch.surfaceIds = [...branch.surfaceIds, surface.id];
      branch.revision += 1;
      branch.updatedAt = event.at;
      if (!originNode.surfaceIds.includes(surface.id)) {
        originNode.surfaceIds = [...originNode.surfaceIds, surface.id];
      }
      break;
    }

    case 'surface_mutated': {
      const branch = requireBranch(next, event.branchId);
      const surface = requireSurface(next, event.surfaceId);
      if (surface.branchId !== branch.id) {
        throw new InferenceUIError(
          'SURFACE_TARGET_MISMATCH',
          `Surface "${surface.id}" belongs to branch "${surface.branchId}", not "${branch.id}"`,
        );
      }
      if (event.originNodeId !== undefined) {
        const originNode = requireNode(next, event.originNodeId);
        if (originNode.branchId !== branch.id) {
          throw new InferenceUIError(
            'INVALID_REFERENCE',
            `Node "${originNode.id}" does not belong to branch "${branch.id}"`,
          );
        }
      }

      if (event.sourceRunId !== undefined) {
        // INV-06: Guard against late, wrong-branch, wrong-surface, cancelled, or stale run mutations.
        const run = requireRun(next, event.sourceRunId);
        if (run.status === 'failed' || run.status === 'cancelled') {
          throw new InferenceUIError(
            'TERMINAL_RUN',
            `Run "${run.id}" is in terminal status "${run.status}" and cannot mutate surface "${surface.id}"`,
          );
        }
        if (run.status !== 'running' && run.status !== 'completed') {
          throw new InferenceUIError(
            'INVALID_RUN_TRANSITION',
            `Run "${run.id}" in status "${run.status}" cannot mutate surface "${surface.id}"`,
          );
        }
        if (run.branchId !== surface.branchId) {
          throw new InferenceUIError(
            'SURFACE_TARGET_MISMATCH',
            `Run "${run.id}" (branch "${run.branchId}") cannot mutate surface "${surface.id}" (branch "${surface.branchId}")`,
          );
        }
        if (run.targetSurfaceId !== null && run.targetSurfaceId !== surface.id) {
          throw new InferenceUIError(
            'SURFACE_TARGET_MISMATCH',
            `Run "${run.id}" targets surface "${run.targetSurfaceId}", not "${surface.id}"`,
          );
        }
        if (surface.status !== 'active') {
          throw new InferenceUIError(
            'STALE_SURFACE_UPDATE',
            `Surface "${surface.id}" is "${surface.status}" and cannot accept run mutations`,
          );
        }
        if (surface.activeRunId !== null && surface.activeRunId !== run.id) {
          throw new InferenceUIError(
            'STALE_SURFACE_UPDATE',
            `Surface "${surface.id}" is owned by active run "${surface.activeRunId}", not "${run.id}"`,
          );
        }
        if (
          event.expectedSurfaceRevision !== undefined &&
          event.expectedSurfaceRevision !== surface.revision
        ) {
          throw new InferenceUIError(
            'STALE_SURFACE_UPDATE',
            `Surface "${surface.id}" revision is ${surface.revision}, expected ${event.expectedSurfaceRevision}`,
          );
        }
        if (
          run.targetSurfaceRevision !== null &&
          run.targetSurfaceRevision !== surface.revision
        ) {
          throw new InferenceUIError(
            'STALE_SURFACE_UPDATE',
            `Run "${run.id}" bound to surface revision ${run.targetSurfaceRevision}, but surface "${surface.id}" is at revision ${surface.revision}`,
          );
        }
        if (run.status === 'completed' && run.targetSurfaceId !== surface.id) {
          throw new InferenceUIError(
            'STALE_SURFACE_UPDATE',
            `Completed run "${run.id}" was not bound to surface "${surface.id}"`,
          );
        }
        // Advance bound surface revision for this run after successful validation.
        if (run.targetSurfaceId === surface.id && run.targetSurfaceRevision !== null) {
          run.targetSurfaceRevision = surface.revision + 1;
          run.updatedAt = event.at;
        }
      } else if (
        event.expectedSurfaceRevision !== undefined &&
        event.expectedSurfaceRevision !== surface.revision
      ) {
        throw new InferenceUIError(
          'REVISION_CONFLICT',
          `Surface "${surface.id}" revision is ${surface.revision}, expected ${event.expectedSurfaceRevision}`,
        );
      }

      if (event.descriptor !== undefined) {
        const descriptor = validateSurfaceDescriptor(event.descriptor);
        if (descriptor.mode !== surface.mode) {
          throw new InferenceUIError(
            'VALIDATION_ERROR',
            `Cannot change surface "${surface.id}" mode from "${surface.mode}" to "${descriptor.mode}"`,
          );
        }
        surface.descriptor = structuredClone(descriptor);
      }
      if (event.statePatch !== undefined) {
        const patch = assertPlainObject(event.statePatch, 'statePatch');
        surface.state = {
          ...surface.state,
          ...structuredClone(patch),
        };
      }
      validateDeclarativeState(surface.descriptor, surface.state);
      if (event.status !== undefined) {
        surface.status = validateSurfaceStatus(event.status);
      }
      if (event.activeRunId !== undefined) {
        if (event.activeRunId !== null) {
          const boundRun = requireRun(next, event.activeRunId);
          if (boundRun.branchId !== surface.branchId) {
            throw new InferenceUIError(
              'SURFACE_TARGET_MISMATCH',
              `Cannot bind run "${boundRun.id}" from branch "${boundRun.branchId}" to surface "${surface.id}"`,
            );
          }
        }
        surface.activeRunId = event.activeRunId;
      }

      surface.revision += 1;
      surface.updatedAt = event.at;
      branch.revision += 1;
      branch.updatedAt = event.at;
      break;
    }

    case 'inference_run_registered': {
      const branch = requireBranch(next, event.branchId);
      const sourceNode = requireNode(next, event.sourceNodeId);
      if (sourceNode.branchId !== branch.id && sourceNode.id !== branch.originNodeId) {
        throw new InferenceUIError(
          'INVALID_REFERENCE',
          `sourceNodeId "${sourceNode.id}" belongs to branch "${sourceNode.branchId}", not "${branch.id}"`,
        );
      }
      ensureUniqueId(next.runs, event.runId, 'runId');
      assertNonEmptyString(event.executionId, 'executionId');

      let boundSurface: SurfaceReference | null = null;
      if (event.targetSurfaceId !== null) {
        boundSurface = requireSurface(next, event.targetSurfaceId);
        if (boundSurface.branchId !== branch.id) {
          throw new InferenceUIError(
            'SURFACE_TARGET_MISMATCH',
            `Run "${event.runId}" on branch "${branch.id}" cannot target surface "${boundSurface.id}" on branch "${boundSurface.branchId}"`,
          );
        }
        if (
          event.targetSurfaceRevision !== null &&
          event.targetSurfaceRevision !== boundSurface.revision
        ) {
          throw new InferenceUIError(
            'STALE_SURFACE_UPDATE',
            `Cannot bind run "${event.runId}" to surface "${boundSurface.id}" revision ${event.targetSurfaceRevision}; current revision is ${boundSurface.revision}`,
          );
        }
      }

      const run: InferenceRunReference = {
        schemaVersion: 'inference-run-ref/v1',
        id: event.runId,
        executionId: event.executionId,
        graphId: next.id,
        branchId: branch.id,
        sourceNodeId: sourceNode.id,
        bindingRef: assertNullableString(event.bindingRef, 'bindingRef'),
        profileRef: assertNullableString(event.profileRef, 'profileRef'),
        connectorId: assertNullableString(event.connectorId, 'connectorId'),
        requestedModel: assertNullableString(event.requestedModel, 'requestedModel'),
        servedModel: null,
        nativeSessionRef: assertNullableString(
          event.nativeSessionRef,
          'nativeSessionRef',
        ),
        nativeTurnRef: null,
        status: 'created',
        lastExecutionSeq: 0,
        pendingApproval: null,
        targetSurfaceId: event.targetSurfaceId,
        targetSurfaceRevision: event.targetSurfaceRevision,
        outputText: '',
        artifactIds: [],
        error: null,
        createdAt: event.at,
        updatedAt: event.at,
        provenance: makeProvenance(event, branch.id, {
          nodeId: sourceNode.id,
          runId: event.runId,
        }),
      };

      next.runs[run.id] = run;
      branch.runIds = [...branch.runIds, run.id];
      branch.revision += 1;
      branch.updatedAt = event.at;
      if (!sourceNode.runIds.includes(run.id)) {
        sourceNode.runIds = [...sourceNode.runIds, run.id];
      }
      if (boundSurface) {
        if (!boundSurface.boundRunIds.includes(run.id)) {
          boundSurface.boundRunIds = [...boundSurface.boundRunIds, run.id];
        }
        if (event.bindSurfaceActiveRun !== false) {
          boundSurface.activeRunId = run.id;
        }
      }
      break;
    }

    case 'inference_run_updated': {
      const run = requireRun(next, event.runId);
      const nextStatus = validateRunStatus(event.status);
      assertValidRunTransition(run, nextStatus, event.executionSeq, event.at, {
        textDelta: event.textDelta,
        pendingApproval: event.pendingApproval,
        approvalDecision: event.approvalDecision,
        reconciledFromDisconnected: event.reconciledFromDisconnected,
      });

      run.status = nextStatus;
      run.lastExecutionSeq = event.executionSeq;
      if (event.servedModel !== undefined) {
        run.servedModel = assertNullableString(event.servedModel, 'servedModel');
      }
      if (event.nativeSessionRef !== undefined) {
        run.nativeSessionRef = assertNullableString(
          event.nativeSessionRef,
          'nativeSessionRef',
        );
      }
      if (event.nativeTurnRef !== undefined) {
        run.nativeTurnRef = assertNullableString(event.nativeTurnRef, 'nativeTurnRef');
      }
      if (event.textDelta !== undefined) {
        run.outputText += event.textDelta;
      }
      if (nextStatus === 'awaiting_approval') {
        run.pendingApproval = event.pendingApproval
          ? structuredClone(validatePendingApproval(event.pendingApproval, event.at))
          : run.pendingApproval;
      } else {
        run.pendingApproval = null;
      }
      if (event.error !== undefined) {
        run.error = event.error === null ? null : structuredClone(validateRunError(event.error));
      }
      if (event.targetSurfaceId !== undefined) {
        if (event.targetSurfaceId === null) {
          run.targetSurfaceId = null;
          run.targetSurfaceRevision = null;
        } else {
          const targetSurface = requireSurface(next, event.targetSurfaceId);
          if (targetSurface.branchId !== run.branchId) {
            throw new InferenceUIError(
              'SURFACE_TARGET_MISMATCH',
              `Run "${run.id}" cannot target surface "${targetSurface.id}" on another branch`,
            );
          }
          run.targetSurfaceId = targetSurface.id;
          run.targetSurfaceRevision =
            event.targetSurfaceRevision ?? targetSurface.revision;
        }
      }
      run.updatedAt = event.at;

      const branch = requireBranch(next, run.branchId);
      if (nextStatus === 'failed' && event.markBranchFailed) {
        branch.status = 'failed';
        branch.lastError = run.error
          ? { ...run.error, runId: run.id }
          : { code: 'RUN_FAILED', message: `Run ${run.id} failed`, at: event.at, runId: run.id };
      } else if (nextStatus === 'failed' && run.error) {
        branch.lastError = { ...run.error, runId: run.id };
      }
      if (
        (nextStatus === 'failed' || nextStatus === 'cancelled') &&
        run.targetSurfaceId !== null
      ) {
        const s = next.surfaces[run.targetSurfaceId];
        if (s && s.activeRunId === run.id) {
          s.activeRunId = null;
        }
      }
      branch.revision += 1;
      branch.updatedAt = event.at;
      break;
    }

    case 'artifact_attached': {
      const branch = requireBranch(next, event.branchId);
      const sourceNode = requireNode(next, event.sourceNodeId);
      if (sourceNode.branchId !== branch.id && sourceNode.id !== branch.originNodeId) {
        throw new InferenceUIError(
          'INVALID_REFERENCE',
          `sourceNodeId "${sourceNode.id}" belongs to branch "${sourceNode.branchId}", not "${branch.id}"`,
        );
      }
      ensureUniqueId(next.artifacts, event.artifactId, 'artifactId');
      const artifactKind = validateArtifactKind(event.artifactKind);
      const origin = validateArtifactOrigin(event.origin);
      assertNonEmptyString(event.title, 'title');
      assertNonEmptyString(event.mediaType, 'mediaType');
      assertNonEmptyString(event.contentRef, 'contentRef');
      if (event.bytes !== null && (!Number.isSafeInteger(event.bytes) || event.bytes < 0)) {
        throw new InferenceUIError('VALIDATION_ERROR', 'bytes must be null or a non-negative safe integer');
      }
      const sha256 = assertSha256OrNull(event.sha256, 'sha256');
      if (event.attribution !== 'verified' && event.attribution !== 'unverified') {
        throw new InferenceUIError('VALIDATION_ERROR', 'attribution is invalid');
      }

      let linkedRun: InferenceRunReference | null = null;
      if (event.runId !== undefined && event.runId !== null) {
        linkedRun = requireRun(next, event.runId);
        if (linkedRun.branchId !== branch.id) {
          throw new InferenceUIError(
            'INVALID_REFERENCE',
            `Run "${linkedRun.id}" belongs to branch "${linkedRun.branchId}", not "${branch.id}"`,
          );
        }
      }

      const artifact: ArtifactReference = {
        schemaVersion: 'artifact-ref/v1',
        id: event.artifactId,
        graphId: next.id,
        branchId: branch.id,
        sourceNodeId: sourceNode.id,
        kind: artifactKind,
        title: event.title,
        mediaType: event.mediaType,
        contentRef: event.contentRef,
        executionId: assertNullableString(event.executionId, 'executionId'),
        nativeTurnRef: assertNullableString(event.nativeTurnRef, 'nativeTurnRef'),
        bytes: event.bytes,
        sha256,
        origin,
        attribution: event.attribution,
        createdAt: event.at,
        provenance: makeProvenance(event, branch.id, {
          nodeId: sourceNode.id,
          ...(linkedRun ? { runId: linkedRun.id } : {}),
        }),
      };

      next.artifacts[artifact.id] = artifact;
      branch.artifactIds = [...branch.artifactIds, artifact.id];
      branch.revision += 1;
      branch.updatedAt = event.at;
      if (!sourceNode.artifactIds.includes(artifact.id)) {
        sourceNode.artifactIds = [...sourceNode.artifactIds, artifact.id];
      }
      if (linkedRun && !linkedRun.artifactIds.includes(artifact.id)) {
        linkedRun.artifactIds = [...linkedRun.artifactIds, artifact.id];
        linkedRun.updatedAt = event.at;
      }
      break;
    }

    case 'context_snapshot_captured': {
      const snap = event.snapshot;
      if (snap.schemaVersion !== 'context-snapshot/v1') {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'snapshot.schemaVersion must be "context-snapshot/v1"',
        );
      }
      ensureUniqueId(next.snapshots, snap.id, 'snapshot.id');
      requireBranch(next, snap.branchId);
      requireNode(next, snap.targetNodeId);
      if (snap.graphId !== next.id) {
        throw new InferenceUIError('VALIDATION_ERROR', 'snapshot.graphId mismatch');
      }
      next.snapshots[snap.id] = structuredClone(snap);
      break;
    }

    default:
      throw new InferenceUIError(
        'VALIDATION_ERROR',
        `Unknown event kind "${String((event as { kind: unknown }).kind)}"`,
      );
  }

  next.revision = event.seq;
  next.updatedAt = event.at;
  next.events.push(event);
  return next;
}

/**
 * Pure deterministic replay of an event log into an InteractionGraph (INV-09).
 */
export function replayEvents(events: readonly InteractionEvent[]): InteractionGraph {
  if (!Array.isArray(events) || events.length === 0) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'replayEvents requires a non-empty event array starting with graph_created',
    );
  }
  let state: InteractionGraph | null = null;
  for (const event of events) {
    state = applyEvent(state, event);
  }
  return state!;
}
