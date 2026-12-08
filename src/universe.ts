import { InferenceUIError, type Actor, type ArtifactReference, type Branch, type InteractionGraph, type Ref, type SurfaceDescriptor } from './contracts.ts';
import { InteractionRuntime } from './runtime.ts';
import type { SqliteEventStore, UniverseJournalEvent } from './sqlite-store.ts';

export type AddressableType = 'workspace' | 'canvas' | 'window' | 'surface' | 'conversation' | 'branch' | 'tool' | 'artifact' | 'selection';
export type UniverseAction = 'create' | 'modify' | 'connect' | 'observe' | 'compose' | 'remove' | 'inspect' | 'invoke' | 'subscribe' | 'checkpoint';
export type AutonomyMode = 'manual' | 'shared' | 'autonomous';
export type ConstructionLevel = 'configuration' | 'composition' | 'extension';
export type SteeringIntent = 'deepen' | 'compare' | 'correct' | string;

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
export interface UniverseWorkspace { id: Ref; runtime: InteractionRuntime; graphId: Ref; canvases: Set<Ref>; }
export type WorkspaceReference = Pick<UniverseWorkspace, 'id' | 'graphId'>;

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
  readonly #journal: UniverseJournalEvent[] = [];
  readonly #listeners = new Map<Ref, Set<(object: AddressableObject) => void>>();
  readonly #store?: SqliteEventStore;
  constructor(options?: { store?: SqliteEventStore }) { this.#store = options?.store; }
  get objects(): ReadonlyMap<Ref, AddressableObject> { return new Map([...this.#objects].map(([id, value]) => [id, structuredClone(value)])); }
  get grants(): ReadonlyMap<Ref, AgentGrant> { return new Map([...this.#grants].map(([id, value]) => [id, structuredClone(value)])); }
  get proposals(): ReadonlyMap<Ref, AgentProposal> { return new Map([...this.#proposals].map(([id, value]) => [id, structuredClone(value)])); }
  get journal(): ReadonlyArray<{ seq: number; kind: string; actor: Actor; correlationId: Ref; payload: Record<string, unknown>; evidence: 'qualified' | 'simulated' }> { return structuredClone(this.#journal); }
  static restore(store: SqliteEventStore): AgentUniverse {
    const universe = new AgentUniverse({ store });
    universe.#journal.push(...store.loadUniverseEvents());
    const replayed = universe.replayAddressables();
    for (const [id, object] of replayed.objects) universe.#objects.set(id, structuredClone(object));
    for (const [id, grant] of replayed.grants) universe.#grants.set(id, structuredClone(grant));
    for (const [id, proposal] of replayed.proposals) universe.#proposals.set(id, structuredClone(proposal));
    const generatedIds = [
      ...universe.#objects.keys(), ...universe.#grants.keys(), ...universe.#proposals.keys(),
      ...universe.#journal.map(event => event.correlationId),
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
      store.attachRuntime(runtime);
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
      if (object.type === 'conversation' && !workspace?.runtime.getGraph().branches[String(object.data.branchId)]) throw new InferenceUIError('INTEGRITY_ERROR', `Conversation "${object.id}" references a missing graph branch`);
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
    if (workspaces.length !== this.#workspaces.size) throw new InferenceUIError('INTEGRITY_ERROR', 'One or more persisted workspaces could not be restored');
  }
  #id = 0;
  #idFor(prefix: string): Ref { this.#id += 1; return `${prefix}-${this.#id}`; }
  #appendJournal(event: UniverseJournalEvent): void { this.#store?.appendUniverseEvents([event], event.seq - 1); this.#journal.push(event); }
  #atomic<T>(fn: () => T): T { return this.#store ? this.#store.transaction(fn) : fn(); }
  #attachRuntime(runtime: InteractionRuntime): void { this.#store?.attachRuntime(runtime); }
  #record(kind: string, env: SteeringEnvelope, payload: Record<string, unknown>, evidence: 'qualified' | 'simulated' = 'qualified'): void {
    this.#appendJournal({ seq: this.#journal.length + 1, kind, actor: structuredClone(env.actor), correlationId: env.correlationId, payload: structuredClone(payload), evidence });
  }
  #put(object: AddressableObject): AddressableObject { this.#appendJournal({ seq: this.#journal.length + 1, kind: 'addressable_upsert', actor: { kind: 'runtime', id: 'agent-universe' }, correlationId: this.#idFor('corr'), payload: { object: structuredClone(object) }, evidence: 'qualified' }); this.#objects.set(object.id, structuredClone(object)); for (const f of this.#listeners.get(object.id) ?? []) f(structuredClone(object)); return structuredClone(object); }
  #require(id: Ref): AddressableObject { const o = this.#objects.get(id); if (!o) throw new InferenceUIError('INVALID_REFERENCE', `Unknown addressable object "${id}"`, { id }); return o; }
  #authorize(env: SteeringEnvelope, object: AddressableObject, sensitive = false): boolean {
    if (env.actor.kind !== 'agent') return true;
    const grants = [...this.#grants.values()].filter(g => !g.revoked && g.actorId === env.actor.id && g.objectId === object.id && g.actions.includes(env.action));
    const grant = grants.find(g => !sensitive || g.issuedBy === 'user');
    if (!grant) return false;
    if (grant.mode === 'manual') return false;
    if (grant.mode === 'shared' && !['modify', 'observe', 'inspect', 'invoke', 'subscribe'].includes(env.action)) return false;
    return true;
  }
  createWorkspace(input: { id?: Ref; title: string; goal: string; actor?: Actor }): WorkspaceReference {
    return this.#atomic(() => {
    const id = input.id ?? this.#idFor('workspace'); const runtime = InteractionRuntime.create({ graphId: `graph:${id}`, title: input.title, goal: input.goal, actor: input.actor });
    const workspace: UniverseWorkspace = { id, runtime, graphId: runtime.getGraph().id, canvases: new Set() }; this.#workspaces.set(id, workspace);
    this.#attachRuntime(runtime);
    const env: SteeringEnvelope = { actor: input.actor ?? { kind: 'user', id: 'human' }, targetId: id, intent: 'create', action: 'create', correlationId: this.#idFor('corr') };
    this.#put({ id, type: 'workspace', revision: 1, provenance: runtime.getGraph().branches[runtime.getGraph().defaultBranchId].provenance, authority: { workspaceId: id, grantIds: [] }, data: { graphId: workspace.graphId, title: input.title } });
    this.#record('workspace_created', env, { id, graphId: workspace.graphId }); return { id, graphId: workspace.graphId };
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
    const object = this.#require(env.targetId);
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
    const target = this.#require(targetId); if (target.authority.workspaceId !== workspaceId || !['canvas', 'surface'].includes(target.type)) throw new InferenceUIError('INVALID_REFERENCE', 'A logical window must target a canvas or surface in its workspace.');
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
    const obj = this.#put({ id: surface.id, type: 'surface', revision: surface.revision, provenance: surface.provenance, authority: { workspaceId, branchId, grantIds: [] }, data: { surfaceId: surface.id, graphId: surface.graphId } }); this.#record('surface_addressed', env, { id: surface.id, revision: surface.revision }); return { status: 'applied', evidence: 'qualified', value: obj };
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
    this.#require(targetId); const id = this.#idFor('proposal'); const proposal: AgentProposal = { id, kind: 'extension', targetId, payload: { workspaceId, manifest: structuredClone(manifest) }, status: 'pending', evidence: 'simulated' };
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
    const surface = this.#require(surfaceId); if (surface.type !== 'surface') throw new InferenceUIError('INVALID_REFERENCE', 'Selection parent must be a surface');
    return this.#put({ id, type: 'selection', revision: 1, provenance: surface.provenance, authority: { ...surface.authority }, data: { parentSurfaceId: surfaceId, selector, surfaceRevision: surface.revision, actor: structuredClone(actor) } });
  }
  modifySelection(selectionId: Ref, input: { actor: Actor; expectedRevision: number; expectedSurfaceRevision: number; patch: Record<string, unknown>; intent: SteeringIntent; correlationId?: Ref }): UniverseResult {
    const selection = this.#require(selectionId); const parentId = String(selection.data.parentSurfaceId); const surfaceObj = this.#require(parentId); const w = this.#workspaces.get(surfaceObj.authority.workspaceId)!; const branchId = String(surfaceObj.authority.branchId); const surface = w.runtime.getGraph().surfaces[parentId];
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
  subscribe(id: Ref, listener: (object: AddressableObject) => void): () => void { this.#require(id); const set = this.#listeners.get(id) ?? new Set(); set.add(listener); this.#listeners.set(id, set); return () => set.delete(listener); }
  getGraph(workspaceId: Ref): InteractionGraph { const w = this.#workspaces.get(workspaceId); if (!w) throw new InferenceUIError('INVALID_REFERENCE', `Unknown workspace "${workspaceId}"`); return w.runtime.getGraph(); }
  replay(workspaceId: Ref): InteractionGraph { const w = this.#workspaces.get(workspaceId); if (!w) throw new InferenceUIError('INVALID_REFERENCE', `Unknown workspace "${workspaceId}"`); return w.runtime.replay(); }
  replayAddressables(): { objects: Map<Ref, AddressableObject>; grants: Map<Ref, AgentGrant>; proposals: Map<Ref, AgentProposal> } {
    const objects = new Map<Ref, AddressableObject>(); const grants = new Map<Ref, AgentGrant>(); const proposals = new Map<Ref, AgentProposal>();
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
    }
    return { objects, grants, proposals };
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
