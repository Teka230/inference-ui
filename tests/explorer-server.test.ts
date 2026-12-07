import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  InferenceUIError,
  InteractionRuntime,
  createExplorerServer,
  type ExplorerAsset,
  type RunDispatcher,
} from '../src/index.ts';
import { createSimulatedDispatcher } from '../examples/support/simulated-dispatcher.ts';

const read = (name: string) =>
  readFileSync(new URL(`../explorer/${name}`, import.meta.url), 'utf8');

const assets: Record<string, ExplorerAsset> = {
  '/': { body: read('index.html'), contentType: 'text/html; charset=utf-8' },
  '/app.js': { body: read('app.js'), contentType: 'text/javascript; charset=utf-8' },
  '/style.css': { body: read('style.css'), contentType: 'text/css; charset=utf-8' },
};

const user = { kind: 'user' as const, id: 'tester' };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(probe: () => Promise<T | null | undefined | false>, ms = 4000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await sleep(15);
  }
}

async function startExplorer(options: { dispatcher?: (rt: InteractionRuntime) => RunDispatcher } = {}) {
  const runtime = InteractionRuntime.create({
    title: 'Explorer gateway fixture',
    goal: 'Exercise the gateway over HTTP',
    actor: user,
  });
  const explorer = createExplorerServer({
    runtime,
    assets,
    ...(options.dispatcher ? { runDispatcher: options.dispatcher(runtime) } : {}),
    mode: 'test',
  });
  const port = await explorer.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const call = async (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const init: RequestInit = { method, headers: { ...headers } };
    if (method === 'POST') {
      Object.assign(init.headers as Record<string, string>, {
        origin: base,
        'x-iui-explorer': '1',
        'content-type': 'application/json',
        ...headers,
      });
      init.body = JSON.stringify(body ?? {});
    }
    const res = await fetch(base + path, init);
    const text = await res.text();
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data, headers: res.headers };
  };
  return { runtime, explorer, base, call };
}

