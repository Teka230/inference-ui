import { InferenceUIError, type Actor, type ArtifactReference, type Branch, type InteractionEvent, type InteractionGraph, type Ref, type SurfaceDescriptor } from './contracts.ts';
import { InteractionRuntime } from './runtime.ts';
import type { SqliteEventStore, UniverseJournalEvent } from './sqlite-store.ts';

export type AddressableType = 'workspace' | 'canvas' | 'window' | 'surface' | 'conversation' | 'branch' | 'tool' | 'artifact' | 'selection';
export type UniverseAction = 'create' | 'modify' | 'connect' | 'observe' | 'compose' | 'remove' | 'inspect' | 'invoke' | 'subscribe' | 'checkpoint';
export type AutonomyMode = 'manual' | 'shared' | 'autonomous';
export type ConstructionLevel = 'configuration' | 'composition' | 'extension';
export type SteeringIntent = 'deepen' | 'compare' | 'correct' | string;
export type ContextualSteeringIntent = 'deepen' | 'compare' | 'correct';

export interface AddressableObject {
  id: Ref; type: AddressableType; revision: number; provenance: unknown;
  authority: { workspaceId: Ref; branchId?: Ref; grantIds: readonly Ref[] };
  data: Record<string, unknown>;
}
export interface AgentGrant { id: Ref; actorId: Ref; objectId: Ref; actions: readonly UniverseAction[]; scope: string; mode: AutonomyMode; issuedBy: 'user' | 'system'; revoked?: boolean; }
export interface SteeringEnvelope {
  actor: Actor; targetId: Ref; intent: SteeringIntent; action: UniverseAction;
  expectedRevision?: number; contextRefs?: readonly Ref[]; authorizationPolicy?: 'grant-required' | 'human-only';
  correlationId: Ref; constructionLevel?: ConstructionLevel;
}
export interface UniverseResult<T = unknown> { status: 'applied' | 'proposed' | 'observed' | 'refused'; evidence: 'qualified' | 'simulated'; value?: T; code?: string; message?: string; }
export interface AgentProposal { id: Ref; kind: 'surface' | 'extension'; targetId: Ref; payload: Record<string, unknown>; status: 'pending' | 'approved' | 'rejected' | 'stale'; evidence: 'simulated'; }
export interface SteeringCheckpoint { status: 'open' | 'resumed' | 'rejected'; action: UniverseAction; payload: Record<string, unknown>; decidedBy?: Ref; targetRevision?: number; }
export interface ContextualSteering {
  id: Ref; actorId: Ref; targetId: Ref; targetRevision: number; intent: ContextualSteeringIntent;
  requestedMode: AutonomyMode; effectiveMode: AutonomyMode; grantId: Ref; contextRefs: readonly Ref[];
  correlationId: Ref; checkpoint?: SteeringCheckpoint;
}
export interface SteeringActionProposal { id: Ref; steeringId: Ref; targetId: Ref; action: UniverseAction; payload: Record<string, unknown>; status: 'pending' | 'rejected'; }
export interface UniverseWorkspace { id: Ref; runtime: InteractionRuntime; graphId: Ref; canvases: Set<Ref>; }
export type WorkspaceReference = Pick<UniverseWorkspace, 'id' | 'graphId'>;
export interface UniverseLink { id: Ref; workspaceId: Ref; fromId: Ref; toId: Ref; type: string; revision: number; provenance: unknown; }
export interface UniverseSubscription { id: Ref; workspaceId: Ref; actorId: Ref; objectId: Ref; correlationId: Ref; }
export interface UniverseLocalProposal { id: Ref; actorId: Ref; action: 'compose' | 'subscribe'; objectId: Ref; expectedRevision: number; correlationId: Ref; payload: Record<string, unknown>; status: 'pending'; }

