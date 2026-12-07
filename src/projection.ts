import {
  InferenceUIError,
  type ArtifactReference,
  type BranchStatus,
  type ContextSnapshot,
  type InferenceRunReference,
  type InteractionEdgeKind,
  type InteractionGraph,
  type InteractionNode,
  type InteractionNodeKind,
  type Provenance,
  type Ref,
  type SurfaceReference,
} from './contracts.ts';
import { buildContextSnapshot } from './graph.ts';
import { CAUSAL_EDGE_KINDS, assertNonEmptyString } from './validation.ts';

/**
 * Read-only, renderer-agnostic projections of an InteractionGraph (IUI-3A).
 * Pure functions: no I/O, no DOM, no mutation of the source graph. Layout
 * coordinates live ONLY in projections, never in the core contracts.
 */

export const PROJECTION_X_STEP = 170;
export const PROJECTION_Y_STEP = 110;

export interface ProjectedNode {
  id: Ref;
  branchId: Ref;
  branchName: string;
  kind: InteractionNodeKind;
  label: string;
  summary: string;
  createdSeq: number;
  depth: number;
  headOfBranchIds: readonly Ref[];
  originOfBranchIds: readonly Ref[];
  position: { x: number; y: number };
  counts: { runs: number; surfaces: number; artifacts: number };
  provenance: { actorKind: string; actorId: Ref; eventId: Ref; eventSeq: number };
}

export interface ProjectedEdge {
  id: Ref;
  source: Ref;
  target: Ref;
  kind: InteractionEdgeKind;
  causal: boolean;
  animated: boolean;
}

export interface ProjectedBranchLane {
  branchId: Ref;
  name: string;
  status: BranchStatus;
  laneIndex: number;
  headNodeId: Ref;
  originNodeId: Ref;
  parentBranchId: Ref | null;
  revision: number;
  contextScopeId: Ref;
  nativeSessionMode: 'none' | 'ephemeral' | 'attached';
  lastError: { code: string; message: string } | null;
  counts: { nodes: number; runs: number; surfaces: number; artifacts: number };
}

export interface GraphProjection {
  schemaVersion: 'graph-projection/v1';
  graphId: Ref;
  title: string;
  revision: number;
  lanes: readonly ProjectedBranchLane[];
  nodes: readonly ProjectedNode[];
  edges: readonly ProjectedEdge[];
  stats: {
    branches: number;
    nodes: number;
    runs: number;
    surfaces: number;
    artifacts: number;
    chatTurns: number;
  };
}

export interface BranchTimelineEntry {
  nodeId: Ref;
  kind: InteractionNodeKind;
  label: string;
  createdSeq: number;
  actorKind: string;
  actorId: Ref;
  eventId: Ref;
}

export interface BranchWorkspaceView {
  schemaVersion: 'branch-workspace/v1';
  graphId: Ref;
  graphRevision: number;
  lane: ProjectedBranchLane;
  isolation: {
    targetNodeId: Ref;
    includedBranchIds: readonly Ref[];
    excludedSiblingBranchIds: readonly Ref[];
    ancestorCount: number;
    snapshotDigest: string;
  };
  surfaces: readonly SurfaceReference[];
  runs: readonly InferenceRunReference[];
  artifacts: readonly ArtifactReference[];
  timeline: readonly BranchTimelineEntry[];
}

export interface ReactFlowNode {
  id: Ref;
  type: InteractionNodeKind;
  position: { x: number; y: number };
  data: { label: string; summary: string; branchId: Ref; branchName: string };
}