test('gateway enforces loopback same-origin policy, CSP, body limits and content type', async () => {
  const { explorer, base, call } = await startExplorer();
  try {
    const page = await call('GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');

    assert.equal((await call('GET', '/api/projection', undefined, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await call('GET', '/api/projection', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);

    const raw = (extra: Record<string, string>, body = '{}') =>
      fetch(`${base}/api/branches`, { method: 'POST', headers: extra, body });
    assert.equal((await raw({ 'content-type': 'application/json' })).status, 403);
    assert.equal(
      (await raw({ origin: 'https://evil.example', 'x-iui-explorer': '1', 'content-type': 'application/json' })).status,
      403,
    );
    assert.equal((await raw({ origin: base, 'x-iui-explorer': '1', 'content-type': 'text/plain' })).status, 415);
    assert.equal(
      (await raw({ origin: base, 'x-iui-explorer': '1', 'content-type': 'application/json' }, '{not json')).status,
      400,
    );
    const big = JSON.stringify({ name: 'x'.repeat(70000) });
    assert.equal(
      (await raw({ origin: base, 'x-iui-explorer': '1', 'content-type': 'application/json' }, big)).status,
      413,
    );

    assert.equal((await call('GET', '/api/unknown')).status, 404);
    assert.equal((await call('POST', '/api/branches/none/runs', { prompt: 'x' })).status, 501);
  } finally {
    await explorer.close();
  }
});

test('gateway command cycle: fork, local surface edit without inference, OCC, convergence, provenance, replay', async () => {
  const { runtime, explorer, call } = await startExplorer();
  try {
    const projection0 = (await call('GET', '/api/projection')).data;
    const rootId = projection0.nodes[0].id;

    const forkA = await call('POST', '/api/branches', { name: 'alpha', fromNodeId: rootId });
    const forkB = await call('POST', '/api/branches', { name: 'beta', fromNodeId: rootId });
    assert.equal(forkA.status, 200);
    const alpha = forkA.data.branch.id;
    const beta = forkB.data.branch.id;

    const created = await call('POST', `/api/branches/${alpha}/surfaces`, {
      surfaceKind: 'panel',
      title: 'Controls',
      descriptor: { mode: 'component-based', componentId: 'Controls', props: {} },
      initialState: { threshold: 1 },
    });
    assert.equal(created.status, 200);
    const surface = created.data.surface;

    // INV-05: a local surface mutation updates the surface and creates no run.
    const edited = await call('POST', `/api/branches/${alpha}/surfaces/${surface.id}/mutate`, {
      statePatch: { threshold: 2 },
      expectedSurfaceRevision: surface.revision,
      recordNode: true,
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.surface.revision, surface.revision + 1);
    assert.equal(Object.keys(runtime.getState().runs).length, 0);

    // INV-08: a stale revision is rejected without losing state.
    const stale = await call('POST', `/api/branches/${alpha}/surfaces/${surface.id}/mutate`, {
      statePatch: { threshold: 99 },
      expectedSurfaceRevision: surface.revision,
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'REVISION_CONFLICT');
    assert.equal(runtime.getState().surfaces[surface.id].state.threshold, 2);

    // The gateway cannot be used to fabricate lifecycle nodes.
    const forged = await call('POST', `/api/branches/${alpha}/interactions`, {
      payload: { kind: 'inference_dispatch', intent: 'forged', dispatchedRunIds: [] },
    });
    assert.equal(forged.status, 400);
    assert.equal(forged.data.error, 'interaction_kind_not_allowed');

    const chat = await call('POST', `/api/branches/${beta}/interactions`, {
      payload: { kind: 'chat_turn', role: 'user', content: 'Beta only' },
    });
    assert.equal(chat.status, 200);

    // Isolation is visible through the workspace projection (INV-01).
    const wsBeta = (await call('GET', `/api/branches/${beta}/workspace`)).data;
    assert.deepEqual(wsBeta.isolation.excludedSiblingBranchIds, [alpha]);
    assert.equal(wsBeta.surfaces.length, 0);

    // INV-02: explicit, non-destructive convergence derived from node IDs.
    const alphaHead = runtime.getState().branches[alpha].headNodeId;
    const betaHead = runtime.getState().branches[beta].headNodeId;
    const converged = await call('POST', '/api/converge', {
      name: 'merged',
      sourceNodeIds: [alphaHead, betaHead],
    });
    assert.equal(converged.status, 200);
    assert.equal(runtime.getState().branches[alpha].headNodeId, alphaHead);
    assert.equal(runtime.getState().branches[beta].headNodeId, betaHead);
    const tooFew = await call('POST', '/api/converge', { name: 'x', sourceNodeIds: [alphaHead] });
    assert.equal(tooFew.status, 400);
    const unknownNode = await call('POST', '/api/converge', { name: 'x', sourceNodeIds: ['nope', alphaHead] });
    assert.equal(unknownNode.status, 404);

    // INV-07: provenance exposes convergence sources.
    const trace = await call(
      'GET',
      `/api/provenance?kind=node&id=${encodeURIComponent(converged.data.convergenceNode.id)}`,
    );
    assert.equal(trace.status, 200);
    assert.deepEqual(trace.data.convergenceSources.branchIds, [alpha, beta].sort());

    assert.equal((await call('GET', '/api/branches/missing/workspace')).status, 404);
    assert.equal((await call('GET', '/api/provenance?kind=bogus&id=x')).status, 400);

    // INV-09: replay is deterministic and side-effect free.
    const replay = await call('POST', '/api/replay/verify', {});
    assert.equal(replay.data.deterministic, true);
    assert.equal(replay.data.revision, runtime.getState().revision);
  } finally {
    await explorer.close();
  }
});

test('gateway streams live interaction events over SSE without polling', async () => {
  const { explorer, base, call } = await startExplorer();
  const controller = new AbortController();
  try {
    const res = await fetch(`${base}/api/events`, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 3000;
      while (!received.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`SSE did not deliver "${needle}"`);
        const { value, done } = await reader.read();
        if (done) break;
        received += decoder.decode(value, { stream: true });
      }
    };
    await readUntil('event: hello');

    const rootId = (await call('GET', '/api/projection')).data.nodes[0].id;
    await call('POST', '/api/branches', { name: 'live', fromNodeId: rootId });
    await readUntil('event: interaction');
    assert.match(received, /"kind":"branch_created"/);
  } finally {
    controller.abort();
    await explorer.close();
  }
});

test('INV-06 through the gateway: editing a surface mid-run makes the late run update fail without corrupting it', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let outcome: string | null = null;

  const { runtime, explorer, call } = await startExplorer({
    dispatcher: (rt) => ({
      async start({ branchId, targetSurfaceId }) {
        const runId = 'gated-run';
        rt.registerInferenceRun({
          branchId,
          runId,
          executionId: 'gated-exec',
          targetSurfaceId,
          actor: { kind: 'runtime', id: 'gated' },
        });
        void (async () => {
          rt.applyRunEvent({ runId, executionSeq: 1, status: 'authorizing', actor: { kind: 'runtime', id: 'gated' } });
          rt.applyRunEvent({ runId, executionSeq: 2, status: 'running', actor: { kind: 'runtime', id: 'gated' } });
          await gate;
          try {
            rt.mutateSurface({
              branchId,
              surfaceId: targetSurfaceId!,
              sourceRunId: runId,
              statePatch: { text: 'LATE-OVERWRITE' },
              actor: { kind: 'runtime', id: 'gated' },
            });
            outcome = 'applied';
          } catch (err) {
            outcome = err instanceof InferenceUIError ? err.code : 'unexpected';
          }
        })();
        return { runId };
      },
    }),
  });
  try {
    const rootId = (await call('GET', '/api/projection')).data.nodes[0].id;
    const branchId = (await call('POST', '/api/branches', { name: 'run-branch', fromNodeId: rootId })).data.branch.id;
    const surface = (
      await call('POST', `/api/branches/${branchId}/surfaces`, {
        surfaceKind: 'out',
        title: 'Output',
        descriptor: { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { blocks: [] } },
        initialState: { text: 'original' },
      })
    ).data.surface;

    const started = await call('POST', `/api/branches/${branchId}/runs`, {
      prompt: 'go',
      targetSurfaceId: surface.id,
    });
    assert.equal(started.status, 202);

    const edit = await call('POST', `/api/branches/${branchId}/surfaces/${surface.id}/mutate`, {
      statePatch: { text: 'user edit' },
      expectedSurfaceRevision: surface.revision,
    });
    assert.equal(edit.status, 200);

    release();
    await waitFor(async () => outcome);
    assert.equal(outcome, 'STALE_SURFACE_UPDATE');
    assert.equal(runtime.getState().surfaces[surface.id].state.text, 'user edit');
  } finally {
    release();
    await explorer.close();
  }
});

test('simulated dispatcher drives a full run through the gateway: approval gate, artifact, surface streaming', async () => {
  const { runtime, explorer, call } = await startExplorer({
    dispatcher: (rt) => createSimulatedDispatcher(rt, { stepMs: 3, answer: 'alpha beta gamma delta' }),
  });
  try {
    const rootId = (await call('GET', '/api/projection')).data.nodes[0].id;
    const branchId = (await call('POST', '/api/branches', { name: 'sim', fromNodeId: rootId })).data.branch.id;
    const surface = (
      await call('POST', `/api/branches/${branchId}/surfaces`, {
        surfaceKind: 'out',
        title: 'Streamed output',
        descriptor: { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { blocks: [] } },
        initialState: { text: '' },
      })
    ).data.surface;

    const caps = (await call('GET', '/api/capabilities')).data;
    assert.deepEqual({ runs: caps.runs, approvals: caps.approvals }, { runs: true, approvals: true });

    const started = await call('POST', `/api/branches/${branchId}/runs`, {
      prompt: 'please approve before publishing',
      targetSurfaceId: surface.id,
    });
    assert.equal(started.status, 202);
    const runId = started.data.runId as string;

    const waiting = await waitFor(async () => {
      const ws = (await call('GET', `/api/branches/${branchId}/workspace`)).data;
      return ws.runs.find((r: any) => r.id === runId && r.status === 'awaiting_approval');
    });
    // The run stays paused until the decision is actually applied by the connector side.
    assert.equal(waiting.pendingApproval.id, `apr-${runId}`);

    const wrong = await call('POST', `/api/runs/${runId}/approval`, { approvalId: 'wrong', decision: 'approve' });
    assert.equal(wrong.status, 409);
    const bad = await call('POST', `/api/runs/${runId}/approval`, { approvalId: waiting.pendingApproval.id, decision: 'maybe' });
    assert.equal(bad.status, 400);
    const missing = await call('POST', '/api/runs/not-a-run/approval', { approvalId: 'x', decision: 'approve' });
    assert.equal(missing.status, 404);

    const ok = await call('POST', `/api/runs/${runId}/approval`, {
      approvalId: waiting.pendingApproval.id,
      decision: 'approve',
    });
    assert.equal(ok.status, 200);

    const finished = await waitFor(async () => {
      const ws = (await call('GET', `/api/branches/${branchId}/workspace`)).data;
      return ws.runs.find((r: any) => r.id === runId && r.status === 'completed') ? ws : null;
    });
    assert.equal(finished.artifacts.length, 1);
    assert.match(finished.artifacts[0].sha256, /^[a-f0-9]{64}$/);
    assert.equal(runtime.getState().surfaces[surface.id].state.text, 'alpha beta gamma delta');
    assert.equal(runtime.getState().runs[runId].outputText, 'alpha beta gamma delta');
  } finally {
    await explorer.close();
  }
});

test('Explorer client is static, same-origin and free of unsafe DOM/JS sinks', () => {
  const html = assets['/'].body;
  const js = assets['/app.js'].body.replace('http://www.w3.org/2000/svg', 'SVG_NAMESPACE');
  for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'localStorage', 'sessionStorage']) {
    assert.ok(!js.includes(sink), `app.js must not use ${sink}`);
  }
  assert.ok(!/https?:\/\//.test(js), 'app.js must not reference external URLs');
  assert.ok(!/https?:\/\//.test(assets['/style.css'].body), 'style.css must not reference external URLs');
  assert.ok(!/https?:\/\//.test(html), 'index.html must not reference external URLs');
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), 'index.html must not contain inline scripts');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'index.html must not contain inline event handlers');
});

test('simulated run keeps a local edit made during approval and continues without overwriting it', async () => {
  const { runtime, explorer, call } = await startExplorer({
    dispatcher: (rt) => createSimulatedDispatcher(rt, { stepMs: 5, answer: 'alpha beta gamma delta' }),
  });
  try {
    const rootId = (await call('GET', '/api/projection')).data.nodes[0].id;
    const branchId = (await call('POST', '/api/branches', { name: 'edit-during-approval', fromNodeId: rootId })).data.branch.id;
    const surface = (await call('POST', `/api/branches/${branchId}/surfaces`, {
      surfaceKind: 'out', title: 'Summary',
      descriptor: { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { blocks: [] } },
      initialState: { text: '' },
    })).data.surface;
    const run = (await call('POST', `/api/branches/${branchId}/runs`, {
      prompt: 'approve', targetSurfaceId: surface.id,
    })).data.runId;
    const paused = await waitFor(async () => {
      const ws = (await call('GET', `/api/branches/${branchId}/workspace`)).data;
      return ws.runs.find((r: any) => r.id === run && r.status === 'awaiting_approval') ? ws : null;
    });
    const current = paused.surfaces.find((s: any) => s.id === surface.id);
    assert.equal(current.state.text, 'alpha beta');
    const edit = await call('POST', `/api/branches/${branchId}/surfaces/${surface.id}/mutate`, {
      statePatch: { text: 'user edit' }, expectedSurfaceRevision: current.revision, recordNode: true,
    });
    assert.equal(edit.status, 200);
    const decision = await call('POST', `/api/runs/${run}/approval`, {
      approvalId: `apr-${run}`, decision: 'approve',
    });
    assert.equal(decision.status, 200);
    await waitFor(async () => runtime.getState().runs[run].status === 'completed');
    assert.equal(runtime.getState().surfaces[surface.id].state.text, 'user edit');
    assert.equal(runtime.getState().runs[run].outputText, 'alpha beta gamma delta');
  } finally {
    await explorer.close();
  }
});

test('interactive workspace projects two isolated branches from one graph revision and rejects invalid pin lists', async () => {
  const { runtime, explorer, call } = await startExplorer();
  try {
    const rootId = runtime.getState().rootNodeId;
    const a = (await call('POST', '/api/branches', { name: 'A', fromNodeId: rootId })).data.branch.id;
    const b = (await call('POST', '/api/branches', { name: 'B', fromNodeId: rootId })).data.branch.id;
    await call('POST', `/api/branches/${a}/interactions`, { payload: { kind: 'chat_turn', role: 'user', content: 'alpha-only' } });
    await call('POST', `/api/branches/${b}/interactions`, { payload: { kind: 'chat_turn', role: 'user', content: 'beta-only' } });
    const before = runtime.getState().revision;
    const defaultView = await call('GET', '/api/workspace');
    assert.equal(defaultView.status, 200);
    assert.deepEqual(defaultView.data.panels.map((p: any) => p.workspace.lane.branchId), [a, b]);
    const result = await call('GET', `/api/workspace?branch=${b}&branch=${a}`);
    assert.equal(result.status, 200);
    const view = result.data;
    assert.equal(view.schemaVersion, 'interactive-workspace/v1');
    assert.equal(view.graphRevision, before);
    assert.equal(view.projection.revision, before);
    assert.deepEqual(view.panels.map((p: any) => p.workspace.graphRevision), [before, before]);
    assert.deepEqual(view.panels.map((p: any) => p.workspace.lane.branchId), [b, a]);
    assert.deepEqual(view.panels.map((p: any) => p.turns.map((t: any) => t.content)), [['beta-only'], ['alpha-only']]);
    assert.ok(view.panels[0].workspace.isolation.excludedSiblingBranchIds.includes(a));
    assert.ok(view.panels[1].workspace.isolation.excludedSiblingBranchIds.includes(b));
    assert.equal(runtime.getState().revision, before);
    assert.equal((await call('GET', `/api/workspace?branch=${a}&branch=${a}`)).status, 400);
    assert.equal((await call('GET', '/api/workspace?branch=1&branch=2&branch=3&branch=4&branch=5')).status, 400);
    assert.equal((await call('GET', '/api/workspace?branch=unknown')).status, 404);
    assert.equal((await call('GET', '/api/workspace?branch=')).status, 400);
    assert.equal((await call('GET', '/api/workspace', undefined, { origin: 'https://evil.example' })).status, 403);
  } finally { await explorer.close(); }
});

test('interactive workspace observes independent live runs, local edits and explicit convergence', async () => {
  const { runtime, explorer, call } = await startExplorer({
    dispatcher: (rt) => createSimulatedDispatcher(rt, { stepMs: 5, answer: 'one two three four' }),
  });
  try {
    const rootId = runtime.getState().rootNodeId;
    const a = (await call('POST', '/api/branches', { name: 'A', fromNodeId: rootId })).data.branch.id;
    const b = (await call('POST', '/api/branches', { name: 'B', fromNodeId: rootId })).data.branch.id;
    const create = async (branchId: string) => (await call('POST', `/api/branches/${branchId}/surfaces`, {
      surfaceKind: 'out', title: 'Summary',
      descriptor: { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { blocks: [] } },
      initialState: { text: '' },
    })).data.surface;
    const sa = await create(a), sb = await create(b);
    const started = await Promise.all([
      call('POST', `/api/branches/${a}/runs`, { prompt: 'approve', targetSurfaceId: sa.id }),
      call('POST', `/api/branches/${b}/runs`, { prompt: 'other branch', targetSurfaceId: sb.id }),
    ]);
    assert.deepEqual(started.map((r) => r.status), [202, 202]);
    const [ra, rb] = started.map((r) => r.data.runId);
    const getView = async () => (await call('GET', `/api/workspace?branch=${a}&branch=${b}`)).data;
    const view = await waitFor(async () => {
      const v = await getView();
      return v.panels[0].workspace.runs[0]?.status === 'awaiting_approval' &&
        v.panels[1].workspace.runs[0]?.status === 'completed' ? v : null;
    });
    assert.equal(view.panels[0].workspace.runs[0].id, ra);
    assert.equal(view.panels[1].workspace.runs[0].id, rb);
    assert.deepEqual(view.panels[0].workspace.artifacts, []);
    assert.equal(view.panels[1].workspace.artifacts.length, 1);
    const local = await call('POST', `/api/branches/${a}/surfaces/${sa.id}/mutate`, {
      statePatch: { text: 'A manual edit' }, expectedSurfaceRevision: view.panels[0].workspace.surfaces[0].revision,
    });
    assert.equal(local.status, 200);
    assert.equal((await call('POST', `/api/runs/${ra}/approval`, { approvalId: `apr-${ra}`, decision: 'approve' })).status, 200);
    const completed = await waitFor(async () => {
      const v = await getView();
      return v.panels[0].workspace.runs[0].status === 'completed' ? v : null;
    });
    const heads = completed.panels.map((p: any) => p.workspace.lane.headNodeId);
    assert.equal(completed.panels[0].workspace.surfaces[0].state.text, 'A manual edit');
    assert.equal(completed.panels[1].workspace.surfaces[0].state.text, 'one two three four');
    const joined = await call('POST', '/api/converge', { name: 'Compare', sourceNodeIds: heads, strategy: 'comparison' });
    assert.equal(joined.status, 200);
    const final = runtime.getState();
    assert.ok(final.branches[joined.data.targetBranch.id]);
    assert.equal(final.branches[a].headNodeId, heads[0]);
    assert.equal(final.branches[b].headNodeId, heads[1]);
    assert.equal((await call('POST', '/api/replay/verify')).data.deterministic, true);
  } finally { await explorer.close(); }
});

test('interactive surface actions are schema-bound, revision-guarded and explicit', async () => {
  const dispatched: Parameters<RunDispatcher['start']>[0][] = [];
  const { runtime, explorer, call } = await startExplorer({ dispatcher: (rt) => {
    const simulator = createSimulatedDispatcher(rt, { stepMs: 5 });
    return { ...simulator, start(input) { dispatched.push(input); return simulator.start(input); } };
  } });
  try {
    const root = runtime.getState().rootNodeId;
    const alpha = (await call('POST', '/api/branches', { name: 'A', fromNodeId: root })).data.branch.id;
    const beta = (await call('POST', '/api/branches', { name: 'B', fromNodeId: root })).data.branch.id;
    const descriptor = { mode: 'declarative', dialect: 'iui-declarative/v1', spec: {
      fields: { text: { type: 'text', maxLength: 16000 }, n: { type: 'number', min: 0, max: 10 },
        privateNote: { type: 'text', maxLength: 50 } },
      components: [
        { id: 'edit', type: 'input', label: 'Number', key: 'n' },
        { id: 'reset', type: 'button', label: 'Reset', action: { kind: 'set', key: 'n', value: 0 } },
        { id: 'generate', type: 'button', label: 'Generate', action: { kind: 'infer', prompt: 'approve summary', contextKeys: ['n'], target: 'self' } },
      ],
    } };
    const initialState = { text: '', n: 1, privateNote: 'not for dispatch' };
    const createPath = `/api/branches/${alpha}/surfaces`;
    const create = (d: unknown, s: unknown) => call('POST', createPath, { surfaceKind: 'panel', title: 'Interactive', descriptor: d, initialState: s });
    assert.equal((await create(descriptor, { ...initialState, n: '1' })).status, 400);
    assert.equal((await create({ ...descriptor, spec: { ...descriptor.spec, components: [{ id: 'bad', type: 'script', code: 'x' }] } }, initialState)).status, 400);
    const created = await create(descriptor, initialState);
    assert.equal(created.status, 200);
    const { id, revision } = created.data.surface;
    const path = `${createPath}/${id}/actions`;
    const action = (componentId: string, expectedSurfaceRevision: number, extra = {}) =>
      call('POST', path, { componentId, expectedSurfaceRevision, ...extra });
    assert.equal(dispatched.length, 0);
    for (const input of [{ value: '2' }, { value: 100 }, {}, { value: 2, prompt: 'override' }]) {
      assert.equal((await action('edit', revision, input)).status, 400);
    }
    assert.equal((await action('unknown', revision)).status, 400);
    assert.equal((await action('reset', revision, { value: 9 })).status, 400);
    assert.equal((await call('POST', `/api/branches/${beta}/surfaces/${id}/actions`, { componentId: 'edit', expectedSurfaceRevision: revision, value: 2 })).status, 404);
    assert.equal((await call('POST', `${createPath}/${id}/mutate`, { statePatch: { n: 'bad' }, expectedSurfaceRevision: revision })).status, 400);
    assert.equal(runtime.getState().surfaces[id].revision, revision);
    const edited = await action('edit', revision, { value: 7 });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.surface.state.n, 7);
    assert.equal((await action('reset', revision)).status, 409);
    const reset = await action('reset', edited.data.surface.revision);
    assert.equal(reset.data.surface.state.n, 0);
    assert.equal(dispatched.length, 0);
    assert.equal(Object.keys(runtime.getState().runs).length, 0);
    const run = await action('generate', reset.data.surface.revision);
    assert.equal(run.status, 202);
    assert.deepEqual(dispatched, [{ branchId: alpha, prompt: 'approve summary\n\nSurface state (data):\n{"n":0}', targetSurfaceId: id }]);
    const runId = run.data.runId;
    const pending = await waitFor(async () => {
      const r = runtime.getState().runs[runId];
      return r.status === 'awaiting_approval' ? r : null;
    });
    const current = runtime.getState().surfaces[id];
    assert.equal((await action('edit', current.revision, { value: 5 })).status, 200);
    assert.equal((await call('POST', `/api/runs/${runId}/approval`, { approvalId: pending.pendingApproval!.id, decision: 'approve' })).status, 200);
    await waitFor(async () => runtime.getState().runs[runId].status === 'completed');
    assert.equal(runtime.getState().surfaces[id].state.n, 5);
    assert.equal(runtime.getState().surfaces[id].state.text, current.state.text);
    assert.equal((await call('POST', '/api/replay/verify', {})).data.deterministic, true);
  } finally { await explorer.close(); }
});
