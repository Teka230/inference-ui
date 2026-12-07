import { resolveDeclarativeAction } from './declarative.ts';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import {
  InferenceUIError,
  type Actor,
  type InferenceUIErrorCode,
  type NativeSessionBinding,
  type Ref,
} from './contracts.ts';
import { canonicalJson, sha256Hex } from './graph.ts';
import { projectBranchWorkspace, projectGraph, projectInteractiveWorkspace, MAX_WORKSPACE_BRANCHES } from './projection.ts';
import type { InteractionRuntime } from './runtime.ts';

/**
 * Local loopback Explorer gateway (IUI-3B).
 * InteractionRuntime stays the single authority; the browser only receives
 * projections and sends commands carrying optimistic revisions. The actor is
 * fixed server-side. Same trust model as inference-registry's Explorer:
 * single local trust domain, no user authentication, never remote.
 */

export interface RunDispatcher {
  start(input: {
    branchId: Ref;
    prompt: string;
    targetSurfaceId: Ref | null;
  }): Promise<{ runId: Ref }>;
  decide?(runId: Ref, approvalId: Ref, decision: 'approve' | 'reject'): Promise<void>;
}

export interface ExplorerAsset {
  body: string;
  contentType: string;
}

export interface ExplorerOptions {
  runtime: InteractionRuntime;
  assets: Readonly<Record<string, ExplorerAsset>>;
  runDispatcher?: RunDispatcher;
  mode?: string;
  actor?: Actor;
}

export interface ExplorerServer {
  server: Server;
  listen(port: number): Promise<number>;
  close(): Promise<void>;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const MAX_BODY_BYTES = 65536;
const MAX_SSE_CLIENTS = 16;
const ALLOWED_INTERACTION_KINDS = ['chat_turn', 'system_note'];

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

function statusForCode(code: InferenceUIErrorCode): number {
  switch (code) {
    case 'REVISION_CONFLICT':
    case 'STALE_SURFACE_UPDATE':
    case 'SURFACE_TARGET_MISMATCH':
    case 'TERMINAL_RUN':
    case 'INVALID_RUN_TRANSITION':
    case 'DUPLICATE_ID':
      return 409;
    case 'INVALID_REFERENCE':
      return 404;
    case 'CONTEXT_ISOLATION_VIOLATION':
      return 403;
    default:
      return 400;
  }
}

function asString(value: unknown, label: string, max = 4000): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw new HttpError(400, 'invalid_body', `${label} must be a non-empty string`);
  }
  return value;
}