function mergeRecord(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(patch)) {
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])
      ? mergeRecord(out[key] as Record<string, unknown>, value as Record<string, unknown>)
      : structuredClone(value);
  }
  return out;
}
function patchSelection(state: Readonly<Record<string, unknown>>, selector: { kind: 'pointer' | 'slot'; value: string }, patch: Record<string, unknown>): Record<string, unknown> {
  const path = selector.kind === 'pointer'
    ? selector.value.replace(/^#?\//, '').split('/').filter(Boolean).map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))
    : selector.value.split('.').filter(Boolean);
  if (!path.length) return mergeRecord(structuredClone(state), patch);
  const leaf = path.at(-1)!;
  const value = Object.hasOwn(patch, leaf) ? patch[leaf] : patch;
  const targetPatch = path.slice(0, -1).reduceRight<Record<string, unknown>>((nested, key) => ({ [key]: nested }), { [leaf]: value });
  return mergeRecord(structuredClone(state), targetPatch);
}

/** Addressing, steering and authority layer. InteractionRuntime remains the source of truth for graph objects. */
export class AgentUniverse {
  readonly #objects = new Map<Ref, AddressableObject>();
  readonly #workspaces = new Map<Ref, UniverseWorkspace>();
  readonly #grants = new Map<Ref, AgentGrant>();
  readonly #proposals = new Map<Ref, AgentProposal>();
  readonly #steerings = new Map<Ref, ContextualSteering>();
  readonly #steeringProposals = new Map<Ref, SteeringActionProposal>();
  readonly #links = new Map<Ref, UniverseLink>();
  readonly #subscriptions = new Map<Ref, UniverseSubscription>();
  readonly #localProposals = new Map<Ref, UniverseLocalProposal>();
  readonly #removed = new Set<Ref>();
  readonly #journal: UniverseJournalEvent[] = [];
  readonly #listeners = new Map<Ref, Set<(object: AddressableObject) => void>>();
  readonly #store?: SqliteEventStore;
  constructor(options?: { store?: SqliteEventStore }) { this.#store = options?.store; }
  get objects(): ReadonlyMap<Ref, AddressableObject> { return new Map([...this.#objects].map(([id, value]) => [id, structuredClone(value)])); }
  get grants(): ReadonlyMap<Ref, AgentGrant> { return new Map([...this.#grants].map(([id, value]) => [id, structuredClone(value)])); }
  get proposals(): ReadonlyMap<Ref, AgentProposal> { return new Map([...this.#proposals].map(([id, value]) => [id, structuredClone(value)])); }
  get steerings(): ReadonlyMap<Ref, ContextualSteering> { return new Map([...this.#steerings].map(([id, value]) => [id, structuredClone(value)])); }
  get steeringProposals(): ReadonlyMap<Ref, SteeringActionProposal> { return new Map([...this.#steeringProposals].map(([id, value]) => [id, structuredClone(value)])); }
  get links(): ReadonlyMap<Ref, UniverseLink> { return new Map([...this.#links].map(([id, value]) => [id, structuredClone(value)])); }
  get subscriptions(): ReadonlyMap<Ref, UniverseSubscription> { return new Map([...this.#subscriptions].map(([id, value]) => [id, structuredClone(value)])); }
  get localProposals(): ReadonlyMap<Ref, UniverseLocalProposal> { return new Map([...this.#localProposals].map(([id, value]) => [id, structuredClone(value)])); }
  get removedObjects(): ReadonlySet<Ref> { return new Set(this.#removed); }
  get journal(): ReadonlyArray<{ seq: number; kind: string; actor: Actor; correlationId: Ref; payload: Record<string, unknown>; evidence: 'qualified' | 'simulated' }> { return structuredClone(this.#journal); }
  static restore(store: SqliteEventStore): AgentUniverse {
    const universe = new AgentUniverse({ store });
    universe.#journal.push(...store.loadUniverseEvents());
    const replayed = universe.replayAddressables();
    for (const [id, object] of replayed.objects) universe.#objects.set(id, structuredClone(object));
    for (const [id, grant] of replayed.grants) universe.#grants.set(id, structuredClone(grant));
    for (const [id, proposal] of replayed.proposals) universe.#proposals.set(id, structuredClone(proposal));
    for (const [id, steering] of replayed.steerings) universe.#steerings.set(id, structuredClone(steering));
    for (const [id, proposal] of replayed.steeringProposals) universe.#steeringProposals.set(id, structuredClone(proposal));
    for (const [id, link] of replayed.links) universe.#links.set(id, structuredClone(link));
    for (const [id, subscription] of replayed.subscriptions) universe.#subscriptions.set(id, structuredClone(subscription));
    for (const [id, proposal] of replayed.localProposals) universe.#localProposals.set(id, structuredClone(proposal));
    for (const id of replayed.removed) universe.#removed.add(id);
    const generatedIds = [
      ...universe.#objects.keys(), ...universe.#grants.keys(), ...universe.#proposals.keys(), ...universe.#steerings.keys(), ...universe.#steeringProposals.keys(),
      ...universe.#journal.map(event => event.correlationId), ...universe.#links.keys(), ...universe.#subscriptions.keys(), ...universe.#localProposals.keys(),
    ];
    universe.#id = generatedIds.reduce((max, id) => Math.max(max, Number(/-(\d+)$/.exec(id)?.[1] ?? 0)), 0);

    for (const object of universe.#objects.values()) {
      if (object.type !== 'workspace') continue;
      const graphId = String(object.data.graphId ?? '');
      const graph = graphId ? store.loadGraph(graphId) : null;
      if (!graph) throw new InferenceUIError('INTEGRITY_ERROR', `Workspace "${object.id}" references a missing graph "${graphId}"`);
      const runtime = InteractionRuntime.fromGraph(graph);
      const canvases = new Set([...universe.#objects.values()].filter(item => item.type === 'canvas' && item.authority.workspaceId === object.id).map(item => item.id));
      universe.#workspaces.set(object.id, { id: object.id, runtime, graphId, canvases });
      universe.#attachRuntime(runtime);
    }
    universe.#validateRestoredState();
    return universe;
  }
  #validateRestoredState(): void {
    const workspaces = [...this.#objects.values()].filter(object => object.type === 'workspace');
    for (const object of workspaces) if (object.authority.workspaceId !== object.id) throw new InferenceUIError('INTEGRITY_ERROR', `Workspace "${object.id}" has a mismatched authority reference`);
    for (const object of this.#objects.values()) {
      if (!object.id || !['workspace', 'canvas', 'window', 'surface', 'conversation', 'branch', 'tool', 'artifact', 'selection'].includes(object.type) || !Number.isSafeInteger(object.revision) || object.revision < 1 || !object.authority || typeof object.authority.workspaceId !== 'string' || !Array.isArray(object.authority.grantIds) || !object.data || typeof object.data !== 'object') {
        throw new InferenceUIError('INTEGRITY_ERROR', `Malformed addressable object "${object.id}"`);
      }
      const workspace = this.#workspaces.get(object.authority.workspaceId);
      if (object.type === 'workspace' && String(object.data.graphId ?? '') !== workspace?.graphId) throw new InferenceUIError('INTEGRITY_ERROR', `Workspace "${object.id}" graph reference is inconsistent`);
      if (object.type !== 'workspace' && !workspace) throw new InferenceUIError('INTEGRITY_ERROR', `Object "${object.id}" references missing workspace "${object.authority.workspaceId}"`);
      if (object.authority.branchId && !workspace?.runtime.getGraph().branches[object.authority.branchId]) throw new InferenceUIError('INTEGRITY_ERROR', `Object "${object.id}" references missing branch "${object.authority.branchId}"`);
      if (object.type === 'surface') {
        const surface = workspace?.runtime.getGraph().surfaces[object.id];
        if (!surface || surface.revision !== object.revision) throw new InferenceUIError('INTEGRITY_ERROR', `Addressable surface "${object.id}" is missing or has a divergent revision in its graph`);
      }
      if (object.type === 'branch') {
        const branch = workspace?.runtime.getGraph().branches[object.id];
        if (!branch || branch.revision !== object.revision) throw new InferenceUIError('INTEGRITY_ERROR', `Addressable branch "${object.id}" is missing or has a divergent revision in its graph`);
      }
      if (object.type === 'artifact') {
        const artifact = workspace?.runtime.getGraph().artifacts[object.id];
        if (!artifact || artifact.branchId !== object.authority.branchId) throw new InferenceUIError('INTEGRITY_ERROR', `Addressable artifact "${object.id}" is missing or belongs to another branch`);
      }
      if (object.type === 'conversation') {
        const graph = workspace?.runtime.getGraph();
        const branchId = String(object.data.branchId ?? '');
        const turnIds = object.data.chatTurnNodeIds;
        if (!graph?.branches[branchId] || !Array.isArray(turnIds) || turnIds.some((turnId) => graph.nodes[String(turnId)]?.kind !== 'chat_turn' || graph.nodes[String(turnId)]?.branchId !== branchId)) {
          throw new InferenceUIError('INTEGRITY_ERROR', `Conversation "${object.id}" does not match the chat turns of its branch`);
        }
      }
      if (object.type === 'tool') {
        const profileRef = object.data.profileRef;
        const graph = workspace?.runtime.getGraph();
        const runIds = object.data.runIds;
        if (typeof profileRef !== 'string' || !profileRef || object.id !== `tool:${profileRef}` || object.data.opaque !== true) {
          throw new InferenceUIError('INTEGRITY_ERROR', `Tool "${object.id}" is not an opaque profile reference`);
        }
        if (runIds !== undefined && (!Array.isArray(runIds) || runIds.some((runId) => graph?.runs[String(runId)]?.profileRef !== profileRef))) {
          throw new InferenceUIError('INTEGRITY_ERROR', `Tool "${object.id}" cites a run that does not use its profile`);
        }
      }
      if (object.type === 'selection' && this.#objects.get(String(object.data.parentSurfaceId))?.type !== 'surface') throw new InferenceUIError('INTEGRITY_ERROR', `Selection "${object.id}" references a missing parent surface`);
      if (object.type === 'window' && !['canvas', 'surface'].includes(this.#objects.get(String(object.data.targetId))?.type ?? '')) throw new InferenceUIError('INTEGRITY_ERROR', `Window "${object.id}" references a missing logical viewport target`);
      for (const grantId of object.authority.grantIds) {
        const grant = this.#grants.get(grantId);
        if (!grant || grant.objectId !== object.id) throw new InferenceUIError('INTEGRITY_ERROR', `Object "${object.id}" references missing or mismatched grant "${grantId}"`);
      }
    }
    for (const grant of this.#grants.values()) {
      if (!grant.id || !grant.actorId || !this.#objects.has(grant.objectId) || !grant.scope || !Array.isArray(grant.actions) || !grant.actions.length || grant.actions.some(action => !['create', 'modify', 'connect', 'observe', 'compose', 'remove', 'inspect', 'invoke', 'subscribe', 'checkpoint'].includes(action)) || !['manual', 'shared', 'autonomous'].includes(grant.mode) || !['user', 'system'].includes(grant.issuedBy) || (grant.revoked !== undefined && typeof grant.revoked !== 'boolean')) {
        throw new InferenceUIError('INTEGRITY_ERROR', `Malformed or dangling grant "${grant.id}"`);
      }
    }
    for (const proposal of this.#proposals.values()) {
      if (!proposal.id || !['surface', 'extension'].includes(proposal.kind) || !['pending', 'approved', 'rejected', 'stale'].includes(proposal.status) || proposal.evidence !== 'simulated' || !proposal.payload || typeof proposal.payload !== 'object') throw new InferenceUIError('INTEGRITY_ERROR', `Malformed proposal "${proposal.id}"`);
      if (!this.#objects.has(proposal.targetId)) throw new InferenceUIError('INTEGRITY_ERROR', `Proposal "${proposal.id}" references missing target "${proposal.targetId}"`);
      if (proposal.kind === 'surface') {
        const workspace = this.#workspaces.get(proposal.targetId);
        if (!workspace || !workspace.runtime.getGraph().branches[String(proposal.payload.branchId)]) throw new InferenceUIError('INTEGRITY_ERROR', `Proposal "${proposal.id}" references a missing workspace branch`);
      }
    }
    for (const steering of this.#steerings.values()) {
      const target = this.#objects.get(steering.targetId);
      const grant = this.#grants.get(steering.grantId);
      if (!steering.id || !target || target.revision < steering.targetRevision || !grant || grant.actorId !== steering.actorId || grant.objectId !== steering.targetId || !grant.actions.includes('modify') || !['deepen', 'compare', 'correct'].includes(steering.intent) || !['manual', 'shared', 'autonomous'].includes(steering.requestedMode) || !['manual', 'shared', 'autonomous'].includes(steering.effectiveMode) || !Array.isArray(steering.contextRefs) || typeof steering.correlationId !== 'string') {
        throw new InferenceUIError('INTEGRITY_ERROR', `Malformed or dangling steering "${steering.id}"`);
      }
      if (steering.checkpoint && (!['open', 'resumed', 'rejected'].includes(steering.checkpoint.status) || !['remove', 'connect', 'create', 'checkpoint'].includes(steering.checkpoint.action))) throw new InferenceUIError('INTEGRITY_ERROR', `Malformed checkpoint on steering "${steering.id}"`);
    }
    for (const proposal of this.#steeringProposals.values()) if (!this.#steerings.has(proposal.steeringId) || !this.#objects.has(proposal.targetId) || proposal.status !== 'pending' && proposal.status !== 'rejected') throw new InferenceUIError('INTEGRITY_ERROR', `Malformed steering proposal "${proposal.id}"`);
    if (workspaces.length !== this.#workspaces.size) throw new InferenceUIError('INTEGRITY_ERROR', 'One or more persisted workspaces could not be restored');
  }
  #id = 0;
  #idFor(prefix: string): Ref { this.#id += 1; return `${prefix}-${this.#id}`; }
  #appendJournal(event: UniverseJournalEvent): void { this.#store?.appendUniverseEvents([event], event.seq - 1); this.#journal.push(event); }
  #atomic<T>(fn: () => T): T { return this.#store ? this.#store.transaction(fn) : fn(); }
  #attachRuntime(runtime: InteractionRuntime): void {
    const follow = (event: InteractionEvent, graph: InteractionGraph) => this.#followGraphEvent(event, graph);
    if (this.#store) this.#store.attachRuntime(runtime, { afterAppend: follow });
    else runtime.subscribe(follow);
  }
  #followGraphEvent(event: InteractionEvent, graph: InteractionGraph): void {
    this.#followGraphSurface(event, graph);
    const workspace = [...this.#workspaces.values()].find((item) => item.graphId === graph.id);
    if (!workspace) return;
    const branchIds = new Set<Ref>();
    if (event.kind === 'branch_created' || event.kind === 'branch_status_changed' || event.kind === 'interaction_recorded' || event.kind === 'surface_created' || event.kind === 'surface_mutated' || event.kind === 'artifact_attached' || event.kind === 'inference_run_registered') branchIds.add(event.branchId);
    if (event.kind === 'branch_converged') branchIds.add(event.targetBranchId);
    for (const branchId of branchIds) {
      const branch = graph.branches[branchId];
      if (branch) this.#syncBranch(workspace.id, branch);
    }
    for (const object of [...this.#objects.values()]) {
      if (object.type !== 'branch' || object.authority.workspaceId !== workspace.id || branchIds.has(object.id)) continue;
      const branch = graph.branches[object.id];
      if (branch && (branch.revision !== object.revision || branch.name !== object.data.name || branch.status !== object.data.status)) this.#syncBranch(workspace.id, branch);
    }
    this.#syncConversation(event, graph, workspace.id);
    this.#syncArtifact(event, graph, workspace.id);
    this.#syncTool(event, graph, workspace.id);
  }
  #syncBranch(workspaceId: Ref, branch: Branch): void {
    const existing = this.#objects.get(branch.id);
    if (existing && existing.type !== 'branch') throw new InferenceUIError('INTEGRITY_ERROR', `Graph branch "${branch.id}" collides with a ${existing.type}.`);
    if (existing && existing.revision === branch.revision && existing.data.name === branch.name && existing.data.status === branch.status) return;
    this.#put({
      id: branch.id,
      type: 'branch',
      revision: branch.revision,
      provenance: branch.provenance,
      authority: { workspaceId, grantIds: existing?.authority.grantIds ?? [] },
      data: { name: branch.name, status: branch.status },
    });
  }
  #syncConversation(event: InteractionEvent, graph: InteractionGraph, workspaceId: Ref): void {
    if (event.kind !== 'interaction_recorded' || event.payload.kind !== 'chat_turn') return;
    const branch = graph.branches[event.branchId];
    if (!branch) return;
    const id = `conversation:${event.branchId}`;
    const existing = this.#objects.get(id);
    if (existing && existing.type !== 'conversation') throw new InferenceUIError('INTEGRITY_ERROR', `Conversation "${id}" collides with a ${existing.type}.`);
    const chatTurnNodeIds = Object.values(graph.nodes).filter((node) => node.branchId === event.branchId && node.kind === 'chat_turn').map((node) => node.id);
    const currentIds = Array.isArray(existing?.data.chatTurnNodeIds) ? existing.data.chatTurnNodeIds : [];
    if (existing && existing.revision === branch.revision && currentIds.length === chatTurnNodeIds.length && currentIds.every((turnId, index) => turnId === chatTurnNodeIds[index])) return;
    this.#put({
      id,
      type: 'conversation',
      revision: branch.revision,
      provenance: branch.provenance,
      authority: { workspaceId, branchId: event.branchId, grantIds: existing?.authority.grantIds ?? [] },
      data: { branchId: event.branchId, chatTurnNodeIds },
    });
  }
  #syncArtifact(event: InteractionEvent, graph: InteractionGraph, workspaceId: Ref): void {
    if (event.kind !== 'artifact_attached') return;
    const artifact = graph.artifacts[event.artifactId];
    if (!artifact) return;
    const existing = this.#objects.get(artifact.id);
    if (existing && existing.type !== 'artifact') throw new InferenceUIError('INTEGRITY_ERROR', `Graph artifact "${artifact.id}" collides with a ${existing.type}.`);
    if (existing) return;
    this.#put({
      id: artifact.id,
      type: 'artifact',
      revision: 1,
      provenance: artifact.provenance,
      authority: { workspaceId, branchId: artifact.branchId, grantIds: [] },
      data: { artifactId: artifact.id, title: artifact.title },
    });
  }
  #syncTool(event: InteractionEvent, graph: InteractionGraph, workspaceId: Ref): void {
    if (event.kind !== 'inference_run_registered' || !event.profileRef) return;
    const run = graph.runs[event.runId];
    if (!run || run.profileRef !== event.profileRef) return;
    const id = `tool:${event.profileRef}`;
    const existing = this.#objects.get(id);
    if (existing && existing.type !== 'tool') throw new InferenceUIError('INTEGRITY_ERROR', `Tool "${id}" collides with a ${existing.type}.`);
    const prior = Array.isArray(existing?.data.runIds) ? existing.data.runIds.filter((runId): runId is string => typeof runId === 'string') : [];
    const runIds = prior.includes(run.id) ? prior : [...prior, run.id];
    if (existing && existing.data.profileRef === event.profileRef && existing.data.opaque === true && prior.length === runIds.length) return;
    this.#put({
      id,
      type: 'tool',
      revision: existing ? existing.revision + 1 : 1,
      provenance: run.provenance,
      authority: { workspaceId, grantIds: existing?.authority.grantIds ?? [] },
      data: { profileRef: event.profileRef, opaque: true, runIds },
    });
  }
  #followGraphSurface(event: InteractionEvent, graph: InteractionGraph): void {
    if (event.kind !== 'surface_created' && event.kind !== 'surface_mutated') return;
    const surface = graph.surfaces[event.surfaceId];
    const workspace = [...this.#workspaces.values()].find((item) => item.graphId === graph.id);
    if (!surface || !workspace) return;
    const existing = this.#objects.get(surface.id);
    if (existing && existing.type !== 'surface') throw new InferenceUIError('INTEGRITY_ERROR', `Graph surface "${surface.id}" collides with a ${existing.type}.`);
    if (existing?.revision === surface.revision) return;
    this.#put({
      id: surface.id,
      type: 'surface',
      revision: surface.revision,
      provenance: surface.provenance,
      authority: { workspaceId: workspace.id, branchId: surface.branchId, grantIds: existing?.authority.grantIds ?? [] },
      data: existing?.data ?? { surfaceId: surface.id, graphId: surface.graphId },
    });
    if (!existing) return;
    for (const selection of [...this.#objects.values()]) {
      if (selection.type !== 'selection' || selection.data.parentSurfaceId !== surface.id || selection.data.surfaceRevision === surface.revision) continue;
      const next = structuredClone(selection);
      next.data.surfaceRevision = surface.revision;
      next.revision += 1;
      this.#put(next);
    }
  }
  #record(kind: string, env: SteeringEnvelope, payload: Record<string, unknown>, evidence: 'qualified' | 'simulated' = 'qualified'): void {
    this.#appendJournal({ seq: this.#journal.length + 1, kind, actor: structuredClone(env.actor), correlationId: env.correlationId, payload: structuredClone(payload), evidence });
  }
  #put(object: AddressableObject): AddressableObject { this.#appendJournal({ seq: this.#journal.length + 1, kind: 'addressable_upsert', actor: { kind: 'runtime', id: 'agent-universe' }, correlationId: this.#idFor('corr'), payload: { object: structuredClone(object) }, evidence: 'qualified' }); this.#objects.set(object.id, structuredClone(object)); for (const f of this.#listeners.get(object.id) ?? []) f(structuredClone(object)); return structuredClone(object); }
  #require(id: Ref): AddressableObject { const o = this.#objects.get(id); if (!o) throw new InferenceUIError('INVALID_REFERENCE', `Unknown addressable object "${id}"`, { id }); return o; }
  #activeObject(id: Ref): AddressableObject { const object = this.#require(id); if (this.#removed.has(id)) throw new InferenceUIError('INVALID_REFERENCE', `Addressable object "${id}" has been removed`, { id }); return object; }
  #authorize(env: SteeringEnvelope, object: AddressableObject, sensitive = false): boolean {
    if (env.actor.kind !== 'agent') return true;
    const grants = [...this.#grants.values()].filter(g => !g.revoked && g.actorId === env.actor.id && g.objectId === object.id && g.actions.includes(env.action));
    return grants.some(grant =>
      (!sensitive || grant.issuedBy === 'user') &&
      grant.mode !== 'manual' &&
      (grant.mode !== 'shared' || ['modify', 'observe', 'inspect', 'invoke', 'compose', 'subscribe'].includes(env.action)),
    );
  }
  #matchingGrants(env: SteeringEnvelope, object: AddressableObject): AgentGrant[] { return [...this.#grants.values()].filter(grant => !grant.revoked && grant.actorId === env.actor.id && grant.objectId === object.id && grant.actions.includes(env.action)); }
  #proposeManual(env: SteeringEnvelope, object: AddressableObject, payload: Record<string, unknown>): UniverseResult<UniverseLocalProposal> {
    const proposal: UniverseLocalProposal = { id: this.#idFor('local-proposal'), actorId: env.actor.id, action: env.action as 'compose' | 'subscribe', objectId: object.id, expectedRevision: object.revision, correlationId: env.correlationId, payload: structuredClone(payload), status: 'pending' };
    this.#record('local_effect_proposed', env, { proposal }); this.#localProposals.set(proposal.id, structuredClone(proposal));
    return { status: 'proposed', evidence: 'qualified', value: structuredClone(proposal) };
  }
  openSteering(input: { id?: Ref; actor: Actor; actorId: Ref; targetId: Ref; expectedRevision: number; intent: ContextualSteeringIntent; mode: AutonomyMode; contextRefs?: readonly Ref[]; correlationId: Ref; grantId: Ref }): UniverseResult<ContextualSteering> {
    return this.#atomic(() => {
      const env: SteeringEnvelope = { actor: input.actor, targetId: input.targetId, intent: input.intent, action: 'modify', expectedRevision: input.expectedRevision, contextRefs: input.contextRefs, correlationId: input.correlationId };
      if (input.actor.kind !== 'user') return this.#reject(env, 'HUMAN_DECISION_REQUIRED', 'Only a human can open contextual steering.');
      if (!['deepen', 'compare', 'correct'].includes(input.intent) || !['manual', 'shared', 'autonomous'].includes(input.mode)) return this.#reject(env, 'VALIDATION_ERROR', 'Steering intent or mode is invalid.');
      const target = this.#objects.get(input.targetId);
      if (!target) return this.#reject(env, 'INVALID_REFERENCE', 'Steering target does not exist.');
      if (target.revision !== input.expectedRevision) return this.#reject(env, 'REVISION_CONFLICT', 'Steering target revision is stale.');
      if ((input.contextRefs ?? []).some(ref => { const context = this.#objects.get(ref); return !context || context.authority.workspaceId !== target.authority.workspaceId; })) return this.#reject(env, 'INVALID_REFERENCE', 'Every steering context reference must exist in the target workspace.');
      const grant = this.#grants.get(input.grantId);
      if (!grant || grant.revoked || grant.actorId !== input.actorId || grant.objectId !== input.targetId || !grant.actions.includes('modify')) return this.#reject(env, 'AUTHORITY_DENIED', 'Steering requires the named agent to hold an active modify grant on the target.');
      const steeringId = input.id ?? this.#idFor('steering');
      if (this.#steerings.has(steeringId)) return this.#reject(env, 'DUPLICATE_ID', `Steering "${steeringId}" already exists.`);
      const rank: Record<AutonomyMode, number> = { manual: 0, shared: 1, autonomous: 2 };
      const effectiveMode = rank[input.mode] <= rank[grant.mode] ? input.mode : grant.mode;
      const steering: ContextualSteering = { id: steeringId, actorId: grant.actorId, targetId: input.targetId, targetRevision: target.revision, intent: input.intent, requestedMode: input.mode, effectiveMode, grantId: grant.id, contextRefs: [...(input.contextRefs ?? [])], correlationId: input.correlationId };
      this.#record('steering_opened', env, { steering: structuredClone(steering) }); this.#steerings.set(steering.id, steering);
      return { status: 'applied', evidence: 'qualified', value: structuredClone(steering) };
    });
  }
  applySteeringModification(steeringId: Ref, input: { actor: Actor; expectedRevision: number; expectedSurfaceRevision: number; patch: Record<string, unknown> }): UniverseResult {
    return this.#atomic(() => {
      const steering = this.#steerings.get(steeringId);
      if (!steering) return { status: 'refused', evidence: 'qualified', code: 'INVALID_STEERING', message: 'Steering does not exist.' };
      const env: SteeringEnvelope = { actor: input.actor, targetId: steering.targetId, intent: steering.intent, action: 'modify', expectedRevision: input.expectedRevision, contextRefs: steering.contextRefs, correlationId: steering.correlationId };
      if (input.actor.kind !== 'agent' || input.actor.id !== steering.actorId) return this.#reject(env, 'AUTHORITY_DENIED', 'Only the steered agent may act through this steering.');
      if (steering.checkpoint?.status === 'open') return this.#reject(env, 'CHECKPOINT_OPEN', 'A human decision is required before this steering can continue.');
      const grant = this.#grants.get(steering.grantId);
      if (!grant || grant.revoked || grant.actorId !== input.actor.id || grant.objectId !== steering.targetId || !grant.actions.includes('modify')) return this.#reject(env, 'AUTHORITY_DENIED', 'The steering grant is absent, revoked or outside this target.');
      const target = this.#objects.get(steering.targetId);
      if (!target || target.revision !== input.expectedRevision) return this.#reject(env, 'REVISION_CONFLICT', 'Steering target revision is stale.');
      if (steering.effectiveMode === 'manual') {
        const proposal: SteeringActionProposal = { id: this.#idFor('steering-proposal'), steeringId, targetId: steering.targetId, action: 'modify', payload: { expectedRevision: input.expectedRevision, expectedSurfaceRevision: input.expectedSurfaceRevision, patch: structuredClone(input.patch) }, status: 'pending' };
        this.#record('steering_action_proposed', env, { proposal: structuredClone(proposal) }); this.#steeringProposals.set(proposal.id, proposal);
        return { status: 'proposed', evidence: 'qualified', value: structuredClone(proposal) };
      }
      if (!grant.actions.includes('modify')) return this.#reject(env, 'AUTHORITY_DENIED', 'The grant does not permit modify.');
      const selection = this.#activeObject(steering.targetId);
      if (selection.type !== 'selection') return this.#reject(env, 'INVALID_TARGET', 'The supported contextual modification target is a selection.');
      const surfaceId = String(selection.data.parentSurfaceId); const surfaceObject = this.#activeObject(surfaceId); const workspace = this.#workspaces.get(surfaceObject.authority.workspaceId)!; const branchId = String(surfaceObject.authority.branchId); const surface = workspace.runtime.getGraph().surfaces[surfaceId];
      if (input.expectedSurfaceRevision !== surface.revision) return this.#reject(env, 'STALE_SURFACE_UPDATE', 'Selected surface revision is stale.');
      const changed = workspace.runtime.mutateSurface({ branchId, surfaceId, expectedSurfaceRevision: input.expectedSurfaceRevision, statePatch: patchSelection(surface.state, selection.data.selector as { kind: 'pointer' | 'slot'; value: string }, input.patch), actor: input.actor });
      this.#put({ ...surfaceObject, revision: changed.revision, provenance: changed.provenance });
      selection.data.surfaceRevision = changed.revision; selection.revision += 1; this.#put(selection);
      this.#record('steering_action_applied', env, { steeringId, targetId: steering.targetId, targetRevision: target.revision, resultRevision: selection.revision });
      return { status: 'applied', evidence: 'qualified', value: changed };
    });
  }
  requestSteeringAction(steeringId: Ref, input: { actor: Actor; action: UniverseAction; payload?: Record<string, unknown> }): UniverseResult {
    return this.#atomic(() => {
      const steering = this.#steerings.get(steeringId);
      if (!steering) return { status: 'refused', evidence: 'qualified', code: 'INVALID_STEERING', message: 'Steering does not exist.' };
      const env: SteeringEnvelope = { actor: input.actor, targetId: steering.targetId, intent: steering.intent, action: input.action, contextRefs: steering.contextRefs, correlationId: steering.correlationId };
      if (input.actor.kind !== 'agent' || input.actor.id !== steering.actorId) return this.#reject(env, 'AUTHORITY_DENIED', 'Only the steered agent may act through this steering.');
      if (steering.checkpoint?.status === 'open') return this.#reject(env, 'CHECKPOINT_OPEN', 'A human decision is required before this steering can continue.');
      if (!['create', 'modify', 'connect', 'observe', 'compose', 'remove', 'inspect', 'invoke', 'subscribe', 'checkpoint'].includes(input.action)) return this.#reject(env, 'VALIDATION_ERROR', 'Steering action is invalid.');
      if (['remove', 'connect', 'create', 'checkpoint'].includes(input.action)) {
        const grant = this.#grants.get(steering.grantId);
        if (!grant || grant.revoked || grant.actorId !== input.actor.id || grant.objectId !== steering.targetId) return this.#reject(env, 'AUTHORITY_DENIED', 'The steering grant is absent, revoked or outside this target.');
        const target = this.#objects.get(steering.targetId);
        const updated = { ...steering, checkpoint: { status: 'open' as const, action: input.action, payload: structuredClone(input.payload ?? {}), ...(target ? { targetRevision: target.revision } : {}) } };
        this.#record('steering_checkpoint_opened', env, { steeringId, checkpoint: structuredClone(updated.checkpoint) });
        this.#steerings.set(steeringId, updated);
        return { status: 'proposed', evidence: 'qualified', value: structuredClone(updated.checkpoint) };
      }
      return this.#reject(env, 'DECLARED_ONLY', 'This action is not implemented by contextual steering.');
    });
  }
  requestSteeringModeChange(steeringId: Ref, actor: Actor, requestedMode: AutonomyMode): UniverseResult {
    return this.#atomic(() => {
      const steering = this.#steerings.get(steeringId);
      const env: SteeringEnvelope = { actor, targetId: steering?.targetId ?? steeringId, intent: steering?.intent ?? 'correct', action: 'checkpoint', correlationId: steering?.correlationId ?? this.#idFor('corr') };
      if (!steering) return this.#reject(env, 'INVALID_STEERING', 'Steering does not exist.');
      if (!['manual', 'shared', 'autonomous'].includes(requestedMode)) return this.#reject(env, 'VALIDATION_ERROR', 'Requested steering mode is invalid.');
      if (actor.kind !== 'agent' || actor.id !== steering.actorId) return this.#reject(env, 'AUTHORITY_DENIED', 'Only the steered agent can request a mode change, and it cannot grant itself authority.');
      if (steering.checkpoint?.status === 'open') return this.#reject(env, 'CHECKPOINT_OPEN', 'A human decision is required before this steering can continue.');
      const target = this.#objects.get(steering.targetId);
      const checkpoint: SteeringCheckpoint = { status: 'open', action: 'checkpoint', payload: { requestedMode }, ...(target ? { targetRevision: target.revision } : {}) };
      this.#record('steering_checkpoint_opened', env, { steeringId, checkpoint });
      this.#steerings.set(steeringId, { ...steering, checkpoint });
      return { status: 'proposed', evidence: 'qualified', value: structuredClone(checkpoint) };
    });
  }
  decideSteeringCheckpoint(steeringId: Ref, actor: Actor, decision: string): UniverseResult<ContextualSteering> {
    return this.#atomic(() => {
      const current = this.#steerings.get(steeringId);
      const env: SteeringEnvelope = { actor, targetId: current?.targetId ?? steeringId, intent: current?.intent ?? 'correct', action: 'checkpoint', correlationId: current?.correlationId ?? this.#idFor('corr') };
      if (actor.kind !== 'user') return this.#reject(env, 'HUMAN_DECISION_REQUIRED', 'Only a human can decide a steering checkpoint.');
      if (!current) return this.#reject(env, 'INVALID_STEERING', 'Steering does not exist.');
      if (!current.checkpoint || current.checkpoint.status !== 'open') return this.#reject(env, 'INVALID_CHECKPOINT', 'No open steering checkpoint exists.');
      if (decision !== 'resume' && decision !== 'reject') return this.#reject(env, 'VALIDATION_ERROR', 'Checkpoint decision is invalid.');
      const openedAt = current.checkpoint.targetRevision;
      const target = this.#objects.get(current.targetId);
      if (openedAt !== undefined && (!target || this.#removed.has(current.targetId) || target.revision !== openedAt)) return this.#reject(env, 'STALE_CHECKPOINT', 'The steering target changed after this checkpoint was opened.');
      const steering = { ...current, checkpoint: { ...current.checkpoint, status: decision === 'resume' ? 'resumed' as const : 'rejected' as const, decidedBy: actor.id } };
      this.#record('steering_checkpoint_decided', env, { steeringId, decision, checkpoint: structuredClone(steering.checkpoint) });
      this.#steerings.set(steeringId, steering);
      return { status: 'applied', evidence: 'qualified', value: structuredClone(steering) };
    });
  }
  createWorkspace(input: { id?: Ref; title: string; goal: string; actor?: Actor }): WorkspaceReference {
    return this.#atomic(() => {
    const id = input.id ?? this.#idFor('workspace'); const runtime = InteractionRuntime.create({ graphId: `graph:${id}`, title: input.title, goal: input.goal, actor: input.actor });
    const workspace: UniverseWorkspace = { id, runtime, graphId: runtime.getGraph().id, canvases: new Set() }; this.#workspaces.set(id, workspace);
    this.#attachRuntime(runtime);
    const env: SteeringEnvelope = { actor: input.actor ?? { kind: 'user', id: 'human' }, targetId: id, intent: 'create', action: 'create', correlationId: this.#idFor('corr') };
    const graph = runtime.getGraph();
    this.#put({ id, type: 'workspace', revision: 1, provenance: graph.branches[graph.defaultBranchId].provenance, authority: { workspaceId: id, grantIds: [] }, data: { graphId: workspace.graphId, title: input.title } });
    this.#record('workspace_created', env, { id, graphId: workspace.graphId });
    const rootBranch = graph.branches[graph.defaultBranchId];
    if (rootBranch) this.#syncBranch(id, rootBranch);
    return { id, graphId: workspace.graphId };
    });
  }
  grant(input: Omit<AgentGrant, 'id' | 'issuedBy'> & { id?: Ref; grantedBy: Actor }): AgentGrant {
    if (input.grantedBy.kind === 'agent') {
      this.#atomic(() => this.#appendJournal({ seq: this.#journal.length + 1, kind: 'action_rejected', actor: structuredClone(input.grantedBy), correlationId: this.#idFor('corr'), payload: { action: 'grant', objectId: input.objectId, code: 'AUTHORITY_DENIED' }, evidence: 'qualified' }));
      throw new InferenceUIError('AUTHORITY_DENIED', 'Agents cannot issue or widen grants.');
    }
    return this.#atomic(() => {
    const { grantedBy, ...fields } = input;
    const grant: AgentGrant = { ...fields, issuedBy: grantedBy.kind === 'user' ? 'user' : 'system', id: input.id ?? this.#idFor('grant'), actions: [...input.actions] };
    this.#appendJournal({ seq: this.#journal.length + 1, kind: 'grant_issued', actor: structuredClone(grantedBy), correlationId: this.#idFor('corr'), payload: { grant: structuredClone(grant) }, evidence: 'qualified' }); this.#grants.set(grant.id, grant); const target = this.#objects.get(grant.objectId); if (target) this.#put({ ...target, authority: { ...target.authority, grantIds: [...target.authority.grantIds, grant.id] } }); return structuredClone(grant);
    });
  }
  revokeGrant(grantId: Ref, actor: Actor): UniverseResult<AgentGrant> {
    return this.#atomic(() => {
      if (actor.kind !== 'user') return { status: 'refused', evidence: 'qualified', code: 'HUMAN_DECISION_REQUIRED', message: 'Only a human can revoke a grant.' };
      const grant = this.#grants.get(grantId);
      if (!grant || grant.revoked) return { status: 'refused', evidence: 'qualified', code: 'INVALID_GRANT', message: 'Grant is absent or already revoked.' };
      this.#appendJournal({ seq: this.#journal.length + 1, kind: 'grant_revoked', actor: structuredClone(actor), correlationId: this.#idFor('corr'), payload: { grantId }, evidence: 'qualified' });
      grant.revoked = true;
      return { status: 'applied', evidence: 'qualified', value: structuredClone(grant) };
    });
  }
  steer<T = unknown>(env: SteeringEnvelope, operation: (object: AddressableObject) => UniverseResult<T>): UniverseResult<T> {
    return this.#atomic(() => {
    const object = this.#activeObject(env.targetId);
    if (env.expectedRevision !== undefined && env.expectedRevision !== object.revision) return this.#reject(env, 'REVISION_CONFLICT', 'Addressable object revision is stale.');
    if (!this.#authorize(env, object, env.action === 'remove' || env.action === 'connect' || env.constructionLevel === 'extension')) return this.#reject(env, 'AUTHORITY_DENIED', 'No effective grant permits this actor, object and action.');
    const result = operation(structuredClone(object)); this.#record(`steering_${env.action}`, env, { targetId: env.targetId, intent: env.intent, expectedRevision: env.expectedRevision, status: result.status, result: result.value ?? result.message }, result.evidence); return result;
    });
  }
  #reject<T = unknown>(env: SteeringEnvelope, code: string, message: string): UniverseResult<T> { this.#record('action_rejected', env, { targetId: env.targetId, action: env.action, code, message }); return { status: 'refused', evidence: 'qualified', code, message }; }
  createCanvas(workspaceId: Ref, actor: Actor, id = this.#idFor('canvas')): AddressableObject {
    const w = this.#workspaces.get(workspaceId); if (!w) throw new InferenceUIError('INVALID_REFERENCE', `Unknown workspace "${workspaceId}"`); w.canvases.add(id);
    return this.#put({ id, type: 'canvas', revision: 1, provenance: { graphId: w.graphId, actor }, authority: { workspaceId, grantIds: [] }, data: { surfaceIds: [], windowIds: [] } });
  }
  createWindow(workspaceId: Ref, targetId: Ref, actor: Actor, id = this.#idFor('window')): AddressableObject {
    const target = this.#activeObject(targetId); if (target.authority.workspaceId !== workspaceId || !['canvas', 'surface'].includes(target.type)) throw new InferenceUIError('INVALID_REFERENCE', 'A logical window must target a canvas or surface in its workspace.');
    return this.#put({ id, type: 'window', revision: 1, provenance: { source: target.provenance, actor }, authority: { workspaceId, ...(target.authority.branchId ? { branchId: target.authority.branchId } : {}), grantIds: [] }, data: { targetId, windowKind: 'logical-viewport' } });
  }
  addressConversation(workspaceId: Ref, branchId: Ref): AddressableObject {
    const w = this.#workspaces.get(workspaceId); const branch = w?.runtime.getGraph().branches[branchId]; if (!w || !branch) throw new InferenceUIError('INVALID_REFERENCE', `Unknown branch "${branchId}"`);
    const id = `conversation:${branchId}`;
    return this.#put({ id, type: 'conversation', revision: branch.revision, provenance: branch.provenance, authority: { workspaceId, branchId, grantIds: [] }, data: { branchId, chatTurnNodeIds: Object.values(w.runtime.getGraph().nodes).filter(n => n.branchId === branchId && n.kind === 'chat_turn').map(n => n.id) } });
  }
  addressTool(workspaceId: Ref, profileRef: Ref, actor: Actor): AddressableObject {
    return this.#put({ id: `tool:${profileRef}`, type: 'tool', revision: 1, provenance: { actor, profileRef }, authority: { workspaceId, grantIds: [] }, data: { profileRef, opaque: true } });
  }
  createBranch(workspaceId: Ref, input: { name: string; fromNodeId?: Ref; actor: Actor; id?: Ref }): Branch {
    return this.#atomic(() => {
    const w = this.#workspaces.get(workspaceId); if (!w) throw new InferenceUIError('INVALID_REFERENCE', `Unknown workspace "${workspaceId}"`);
    const g = w.runtime.getGraph(); return w.runtime.createBranch({ name: input.name, fromNodeId: input.fromNodeId ?? g.nodes[g.rootNodeId].id, branchId: input.id, actor: input.actor });
    });
  }
  createSurface(workspaceId: Ref, branchId: Ref, input: { title: string; kind: string; descriptor: SurfaceDescriptor; actor: Actor; proposedByAgent?: boolean }): UniverseResult<AddressableObject> {
    return this.#atomic(() => {
    const w = this.#workspaces.get(workspaceId); if (!w) throw new InferenceUIError('INVALID_REFERENCE', `Unknown workspace "${workspaceId}"`);
    const root = this.#require(workspaceId); const env: SteeringEnvelope = { actor: input.actor, targetId: workspaceId, intent: 'create', action: 'create', correlationId: this.#idFor('corr') };
    if (input.proposedByAgent && input.actor.kind === 'agent') { const id = this.#idFor('proposal'); const proposal: AgentProposal = { id, kind: 'surface', targetId: workspaceId, payload: { branchId, title: input.title, surfaceKind: input.kind, descriptor: structuredClone(input.descriptor), graphRevision: w.runtime.getGraph().revision }, status: 'pending', evidence: 'simulated' }; this.#record('agent_proposed_surface', env, proposal as unknown as Record<string, unknown>, 'simulated'); this.#proposals.set(id, proposal); return { status: 'proposed', evidence: 'simulated', value: structuredClone(proposal) as unknown as AddressableObject }; }
    const surface = w.runtime.createSurface({ branchId, surfaceKind: input.kind, title: input.title, descriptor: input.descriptor, actor: input.actor });
    const followed = this.#objects.get(surface.id);
    const obj = followed?.type === 'surface' && followed.revision === surface.revision
      ? structuredClone(followed)
      : this.#put({ id: surface.id, type: 'surface', revision: surface.revision, provenance: surface.provenance, authority: { workspaceId, branchId, grantIds: [] }, data: { surfaceId: surface.id, graphId: surface.graphId } });
    this.#record('surface_addressed', env, { id: surface.id, revision: surface.revision }); return { status: 'applied', evidence: 'qualified', value: obj };
    });
  }
  approveSurfaceProposal(proposalId: Ref, actor: Actor): UniverseResult<AddressableObject> {
    return this.#atomic(() => {
    if (actor.kind !== 'user') return { status: 'refused', evidence: 'qualified', code: 'HUMAN_DECISION_REQUIRED', message: 'Only a human can approve a proposed surface.' };
    const p = this.#proposals.get(proposalId); if (!p || p.status !== 'pending') return { status: 'refused', evidence: 'qualified', code: 'INVALID_PROPOSAL', message: 'Proposal is absent or no longer pending.' };
    const w = this.#workspaces.get(p.targetId)!;
    if (p.kind === 'surface' && p.payload.graphRevision !== w.runtime.getGraph().revision) {
      p.status = 'stale';
      const env: SteeringEnvelope = { actor, targetId: p.targetId, intent: 'approve stale proposal', action: 'create', correlationId: this.#idFor('corr') };
      this.#record('proposal_stale', env, { proposalId });
      return { status: 'refused', evidence: 'qualified', code: 'STALE_PROPOSAL', message: 'The graph changed after this proposal was created.' };
    }
    const s = w.runtime.createSurface({ branchId: String(p.payload.branchId), surfaceKind: String(p.payload.surfaceKind), title: String(p.payload.title), descriptor: p.payload.descriptor as SurfaceDescriptor, actor }); p.status = 'approved';
    const obj = this.#put({ id: s.id, type: 'surface', revision: s.revision, provenance: s.provenance, authority: { workspaceId: p.targetId, branchId: s.branchId, grantIds: [] }, data: { surfaceId: s.id, graphId: s.graphId } });
    const env: SteeringEnvelope = { actor, targetId: p.targetId, intent: 'approve', action: 'create', correlationId: this.#idFor('corr') }; this.#record('proposal_approved', env, { proposalId, surfaceId: s.id }); return { status: 'applied', evidence: 'qualified', value: obj };
    });
  }
  proposeExtension(workspaceId: Ref, targetId: Ref, manifest: { name: string; purpose: string; surfaces: readonly unknown[]; actions: readonly unknown[]; data: readonly unknown[]; invariants: readonly unknown[]; triggers: readonly unknown[] }, actor: Actor): UniverseResult<AgentProposal> {
    if (actor.kind !== 'agent') return { status: 'refused', evidence: 'qualified', code: 'AGENT_PROPOSAL_REQUIRED', message: 'Extension proposals are submitted by an agent and reviewed by a human.' };
    this.#activeObject(targetId); const id = this.#idFor('proposal'); const proposal: AgentProposal = { id, kind: 'extension', targetId, payload: { workspaceId, manifest: structuredClone(manifest) }, status: 'pending', evidence: 'simulated' };
    const env: SteeringEnvelope = { actor, targetId, intent: 'propose extension', action: 'create', constructionLevel: 'extension', correlationId: this.#idFor('corr') }; this.#record('agent_proposed_extension', env, proposal as unknown as Record<string, unknown>, 'simulated'); this.#proposals.set(id, proposal); return { status: 'proposed', evidence: 'simulated', value: structuredClone(proposal) };
  }
  decideProposal(proposalId: Ref, actor: Actor, approve: boolean): UniverseResult<AgentProposal | AddressableObject> {
    return this.#atomic(() => {
    if (actor.kind !== 'user') return { status: 'refused', evidence: 'qualified', code: 'HUMAN_DECISION_REQUIRED', message: 'Only a human can decide a proposal.' };
    const p = this.#proposals.get(proposalId); if (!p || p.status !== 'pending') return { status: 'refused', evidence: 'qualified', code: 'INVALID_PROPOSAL', message: 'Proposal is absent or no longer pending.' };
    if (p.kind === 'surface' && approve) return this.approveSurfaceProposal(proposalId, actor);
    p.status = approve ? 'approved' : 'rejected'; const env: SteeringEnvelope = { actor, targetId: p.targetId, intent: approve ? 'approve proposal' : 'reject proposal', action: 'checkpoint', correlationId: this.#idFor('corr') }; this.#record('proposal_decided', env, { proposalId, status: p.status }); return { status: 'applied', evidence: 'qualified', value: structuredClone(p) };
    });
  }
  selectSurface(surfaceId: Ref, selector: { kind: 'pointer' | 'slot'; value: string }, actor: Actor, id = this.#idFor('selection')): AddressableObject {
    const surface = this.#activeObject(surfaceId); if (surface.type !== 'surface') throw new InferenceUIError('INVALID_REFERENCE', 'Selection parent must be a surface');
    return this.#put({ id, type: 'selection', revision: 1, provenance: surface.provenance, authority: { ...surface.authority }, data: { parentSurfaceId: surfaceId, selector, surfaceRevision: surface.revision, actor: structuredClone(actor) } });
  }
  modifySelection(selectionId: Ref, input: { actor: Actor; expectedRevision: number; expectedSurfaceRevision: number; patch: Record<string, unknown>; intent: SteeringIntent; correlationId?: Ref }): UniverseResult {
    const selection = this.#activeObject(selectionId); const parentId = String(selection.data.parentSurfaceId); const surfaceObj = this.#activeObject(parentId); const w = this.#workspaces.get(surfaceObj.authority.workspaceId)!; const branchId = String(surfaceObj.authority.branchId); const surface = w.runtime.getGraph().surfaces[parentId];
    const env: SteeringEnvelope = { actor: input.actor, targetId: selectionId, intent: input.intent, action: 'modify', expectedRevision: input.expectedRevision, contextRefs: [parentId], correlationId: input.correlationId ?? this.#idFor('corr') };
    if (input.expectedSurfaceRevision !== surface.revision) return this.#reject(env, 'STALE_SURFACE_UPDATE', 'Selected surface revision is stale.');
    return this.steer(env, () => { const changed = w.runtime.mutateSurface({ branchId, surfaceId: parentId, expectedSurfaceRevision: input.expectedSurfaceRevision, statePatch: patchSelection(surface.state, selection.data.selector as { kind: 'pointer' | 'slot'; value: string }, input.patch), actor: input.actor });
      const current = this.#objects.get(parentId)!; this.#put({ ...current, revision: changed.revision, provenance: changed.provenance });
      selection.data.surfaceRevision = changed.revision; selection.revision += 1; this.#put(selection); return { status: 'applied', evidence: 'qualified', value: changed };
    });
  }
  observe(id: Ref, actor: Actor): UniverseResult<AddressableObject> { const env: SteeringEnvelope = { actor, targetId: id, intent: 'observe', action: 'observe', correlationId: this.#idFor('corr') }; return this.steer(env, o => ({ status: 'observed', evidence: 'qualified', value: o })); }
  inspect(id: Ref, actor: Actor): UniverseResult { const o = this.#require(id); const w = this.#workspaces.get(o.authority.workspaceId); const trace = o.type === 'surface' && w ? w.runtime.traceProvenance({ kind: 'surface', id }) : o.provenance; return { status: 'observed', evidence: 'qualified', value: { id: o.id, type: o.type, revision: o.revision, provenance: trace, grant: structuredClone(o.authority) } }; }
  requestDeclared(env: SteeringEnvelope): UniverseResult { const map: Partial<Record<UniverseAction, string>> = { connect: 'No live data source or connector is implemented.', compose: 'No layout engine is implemented.', remove: 'Removal requires a human decision.', invoke: 'No real tool or network invocation is implemented.', subscribe: 'Only in-process object listeners are available; persistent subscriptions are not implemented.', checkpoint: 'Checkpoint decision flow is declared but not implemented.' }; return this.#reject(env, 'DECLARED_ONLY', map[env.action] ?? 'Action is declared only.'); }
  connect(input: { actor: Actor; fromId: Ref; toId: Ref; type: string; expectedFromRevision: number; expectedToRevision: number; id?: Ref; correlationId?: Ref }): UniverseResult<UniverseLink> {
    return this.#atomic(() => {
      const from = this.#objects.get(input.fromId); const to = this.#objects.get(input.toId);
      const env: SteeringEnvelope = { actor: input.actor, targetId: input.fromId, intent: `connect ${input.toId}`, action: 'connect', expectedRevision: input.expectedFromRevision, correlationId: input.correlationId ?? this.#idFor('corr') };
      if (!from || !to || this.#removed.has(input.fromId) || this.#removed.has(input.toId)) return this.#reject(env, 'INVALID_REFERENCE', 'Both link endpoints must be active addressable objects.');
      if (from.authority.workspaceId !== to.authority.workspaceId) return this.#reject(env, 'INVALID_REFERENCE', 'Link endpoints must belong to the same workspace.');
      if (!input.type.trim()) return this.#reject(env, 'VALIDATION_ERROR', 'Link type is required.');
      if (from.revision !== input.expectedFromRevision || to.revision !== input.expectedToRevision) return this.#reject(env, 'REVISION_CONFLICT', 'A link endpoint revision is stale.');
      if (input.actor.kind !== 'user') return this.#reject(env, 'HUMAN_DECISION_REQUIRED', 'Connect remains sensitive and requires a distinct human authorization.');
      const id = input.id ?? this.#idFor('link'); if (this.#links.has(id)) return this.#reject(env, 'DUPLICATE_ID', `Link "${id}" already exists.`);
      const link: UniverseLink = { id, workspaceId: from.authority.workspaceId, fromId: from.id, toId: to.id, type: input.type, revision: 1, provenance: { actor: structuredClone(input.actor), correlationId: env.correlationId } };
      this.#record('local_link_connected', env, { link }); this.#links.set(id, structuredClone(link)); return { status: 'applied', evidence: 'qualified', value: structuredClone(link) };
    });
  }
  compose(input: { actor: Actor; canvasId: Ref; surfaceIds: readonly Ref[]; expectedRevision: number; correlationId?: Ref }): UniverseResult<AddressableObject | UniverseLocalProposal> {
    return this.#atomic(() => {
      const canvas = this.#objects.get(input.canvasId); const env: SteeringEnvelope = { actor: input.actor, targetId: input.canvasId, intent: 'compose surfaces', action: 'compose', expectedRevision: input.expectedRevision, correlationId: input.correlationId ?? this.#idFor('corr') };
      if (!canvas || canvas.type !== 'canvas' || this.#removed.has(input.canvasId)) return this.#reject(env, 'INVALID_REFERENCE', 'Compose target must be an active canvas.');
      if (canvas.revision !== input.expectedRevision) return this.#reject(env, 'REVISION_CONFLICT', 'Canvas revision is stale.');
      if (new Set(input.surfaceIds).size !== input.surfaceIds.length) return this.#reject(env, 'VALIDATION_ERROR', 'Canvas surface order cannot contain duplicates.');
      for (const id of input.surfaceIds) { const surface = this.#objects.get(id); if (!surface || surface.type !== 'surface' || this.#removed.has(id) || surface.authority.workspaceId !== canvas.authority.workspaceId) return this.#reject(env, 'INVALID_REFERENCE', 'Every composed surface must be active and belong to the canvas workspace.'); }
      if (input.actor.kind === 'agent') {
        const grants = this.#matchingGrants(env, canvas);
        if (!grants.length) return this.#reject(env, 'AUTHORITY_DENIED', 'No active grant permits this actor to compose the canvas.');
        if (grants.every(grant => grant.mode === 'manual')) return this.#proposeManual(env, canvas, { surfaceIds: [...input.surfaceIds] });
      }
      if (!this.#authorize(env, canvas)) return this.#reject(env, 'AUTHORITY_DENIED', 'No active grant permits this actor to compose the canvas.');
      const updated = { ...canvas, revision: canvas.revision + 1, data: { ...canvas.data, surfaceIds: [...input.surfaceIds] } };
      this.#record('canvas_composed', env, { canvasId: canvas.id, expectedRevision: canvas.revision, surfaceIds: [...input.surfaceIds], object: updated }); this.#objects.set(canvas.id, structuredClone(updated));
      for (const listener of this.#listeners.get(canvas.id) ?? []) listener(structuredClone(updated));
      return { status: 'applied', evidence: 'qualified', value: structuredClone(updated) };
    });
  }
  remove(input: { actor: Actor; objectId: Ref; expectedRevision: number; correlationId?: Ref }): UniverseResult<{ id: Ref; removed: true }> {
    return this.#atomic(() => {
      const object = this.#objects.get(input.objectId); const env: SteeringEnvelope = { actor: input.actor, targetId: input.objectId, intent: 'remove object', action: 'remove', expectedRevision: input.expectedRevision, correlationId: input.correlationId ?? this.#idFor('corr') };
      if (!object || this.#removed.has(input.objectId)) return this.#reject(env, 'INVALID_REFERENCE', 'Object is absent or already removed.');
      if (object.revision !== input.expectedRevision) return this.#reject(env, 'REVISION_CONFLICT', 'Object revision is stale.');
      if (input.actor.kind !== 'user') return this.#reject(env, 'HUMAN_DECISION_REQUIRED', 'Remove is sensitive and requires a distinct human authorization.');
      if (object.type === 'workspace') return this.#reject(env, 'VALIDATION_ERROR', 'A workspace cannot be removed by this local primitive.');
      this.#record('object_removed', env, { objectId: object.id, expectedRevision: object.revision, workspaceId: object.authority.workspaceId }); this.#removed.add(object.id);
      for (const listener of this.#listeners.get(object.id) ?? []) listener(structuredClone(object));
      return { status: 'applied', evidence: 'qualified', value: { id: object.id, removed: true } };
    });
  }
  subscribeDurable(input: { actor: Actor; objectId: Ref; expectedRevision: number; correlationId: Ref; id?: Ref }): UniverseResult<UniverseSubscription | UniverseLocalProposal> {
    return this.#atomic(() => {
      const object = this.#objects.get(input.objectId); const env: SteeringEnvelope = { actor: input.actor, targetId: input.objectId, intent: 'subscribe', action: 'subscribe', correlationId: input.correlationId };
      if (!object || this.#removed.has(input.objectId)) return this.#reject(env, 'INVALID_REFERENCE', 'Subscription target must be active.');
      if (object.revision !== input.expectedRevision) return this.#reject(env, 'REVISION_CONFLICT', 'Subscription target revision is stale.');
      if (input.actor.kind === 'agent') {
        const grants = this.#matchingGrants(env, object);
        if (!grants.length) return this.#reject(env, 'AUTHORITY_DENIED', 'No active grant permits this actor to subscribe to this object.');
        if (grants.every(grant => grant.mode === 'manual')) return this.#proposeManual(env, object, { objectId: object.id });
      }
      if (!this.#authorize(env, object)) return this.#reject(env, 'AUTHORITY_DENIED', 'No active grant permits this actor to subscribe to this object.');
      const id = input.id ?? this.#idFor('subscription'); if (this.#subscriptions.has(id)) return this.#reject(env, 'DUPLICATE_ID', `Subscription "${id}" already exists.`);
      const subscription: UniverseSubscription = { id, workspaceId: object.authority.workspaceId, actorId: input.actor.id, objectId: object.id, correlationId: input.correlationId };
      this.#record('subscription_created', env, { subscription }); this.#subscriptions.set(id, structuredClone(subscription));
      return { status: 'applied', evidence: 'qualified', value: structuredClone(subscription) };
    });
  }
  subscribe(id: Ref, listener: (object: AddressableObject) => void): () => void { this.#activeObject(id); const set = this.#listeners.get(id) ?? new Set(); set.add(listener); this.#listeners.set(id, set); return () => set.delete(listener); }
  getGraph(workspaceId: Ref): InteractionGraph { const w = this.#workspaces.get(workspaceId); if (!w) throw new InferenceUIError('INVALID_REFERENCE', `Unknown workspace "${workspaceId}"`); return w.runtime.getGraph(); }
  runtimeFor(workspaceId: Ref): InteractionRuntime { const w = this.#workspaces.get(workspaceId); if (!w) throw new InferenceUIError('INVALID_REFERENCE', `Unknown workspace "${workspaceId}"`); return w.runtime; }
  replay(workspaceId: Ref): InteractionGraph { const w = this.#workspaces.get(workspaceId); if (!w) throw new InferenceUIError('INVALID_REFERENCE', `Unknown workspace "${workspaceId}"`); return w.runtime.replay(); }
  replayAddressables(): { objects: Map<Ref, AddressableObject>; grants: Map<Ref, AgentGrant>; proposals: Map<Ref, AgentProposal>; steerings: Map<Ref, ContextualSteering>; steeringProposals: Map<Ref, SteeringActionProposal>; links: Map<Ref, UniverseLink>; subscriptions: Map<Ref, UniverseSubscription>; localProposals: Map<Ref, UniverseLocalProposal>; removed: Set<Ref> } {
    const objects = new Map<Ref, AddressableObject>(); const grants = new Map<Ref, AgentGrant>(); const proposals = new Map<Ref, AgentProposal>(); const steerings = new Map<Ref, ContextualSteering>(); const steeringProposals = new Map<Ref, SteeringActionProposal>(); const links = new Map<Ref, UniverseLink>(); const subscriptions = new Map<Ref, UniverseSubscription>(); const localProposals = new Map<Ref, UniverseLocalProposal>(); const removed = new Set<Ref>();
    for (const event of this.#journal) {
      if (event.kind === 'addressable_upsert') {
        const object = event.payload.object as AddressableObject;
        if (!object || typeof object.id !== 'string' || !object.id || (objects.has(object.id) && objects.get(object.id)?.type !== object.type)) throw new InferenceUIError('INTEGRITY_ERROR', `Invalid addressable upsert at universe seq ${event.seq}`);
        objects.set(object.id, structuredClone(object));
      }
      if (event.kind === 'grant_issued') {
        const grant = event.payload.grant as AgentGrant;
        if (!grant || typeof grant.id !== 'string' || grants.has(grant.id)) throw new InferenceUIError('INTEGRITY_ERROR', `Invalid grant issue at universe seq ${event.seq}`);
        grants.set(grant.id, structuredClone(grant));
      }
      if (event.kind === 'agent_proposed_surface' || event.kind === 'agent_proposed_extension') {
        const proposal = event.payload as unknown as AgentProposal;
        if (!proposal || typeof proposal.id !== 'string' || proposals.has(proposal.id) || proposal.status !== 'pending') throw new InferenceUIError('INTEGRITY_ERROR', `Invalid proposal creation at universe seq ${event.seq}`);
        proposals.set(proposal.id, structuredClone(proposal));
      }
      if (event.kind === 'proposal_approved' || event.kind === 'proposal_decided' || event.kind === 'proposal_stale') {
        const proposal = proposals.get(String(event.payload.proposalId));
        if (!proposal || proposal.status !== 'pending') throw new InferenceUIError('INTEGRITY_ERROR', `Invalid proposal transition at universe seq ${event.seq}`);
        if (event.kind === 'proposal_approved') proposal.status = 'approved';
        else if (event.kind === 'proposal_stale') {
          if (proposal.kind !== 'surface') throw new InferenceUIError('INTEGRITY_ERROR', `Non-surface proposal marked stale at universe seq ${event.seq}`);
          proposal.status = 'stale';
        } else {
          const status = event.payload.status;
          if (status !== 'approved' && status !== 'rejected') throw new InferenceUIError('INTEGRITY_ERROR', `Invalid proposal decision at universe seq ${event.seq}`);
          proposal.status = status;
        }
      }
      if (event.kind === 'grant_revoked') {
        const grant = grants.get(String(event.payload.grantId));
        if (!grant || grant.revoked) throw new InferenceUIError('INTEGRITY_ERROR', `Invalid grant revocation at universe seq ${event.seq}`);
        grant.revoked = true;
      }
      if (event.kind === 'steering_opened') {
        const steering = event.payload.steering as ContextualSteering;
        if (!steering || typeof steering.id !== 'string' || steerings.has(steering.id) || !grants.has(steering.grantId) || !objects.has(steering.targetId)) throw new InferenceUIError('INTEGRITY_ERROR', `Invalid steering opening at universe seq ${event.seq}`);
        steerings.set(steering.id, structuredClone(steering));
      }
      if (event.kind === 'steering_checkpoint_opened') {
        const steering = steerings.get(String(event.payload.steeringId)); const checkpoint = event.payload.checkpoint as SteeringCheckpoint;
        if (!steering || steering.checkpoint?.status === 'open' || checkpoint?.status !== 'open') throw new InferenceUIError('INTEGRITY_ERROR', `Invalid steering checkpoint opening at universe seq ${event.seq}`);
        steering.checkpoint = structuredClone(checkpoint);
      }
      if (event.kind === 'steering_checkpoint_decided') {
        const steering = steerings.get(String(event.payload.steeringId)); const checkpoint = event.payload.checkpoint as SteeringCheckpoint;
        if (!steering || steering.checkpoint?.status !== 'open' || !checkpoint || (event.payload.decision !== 'resume' && event.payload.decision !== 'reject') || checkpoint.status !== (event.payload.decision === 'resume' ? 'resumed' : 'rejected')) throw new InferenceUIError('INTEGRITY_ERROR', `Invalid steering checkpoint decision at universe seq ${event.seq}`);
        steering.checkpoint = structuredClone(checkpoint);
      }
      if (event.kind === 'steering_action_proposed') {
        const proposal = event.payload.proposal as SteeringActionProposal;
        if (!proposal || typeof proposal.id !== 'string' || steeringProposals.has(proposal.id) || !steerings.has(proposal.steeringId) || proposal.status !== 'pending') throw new InferenceUIError('INTEGRITY_ERROR', `Invalid steering action proposal at universe seq ${event.seq}`);
        steeringProposals.set(proposal.id, structuredClone(proposal));
      }
      if (event.kind === 'local_link_connected') {
        const link = event.payload.link as UniverseLink;
        const from = objects.get(link?.fromId); const to = objects.get(link?.toId);
        if (!link || typeof link.id !== 'string' || links.has(link.id) || !from || !to || removed.has(from.id) || removed.has(to.id) || from.authority.workspaceId !== to.authority.workspaceId || link.workspaceId !== from.authority.workspaceId || !Number.isSafeInteger(link.revision) || link.revision < 1 || typeof link.type !== 'string' || !link.type) throw new InferenceUIError('INTEGRITY_ERROR', `Invalid local link at universe seq ${event.seq}`);
        links.set(link.id, structuredClone(link));
      }
      if (event.kind === 'canvas_composed') {
        const canvas = objects.get(String(event.payload.canvasId)); const updated = event.payload.object as AddressableObject;
        const ids = event.payload.surfaceIds;
        if (!canvas || canvas.type !== 'canvas' || removed.has(canvas.id) || canvas.revision !== event.payload.expectedRevision || !updated || updated.id !== canvas.id || updated.revision !== canvas.revision + 1 || !Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => { const surface = objects.get(String(id)); return !surface || surface.type !== 'surface' || removed.has(surface.id) || surface.authority.workspaceId !== canvas.authority.workspaceId; }) || !Array.isArray(updated.data?.surfaceIds) || updated.data.surfaceIds.length !== ids.length || updated.data.surfaceIds.some((id, index) => id !== ids[index])) throw new InferenceUIError('INTEGRITY_ERROR', `Invalid canvas composition at universe seq ${event.seq}`);
        objects.set(canvas.id, structuredClone(updated));
      }
      if (event.kind === 'object_removed') {
        const object = objects.get(String(event.payload.objectId));
        if (!object || removed.has(object.id) || object.type === 'workspace' || object.revision !== event.payload.expectedRevision || object.authority.workspaceId !== event.payload.workspaceId) throw new InferenceUIError('INTEGRITY_ERROR', `Invalid object removal at universe seq ${event.seq}`);
        removed.add(object.id);
      }
      if (event.kind === 'subscription_created') {
        const subscription = event.payload.subscription as UniverseSubscription; const object = objects.get(subscription?.objectId);
        if (!subscription || typeof subscription.id !== 'string' || subscriptions.has(subscription.id) || !object || removed.has(object.id) || subscription.workspaceId !== object.authority.workspaceId || typeof subscription.actorId !== 'string' || !subscription.actorId || typeof subscription.correlationId !== 'string' || !subscription.correlationId || subscription.correlationId !== event.correlationId) throw new InferenceUIError('INTEGRITY_ERROR', `Invalid durable subscription at universe seq ${event.seq}`);
        subscriptions.set(subscription.id, structuredClone(subscription));
      }
      if (event.kind === 'local_effect_proposed') {
        const proposal = event.payload.proposal as UniverseLocalProposal; const object = objects.get(proposal?.objectId);
        const hasManualGrant = [...grants.values()].some(grant => !grant.revoked && grant.actorId === proposal?.actorId && grant.objectId === proposal?.objectId && grant.actions.includes(proposal?.action) && grant.mode === 'manual');
        if (!proposal || typeof proposal.id !== 'string' || localProposals.has(proposal.id) || !object || removed.has(object.id) || object.revision !== proposal.expectedRevision || !['compose', 'subscribe'].includes(proposal.action) || proposal.status !== 'pending' || event.actor.kind !== 'agent' || event.actor.id !== proposal.actorId || !hasManualGrant || proposal.correlationId !== event.correlationId || !proposal.payload || typeof proposal.payload !== 'object') throw new InferenceUIError('INTEGRITY_ERROR', `Invalid manual local effect proposal at universe seq ${event.seq}`);
        localProposals.set(proposal.id, structuredClone(proposal));
      }
    }
    return { objects, grants, proposals, steerings, steeringProposals, links, subscriptions, localProposals, removed };
  }
  getArtifact(workspaceId: Ref, artifact: ArtifactReference): AddressableObject { return this.#put({ id: artifact.id, type: 'artifact', revision: 1, provenance: artifact.provenance, authority: { workspaceId, branchId: artifact.branchId, grantIds: [] }, data: { artifactId: artifact.id } }); }
}

/** Deterministic canned agent output. No model or service is called. */
export class ScriptedAgentAdapter {
  proposalsEmitted = 0;
  proposeComparison(universe: AgentUniverse, workspaceId: Ref, branchId: Ref, actor: Actor): UniverseResult<AddressableObject> {
    this.proposalsEmitted += 1;
    return universe.createSurface(workspaceId, branchId, { actor, proposedByAgent: true, title: 'Exploration comparison', kind: 'comparison', descriptor: { mode: 'declarative', dialect: 'inference-ui/v1', spec: { columns: ['exploration-a', 'exploration-b'] } } });
  }
}
