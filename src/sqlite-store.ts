import { DatabaseSync } from 'node:sqlite';
import {
  InferenceUIError,
  type Actor,
  type InteractionEvent,
  type InteractionGraph,
  type Ref,
} from './contracts.ts';
import { canonicalJson, sha256Hex } from './graph.ts';
import { replayEvents } from './reducer.ts';
import { InteractionRuntime } from './runtime.ts';
import { restoreGraph, serializeGraph } from './serialization.ts';
import { assertNonEmptyString, validateEventStructure } from './validation.ts';

const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
const SHA256_RE = /^[a-f0-9]{64}$/;

export interface StoredGraphSummary {
  graphId: Ref;
  title: string;
  schemaVersion: string;
  lastSeq: number;
  updatedAt: string;
  stateChecksum: string;
}

export interface AppendEventsOptions {
  expectedLastSeq?: number;
  title?: string;
  stateChecksum?: string;
}

export interface SaveGraphOptions {
  expectedLastSeq?: number;
  saveCheckpoint?: boolean;
}

export interface LoadGraphOptions {
  verifyReplay?: boolean;
}

export interface AttachRuntimeOptions {
  checkpointEvery?: number;
  afterAppend?: (event: InteractionEvent, graph: InteractionGraph) => void;
}

export interface UniverseJournalEvent {
  seq: number;
  kind: string;
  actor: Actor;
  correlationId: Ref;
  payload: Record<string, unknown>;
  evidence: 'qualified' | 'simulated';
}

export interface SqliteEventStore {
  appendEvents(
    graphId: Ref,
    events: readonly InteractionEvent[],
    options?: AppendEventsOptions,
  ): { lastSeq: number; appended: number };
  saveGraph(
    graph: InteractionGraph,
    options?: SaveGraphOptions,
  ): { lastSeq: number; appended: number };
  loadEvents(graphId: Ref, afterSeq?: number): InteractionEvent[];
  appendUniverseEvents(events: readonly UniverseJournalEvent[], expectedLastSeq?: number): { lastSeq: number; appended: number };
  loadUniverseEvents(): UniverseJournalEvent[];
  loadGraph(graphId: Ref, options?: LoadGraphOptions): InteractionGraph | null;
  listGraphs(): readonly StoredGraphSummary[];
  attachRuntime(runtime: InteractionRuntime, options?: AttachRuntimeOptions): () => void;
  transaction<T>(fn: () => T): T;
  close(): void;
}

function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors after failed statement.
    }
    throw err;
  }
}