export interface ReactFlowEdge {
  id: Ref;
  source: Ref;
  target: Ref;
  animated: boolean;
  data: { kind: InteractionEdgeKind; causal: boolean };
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function describeNode(node: InteractionNode): { label: string; summary: string } {
  const p = node.payload;
  switch (p.kind) {
    case 'root':
      return { label: 'Root', summary: truncate(p.goal, 80) };
    case 'chat_turn':
      return { label: `Chat (${p.role})`, summary: truncate(p.content, 80) };
    case 'surface_mutation':
      return {
        label: 'Surface edit',
        summary: truncate(`${p.surfaceId}: ${Object.keys(p.patch).join(', ')}`, 80),
      };
    case 'surface_projection':
      return { label: 'Surface view', summary: truncate(`${p.surfaceId} (${p.mode})`, 80) };
    case 'inference_dispatch':
      return { label: 'Dispatch', summary: truncate(p.intent, 80) };
    case 'approval_request':
      return { label: 'Approval requested', summary: truncate(p.approval.description, 80) };
    case 'approval_decision':
      return { label: `Approval ${p.decision}`, summary: truncate(p.approvalId, 80) };
    case 'artifact_emission':
      return { label: 'Artifact', summary: truncate(p.artifactId, 80) };
    case 'convergence':
      return { label: 'Convergence', summary: truncate(p.summary, 80) };
    case 'system_note':
      return { label: 'Note', summary: truncate(p.message, 80) };
  }
}

function provenanceSummary(p: Provenance): ProjectedNode['provenance'] {
  return { actorKind: p.actor.kind, actorId: p.actor.id, eventId: p.eventId, eventSeq: p.eventSeq };
}

function orderedBranches(graph: InteractionGraph) {
  return Object.values(graph.branches).sort((a, b) => {
    if (a.id === graph.defaultBranchId) return -1;
    if (b.id === graph.defaultBranchId) return 1;
    return a.provenance.eventSeq - b.provenance.eventSeq || a.id.localeCompare(b.id);
  });
}

function buildLanes(graph: InteractionGraph): ProjectedBranchLane[] {
  const nodeCounts = new Map<Ref, number>();
  for (const node of Object.values(graph.nodes)) {
    nodeCounts.set(node.branchId, (nodeCounts.get(node.branchId) ?? 0) + 1);
  }
  return orderedBranches(graph).map((branch, laneIndex) => ({
    branchId: branch.id,
    name: branch.name,
    status: branch.status,
    laneIndex,
    headNodeId: branch.headNodeId,
    originNodeId: branch.originNodeId,
    parentBranchId: branch.parentBranchId,
    revision: branch.revision,
    contextScopeId: branch.contextScopeId,
    nativeSessionMode: branch.nativeSessionBinding.mode,
    lastError: branch.lastError
      ? { code: branch.lastError.code, message: branch.lastError.message }
      : null,
    counts: {
      nodes: nodeCounts.get(branch.id) ?? 0,
      runs: branch.runIds.length,
      surfaces: branch.surfaceIds.length,
      artifacts: branch.artifactIds.length,
    },
  }));
}

export function projectGraph(graph: InteractionGraph): GraphProjection {
  const lanes = buildLanes(graph);
  const laneIndexByBranch = new Map(lanes.map((l) => [l.branchId, l.laneIndex]));

  const causalIncoming = new Map<Ref, Ref[]>();
  const edges: ProjectedEdge[] = [];
  for (const edge of Object.values(graph.edges).sort(
    (a, b) => a.createdSeq - b.createdSeq || a.id.localeCompare(b.id),
  )) {
    // The fork marker created with a branch is a self-referencing informational edge.
    if (edge.fromNodeId === edge.toNodeId) continue;
    const causal = CAUSAL_EDGE_KINDS.includes(edge.kind);
    edges.push({
      id: edge.id,
      source: edge.fromNodeId,
      target: edge.toNodeId,
      kind: edge.kind,
      causal,
      animated: edge.kind === 'convergence_input',
    });
    if (causal) {
      const list = causalIncoming.get(edge.toNodeId);
      if (list) list.push(edge.fromNodeId);
      else causalIncoming.set(edge.toNodeId, [edge.fromNodeId]);
    }
  }

  // Causal parents always have a smaller createdSeq, so one ordered pass computes depth.
  const sortedNodes = Object.values(graph.nodes).sort(
    (a, b) => a.createdSeq - b.createdSeq || a.id.localeCompare(b.id),
  );
  const depth = new Map<Ref, number>();
  for (const node of sortedNodes) {
    let d = 0;
    for (const parent of causalIncoming.get(node.id) ?? []) {
      d = Math.max(d, (depth.get(parent) ?? 0) + 1);
    }
    depth.set(node.id, d);
  }

  const headsByNode = new Map<Ref, Ref[]>();
  const originsByNode = new Map<Ref, Ref[]>();
  for (const branch of orderedBranches(graph)) {
    headsByNode.set(branch.headNodeId, [...(headsByNode.get(branch.headNodeId) ?? []), branch.id]);
    originsByNode.set(branch.originNodeId, [
      ...(originsByNode.get(branch.originNodeId) ?? []),
      branch.id,
    ]);
  }

  const nodes: ProjectedNode[] = sortedNodes.map((node) => {
    const { label, summary } = describeNode(node);
    const d = depth.get(node.id) ?? 0;
    return {
      id: node.id,
      branchId: node.branchId,
      branchName: graph.branches[node.branchId]?.name ?? node.branchId,
      kind: node.kind,
      label,
      summary,
      createdSeq: node.createdSeq,
      depth: d,
      headOfBranchIds: headsByNode.get(node.id) ?? [],
      originOfBranchIds: originsByNode.get(node.id) ?? [],
      position: {
        x: d * PROJECTION_X_STEP,
        y: (laneIndexByBranch.get(node.branchId) ?? 0) * PROJECTION_Y_STEP,
      },
      counts: {
        runs: node.runIds.length,
        surfaces: node.surfaceIds.length,
        artifacts: node.artifactIds.length,
      },
      provenance: provenanceSummary(node.provenance),
    };
  });

  return {
    schemaVersion: 'graph-projection/v1',
    graphId: graph.id,
    title: graph.title,
    revision: graph.revision,
    lanes,
    nodes,
    edges,
    stats: {
      branches: lanes.length,
      nodes: nodes.length,
      runs: Object.keys(graph.runs).length,
      surfaces: Object.keys(graph.surfaces).length,
      artifacts: Object.keys(graph.artifacts).length,
      chatTurns: sortedNodes.filter((n) => n.kind === 'chat_turn').length,
    },
  };
}

export function projectBranchWorkspace(
  graph: InteractionGraph,
  branchId: Ref,
  options?: { targetNodeId?: Ref },
): BranchWorkspaceView {
  assertNonEmptyString(branchId, 'branchId');
  const branch = graph.branches[branchId];
  if (!branch) {
    throw new InferenceUIError('INVALID_REFERENCE', `Unknown branch "${branchId}"`, { branchId });
  }
  const lane = buildLanes(graph).find((l) => l.branchId === branchId)!;
  const snapshot: ContextSnapshot = buildContextSnapshot(graph, {
    branchId,
    ...(options?.targetNodeId !== undefined ? { targetNodeId: options.targetNodeId } : {}),
    snapshotId: `view:${branchId}`,
    at: graph.updatedAt,
  });

  const byCreation = <T extends { createdAt: string; id: string }>(a: T, b: T) =>
    a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

  const timeline: BranchTimelineEntry[] = Object.values(graph.nodes)
    .filter((n) => n.branchId === branchId)
    .sort((a, b) => a.createdSeq - b.createdSeq || a.id.localeCompare(b.id))
    .map((n) => ({
      nodeId: n.id,
      kind: n.kind,
      label: describeNode(n).label,
      createdSeq: n.createdSeq,
      actorKind: n.provenance.actor.kind,
      actorId: n.provenance.actor.id,
      eventId: n.provenance.eventId,
    }));

  return {
    schemaVersion: 'branch-workspace/v1',
    graphId: graph.id,
    graphRevision: graph.revision,
    lane,
    isolation: {
      targetNodeId: snapshot.targetNodeId,
      includedBranchIds: snapshot.includedBranchIds,
      excludedSiblingBranchIds: snapshot.excludedSiblingBranchIds,
      ancestorCount: snapshot.ancestorNodeIds.length,
      snapshotDigest: snapshot.digest,
    },
    surfaces: Object.values(graph.surfaces)
      .filter((s) => s.branchId === branchId)
      .sort(byCreation)
      .map((s) => structuredClone(s)),
    runs: Object.values(graph.runs)
      .filter((r) => r.branchId === branchId)
      .sort(byCreation)
      .map((r) => structuredClone(r)),
    artifacts: Object.values(graph.artifacts)
      .filter((a) => a.branchId === branchId)
      .sort(byCreation)
      .map((a) => structuredClone(a)),
    timeline,
  };
}

export const MAX_WORKSPACE_BRANCHES = 4;

export interface InteractiveWorkspaceView {
  schemaVersion: 'interactive-workspace/v1';
  graphRevision: number;
  projection: GraphProjection;
  panels: readonly {
    workspace: BranchWorkspaceView;
    /** Branch-local turns only. Inherited context is described by isolation. */
    turns: readonly { nodeId: Ref; role: string; content: string; createdSeq: number }[];
  }[];
}

/** A single immutable graph snapshot for all visible branches and the DAG. */
export function projectInteractiveWorkspace(
  graph: InteractionGraph,
  branchIds?: readonly Ref[],
): InteractiveWorkspaceView {
  const projection = projectGraph(graph);
  const defaults = projection.lanes.filter((lane) => lane.parentBranchId !== null).slice(0, 2);
  const ids = branchIds ?? (defaults.length ? defaults : projection.lanes.slice(0, 1)).map((lane) => lane.branchId);
  if (ids.length < 1 || ids.length > MAX_WORKSPACE_BRANCHES || new Set(ids).size !== ids.length) {
    throw new InferenceUIError('VALIDATION_ERROR', 'Workspace requires 1–4 distinct branches');
  }
  return {
    schemaVersion: 'interactive-workspace/v1',
    graphRevision: graph.revision,
    projection,
    panels: ids.map((branchId) => ({
      workspace: projectBranchWorkspace(graph, branchId),
      turns: Object.values(graph.nodes)
        .filter((node) => node.branchId === branchId && node.payload.kind === 'chat_turn')
        .sort((a, b) => a.createdSeq - b.createdSeq)
        .flatMap((node) => node.payload.kind === 'chat_turn'
          ? [{ nodeId: node.id, role: node.payload.role, content: node.payload.content, createdSeq: node.createdSeq }]
          : []),
    })),
  };
}

/** Pure adapter showing the projection is directly consumable by React Flow (not a dependency). */
export function projectToReactFlow(projection: GraphProjection): {
  nodes: ReactFlowNode[];
  edges: ReactFlowEdge[];
} {
  return {
    nodes: projection.nodes.map((n) => ({
      id: n.id,
      type: n.kind,
      position: { ...n.position },
      data: { label: n.label, summary: n.summary, branchId: n.branchId, branchName: n.branchName },
    })),
    edges: projection.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      animated: e.animated,
      data: { kind: e.kind, causal: e.causal },
    })),
  };
}
