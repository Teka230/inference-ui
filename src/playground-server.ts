import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { InferenceUIError, type Actor, type InferenceUIErrorCode, type Ref } from './contracts.ts';
import type { InteractionRuntime } from './runtime.ts';
import { explorePassage, projectPlayground } from './playground.ts';

/**
 * Local document playground. It serves one page and forwards a passage
 * exploration to the existing InteractionRuntime. It does not decide context
 * isolation or where a result is stored.
 */

export interface PlaygroundAsset {
  body: string;
  contentType: string;
}

export interface PlaygroundServerOptions {
  runtime: InteractionRuntime;
  documentBranchId: Ref;
  documentSurfaceId: Ref;
  assets: Readonly<Record<string, PlaygroundAsset>>;
  actor?: Actor;
}

export interface PlaygroundServer {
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

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

function statusForCode(code: InferenceUIErrorCode): number {
  if (code === 'INVALID_REFERENCE') return 404;
  if (code === 'REVISION_CONFLICT' || code === 'STALE_SURFACE_UPDATE') return 409;
  return 400;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'json_required', 'A JSON body is required');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 65536) throw new HttpError(413, 'body_too_large', 'Body exceeds 64 KiB');
    chunks.push(chunk as Buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', 'Malformed JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'invalid_body', 'body must be an object');
  }
  return parsed as Record<string, unknown>;
}

function segment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'invalid_path', 'Malformed path segment');
  }
}

export function createPlaygroundServer(options: PlaygroundServerOptions): PlaygroundServer {
  const actor = options.actor ?? { kind: 'user' as const, id: 'playground-reader', label: 'Lecteur' };
  const assets = new Map(Object.entries(options.assets).filter(([path]) => ['/', '/app.js', '/style.css'].includes(path)));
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
    const json = (status: number, body: unknown) => send(status, JSON.stringify(body), 'application/json; charset=utf-8');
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
        if (path === '/api/document') return json(200, projectPlayground(options.runtime.getState(), options.documentSurfaceId));
        return json(404, { error: 'not_found', message: 'Unknown route' });
      }
      if (req.method !== 'POST') return json(405, { error: 'method_not_allowed', message: 'Unsupported method' });
      if (req.headers.origin !== origin || req.headers['x-iui-playground'] !== '1') {
        return json(403, { error: 'same_origin_required', message: 'Same-origin Playground request required' });
      }
      await readJsonBody(req);
      const explore = /^\/api\/paragraphs\/([^/]+)\/explore$/.exec(path);
      if (!explore) return json(404, { error: 'not_found', message: 'Unknown route' });
      const explored = explorePassage(options.runtime, {
        documentBranchId: options.documentBranchId,
        documentSurfaceId: options.documentSurfaceId,
        paragraphId: segment(explore[1]),
        actor,
      });
      return json(200, explored.view);
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { error: err.code, message: err.message });
      if (err instanceof InferenceUIError) return json(statusForCode(err.code), { error: err.code, message: err.message });
      return json(500, { error: 'internal_error', message: 'Unexpected gateway error' });
    }
  });
  return {
    server,
    listen(port: number): Promise<number> {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          const address = server.address();
          if (!address || typeof address === 'string') {
            reject(new Error('Playground did not bind a TCP port'));
            return;
          }
          resolve(address.port);
        });
      });
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    },
  };
}
