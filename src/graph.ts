import { createHash } from 'node:crypto';
import {
  InferenceUIError,
  type ContextReference,
  type ContextSnapshot,
  type ISOTimestamp,
  type InteractionEdge,
  type InteractionGraph,
  type InteractionNode,
  type ProvenanceTrace,
  type Ref,
} from './contracts.ts';
import { CAUSAL_EDGE_KINDS, assertNonEmptyString, assertTimestamp } from './validation.ts';

function sortKeysDeep(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const entry = obj[key];
    if (entry !== undefined) {
      sorted[key] = sortKeysDeep(entry);
    }
  }
  return sorted;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function causalIncomingEdges(graph: InteractionGraph): Map<Ref, InteractionEdge[]> {
  const incoming = new Map<Ref, InteractionEdge[]>();
  for (const edge of Object.values(graph.edges)) {
    if (!CAUSAL_EDGE_KINDS.includes(edge.kind)) {
      continue;
    }
    const list = incoming.get(edge.toNodeId);
    if (list) {
      list.push(edge);
    } else {
      incoming.set(edge.toNodeId, [edge]);
    }
  }
  return incoming;
}

/**
 * Resolves all causal ancestors of `targetNodeId` in deterministic topological order
 * (roots first, `targetNodeId` last). Ignores non-causal `reference` edges.
 * Rejects missing nodes and cycles.
 */
export function resolveAncestors(
  graph: InteractionGraph,
  targetNodeId: Ref,
): readonly Ref[] {
  assertNonEmptyString(targetNodeId, 'targetNodeId');
  if (!Object.hasOwn(graph.nodes, targetNodeId)) {
    throw new InferenceUIError(
      'INVALID_REFERENCE',
      `Unknown node "${targetNodeId}"`,
      { nodeId: targetNodeId },
    );
  }

  const incoming = causalIncomingEdges(graph);
  const color = new Map<Ref, number>();
  const ordered: InteractionNode[] = [];

  function visit(nodeId: Ref): void {
    const state = color.get(nodeId) ?? 0;
    if (state === 1) {
      throw new InferenceUIError(
        'CYCLE_DETECTED',
        `Cycle detected in InteractionGraph at node "${nodeId}"`,
        { nodeId },
      );
    }
    if (state === 2) {
      return;
    }
    const node = graph.nodes[nodeId];
    if (!node) {
      throw new InferenceUIError(
        'INVALID_REFERENCE',
        `Causal edge points to missing ancestor node "${nodeId}"`,
        { nodeId },
      );
    }
    color.set(nodeId, 1);

    const edges = (incoming.get(nodeId) ?? []).slice().sort((a, b) => {
      const nodeA = graph.nodes[a.fromNodeId];
      const nodeB = graph.nodes[b.fromNodeId];
      const seqDiff = (nodeA?.createdSeq ?? 0) - (nodeB?.createdSeq ?? 0);
      if (seqDiff !== 0) {
        return seqDiff;
      }
      return a.fromNodeId.localeCompare(b.fromNodeId);
    });

    for (const edge of edges) {
      visit(edge.fromNodeId);
    }

    color.set(nodeId, 2);
    ordered.push(node);
  }

  visit(targetNodeId);
  return ordered.map((n) => n.id);
}

/**
 * Checks whether a causal path exists from `fromNodeId` to `toNodeId`.
 */
export function hasCausalPath(
  graph: InteractionGraph,
  fromNodeId: Ref,
  toNodeId: Ref,
): boolean {
  if (!Object.hasOwn(graph.nodes, fromNodeId) || !Object.hasOwn(graph.nodes, toNodeId)) {
    return false;
  }
  const ancestors = resolveAncestors(graph, toNodeId);
  return ancestors.includes(fromNodeId);
}

/**
 * Verifies the entire graph has no causal cycles across all nodes.
 */
export function assertGraphAcyclic(graph: InteractionGraph): void {
  const incoming = causalIncomingEdges(graph);
  const color = new Map<Ref, number>();

  function visit(nodeId: Ref): void {
    const state = color.get(nodeId) ?? 0;
    if (state === 1) {
      throw new InferenceUIError(
        'CYCLE_DETECTED',
        `Cycle detected in InteractionGraph at node "${nodeId}"`,
        { nodeId },
      );
    }
    if (state === 2) {
      return;
    }
    color.set(nodeId, 1);
    for (const edge of incoming.get(nodeId) ?? []) {
      if (!Object.hasOwn(graph.nodes, edge.fromNodeId)) {
        throw new InferenceUIError(
          'INVALID_REFERENCE',
          `Edge "${edge.id}" references missing fromNodeId "${edge.fromNodeId}"`,
        );
      }
      visit(edge.fromNodeId);
    }
    color.set(nodeId, 2);
  }

  for (const nodeId of Object.keys(graph.nodes).sort()) {
    visit(nodeId);
  }
}