function decodeEventRow(row: Record<string, unknown>, expectedGraphId: Ref): InteractionEvent {
  if (
    typeof row.graph_id !== 'string' ||
    typeof row.seq !== 'number' ||
    typeof row.event_id !== 'string' ||
    typeof row.kind !== 'string' ||
    typeof row.at !== 'string' ||
    typeof row.payload !== 'string' ||
    typeof row.checksum !== 'string'
  ) {
    throw new InferenceUIError('INTEGRITY_ERROR', 'Malformed SQLite event row');
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(row.payload);
  } catch (err) {
    throw new InferenceUIError(
      'INTEGRITY_ERROR',
      `Corrupt event JSON at seq ${row.seq}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const event = validateEventStructure(parsedRaw);
  const actualChecksum = sha256Hex(canonicalJson(event));
  if (
    event.graphId !== expectedGraphId ||
    event.graphId !== row.graph_id ||
    event.seq !== row.seq ||
    event.id !== row.event_id ||
    event.kind !== row.kind ||
    event.at !== row.at ||
    !SHA256_RE.test(row.checksum) ||
    actualChecksum !== row.checksum
  ) {
    throw new InferenceUIError(
      'INTEGRITY_ERROR',
      `Event integrity check failed at graph "${expectedGraphId}" seq ${row.seq}`,
      { graphId: expectedGraphId, seq: row.seq, eventId: row.event_id },
    );
  }
  return event;
}

export function openEventStore(location: string): SqliteEventStore {
  assertNonEmptyString(location, 'location');
  const db = new DatabaseSync(location);
  let closed = false;

  try {
    db.exec('PRAGMA busy_timeout=2000;');
    db.exec('PRAGMA foreign_keys=ON;');
    if (location !== ':memory:') {
      db.exec('PRAGMA journal_mode=WAL;');
    }

    const versionRow = db.prepare('PRAGMA user_version').get();
    const version = Number(versionRow?.user_version ?? 0);
    if (version === 0) {
      runInTransaction(db, () => {
        db.exec(`
          CREATE TABLE IF NOT EXISTS graphs (
            graph_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            schema_version TEXT NOT NULL,
            last_seq INTEGER NOT NULL,
            updated_at TEXT NOT NULL,
            state_checksum TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS events (
            graph_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            event_id TEXT NOT NULL UNIQUE,
            kind TEXT NOT NULL,
            at TEXT NOT NULL,
            payload TEXT NOT NULL,
            checksum TEXT NOT NULL,
            PRIMARY KEY (graph_id, seq),
            FOREIGN KEY (graph_id) REFERENCES graphs(graph_id)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS checkpoints (
            graph_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            checksum TEXT NOT NULL,
            created_at TEXT NOT NULL,
            payload TEXT NOT NULL,
            PRIMARY KEY (graph_id, seq),
            FOREIGN KEY (graph_id) REFERENCES graphs(graph_id)
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_events_graph_seq
            ON events(graph_id, seq ASC);

          PRAGMA user_version=1;
        `);
      });
    } else if (version !== 1 && version !== 2) {
      throw new InferenceUIError(
        'INTEGRITY_ERROR',
        `Unsupported SQLite event store schema version ${version}`,
        { version },
      );
    }
    const migratedVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (migratedVersion === 1) {
      runInTransaction(db, () => {
        db.exec(`
          CREATE TABLE universe_events (
            seq INTEGER PRIMARY KEY,
            kind TEXT NOT NULL,
            payload TEXT NOT NULL,
            checksum TEXT NOT NULL
          ) STRICT;
          PRAGMA user_version=2;
        `);
      });
    }
  } catch (err) {
    db.close();
    throw err;
  }

  const selectGraphStmt = db.prepare(
    'SELECT graph_id, title, schema_version, last_seq, updated_at, state_checksum FROM graphs WHERE graph_id = ?',
  );
  const listGraphsStmt = db.prepare(
    'SELECT graph_id, title, schema_version, last_seq, updated_at, state_checksum FROM graphs ORDER BY updated_at DESC, graph_id ASC',
  );
  const upsertGraphStmt = db.prepare(`
    INSERT INTO graphs (graph_id, title, schema_version, last_seq, updated_at, state_checksum)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(graph_id) DO UPDATE SET
      title = excluded.title,
      schema_version = excluded.schema_version,
      last_seq = excluded.last_seq,
      updated_at = excluded.updated_at,
      state_checksum = excluded.state_checksum
  `);
  const insertEventStmt = db.prepare(`
    INSERT INTO events (graph_id, seq, event_id, kind, at, payload, checksum)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const selectEventsAfterStmt = db.prepare(
    'SELECT graph_id, seq, event_id, kind, at, payload, checksum FROM events WHERE graph_id = ? AND seq > ? ORDER BY seq ASC',
  );
  const selectEventAtSeqStmt = db.prepare(
    'SELECT graph_id, seq, event_id, kind, at, payload, checksum FROM events WHERE graph_id = ? AND seq = ?',
  );
  const upsertCheckpointStmt = db.prepare(`
    INSERT INTO checkpoints (graph_id, seq, checksum, created_at, payload)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(graph_id, seq) DO UPDATE SET
      checksum = excluded.checksum,
      created_at = excluded.created_at,
      payload = excluded.payload
  `);
  const selectCheckpointAtStmt = db.prepare(
    'SELECT graph_id, seq, checksum, created_at, payload FROM checkpoints WHERE graph_id = ? AND seq = ?',
  );
  const insertUniverseEventStmt = db.prepare(
    'INSERT INTO universe_events (seq, kind, payload, checksum) VALUES (?, ?, ?, ?)',
  );
  const selectUniverseEventsStmt = db.prepare(
    'SELECT seq, kind, payload, checksum FROM universe_events ORDER BY seq ASC',
  );
  let transactionDepth = 0;

  function assertOpen(): void {
    if (closed) {
      throw new InferenceUIError('INTEGRITY_ERROR', 'SQLite event store is closed');
    }
  }

  function withTransaction<T>(fn: () => T): T {
    assertOpen();
    if (transactionDepth > 0) {
      transactionDepth += 1;
      try {
        return fn();
      } finally {
        transactionDepth -= 1;
      }
    }
    db.exec('BEGIN IMMEDIATE;');
    transactionDepth = 1;
    try {
      const result = fn();
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors after a failed statement.
      }
      throw err;
    } finally {
      transactionDepth = 0;
    }
  }

  function appendUniverseEventsRaw(
    events: readonly UniverseJournalEvent[],
    expectedLastSeq?: number,
  ): { lastSeq: number; appended: number } {
    assertOpen();
    if (!Array.isArray(events)) {
      throw new InferenceUIError('VALIDATION_ERROR', 'universe events must be an array');
    }
    const currentLastSeq = Number(db.prepare('SELECT COALESCE(MAX(seq), 0) AS last_seq FROM universe_events').get()?.last_seq ?? 0);
    if (expectedLastSeq !== undefined && expectedLastSeq !== currentLastSeq) {
      throw new InferenceUIError('REVISION_CONFLICT', `SQLite universe conflict: expected lastSeq ${expectedLastSeq}, actual ${currentLastSeq}`);
    }
    let expectedSeq = currentLastSeq + 1;
    for (const rawEvent of events) {
      if (
        !rawEvent || rawEvent.seq !== expectedSeq || typeof rawEvent.kind !== 'string' ||
        !rawEvent.kind || typeof rawEvent.correlationId !== 'string' || !rawEvent.correlationId ||
        !rawEvent.actor || typeof rawEvent.actor !== 'object' ||
        !rawEvent.payload || typeof rawEvent.payload !== 'object' || Array.isArray(rawEvent.payload) ||
        !['qualified', 'simulated'].includes(rawEvent.evidence)
      ) {
        throw new InferenceUIError('VALIDATION_ERROR', `Malformed universe event at seq ${expectedSeq}`);
      }
      const payload = canonicalJson(rawEvent);
      if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES) {
        throw new InferenceUIError('VALIDATION_ERROR', `Universe event ${rawEvent.seq} exceeds 2 MiB limit`);
      }
      insertUniverseEventStmt.run(rawEvent.seq, rawEvent.kind, payload, sha256Hex(payload));
      expectedSeq += 1;
    }
    return { lastSeq: expectedSeq - 1, appended: events.length };
  }

  function loadUniverseEventsRaw(): UniverseJournalEvent[] {
    assertOpen();
    const events: UniverseJournalEvent[] = [];
    let expectedSeq = 1;
    for (const row of selectUniverseEventsStmt.all()) {
      if (
        typeof row.seq !== 'number' || typeof row.kind !== 'string' ||
        typeof row.payload !== 'string' || typeof row.checksum !== 'string' ||
        row.seq !== expectedSeq || !SHA256_RE.test(row.checksum)
      ) {
        throw new InferenceUIError('INTEGRITY_ERROR', `Malformed universe event row at seq ${expectedSeq}`);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(row.payload);
      } catch (err) {
        throw new InferenceUIError('INTEGRITY_ERROR', `Corrupt universe event JSON at seq ${expectedSeq}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (
        !raw || typeof raw !== 'object' || Array.isArray(raw) ||
        sha256Hex(canonicalJson(raw)) !== row.checksum
      ) {
        throw new InferenceUIError('INTEGRITY_ERROR', `Universe event checksum mismatch at seq ${expectedSeq}`);
      }
      const event = raw as UniverseJournalEvent;
      if (event.seq !== expectedSeq || event.kind !== row.kind) {
        throw new InferenceUIError('INTEGRITY_ERROR', `Universe event payload mismatch at seq ${expectedSeq}`);
      }
      events.push(event);
      expectedSeq += 1;
    }
    return events;
  }

  function appendEventsRaw(
    graphId: Ref,
    events: readonly InteractionEvent[],
    options?: AppendEventsOptions,
  ): { lastSeq: number; appended: number } {
    assertOpen();
    assertNonEmptyString(graphId, 'graphId');
    if (!Array.isArray(events)) {
      throw new InferenceUIError('VALIDATION_ERROR', 'events must be an array');
    }

    const existingRow = selectGraphStmt.get(graphId);
    const currentLastSeq = existingRow ? Number(existingRow.last_seq) : 0;

    if (
      options?.expectedLastSeq !== undefined &&
      options.expectedLastSeq !== currentLastSeq
    ) {
      throw new InferenceUIError(
        'REVISION_CONFLICT',
        `SQLite store conflict for graph "${graphId}": expected lastSeq ${options.expectedLastSeq}, actual ${currentLastSeq}`,
        {
          graphId,
          expectedLastSeq: options.expectedLastSeq,
          actualLastSeq: currentLastSeq,
        },
      );
    }

    if (events.length === 0) {
      return { lastSeq: currentLastSeq, appended: 0 };
    }

    let expectedSeq = currentLastSeq + 1;
    let latestAt = existingRow ? String(existingRow.updated_at) : '';
    let resolvedTitle =
      options?.title ?? (existingRow ? String(existingRow.title) : undefined);

    const preparedRows: {
      seq: number;
      eventId: string;
      kind: string;
      at: string;
      payload: string;
      checksum: string;
    }[] = [];

    for (const rawEvent of events) {
      const event = validateEventStructure(rawEvent);
      if (event.graphId !== graphId) {
        throw new InferenceUIError(
          'SEQUENCE_ERROR',
          `Event "${event.id}" graphId "${event.graphId}" does not match target "${graphId}"`,
        );
      }
      if (event.seq !== expectedSeq) {
        throw new InferenceUIError(
          'SEQUENCE_ERROR',
          `Expected consecutive seq ${expectedSeq} for graph "${graphId}", got ${event.seq}`,
        );
      }
      if (event.kind === 'graph_created' && resolvedTitle === undefined) {
        resolvedTitle = event.title;
      }
      const payload = canonicalJson(event);
      if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `Event "${event.id}" payload exceeds 2 MiB limit`,
        );
      }
      const checksum = sha256Hex(payload);
      preparedRows.push({
        seq: event.seq,
        eventId: event.id,
        kind: event.kind,
        at: event.at,
        payload,
        checksum,
      });
      latestAt = event.at;
      expectedSeq += 1;
    }

    const finalLastSeq = currentLastSeq + preparedRows.length;
    const finalTitle = resolvedTitle ?? graphId;
    const stateChecksum =
      options?.stateChecksum ??
      sha256Hex(canonicalJson({ graphId, lastSeq: finalLastSeq, lastChecksum: preparedRows[preparedRows.length - 1].checksum }));

    upsertGraphStmt.run(
      graphId,
      finalTitle,
      'inference-ui/v1',
      finalLastSeq,
      latestAt,
      stateChecksum,
    );

    for (const row of preparedRows) {
      insertEventStmt.run(
        graphId,
        row.seq,
        row.eventId,
        row.kind,
        row.at,
        row.payload,
        row.checksum,
      );
    }

    return { lastSeq: finalLastSeq, appended: preparedRows.length };
  }

  function appendEventsInternal(
    graphId: Ref,
    events: readonly InteractionEvent[],
    options?: AppendEventsOptions,
  ): { lastSeq: number; appended: number } {
    assertOpen();
    return withTransaction(() => appendEventsRaw(graphId, events, options));
  }

  return {
    appendEvents(graphId, events, options) {
      return appendEventsInternal(graphId, events, options);
    },

    saveGraph(graph, options) {
      assertOpen();
      const serialized = serializeGraph(graph);
      const stateChecksum = sha256Hex(canonicalJson(graph));

      return withTransaction(() => {
        const existingRow = selectGraphStmt.get(graph.id);
        const storedLastSeq = existingRow ? Number(existingRow.last_seq) : 0;

        if (
          options?.expectedLastSeq !== undefined &&
          options.expectedLastSeq !== storedLastSeq
        ) {
          throw new InferenceUIError(
            'REVISION_CONFLICT',
            `SQLite store conflict for graph "${graph.id}": expected lastSeq ${options.expectedLastSeq}, actual ${storedLastSeq}`,
          );
        }

        if (graph.revision < storedLastSeq) {
          throw new InferenceUIError(
            'REVISION_CONFLICT',
            `Graph "${graph.id}" revision ${graph.revision} is behind stored seq ${storedLastSeq}`,
          );
        }

        // Verify stored prefix matches graph's prefix before appending delta events.
        for (let seq = 1; seq <= storedLastSeq; seq += 1) {
          const stored = selectEventAtSeqStmt.get(graph.id, seq);
          const graphEvent = graph.events[seq - 1];
          if (!stored || !graphEvent) {
            throw new InferenceUIError(
              'INTEGRITY_ERROR',
              `Missing stored or graph event at seq ${seq}`,
            );
          }
          const decoded = decodeEventRow(stored, graph.id);
          if (sha256Hex(canonicalJson(decoded)) !== sha256Hex(canonicalJson(graphEvent))) {
            throw new InferenceUIError(
              'INTEGRITY_ERROR',
              `Event history divergence at graph "${graph.id}" seq ${seq}`,
            );
          }
        }

        const deltaEvents = graph.events.slice(storedLastSeq);
        const result = appendEventsRaw(graph.id, deltaEvents, {
          expectedLastSeq: storedLastSeq,
          title: graph.title,
          stateChecksum,
        });

        if (deltaEvents.length === 0 && existingRow) {
          upsertGraphStmt.run(
            graph.id,
            graph.title,
            graph.schemaVersion,
            storedLastSeq,
            graph.updatedAt,
            stateChecksum,
          );
        }

        if (options?.saveCheckpoint) {
          if (Buffer.byteLength(serialized, 'utf8') > MAX_PAYLOAD_BYTES) {
            throw new InferenceUIError(
              'VALIDATION_ERROR',
              'Serialized checkpoint exceeds 2 MiB limit',
            );
          }
          upsertCheckpointStmt.run(
            graph.id,
            graph.revision,
            stateChecksum,
            graph.updatedAt,
            serialized,
          );
        }

        return result;
      });
    },

    loadEvents(graphId, afterSeq = 0) {
      assertOpen();
      assertNonEmptyString(graphId, 'graphId');
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'afterSeq must be a non-negative safe integer',
        );
      }
      const rows = selectEventsAfterStmt.all(graphId, afterSeq);
      const events: InteractionEvent[] = [];
      let expectedSeq = afterSeq + 1;
      for (const row of rows) {
        const evt = decodeEventRow(row, graphId);
        if (evt.seq !== expectedSeq) {
          throw new InferenceUIError(
            'INTEGRITY_ERROR',
            `Event sequence gap in SQLite store: expected ${expectedSeq}, got ${evt.seq}`,
          );
        }
        events.push(evt);
        expectedSeq += 1;
      }
      return events;
    },

    appendUniverseEvents(events, expectedLastSeq) {
      return withTransaction(() => appendUniverseEventsRaw(events, expectedLastSeq));
    },

    loadUniverseEvents() {
      return loadUniverseEventsRaw();
    },

    loadGraph(graphId, options) {
      assertOpen();
      assertNonEmptyString(graphId, 'graphId');
      const graphRow = selectGraphStmt.get(graphId);
      if (!graphRow) {
        return null;
      }
      const events = this.loadEvents(graphId, 0);
      if (events.length === 0) {
        throw new InferenceUIError(
          'INTEGRITY_ERROR',
          `Graph "${graphId}" exists without any stored events`,
        );
      }
      const replayed = replayEvents(events);
      const storedLastSeq = Number(graphRow.last_seq);
      if (replayed.revision !== storedLastSeq) {
        throw new InferenceUIError(
          'INTEGRITY_ERROR',
          `Replayed revision ${replayed.revision} does not match stored last_seq ${storedLastSeq}`,
        );
      }

      if (options?.verifyReplay !== false) {
        const checkpointRow = selectCheckpointAtStmt.get(graphId, storedLastSeq);
        if (checkpointRow) {
          if (
            typeof checkpointRow.payload !== 'string' ||
            typeof checkpointRow.checksum !== 'string'
          ) {
            throw new InferenceUIError('INTEGRITY_ERROR', 'Malformed SQLite checkpoint row');
          }
          const checkpointGraph = restoreGraph(checkpointRow.payload, {
            verifyReplay: false,
          });
          if (canonicalJson(checkpointGraph) !== canonicalJson(replayed)) {
            throw new InferenceUIError(
              'INTEGRITY_ERROR',
              `Checkpoint at seq ${storedLastSeq} diverges from deterministic event replay`,
            );
          }
          if (sha256Hex(canonicalJson(checkpointGraph)) !== checkpointRow.checksum) {
            throw new InferenceUIError(
              'INTEGRITY_ERROR',
              `Checkpoint checksum mismatch at seq ${storedLastSeq}`,
            );
          }
        }
      }

      return replayed;
    },

    listGraphs() {
      assertOpen();
      const rows = listGraphsStmt.all();
      return rows.map((row) => ({
        graphId: String(row.graph_id),
        title: String(row.title),
        schemaVersion: String(row.schema_version),
        lastSeq: Number(row.last_seq),
        updatedAt: String(row.updated_at),
        stateChecksum: String(row.state_checksum),
      }));
    },

    attachRuntime(runtime, options) {
      assertOpen();
      const checkpointEvery = options?.checkpointEvery ?? 0;
      if (!Number.isSafeInteger(checkpointEvery) || checkpointEvery < 0) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'checkpointEvery must be a non-negative safe integer',
        );
      }

      const initial = runtime.getState();
      this.saveGraph(initial, {
        saveCheckpoint: checkpointEvery > 0,
      });

      return runtime.subscribe((event, graph) => {
        const saveCheckpoint =
          checkpointEvery > 0 && event.seq % checkpointEvery === 0;
        const stateChecksum = sha256Hex(canonicalJson(graph));

        withTransaction(() => {
          appendEventsRaw(graph.id, [event], {
            expectedLastSeq: event.seq - 1,
            title: graph.title,
            stateChecksum,
          });
          options?.afterAppend?.(event, graph);
          if (saveCheckpoint) {
            const serialized = serializeGraph(graph);
            upsertCheckpointStmt.run(
              graph.id,
              graph.revision,
              stateChecksum,
              graph.updatedAt,
              serialized,
            );
          }
        });
      });
    },

    transaction<T>(fn: () => T): T {
      return withTransaction(fn);
    },

    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