function asOptionalInt(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new HttpError(400, 'invalid_body', `${label} must be a non-negative integer`);
  }
  return value;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'invalid_body', `${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'json_required', 'A JSON body is required');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, 'body_too_large', 'Body exceeds 64 KiB');
    }
    chunks.push(chunk as Buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', 'Malformed JSON');
  }
  return asRecord(parsed, 'body');
}

function segment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'invalid_path', 'Malformed path segment');
  }
}

export function createExplorerServer(options: ExplorerOptions): ExplorerServer {
  const { runtime, runDispatcher } = options;
  const actor: Actor = options.actor ?? { kind: 'user', id: 'explorer-user', label: 'Explorer' };
  const assets = new Map(
    Object.entries(options.assets).filter(([path]) => ['/', '/app.js', '/style.css'].includes(path)),
  );
  const sseClients = new Set<ServerResponse>();

  const unsubscribe = runtime.subscribe((event, graph) => {
    const data = JSON.stringify({ seq: event.seq, kind: event.kind, revision: graph.revision });
    for (const client of sseClients) {
      try {
        client.write(`event: interaction\ndata: ${data}\n\n`);
      } catch {
        sseClients.delete(client);
      }
    }
  });

  const server = createServer(async (req, res) => {
    const securityHeaders = {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy': CSP,
    };
    const send = (status: number, body: string, contentType: string) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { 'content-type': contentType, ...securityHeaders });
      res.end(body);
    };
    const json = (status: number, body: unknown) =>
      send(status, JSON.stringify(body), 'application/json; charset=utf-8');

    const host = `127.0.0.1:${req.socket.localPort}`;
    const origin = `http://${host}`;
    if (
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.headers.host !== host ||
      (req.headers.origin !== undefined && req.headers.origin !== origin) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    ) {
      return json(403, { error: 'local_only', message: 'Loopback same-origin access only' });
    }

    try {
      const url = new URL(req.url ?? '/', origin);
      const path = url.pathname;

      if (req.method === 'GET') {
        const asset = assets.get(path);
        if (asset) return send(200, asset.body, asset.contentType);

        if (path === '/api/capabilities') {
          return json(200, {
            mode: options.mode ?? 'headless',
            runs: runDispatcher !== undefined,
            approvals: typeof runDispatcher?.decide === 'function',
          });
        }
        if (path === '/api/projection') {
          return json(200, projectGraph(runtime.getState()));
        }
        if (path === '/api/workspace') {
          const ids = url.searchParams.getAll('branch');
          if (ids.length > MAX_WORKSPACE_BRANCHES || new Set(ids).size !== ids.length) {
            throw new HttpError(400, 'invalid_workspace', 'Select at most four distinct branches');
          }
          return json(200, projectInteractiveWorkspace(runtime.getState(),
            ids.length ? ids.map((id) => asString(id, 'branch', 256)) : undefined));
        }
        const workspace = /^\/api\/branches\/([^/]+)\/workspace$/.exec(path);
        if (workspace) {
          return json(200, projectBranchWorkspace(runtime.getState(), segment(workspace[1])));
        }
        if (path === '/api/provenance') {
          const kind = url.searchParams.get('kind');
          const id = url.searchParams.get('id');
          if (!kind || !id || !['node', 'branch', 'surface', 'artifact', 'run'].includes(kind)) {
            throw new HttpError(400, 'invalid_query', 'kind and id are required');
          }
          return json(
            200,
            runtime.traceProvenance({
              kind: kind as 'node' | 'branch' | 'surface' | 'artifact' | 'run',
              id,
            }),
          );
        }
        if (path === '/api/events') {
          if (sseClients.size >= MAX_SSE_CLIENTS) {
            return json(429, { error: 'too_many_streams', message: 'Too many event streams' });
          }
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            connection: 'keep-alive',
            ...securityHeaders,
          });
          res.write(
            `retry: 2000\nevent: hello\ndata: ${JSON.stringify({ revision: runtime.getState().revision })}\n\n`,
          );
          sseClients.add(res);
          res.on('close', () => sseClients.delete(res));
          return;
        }
        return json(404, { error: 'not_found', message: 'Unknown route' });
      }

      if (req.method !== 'POST') {
        return json(405, { error: 'method_not_allowed', message: 'Unsupported method' });
      }
      if (req.headers.origin !== origin || req.headers['x-iui-explorer'] !== '1') {
        return json(403, { error: 'same_origin_required', message: 'Same-origin Explorer request required' });
      }

      const body = await readJsonBody(req);

      if (path === '/api/branches') {
        const mode = body.nativeSessionMode ?? 'none';
        if (mode !== 'none' && mode !== 'ephemeral') {
          throw new HttpError(400, 'invalid_body', 'nativeSessionMode must be "none" or "ephemeral"');
        }
        const binding: NativeSessionBinding = { mode, providerSessionRef: null };
        const branch = runtime.createBranch({
          name: asString(body.name, 'name', 120),
          fromNodeId: asString(body.fromNodeId, 'fromNodeId', 256),
          nativeSessionBinding: binding,
          actor,
        });
        return json(200, { branch });
      }

      if (path === '/api/converge') {
        const nodeIds = body.sourceNodeIds;
        if (!Array.isArray(nodeIds) || nodeIds.some((id) => typeof id !== 'string')) {
          throw new HttpError(400, 'invalid_body', 'sourceNodeIds must be an array of IDs');
        }
        const graph = runtime.getState();
        const branchIds = new Set<Ref>();
        for (const nodeId of nodeIds as string[]) {
          const node = graph.nodes[nodeId];
          if (!node) {
            throw new InferenceUIError('INVALID_REFERENCE', `Unknown node "${nodeId}"`, { nodeId });
          }
          branchIds.add(node.branchId);
        }
        const strategy = body.strategy ?? 'synthesis';
        if (!['synthesis', 'comparison', 'selection', 'custom'].includes(String(strategy))) {
          throw new HttpError(400, 'invalid_body', 'Unknown convergence strategy');
        }
        const result = runtime.convergeBranches({
          createTargetBranch: { name: asString(body.name, 'name', 120) },
          sourceBranchIds: [...branchIds],
          sourceNodeIds: nodeIds as string[],
          strategy: strategy as 'synthesis' | 'comparison' | 'selection' | 'custom',
          summary:
            typeof body.summary === 'string' && body.summary.trim()
              ? body.summary
              : `Converged ${(nodeIds as string[]).length} lines of exploration`,
          actor,
        });
        return json(200, result);
      }

      if (path === '/api/replay/verify') {
        const state = runtime.getState();
        const replayed = runtime.replay();
        const stateDigest = sha256Hex(canonicalJson(state));
        const replayDigest = sha256Hex(canonicalJson(replayed));
        return json(200, {
          deterministic: stateDigest === replayDigest,
          revision: state.revision,
          digest: stateDigest,
        });
      }

      const interactions = /^\/api\/branches\/([^/]+)\/interactions$/.exec(path);
      if (interactions) {
        const payload = asRecord(body.payload, 'payload');
        if (!ALLOWED_INTERACTION_KINDS.includes(String(payload.kind))) {
          throw new HttpError(
            400,
            'interaction_kind_not_allowed',
            `Only ${ALLOWED_INTERACTION_KINDS.join(', ')} can be recorded from the Explorer`,
          );
        }
        const expectedBranchRevision = asOptionalInt(body.expectedBranchRevision, 'expectedBranchRevision');
        const node = runtime.recordInteraction({
          branchId: segment(interactions[1]),
          payload: payload as never,
          actor,
          ...(expectedBranchRevision !== undefined ? { expectedBranchRevision } : {}),
        });
        return json(200, { node });
      }

      const surfaceCreate = /^\/api\/branches\/([^/]+)\/surfaces$/.exec(path);
      if (surfaceCreate) {
        const surface = runtime.createSurface({
          branchId: segment(surfaceCreate[1]),
          surfaceKind: asString(body.surfaceKind, 'surfaceKind', 120),
          title: asString(body.title, 'title', 200),
          descriptor: asRecord(body.descriptor, 'descriptor') as never,
          initialState: body.initialState === undefined ? {} : asRecord(body.initialState, 'initialState'),
          actor,
        });
        return json(200, { surface });
      }

      const surfaceAction = /^\/api\/branches\/([^/]+)\/surfaces\/([^/]+)\/actions$/.exec(path);
      if (surfaceAction) {
        const branchId = segment(surfaceAction[1]);
        const surfaceId = segment(surfaceAction[2]);
        if (Object.keys(body).some((key) => !['componentId', 'expectedSurfaceRevision', 'value'].includes(key))) {
          throw new HttpError(400, 'invalid_body', 'Unexpected surface action field');
        }
        const expected = asOptionalInt(body.expectedSurfaceRevision, 'expectedSurfaceRevision');
        if (expected === undefined) throw new HttpError(400, 'invalid_body', 'expectedSurfaceRevision is required');
        const surface = runtime.getState().surfaces[surfaceId];
        if (!surface || surface.branchId !== branchId) {
          throw new InferenceUIError('INVALID_REFERENCE', 'Surface does not belong to the branch');
        }
        if (surface.revision !== expected) {
          throw new InferenceUIError('REVISION_CONFLICT', 'Surface revision changed; refresh before acting');
        }
        const plan = resolveDeclarativeAction(surface, asString(body.componentId, 'componentId', 64),
          Object.hasOwn(body, 'value'), body.value);
        if (plan.kind === 'mutation') {
          const updated = runtime.mutateSurface({ branchId, surfaceId, expectedSurfaceRevision: expected,
            statePatch: plan.patch, recordNode: true, actor });
          return json(200, { kind: 'mutation', surface: updated });
        }
        if (!runDispatcher) return json(501, { error: 'runs_unavailable', message: 'No run dispatcher is configured' });
        try {
          const started = await runDispatcher.start({ branchId, prompt: plan.prompt, targetSurfaceId: plan.targetSurfaceId });
          return json(202, { kind: 'inference', runId: started.runId });
        } catch (err) {
          if (err instanceof InferenceUIError) throw err;
          return json(502, { error: 'dispatch_failed', message: 'Surface inference dispatch failed' });
        }
      }

      const mutate = /^\/api\/branches\/([^/]+)\/surfaces\/([^/]+)\/mutate$/.exec(path);
      if (mutate) {
        const expectedSurfaceRevision = asOptionalInt(body.expectedSurfaceRevision, 'expectedSurfaceRevision');
        const surface = runtime.mutateSurface({
          branchId: segment(mutate[1]),
          surfaceId: segment(mutate[2]),
          statePatch: asRecord(body.statePatch, 'statePatch'),
          recordNode: body.recordNode === true,
          actor,
          ...(expectedSurfaceRevision !== undefined ? { expectedSurfaceRevision } : {}),
        });
        return json(200, { surface });
      }

      const runStart = /^\/api\/branches\/([^/]+)\/runs$/.exec(path);
      if (runStart) {
        if (!runDispatcher) {
          return json(501, { error: 'runs_unavailable', message: 'No run dispatcher is configured' });
        }
        const branchId = segment(runStart[1]);
        if (!runtime.getState().branches[branchId]) {
          throw new InferenceUIError('INVALID_REFERENCE', `Unknown branch "${branchId}"`, { branchId });
        }
        const target = body.targetSurfaceId;
        if (target !== undefined && target !== null && typeof target !== 'string') {
          throw new HttpError(400, 'invalid_body', 'targetSurfaceId must be a string or null');
        }
        try {
          const started = await runDispatcher.start({
            branchId,
            prompt: asString(body.prompt, 'prompt'),
            targetSurfaceId: typeof target === 'string' ? target : null,
          });
          return json(202, { runId: started.runId });
        } catch (err) {
          if (err instanceof InferenceUIError || err instanceof HttpError) throw err;
          return json(502, {
            error: 'dispatch_failed',
            message: err instanceof Error ? err.message.slice(0, 300) : 'Run dispatch failed',
          });
        }
      }

      const approval = /^\/api\/runs\/([^/]+)\/approval$/.exec(path);
      if (approval) {
        if (!runDispatcher?.decide) {
          return json(501, { error: 'approvals_unavailable', message: 'No approval handler is configured' });
        }
        const runId = segment(approval[1]);
        if (!runtime.getState().runs[runId]) {
          throw new InferenceUIError('INVALID_REFERENCE', `Unknown run "${runId}"`, { runId });
        }
        const decision = body.decision;
        if (decision !== 'approve' && decision !== 'reject') {
          throw new HttpError(400, 'invalid_body', 'decision must be "approve" or "reject"');
        }
        await runDispatcher.decide(runId, asString(body.approvalId, 'approvalId', 256), decision);
        return json(200, { accepted: true });
      }

      return json(404, { error: 'not_found', message: 'Unknown route' });
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status === 413) res.setHeader('connection', 'close');
        return json(err.status, { error: err.code, message: err.message });
      }
      if (err instanceof InferenceUIError) {
        return json(statusForCode(err.code), { error: err.code, message: err.message });
      }
      return json(500, { error: 'internal_error', message: 'Unexpected gateway error' });
    }
  });

  server.requestTimeout = 10000;
  server.headersTimeout = 5000;

  return {
    server,
    listen(port: number): Promise<number> {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          const address = server.address();
          if (!address || typeof address !== 'object') {
            reject(new Error('Explorer server has no TCP address'));
            return;
          }
          resolve(address.port);
        });
      });
    },
    close(): Promise<void> {
      unsubscribe();
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // Already closed.
        }
      }
      sseClients.clear();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
