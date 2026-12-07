import {
  InferenceUIError,
  type InteractionGraph,
} from './contracts.ts';
import { assertGraphAcyclic, canonicalJson, sha256Hex } from './graph.ts';
import { replayEvents } from './reducer.ts';
import { assertPlainObject } from './validation.ts';

export interface SerializedGraphEnvelope {
  schemaVersion: 'inference-ui-snapshot/v1';
  checksum: string;
  graph: InteractionGraph;
}

function validateGraphIntegrity(graph: InteractionGraph): void {
  if (graph.schemaVersion !== 'inference-ui/v1') {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'graph.schemaVersion must be "inference-ui/v1"',
    );
  }
  if (!Object.hasOwn(graph.nodes, graph.rootNodeId)) {
    throw new InferenceUIError(
      'INTEGRITY_ERROR',
      `Missing rootNodeId "${graph.rootNodeId}"`,
    );
  }
  if (!Object.hasOwn(graph.branches, graph.defaultBranchId)) {
    throw new InferenceUIError(
      'INTEGRITY_ERROR',
      `Missing defaultBranchId "${graph.defaultBranchId}"`,
    );
  }

  for (const branch of Object.values(graph.branches)) {
    if (!Object.hasOwn(graph.nodes, branch.originNodeId)) {
      throw new InferenceUIError(
        'INTEGRITY_ERROR',
        `Branch "${branch.id}" references missing originNodeId "${branch.originNodeId}"`,
      );
    }
    if (!Object.hasOwn(graph.nodes, branch.headNodeId)) {
      throw new InferenceUIError(
        'INTEGRITY_ERROR',
        `Branch "${branch.id}" references missing headNodeId "${branch.headNodeId}"`,
      );
    }
    if (branch.parentBranchId !== null && !Object.hasOwn(graph.branches, branch.parentBranchId)) {
      throw new InferenceUIError(
        'INTEGRITY_ERROR',
        `Branch "${branch.id}" references missing parentBranchId "${branch.parentBranchId}"`,
      );
    }
    for (const runId of branch.runIds) {
      if (!Object.hasOwn(graph.runs, runId)) {
        throw new InferenceUIError(
          'INTEGRITY_ERROR',
          `Branch "${branch.id}" references missing run "${runId}"`,
        );
      }
    }
    for (const surfaceId of branch.surfaceIds) {
      if (!Object.hasOwn(graph.surfaces, surfaceId)) {
        throw new InferenceUIError(
          'INTEGRITY_ERROR',
          `Branch "${branch.id}" references missing surface "${surfaceId}"`,
        );
      }
    }
    for (const artifactId of branch.artifactIds) {
      if (!Object.hasOwn(graph.artifacts, artifactId)) {
        throw new InferenceUIError(
          'INTEGRITY_ERROR',
          `Branch "${branch.id}" references missing artifact "${artifactId}"`,
        );
      }
    }
  }

  for (const edge of Object.values(graph.edges)) {
    if (!Object.hasOwn(graph.nodes, edge.fromNodeId) || !Object.hasOwn(graph.nodes, edge.toNodeId)) {
      throw new InferenceUIError(
        'INTEGRITY_ERROR',
        `Edge "${edge.id}" has dangling node reference`,
      );
    }
  }

  for (const node of Object.values(graph.nodes)) {
    if (!Object.hasOwn(graph.branches, node.branchId)) {
      throw new InferenceUIError(
        'INTEGRITY_ERROR',
        `Node "${node.id}" references missing branch "${node.branchId}"`,
      );
    }
    for (const parentId of node.parentIds) {
      if (!Object.hasOwn(graph.nodes, parentId)) {
        throw new InferenceUIError(
          'INTEGRITY_ERROR',
          `Node "${node.id}" references missing parent "${parentId}"`,
        );
      }
    }
  }

  assertGraphAcyclic(graph);
}

export function serializeGraph(graph: InteractionGraph): string {
  validateGraphIntegrity(graph);
  const cloned = structuredClone(graph);
  const checksum = sha256Hex(canonicalJson(cloned));
  const envelope: SerializedGraphEnvelope = {
    schemaVersion: 'inference-ui-snapshot/v1',
    checksum,
    graph: cloned,
  };
  return canonicalJson(envelope);
}

export function restoreGraph(
  serialized: string,
  options?: { verifyReplay?: boolean },
): InteractionGraph {
  if (typeof serialized !== 'string' || serialized.trim().length === 0) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'Serialized graph payload must be a non-empty JSON string',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch (err) {
    throw new InferenceUIError(
      'INTEGRITY_ERROR',
      `Failed to parse serialized graph JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const envelope = assertPlainObject(parsed, 'envelope');
  if (envelope.schemaVersion !== 'inference-ui-snapshot/v1') {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'Invalid envelope schemaVersion; expected "inference-ui-snapshot/v1"',
    );
  }
  if (typeof envelope.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.checksum)) {
    throw new InferenceUIError('INTEGRITY_ERROR', 'Missing or malformed envelope checksum');
  }

  const graphObj = assertPlainObject(envelope.graph, 'envelope.graph') as unknown as InteractionGraph;
  const computedChecksum = sha256Hex(canonicalJson(graphObj));
  if (computedChecksum !== envelope.checksum) {
    throw new InferenceUIError(
      'INTEGRITY_ERROR',
      'Serialized graph checksum verification failed',
      { expected: envelope.checksum, actual: computedChecksum },
    );
  }

  validateGraphIntegrity(graphObj);

  if (options?.verifyReplay !== false) {
    const replayed = replayEvents(graphObj.events);
    if (canonicalJson(replayed) !== canonicalJson(graphObj)) {
      throw new InferenceUIError(
        'INTEGRITY_ERROR',
        'Serialized graph state does not match deterministic event replay',
      );
    }
  }

  return structuredClone(graphObj);
}
