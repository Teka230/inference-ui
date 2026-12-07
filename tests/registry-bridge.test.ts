import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  InferenceUIError,
  createHttpRegistryPort,
  createRegistryBridge,
  validateRegistryQuery,
  type RegistryPort,
} from '../src/index.ts';

test('RegistryBridge categorizes eligible, candidate, unknown, excluded and fails closed on non-eligible profiles', async () => {
  const port: RegistryPort = {
    async search() {
      return {
        schemaVersion: 'compatibility-search/v1',
        asOf: '2026-12-07T19:00:00Z',
        results: [
          {
            profileId: 'p-eligible',
            origin: 'trusted',
            status: 'eligible',
            eligible: true,
            required: [{ kind: 'capability', id: 'output.text', state: 'satisfied', reason: 'qualified' }],
            preferred: [],
          },
          {
            profileId: 'p-candidate',
            origin: 'discovery',
            status: 'candidate',
            eligible: false,
            required: [{ kind: 'capability', id: 'output.text', state: 'satisfied', reason: 'untested' }],
            preferred: [],
          },
          {
            profileId: 'p-unknown',
            origin: 'discovery',
            status: 'unknown',
            eligible: false,
            required: [{ kind: 'capability', id: 'output.text', state: 'unknown', reason: 'unknown' }],
            preferred: [],
          },
          {
            profileId: 'p-excluded',
            origin: 'trusted',
            status: 'excluded',
            eligible: false,
            required: [{ kind: 'capability', id: 'output.text', state: 'unsatisfied', reason: 'authorization:denied' }],
            preferred: [],
          },
        ],
      };
    },
  };

  const bridge = createRegistryBridge(port);
  const query = {
    scope: { consumerRef: 'ui-app', workspaceRef: null },
    required: ['output.text'],
  };

  const report = await bridge.checkCompatibility(query);
  assert.deepEqual(report.eligible.map((r) => r.profileId), ['p-eligible']);
  assert.deepEqual(report.candidates.map((r) => r.profileId), ['p-candidate']);
  assert.deepEqual(report.unknown.map((r) => r.profileId), ['p-unknown']);
  assert.deepEqual(report.excluded.map((r) => r.profileId), ['p-excluded']);

  const ok = await bridge.verifyProfileEligible(query, 'p-eligible');
  assert.equal(ok.eligible, true);
  assert.equal(ok.status, 'eligible');

  for (const id of ['p-candidate', 'p-unknown', 'p-excluded', 'p-missing']) {
    const check = await bridge.verifyProfileEligible(query, id);
    assert.equal(check.eligible, false);
  }
});

test('createHttpRegistryPort rejects non-loopback URLs by default and integrates with loopback HTTP endpoints', async () => {
  assert.throws(
    () => createHttpRegistryPort({ baseUrl: 'https://registry.example.com' }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );

  let seenAuth: string | undefined;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1/catalog/search' && req.method === 'POST') {
        seenAuth = req.headers.authorization;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            schemaVersion: 'compatibility-search/v1',
            asOf: '2026-12-07T19:05:00Z',
            results: [
              {
                profileId: 'local-ollama',
                origin: 'trusted',
                status: 'eligible',
                eligible: true,
                required: [
                  {
                    kind: 'capability',
                    id: 'execution.streaming',
                    state: 'satisfied',
                    reason: 'qualified',
                  },
                ],
                preferred: [],
              },
            ],
          }),
        );
        return;
      }
      if (req.url === '/v1/match' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            eligible: [
              {
                profileId: 'v1-prof',
                eligible: true,
                required: [{ id: 'output.text', eligible: true, reasons: [] }],
                preferred: [],
              },
            ],
            excluded: [
              {
                profileId: 'v1-denied',
                eligible: false,
                required: [
                  { id: 'output.text', eligible: false, reasons: ['authorization:denied'] },
                ],
                preferred: [],
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const catalogBridge = createRegistryBridge(
      createHttpRegistryPort({
        baseUrl,
        mode: 'catalog-search',
        bearerToken: 'secret-local-token',
      }),
    );
    const catalogCheck = await catalogBridge.verifyProfileEligible(
      {
        scope: { consumerRef: 'ui-app', workspaceRef: null },
        required: ['execution.streaming'],
      },
      'local-ollama',
    );
    assert.equal(seenAuth, 'Bearer secret-local-token');
    assert.equal(catalogCheck.eligible, true);

    const v1Bridge = createRegistryBridge(
      createHttpRegistryPort({
        baseUrl,
        mode: 'v1-match',
      }),
    );
    const v1Report = await v1Bridge.checkCompatibility({
      scope: { consumerRef: 'ui-app', workspaceRef: null },
      required: ['output.text'],
    });
    assert.deepEqual(v1Report.eligible.map((r) => r.profileId), ['v1-prof']);
    assert.deepEqual(v1Report.excluded.map((r) => r.profileId), ['v1-denied']);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('validateRegistryQuery rejects empty required, overlapping preferred, and invalid limits', () => {
  assert.throws(
    () =>
      validateRegistryQuery({
        scope: { consumerRef: 'app', workspaceRef: null },
        required: [],
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () =>
      validateRegistryQuery({
        scope: { consumerRef: 'app', workspaceRef: null },
        required: ['output.text'],
        preferred: ['output.text'],
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () =>
      validateRegistryQuery({
        scope: { consumerRef: 'app', workspaceRef: null },
        required: ['output.text'],
        limits: { minContextTokens: 0 },
      }),
    (e: unknown) => e instanceof InferenceUIError && e.code === 'VALIDATION_ERROR',
  );
});