export interface BuildContextSnapshotOptions {
  branchId: Ref;
  targetNodeId?: Ref;
  snapshotId: Ref;
  at: ISOTimestamp;
}

/**
 * Constructs a strictly isolated, deterministic ContextSnapshot for `branchId`
 * (optionally anchored at a historical `targetNodeId` within that branch's lineage).
 *
 * Sibling branches not reachable through explicit convergence are excluded (INV-01).
 */
export function buildContextSnapshot(
  graph: InteractionGraph,
  options: BuildContextSnapshotOptions,
): ContextSnapshot {
  const branchId = assertNonEmptyString(options.branchId, 'branchId');
  const snapshotId = assertNonEmptyString(options.snapshotId, 'snapshotId');
  const at = assertTimestamp(options.at, 'at');

  const branch = graph.branches[branchId];
  if (!branch) {
    throw new InferenceUIError(
      'INVALID_REFERENCE',
      `Unknown branch "${branchId}"`,
      { branchId },
    );
  }

  const targetNodeId = options.targetNodeId ?? branch.headNodeId;
  assertNonEmptyString(targetNodeId, 'targetNodeId');
  if (!Object.hasOwn(graph.nodes, targetNodeId)) {
    throw new InferenceUIError(
      'INVALID_REFERENCE',
      `Unknown target node "${targetNodeId}"`,
      { targetNodeId },
    );
  }

  // Ensure targetNodeId belongs to branchId's causal lineage (never a sibling branch's node).
  const headAncestors = resolveAncestors(graph, branch.headNodeId);
  if (!headAncestors.includes(targetNodeId)) {
    throw new InferenceUIError(
      'CONTEXT_ISOLATION_VIOLATION',
      `Node "${targetNodeId}" is outside the causal lineage of branch "${branchId}"`,
      { branchId, targetNodeId },
    );
  }

  const ancestorNodeIds = resolveAncestors(graph, targetNodeId);
  const ancestorSet = new Set(ancestorNodeIds);

  const convergenceSourceNodes = new Set<Ref>();
  for (const nid of ancestorNodeIds) {
    const node = graph.nodes[nid];
    if (node.payload.kind === 'convergence') {
      for (const sourceNid of node.payload.sourceNodeIds) {
        convergenceSourceNodes.add(sourceNid);
      }
    }
  }

  const includedBranchSet = new Set<Ref>([branchId]);
  for (const nid of ancestorNodeIds) {
    includedBranchSet.add(graph.nodes[nid].branchId);
  }
  const includedBranchIds = [...includedBranchSet].sort();

  const excludedSiblingBranchIds = Object.keys(graph.branches)
    .filter((bid) => !includedBranchSet.has(bid))
    .sort();

  const references: ContextReference[] = [];

  for (const nid of ancestorNodeIds) {
    const node = graph.nodes[nid];
    references.push({
      schemaVersion: 'context-reference/v1',
      kind: 'node',
      refId: node.id,
      branchId: node.branchId,
      role: convergenceSourceNodes.has(node.id) ? 'convergence_source' : 'ancestor',
      provenanceNodeId: node.id,
    });
  }

  for (const surface of Object.values(graph.surfaces)) {
    if (ancestorSet.has(surface.originNodeId) && includedBranchSet.has(surface.branchId)) {
      references.push({
        schemaVersion: 'context-reference/v1',
        kind: 'surface',
        refId: surface.id,
        branchId: surface.branchId,
        role: convergenceSourceNodes.has(surface.originNodeId)
          ? 'convergence_source'
          : 'ancestor',
        revision: surface.revision,
        provenanceNodeId: surface.originNodeId,
      });
    }
  }

  for (const artifact of Object.values(graph.artifacts)) {
    if (ancestorSet.has(artifact.sourceNodeId) && includedBranchSet.has(artifact.branchId)) {
      references.push({
        schemaVersion: 'context-reference/v1',
        kind: 'artifact',
        refId: artifact.id,
        branchId: artifact.branchId,
        role: convergenceSourceNodes.has(artifact.sourceNodeId)
          ? 'convergence_source'
          : 'ancestor',
        ...(artifact.sha256 ? { digest: artifact.sha256 } : {}),
        provenanceNodeId: artifact.sourceNodeId,
      });
    }
  }

  for (const run of Object.values(graph.runs)) {
    if (ancestorSet.has(run.sourceNodeId) && includedBranchSet.has(run.branchId)) {
      references.push({
        schemaVersion: 'context-reference/v1',
        kind: 'run',
        refId: run.id,
        branchId: run.branchId,
        role: convergenceSourceNodes.has(run.sourceNodeId)
          ? 'convergence_source'
          : 'ancestor',
        provenanceNodeId: run.sourceNodeId,
      });
    }
  }

  references.sort((a, b) => {
    const kindDiff = a.kind.localeCompare(b.kind);
    return kindDiff !== 0 ? kindDiff : a.refId.localeCompare(b.refId);
  });

  const digest = sha256Hex(
    canonicalJson({
      graphId: graph.id,
      branchId,
      targetNodeId,
      ancestorNodeIds,
      includedBranchIds,
      excludedSiblingBranchIds,
      references,
    }),
  );

  return {
    schemaVersion: 'context-snapshot/v1',
    id: snapshotId,
    graphId: graph.id,
    branchId,
    targetNodeId,
    branchRevision: branch.revision,
    graphRevision: graph.revision,
    ancestorNodeIds,
    includedBranchIds,
    excludedSiblingBranchIds,
    references,
    digest,
    createdAt: at,
  };
}

