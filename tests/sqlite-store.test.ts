/// <reference path="../src/node-sqlite.d.ts" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  InferenceUIError,
  InteractionRuntime,
  canonicalJson,
  openEventStore,
} from '../src/index.ts';

function makeClock() {
  let n = 0;
  return () => {
    n += 1;
    return new Date(Date.UTC(2026, 11, 7, 19, 20, n)).toISOString();
  };
}

const user = { kind: 'user' as const, id: 'thomas' };

test('openEventStore persists durably across close/reopen with attachRuntime and checkpoints', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui2-sqlite-'));
  const dbPath = join(dir, 'store.sqlite');

  try {
    let store = openEventStore(dbPath);
    const rt = InteractionRuntime.create({
      title: 'SQLite Durable Graph',
      goal: 'Persist events and checkpoints across restarts',
      actor: user,
      now: makeClock(),
    });
    const unsub = store.attachRuntime(rt, { checkpointEvery: 2 });

    const root = rt.getState().rootNodeId;
    const b1 = rt.createBranch({ name: 'branch-1', fromNodeId: root, actor: user });
    const surf = rt.createSurface({
      branchId: b1.id,
      surfaceKind: 'panel',
      title: 'Panel',
      descriptor: { mode: 'component-based', componentId: 'Panel', props: { open: true } },
      actor: user,
    });
    rt.mutateSurface({
      branchId: b1.id,
      surfaceId: surf.id,
      statePatch: { count: 7 },
      recordNode: true,
      actor: user,
    });

    const expected = rt.getState();
    unsub();
    store.close();

    store = openEventStore(dbPath);
    const list = store.listGraphs();
    assert.equal(list.length, 1);
    assert.equal(list[0].graphId, expected.id);
    assert.equal(list[0].lastSeq, expected.revision);

    const reloaded = store.loadGraph(expected.id, { verifyReplay: true });
    assert.ok(reloaded !== null);
    assert.equal(canonicalJson(reloaded), canonicalJson(expected));

    // Unknown graph returns null.
    assert.equal(store.loadGraph('non-existent'), null);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('saveGraph supports idempotent incremental saves and rejects OCC REVISION_CONFLICT', () => {
  const store = openEventStore(':memory:');
  try {
    const rt = InteractionRuntime.create({
      title: 'Incremental Save',
      goal: 'Test saveGraph OCC',
      actor: user,
      now: makeClock(),
    });
    const first = store.saveGraph(rt.getState(), { saveCheckpoint: true });
    assert.equal(first.appended, 1);
    assert.equal(first.lastSeq, 1);

    // Saving same state again appends 0 delta events.
    const noop = store.saveGraph(rt.getState());
    assert.equal(noop.appended, 0);
    assert.equal(noop.lastSeq, 1);

    // Mutate runtime and save with stale expectedLastSeq -> REVISION_CONFLICT.
    rt.createBranch({
      name: 'b',
      fromNodeId: rt.getState().rootNodeId,
      actor: user,
    });
    assert.throws(
      () => store.saveGraph(rt.getState(), { expectedLastSeq: 0 }),
      (e: unknown) => e instanceof InferenceUIError && e.code === 'REVISION_CONFLICT',
    );

    const delta = store.saveGraph(rt.getState(), { expectedLastSeq: 1 });
    assert.equal(delta.appended, 1);
    assert.equal(delta.lastSeq, 2);
  } finally {
    store.close();
  }
});

test('SQLite store detects tampered event payloads, tampered checkpoints, and unsupported user_version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iui2-tamper-'));
  const dbPath = join(dir, 'tamper.sqlite');
  const badVersionPath = join(dir, 'badver.sqlite');

  try {
    let store = openEventStore(dbPath);
    const rt = InteractionRuntime.create({
      title: 'Tamper Check',
      goal: 'Detect tampering',
      actor: user,
      now: makeClock(),
    });
    store.saveGraph(rt.getState(), { saveCheckpoint: true });
    const graphId = rt.getState().id;
    store.close();

    // Tamper checkpoint payload directly in SQLite (valid envelope, modified graph title).
    const rawDb = new DatabaseSync(dbPath);
    const cpRow = rawDb
      .prepare('SELECT payload FROM checkpoints WHERE graph_id = ?')
      .get(graphId) as { payload: string };
    const cpEnv = JSON.parse(cpRow.payload) as {
      schemaVersion: string;
      checksum: string;
      graph: { title: string };
    };
    const tamperedCp = JSON.stringify({
      ...cpEnv,
      graph: { ...cpEnv.graph, title: 'Tampered Title' },
    });
    rawDb
      .prepare('UPDATE checkpoints SET payload = ? WHERE graph_id = ?')
      .run(tamperedCp, graphId);
    rawDb.close();

    store = openEventStore(dbPath);
    assert.throws(
      () => store.loadGraph(graphId, { verifyReplay: true }),
      (e: unknown) => e instanceof InferenceUIError && e.code === 'INTEGRITY_ERROR',
    );
    store.close();

    // Tamper event payload directly in SQLite (valid event schema, modified title).
    const rawDb2 = new DatabaseSync(dbPath);
    const evtRow = rawDb2
      .prepare('SELECT payload FROM events WHERE graph_id = ? AND seq = 1')
      .get(graphId) as { payload: string };
    const evtObj = JSON.parse(evtRow.payload) as Record<string, unknown>;
    rawDb2
      .prepare('UPDATE events SET payload = ? WHERE graph_id = ? AND seq = 1')
      .run(JSON.stringify({ ...evtObj, title: 'Tampered Event Title' }), graphId);
    rawDb2.close();

    store = openEventStore(dbPath);
    assert.throws(
      () => store.loadEvents(graphId),
      (e: unknown) => e instanceof InferenceUIError && e.code === 'INTEGRITY_ERROR',
    );
    store.close();

    // Unsupported user_version rejected.
    const verDb = new DatabaseSync(badVersionPath);
    verDb.exec('PRAGMA user_version = 99;');
    verDb.close();
    assert.throws(
      () => openEventStore(badVersionPath),
      (e: unknown) => e instanceof InferenceUIError && e.code === 'INTEGRITY_ERROR',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
