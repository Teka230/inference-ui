import type { AgentUniverse, AddressableObject } from './universe.ts';

export interface UniverseObjectProjection {
  id: string;
  type: string;
  workspaceId: string;
  branchId: string | null;
  revision: number;
  removed: boolean;
  label: string | null;
  surfaceOrder: readonly string[] | null;
}

export interface UniverseGrantProjection {
  id: string;
  actorId: string;
  objectId: string;
  actions: readonly string[];
  scope: string;
  mode: string;
  revoked: boolean;
}

export interface UniverseSteeringProjection {
  id: string;
  actorId: string;
  targetId: string;
  targetRevision: number;
  intent: string;
  requestedMode: string;
  effectiveMode: string;
  checkpoint: { status: string; action: string; decidedBy: string | null } | null;
}

export interface UniverseLinkProjection {
  id: string;
  workspaceId: string;
  fromId: string;
  toId: string;
  type: string;
  revision: number;
}

export interface UniverseWorkspaceProjection {
  id: string;
  graphId: string;
  title: string;
  revision: number;
}

export interface UniverseProjection {
  kind: 'universe-projection';
  readOnly: true;
  workspaces: readonly UniverseWorkspaceProjection[];
  objects: readonly UniverseObjectProjection[];
  grants: readonly UniverseGrantProjection[];
  steerings: readonly UniverseSteeringProjection[];
  links: readonly UniverseLinkProjection[];
  tombstones: readonly string[];
}

function byId<T extends { id: string }>(left: T, right: T): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function objectLabel(object: AddressableObject): string | null {
  if (typeof object.data.name === 'string' && object.data.name.trim()) return object.data.name;
  if (typeof object.data.title === 'string' && object.data.title.trim()) return object.data.title;
  if (typeof object.data.profileRef === 'string' && object.data.profileRef.trim()) return object.data.profileRef;
  return null;
}

function canvasOrder(object: AddressableObject): readonly string[] | null {
  if (object.type !== 'canvas' || !Array.isArray(object.data.surfaceIds)) return null;
  if (object.data.surfaceIds.some((id) => typeof id !== 'string')) return null;
  return [...object.data.surfaceIds];
}

/** Read-only address projection. It stores no coordinates and performs no writes. */
export function projectUniverse(universe: AgentUniverse): UniverseProjection {
  const removed = universe.removedObjects;
  const objects = [...universe.objects.values()].map((object): UniverseObjectProjection => ({
    id: object.id,
    type: object.type,
    workspaceId: object.authority.workspaceId,
    branchId: object.authority.branchId ?? null,
    revision: object.revision,
    removed: removed.has(object.id),
    label: objectLabel(object),
    surfaceOrder: canvasOrder(object),
  })).sort(byId);
  const workspaces = [...universe.objects.values()]
    .filter((object) => object.type === 'workspace')
    .map((object): UniverseWorkspaceProjection => ({
      id: object.id,
      graphId: typeof object.data.graphId === 'string' ? object.data.graphId : '',
      title: typeof object.data.title === 'string' ? object.data.title : object.id,
      revision: object.revision,
    }))
    .sort(byId);
  const grants = [...universe.grants.values()].map((grant): UniverseGrantProjection => ({
    id: grant.id,
    actorId: grant.actorId,
    objectId: grant.objectId,
    actions: [...grant.actions],
    scope: grant.scope,
    mode: grant.mode,
    revoked: grant.revoked === true,
  })).sort(byId);
  const steerings = [...universe.steerings.values()].map((steering): UniverseSteeringProjection => ({
    id: steering.id,
    actorId: steering.actorId,
    targetId: steering.targetId,
    targetRevision: steering.targetRevision,
    intent: steering.intent,
    requestedMode: steering.requestedMode,
    effectiveMode: steering.effectiveMode,
    checkpoint: steering.checkpoint
      ? { status: steering.checkpoint.status, action: steering.checkpoint.action, decidedBy: steering.checkpoint.decidedBy ?? null }
      : null,
  })).sort(byId);
  const links = [...universe.links.values()].map((link): UniverseLinkProjection => ({
    id: link.id,
    workspaceId: link.workspaceId,
    fromId: link.fromId,
    toId: link.toId,
    type: link.type,
    revision: link.revision,
  })).sort(byId);
  return {
    kind: 'universe-projection',
    readOnly: true,
    workspaces,
    objects,
    grants,
    steerings,
    links,
    tombstones: [...removed].sort(),
  };
}