/**
 * Traces full causal provenance for any node, branch, surface, artifact, or inference run.
 */
export function traceProvenance(
  graph: InteractionGraph,
  target: { kind: 'node' | 'branch' | 'surface' | 'artifact' | 'run'; id: Ref },
): ProvenanceTrace {
  assertNonEmptyString(target.id, 'target.id');

  let branchId: Ref;
  let anchorNodeId: Ref;
  let provenance;

  switch (target.kind) {
    case 'node': {
      const node = graph.nodes[target.id];
      if (!node) {
        throw new InferenceUIError('INVALID_REFERENCE', `Unknown node "${target.id}"`);
      }
      branchId = node.branchId;
      anchorNodeId = node.id;
      provenance = node.provenance;
      break;
    }
    case 'branch': {
      const branch = graph.branches[target.id];
      if (!branch) {
        throw new InferenceUIError('INVALID_REFERENCE', `Unknown branch "${target.id}"`);
      }
      branchId = branch.id;
      anchorNodeId = branch.originNodeId;
      provenance = branch.provenance;
      break;
    }
    case 'surface': {
      const surface = graph.surfaces[target.id];
      if (!surface) {
        throw new InferenceUIError('INVALID_REFERENCE', `Unknown surface "${target.id}"`);
      }
      branchId = surface.branchId;
      anchorNodeId = surface.originNodeId;
      provenance = surface.provenance;
      break;
    }
    case 'artifact': {
      const artifact = graph.artifacts[target.id];
      if (!artifact) {
        throw new InferenceUIError('INVALID_REFERENCE', `Unknown artifact "${target.id}"`);
      }
      branchId = artifact.branchId;
      anchorNodeId = artifact.sourceNodeId;
      provenance = artifact.provenance;
      break;
    }
    case 'run': {
      const run = graph.runs[target.id];
      if (!run) {
        throw new InferenceUIError('INVALID_REFERENCE', `Unknown run "${target.id}"`);
      }
      branchId = run.branchId;
      anchorNodeId = run.sourceNodeId;
      provenance = run.provenance;
      break;
    }
    default:
      throw new InferenceUIError(
        'VALIDATION_ERROR',
        `Unsupported provenance target kind "${String(target.kind)}"`,
      );
  }

  const ancestorNodeIds = resolveAncestors(graph, anchorNodeId);
  const originatingEvent =
    graph.events.find((e) => e.id === provenance.eventId) ?? null;

  const convergenceBranchSet = new Set<Ref>(provenance.sourceBranchIds ?? []);
  const convergenceNodeSet = new Set<Ref>(provenance.sourceNodeIds ?? []);
  for (const nid of ancestorNodeIds) {
    const node = graph.nodes[nid];
    if (node.payload.kind === 'convergence') {
      for (const bid of node.payload.sourceBranchIds) {
        convergenceBranchSet.add(bid);
      }
      for (const snid of node.payload.sourceNodeIds) {
        convergenceNodeSet.add(snid);
      }
    }
  }

  return {
    targetKind: target.kind,
    targetId: target.id,
    branchId,
    provenance: structuredClone(provenance),
    originatingEvent: originatingEvent ? structuredClone(originatingEvent) : null,
    ancestorNodeIds,
    convergenceSources: {
      branchIds: [...convergenceBranchSet].sort(),
      nodeIds: [...convergenceNodeSet].sort(),
    },
  };
}
