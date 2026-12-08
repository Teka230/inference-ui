import { InferenceUIError, type Actor, type InteractionGraph, type Ref } from './contracts.ts';
import type { InteractionRuntime } from './runtime.ts';

export interface PlaygroundParagraph {
  id: string;
  text: string;
}

export interface PlaygroundResult {
  paragraphId: string;
  text: string;
}

export interface PlaygroundView {
  title: string;
  paragraphs: readonly PlaygroundParagraph[];
  results: readonly PlaygroundResult[];
}

export interface PassageExploration {
  view: PlaygroundView;
  branchId: Ref;
  resultSurfaceId: Ref;
}

export const PLAYGROUND_DOCUMENT: { title: string; paragraphs: readonly PlaygroundParagraph[] } = {
  title: 'Lire autrement qu’en chat',
  paragraphs: [
    { id: 'passage-fil', text: 'Le chat met toute la conversation dans un seul fil. Ici, le document reste la lecture.' },
    { id: 'passage-explore', text: 'Un passage peut ouvrir sa propre exploration. Le paragraphe d’origine ne change pas.' },
    { id: 'passage-deux', text: 'Deux passages explorés ensemble gardent chacun leur contexte, sans se mélanger.' },
  ],
};

function paragraphsOf(state: Readonly<Record<string, unknown>>): PlaygroundParagraph[] {
  const value = state.paragraphs;
  if (!Array.isArray(value) || value.length === 0) {
    throw new InferenceUIError('VALIDATION_ERROR', 'A playground document needs at least one paragraph.');
  }
  const seen = new Set<string>();
  return value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new InferenceUIError('VALIDATION_ERROR', 'A paragraph must be an object with an id and text.');
    }
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || !record.id.trim() || typeof record.text !== 'string' || !record.text.trim()) {
      throw new InferenceUIError('VALIDATION_ERROR', 'A paragraph needs a non-empty id and text.');
    }
    if (seen.has(record.id)) throw new InferenceUIError('VALIDATION_ERROR', `Duplicate paragraph "${record.id}".`);
    seen.add(record.id);
    return { id: record.id, text: record.text };
  });
}

/** Read the document and the separate results already stored on the graph. */
export function projectPlayground(graph: InteractionGraph, documentSurfaceId: Ref): PlaygroundView {
  const document = graph.surfaces[documentSurfaceId];
  if (!document) throw new InferenceUIError('INVALID_REFERENCE', `Unknown document surface "${documentSurfaceId}"`);
  const paragraphs = paragraphsOf(document.state);
  const known = new Set(paragraphs.map((paragraph) => paragraph.id));
  const results = Object.values(graph.surfaces)
    .filter((surface) => surface.id !== documentSurfaceId && typeof surface.state.paragraphId === 'string')
    .map((surface): PlaygroundResult => ({
      paragraphId: String(surface.state.paragraphId),
      text: typeof surface.state.text === 'string' ? surface.state.text : '',
    }))
    .filter((result) => known.has(result.paragraphId))
    .sort((left, right) => left.paragraphId < right.paragraphId ? -1 : left.paragraphId > right.paragraphId ? 1 : left.text < right.text ? -1 : left.text > right.text ? 1 : 0);
  return {
    title: typeof document.state.title === 'string' ? document.state.title : document.title,
    paragraphs,
    results,
  };
}

export function seedPlaygroundDocument(runtime: InteractionRuntime, actor: Actor): { branchId: Ref; surfaceId: Ref } {
  const branchId = runtime.getState().defaultBranchId;
  const surface = runtime.createSurface({
    branchId,
    surfaceId: 'document',
    surfaceKind: 'document',
    title: PLAYGROUND_DOCUMENT.title,
    descriptor: { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { role: 'document' } },
    initialState: {
      title: PLAYGROUND_DOCUMENT.title,
      paragraphs: PLAYGROUND_DOCUMENT.paragraphs.map((paragraph) => ({ ...paragraph })),
    },
    actor,
  });
  return { branchId, surfaceId: surface.id };
}

/**
 * Open one passage exploration on the existing runtime.
 * The document surface is only read. The result is written on a new surface.
 */
export function explorePassage(runtime: InteractionRuntime, input: {
  documentBranchId: Ref;
  documentSurfaceId: Ref;
  paragraphId: Ref;
  actor: Actor;
}): PassageExploration {
  const graph = runtime.getState();
  const document = graph.surfaces[input.documentSurfaceId];
  const branch = graph.branches[input.documentBranchId];
  if (!document || document.branchId !== input.documentBranchId || !branch) {
    throw new InferenceUIError('INVALID_REFERENCE', 'The document branch and surface must belong together.');
  }
  const paragraph = paragraphsOf(document.state).find((item) => item.id === input.paragraphId);
  if (!paragraph) throw new InferenceUIError('INVALID_REFERENCE', `Unknown paragraph "${input.paragraphId}"`);
  const passage = runtime.createBranch({
    name: `passage-${paragraph.id}`,
    fromNodeId: branch.headNodeId,
    actor: input.actor,
  });
  runtime.recordInteraction({
    branchId: passage.id,
    payload: { kind: 'chat_turn', role: 'user', content: paragraph.text },
    actor: input.actor,
  });
  const result = runtime.createSurface({
    branchId: passage.id,
    surfaceKind: 'note',
    title: 'Résultat',
    descriptor: { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { role: 'result', paragraphId: paragraph.id } },
    initialState: { paragraphId: paragraph.id, text: '' },
    actor: input.actor,
  });
  const run = runtime.registerInferenceRun({
    branchId: passage.id,
    executionId: `exec-${result.id}`,
    requestedModel: 'playground-simulated',
    targetSurfaceId: result.id,
    actor: input.actor,
  });
  const note = `Note distincte, attachée à ce passage sans le remplacer.\n\n${paragraph.text}`;
  runtime.applyRunEvent({ runId: run.id, executionSeq: 1, status: 'authorizing', actor: input.actor });
  runtime.applyRunEvent({ runId: run.id, executionSeq: 2, status: 'running', actor: input.actor });
  runtime.applyRunEvent({ runId: run.id, executionSeq: 3, status: 'running', textDelta: note, actor: input.actor });
  runtime.mutateSurface({
    branchId: passage.id,
    surfaceId: result.id,
    sourceRunId: run.id,
    statePatch: { text: note },
    actor: input.actor,
  });
  runtime.applyRunEvent({ runId: run.id, executionSeq: 4, status: 'completed', servedModel: 'playground-simulated', actor: input.actor });
  runtime.recordInteraction({
    branchId: passage.id,
    payload: { kind: 'chat_turn', role: 'assistant', content: note },
    actor: input.actor,
  });
  return { view: projectPlayground(runtime.getState(), input.documentSurfaceId), branchId: passage.id, resultSurfaceId: result.id };
}
