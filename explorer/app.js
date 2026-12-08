'use strict';
/* Inference UI Explorer client. DOM is built only with createElement and text nodes; no HTML string injection and no dynamic code evaluation. */

const SVG_NS = 'http://www.w3.org/2000/svg';
const X_GUTTER = 150;
const Y_PAD = 28;
const NODE_W = 132;
const NODE_H = 46;

const state = {
  projection: null,
  workspace: null,
  branchId: null,
  nodeId: null,
  marked: new Set(),
  caps: { mode: 'headless', runs: false, approvals: false },
  tab: 'surfaces',
  inspect: null,
  replay: null,
  pendingRender: false,
  focusNodeAfterRefresh: null,
  universe: null,
};

const $ = (id) => document.getElementById(id);

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === false || value == null) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'value') node.value = value;
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svgEl(tag, attrs, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, String(value));
  for (const child of children.flat()) {
    if (child == null) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const safeClass = (s) => String(s).replace(/[^a-z_]/g, '');
const short = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

function nearestNodeInDirection(node, key) {
  const vectors = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const vector = vectors[key];
  if (!vector || !state.projection) return null;
  let nearest = null;
  let nearestScore = Infinity;
  for (const candidate of state.projection.nodes) {
    if (candidate.id === node.id) continue;
    const dx = candidate.position.x - node.position.x;
    const dy = candidate.position.y - node.position.y;
    const primary = dx * vector[0] + dy * vector[1];
    if (primary <= 0) continue;
    const secondary = Math.abs(dx * vector[1] - dy * vector[0]);
    const score = primary + secondary * 2;
    if (score < nearestScore) {
      nearest = candidate;
      nearestScore = score;
    }
  }
  return nearest;
}

function focusDagNode(nodeId) {
  const nodes = [...$('dag').querySelectorAll('[data-node-id]')];
  nodes.find((node) => node.getAttribute('data-node-id') === nodeId)?.focus();
}

function selectDagNode(node, restoreFocus = false) {
  state.nodeId = node.id;
  state.branchId = node.branchId;
  state.focusNodeAfterRefresh = restoreFocus ? node.id : null;
  inspect('node', node.id);
  refresh();
}

async function api(method, path, body) {
  const init = { method, headers: { accept: 'application/json' } };
  if (method === 'POST') {
    init.headers['content-type'] = 'application/json';
    init.headers['x-iui-explorer'] = '1';
    init.body = JSON.stringify(body || {});
  }
  const res = await fetch(path, init);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error((data && data.message) || `HTTP ${res.status}`);
    err.code = (data && data.error) || `http_${res.status}`;
    throw err;
  }
  return data;
}

function showError(err) {
  const banner = $('error-banner');
  if (!err) {
    banner.hidden = true;
    banner.textContent = '';
    return;
  }
  banner.hidden = false;
  banner.textContent = `${err.code || 'error'}: ${err.message}`;
}

async function act(fn) {
  try {
    showError(null);
    await fn();
  } catch (err) {
    showError(err);
  }
  await refresh();
}

function parseValue(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/* ---------- data loading ---------- */

let refreshSequence = 0;
async function refresh() {
  const sequence = ++refreshSequence;
  try {
    const projection = await api('GET', '/api/projection');
    if (sequence !== refreshSequence) return;
    const branchId = state.branchId && projection.lanes.some((l) => l.branchId === state.branchId)
      ? state.branchId
      : (projection.lanes[0]?.branchId ?? null);
    const workspace = branchId
      ? await api('GET', `/api/branches/${encodeURIComponent(branchId)}/workspace`)
      : null;
    const universe = state.caps.universe ? await api('GET', '/api/universe') : null;
    if (sequence !== refreshSequence) return;
    state.projection = projection;
    state.branchId = branchId;
    state.workspace = workspace;
    state.universe = universe;
    renderAll();
    if (state.focusNodeAfterRefresh) {
      focusDagNode(state.focusNodeAfterRefresh);
      state.focusNodeAfterRefresh = null;
    }
  } catch (err) {
    if (sequence === refreshSequence) showError(err);
  }
}

function isEditing() {
  const a = document.activeElement;
  return !!a && $('workspace').contains(a) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName);
}

function renderAll() {
  renderTopbar();
  renderDag();
  renderNodeActions();
  if (isEditing()) {
    state.pendingRender = true;
  } else {
    renderWorkspace();
  }
  renderInspector();
  renderUniverse();
}

/* ---------- top bar ---------- */

function renderTopbar() {
  const p = state.projection;
  if (!p) return;
  $('graph-title').textContent = p.title;
  $('revision').textContent = `rev ${p.revision}`;
  const mode = $('mode-badge');
  mode.textContent = `${state.caps.mode}${state.caps.runs ? ' · runs on' : ' · runs off'}`;
}

/* ---------- DAG ---------- */

function renderDag() {
  const p = state.projection;
  const svg = $('dag');
  svg.replaceChildren();
  if (!p) return;
  const maxDepth = p.nodes.reduce((m, n) => Math.max(m, n.depth), 0);
  const width = X_GUTTER + (maxDepth + 1) * 170 + 40;
  const height = p.lanes.length * 110 + Y_PAD;
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

  const pos = new Map();
  for (const n of p.nodes) {
    pos.set(n.id, { x: X_GUTTER + n.position.x, y: Y_PAD + n.position.y });
  }

  for (const lane of p.lanes) {
    const y = Y_PAD + lane.laneIndex * 110 - 30;
    const selected = lane.branchId === state.branchId;
    const bg = svgEl('rect', {
      x: 4, y, width: width - 8, height: 96, rx: 8,
      class: `lane-bg${selected ? ' selected' : ''}`,
    });
    const label = svgEl('text', {
      x: 12, y: y + 22, class: 'lane-label', role: 'button',
      tabindex: selected ? 0 : -1, 'aria-label': `Select branch ${lane.name}`,
    },
      `${short(lane.name, 16)} · ${lane.status}`);
    const select = () => { state.branchId = lane.branchId; refresh(); };
    bg.addEventListener('click', select);
    label.addEventListener('click', select);
    label.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      select();
    });
    svg.append(bg, label);
  }

  for (const e of p.edges) {
    const a = pos.get(e.source);
    const b = pos.get(e.target);
    if (!a || !b) continue;
    const x1 = a.x + NODE_W / 2 + 4;
    const x2 = b.x - NODE_W / 2 - 4;
    const mid = (x1 + x2) / 2;
    svg.append(svgEl('path', {
      d: `M ${x1} ${a.y} C ${mid} ${a.y}, ${mid} ${b.y}, ${x2} ${b.y}`,
      class: `edge ${safeClass(e.kind)}${e.causal ? '' : ' noncausal'}`,
    }));
  }

  for (const n of p.nodes) {
    const at = pos.get(n.id);
    const classes = ['node', `kind-${safeClass(n.kind)}`];
    if (n.headOfBranchIds.length) classes.push('head');
    if (n.id === state.nodeId) classes.push('selected');
    if (state.marked.has(n.id)) classes.push('marked');
    const g = svgEl('g', {
      class: classes.join(' '), transform: `translate(${at.x - NODE_W / 2}, ${at.y - NODE_H / 2})`,
      role: 'button', tabindex: state.nodeId ? (state.nodeId === n.id ? 0 : -1) : (p.nodes[0]?.id === n.id ? 0 : -1),
      'aria-label': `${n.label}: ${n.summary}`, 'data-node-id': n.id,
      'aria-keyshortcuts': 'ArrowLeft ArrowRight ArrowUp ArrowDown Enter Space',
    });
    g.append(
      svgEl('rect', { width: NODE_W, height: NODE_H }),
      svgEl('text', { x: 8, y: 17 }, short(n.label, 20)),
      svgEl('text', { x: 8, y: 33 }, short(n.summary, 24)),
      svgEl('title', {}, `${n.id}\n${n.summary}`),
    );
    g.addEventListener('click', () => selectDagNode(n));
    g.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectDagNode(n, true);
        return;
      }
      const neighbor = nearestNodeInDirection(n, event.key);
      if (neighbor) {
        event.preventDefault();
        selectDagNode(neighbor, true);
      }
    });
    svg.append(g);
  }
}

function renderNodeActions() {
  const box = $('node-actions');
  box.replaceChildren();
  const p = state.projection;
  if (!p) return;
  const node = p.nodes.find((n) => n.id === state.nodeId);
  if (node) {
    const forkName = el('input', { placeholder: 'New branch name', 'aria-label': 'New branch name' });
    box.append(el('div', { class: 'card' },
      el('h3', {}, `Node ${node.label}`),
      el('div', { class: 'muted' }, `${node.id} · branch ${node.branchName} · seq ${node.createdSeq}`),
      el('div', { class: 'row' },
        forkName,
        el('button', { onclick: () => act(async () => {
          const name = forkName.value.trim() || `branch-from-${node.createdSeq}`;
          const res = await api('POST', '/api/branches', { name, fromNodeId: node.id });
          state.branchId = res.branch.id;
        }) }, 'Fork branch from here'),
      ),
      el('div', { class: 'row' },
        el('button', { onclick: () => {
          if (state.marked.has(node.id)) state.marked.delete(node.id); else state.marked.add(node.id);
          renderDag(); renderNodeActions();
        } }, state.marked.has(node.id) ? 'Unmark for convergence' : 'Mark for convergence'),
      ),
    ));
  } else {
    box.append(el('div', { class: 'muted' }, 'Select a node to fork or mark it. Select a lane to open its workspace.'));
  }
  if (state.marked.size) {
    const name = el('input', { placeholder: 'Converged branch name', 'aria-label': 'Converged branch name' });
    box.append(el('div', { class: 'card' },
      el('h3', {}, `Convergence (${state.marked.size} nodes marked)`),
      el('div', { class: 'muted' }, 'Convergence is explicit and non-destructive: source branches keep their history.'),
      el('div', { class: 'row' }, name,
        el('button', { class: 'primary', disabled: state.marked.size < 2, onclick: () => act(async () => {
          const res = await api('POST', '/api/converge', {
            name: name.value.trim() || 'converged', sourceNodeIds: [...state.marked],
          });
          state.marked.clear();
          state.branchId = res.targetBranch.id;
        }) }, 'Converge'),
        el('button', { onclick: () => { state.marked.clear(); renderDag(); renderNodeActions(); } }, 'Clear'),
      ),
    ));
  }
}

/* ---------- workspace ---------- */

function renderWorkspace() {
  state.pendingRender = false;
  const root = $('workspace');
  root.replaceChildren();
  const ws = state.workspace;
  if (!ws) {
    root.append(el('div', { class: 'muted' }, 'No branch selected.'));
    return;
  }
  const lane = ws.lane;
  root.append(
    el('h2', {}, 'Branch workspace'),
    el('div', { class: 'row' },
      el('h3', {}, lane.name),
      el('span', { class: `badge ${lane.status === 'failed' ? 'bad' : 'ok'}` }, lane.status),
      el('span', { class: 'badge' }, `rev ${lane.revision}`),
      el('span', { class: 'badge violet', title: 'INV-10: logical branch, not a provider session' },
        `session: ${lane.nativeSessionMode}`),
    ),
    el('div', { class: 'card' },
      el('div', { class: 'row' },
        el('span', { class: 'badge ok' }, 'Context isolation'),
        el('span', { class: 'muted' }, `${ws.isolation.ancestorCount} ancestor nodes`),
      ),
      el('dl', { class: 'kv' },
        el('dt', {}, 'Included'), el('dd', {}, ws.isolation.includedBranchIds.join(', ') || '–'),
        el('dt', {}, 'Excluded siblings'), el('dd', {}, ws.isolation.excludedSiblingBranchIds.join(', ') || '–'),
        el('dt', {}, 'Digest'), el('dd', {}, short(ws.isolation.snapshotDigest, 20)),
      ),
    ),
  );
  if (lane.lastError) {
    root.append(el('div', { class: 'notice' }, `Branch error ${lane.lastError.code}: ${lane.lastError.message}`));
  }
  const tabs = el('div', { class: 'tabs' });
  for (const [id, label] of [['surfaces', `Surfaces (${ws.surfaces.length})`],
    ['runs', `Runs & artifacts (${ws.runs.length}/${ws.artifacts.length})`], ['interactions', 'Interactions']]) {
    tabs.append(el('button', { class: state.tab === id ? 'active' : '', onclick: () => { state.tab = id; renderWorkspace(); } }, label));
  }
  root.append(tabs);
  if (state.tab === 'surfaces') renderSurfaces(root, ws);
  else if (state.tab === 'runs') renderRuns(root, ws);
  else renderInteractions(root, ws);
}

function surfaceMeta(surface) {
  return el('div', { class: 'row' },
    el('span', { class: 'badge violet' }, surface.mode),
    el('span', { class: 'badge' }, `rev ${surface.revision}`),
    el('span', { class: 'badge' }, surface.status),
    surface.activeRunId ? el('span', { class: 'badge warn' }, `run ${short(surface.activeRunId, 14)}`) : null,
    el('button', { onclick: () => inspect('surface', surface.id) }, 'Provenance'),
  );
}

function renderSurface(surface, branchId) {
  const card = el('div', { class: 'card' }, el('h3', {}, surface.title), surfaceMeta(surface));
  if (surface.mode === 'component-based') {
    card.append(el('div', { class: 'muted' }, `component ${surface.descriptor.componentId} — local edits trigger no inference`));
    const entries = Object.entries(surface.state);
    for (const [key, value] of entries) {
      const input = el('input', { value: typeof value === 'string' ? value : JSON.stringify(value), 'aria-label': key });
      card.append(el('div', { class: 'row' }, el('span', { class: 'muted' }, key), input,
        el('button', { onclick: () => act(() => mutate(surface, { [key]: parseValue(input.value) }, branchId)) }, 'Apply')));
    }
    const k = el('input', { placeholder: 'key', 'aria-label': 'New state key' });
    const v = el('input', { placeholder: 'value (JSON or text)', 'aria-label': 'New state value' });
    card.append(el('div', { class: 'row' }, k, v, el('button', { onclick: () => {
      if (!k.value.trim()) return;
      act(() => mutate(surface, { [k.value.trim()]: parseValue(v.value) }, branchId));
    } }, 'Set')));
  } else if (surface.mode === 'declarative') {
    card.append(el('div', { class: 'muted' }, `dialect ${surface.descriptor.dialect} — minimal safe preview, not a full A2UI renderer`));
    const blocks = Array.isArray(surface.descriptor.spec.blocks) ? surface.descriptor.spec.blocks : [];
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'metric') card.append(el('div', { class: 'block-metric' }, `${block.label ?? ''} ${block.value ?? ''}`));
      else if (block.type === 'status') card.append(el('div', { class: 'block-status' }, `● ${block.label ?? ''}`));
      else card.append(el('div', {}, block.text ?? ''));
    }
    const textState = el('textarea', {
      value: typeof surface.state.text === 'string' ? surface.state.text : '',
      'aria-label': `${surface.title} text state`,
      placeholder: 'Surface text state',
    });
    card.append(el('div', { class: 'surface-editor' },
      el('label', {}, 'Editable text state', textState),
      el('button', { onclick: () => act(() => mutate(surface, { text: textState.value }, branchId)) }, 'Apply text')));
    card.append(el('pre', {}, JSON.stringify(surface.state, null, 2)));
  } else {
    card.append(
      el('div', { class: 'notice' }, 'Code-based surface: metadata only. Sandbox execution is disabled in IUI-3.'),
      el('dl', { class: 'kv' },
        el('dt', {}, 'runtime'), el('dd', {}, surface.descriptor.runtime),
        el('dt', {}, 'sandbox policy'), el('dd', {}, surface.descriptor.sandboxPolicy),
        el('dt', {}, 'entry'), el('dd', {}, surface.descriptor.entryRef),
        el('dt', {}, 'digest'), el('dd', {}, surface.descriptor.digest || '–'),
      ),
    );
  }
  return card;
}

async function mutate(surface, patch, branchId = state.branchId) {
  const workspacePath = `/api/branches/${encodeURIComponent(branchId)}/workspace`;
  const mutationPath = `/api/branches/${encodeURIComponent(branchId)}/surfaces/${encodeURIComponent(surface.id)}/mutate`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const workspace = await api('GET', workspacePath);
    const currentSurface = workspace.surfaces.find((candidate) => candidate.id === surface.id);
    if (!currentSurface) throw new Error(`Surface "${surface.id}" is no longer on this branch`);
    try {
      return await api('POST', mutationPath, {
        statePatch: patch, expectedSurfaceRevision: currentSurface.revision, recordNode: true,
      });
    } catch (err) {
      if (err.code !== 'REVISION_CONFLICT' || attempt === 2) throw err;
    }
  }
  throw new Error('Surface changed repeatedly while applying the edit');
}

function renderSurfaces(root, ws) {
  if (!ws.surfaces.length) root.append(el('div', { class: 'muted' }, 'No surface on this branch yet.'));
  for (const surface of ws.surfaces) root.append(renderSurface(surface, ws.lane.branchId));
  const title = el('input', { placeholder: 'Surface title', 'aria-label': 'Surface title' });
  const mode = el('select', { 'aria-label': 'Surface mode' },
    el('option', { value: 'component-based' }, 'component-based'),
    el('option', { value: 'declarative' }, 'declarative'),
    el('option', { value: 'code-based' }, 'code-based (metadata only)'));
  const init = el('textarea', { placeholder: 'Initial state as JSON (optional)', 'aria-label': 'Initial state' });
  root.append(el('div', { class: 'card' }, el('h3', {}, 'Add surface'), el('div', { class: 'row' }, title, mode), init,
    el('button', { onclick: () => act(async () => {
      const name = title.value.trim() || 'Untitled surface';
      const parsed = init.value.trim() ? JSON.parse(init.value) : {};
      let descriptor;
      if (mode.value === 'component-based') descriptor = { mode: 'component-based', componentId: 'GenericPanel', props: {} };
      else if (mode.value === 'declarative') descriptor = { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { blocks: [{ type: 'text', text: name }] } };
      else descriptor = { mode: 'code-based', runtime: 'none', sandboxPolicy: 'not-executed', entryRef: 'inline:explorer' };
      await api('POST', `/api/branches/${encodeURIComponent(state.branchId)}/surfaces`, {
        surfaceKind: mode.value, title: name, descriptor, initialState: parsed,
      });
    }) }, 'Create surface')));
}

function renderRuns(root, ws) {
  if (state.caps.runs) {
    const prompt = el('input', { placeholder: 'Prompt (include "approve" in simulated mode to trigger an approval)', 'aria-label': 'Run prompt', style: 'flex:1' });
    const target = el('select', { 'aria-label': 'Target surface' }, el('option', { value: '' }, 'No target surface'),
      ws.surfaces.filter((s) => s.mode === 'declarative').map((s) => el('option', { value: s.id }, `${s.title} (${s.id})`)));
    root.append(el('div', { class: 'card' }, el('h3', {}, 'Start inference run'),
      el('div', { class: 'row' }, prompt, target, el('button', { class: 'primary', onclick: () => act(async () => {
        await api('POST', `/api/branches/${encodeURIComponent(state.branchId)}/runs`, {
          prompt: prompt.value, targetSurfaceId: target.value || null,
        });
      }) }, 'Run')),
      el('div', { class: 'muted' }, 'Edit the target surface while it streams: the late run update is rejected (INV-06).')));
  } else {
    root.append(el('div', { class: 'notice' }, 'No run dispatcher configured: runs are read-only in this session.'));
  }
  for (const run of ws.runs) {
    const card = el('div', { class: 'card' },
      el('div', { class: 'row' }, el('h3', {}, short(run.id, 28)),
        el('span', { class: `badge ${run.status === 'failed' ? 'bad' : run.status === 'completed' ? 'ok' : 'warn'}` }, run.status),
        el('span', { class: 'badge' }, `seq ${run.lastExecutionSeq}`),
        run.servedModel ? el('span', { class: 'badge' }, run.servedModel) : null,
        el('button', { onclick: () => inspect('run', run.id) }, 'Provenance')),
      run.outputText ? el('pre', {}, run.outputText) : null,
      run.error ? el('div', { class: 'notice' }, `${run.error.code}: ${run.error.message}`) : null,
    );
    if (run.status === 'awaiting_approval' && run.pendingApproval) {
      const approval = run.pendingApproval;
      card.append(el('div', { class: 'notice' }, `Approval requested: ${approval.description}`),
        el('div', { class: 'row' },
          el('button', { class: 'primary', disabled: !state.caps.approvals, onclick: () => act(() => api('POST', `/api/runs/${encodeURIComponent(run.id)}/approval`, { approvalId: approval.id, decision: 'approve' })) }, 'Approve'),
          el('button', { class: 'danger', disabled: !state.caps.approvals, onclick: () => act(() => api('POST', `/api/runs/${encodeURIComponent(run.id)}/approval`, { approvalId: approval.id, decision: 'reject' })) }, 'Reject'),
          el('span', { class: 'muted' }, 'The run only resumes once the connector acknowledges the decision.')));
    }
    root.append(card);
  }
  if (!ws.runs.length) root.append(el('div', { class: 'muted' }, 'No run on this branch.'));
  root.append(el('h3', {}, 'Artifacts'));
  const list = el('ul', { class: 'plain' });
  for (const a of ws.artifacts) {
    list.append(el('li', {}, el('span', { class: 'badge' }, a.kind), ` ${a.title} · ${a.mediaType} · ${a.attribution} · `,
      el('span', { class: 'muted' }, a.sha256 ? short(a.sha256, 14) : 'no digest'), ' ',
      el('button', { onclick: () => inspect('artifact', a.id) }, 'Provenance')));
  }
  root.append(ws.artifacts.length ? list : el('div', { class: 'muted' }, 'No artifact.'));
}

function renderInteractions(root, ws) {
  const note = el('input', { placeholder: 'Add a note', 'aria-label': 'Note', style: 'flex:1' });
  const chat = el('input', { placeholder: 'Optional chat turn (user)', 'aria-label': 'Chat turn', style: 'flex:1' });
  root.append(el('div', { class: 'card' },
    el('div', { class: 'muted' }, 'A chat turn is just one interaction kind among others; it is entirely optional.'),
    el('div', { class: 'row' }, note, el('button', { onclick: () => act(async () => {
      await api('POST', `/api/branches/${encodeURIComponent(state.branchId)}/interactions`, { payload: { kind: 'system_note', message: note.value } });
    }) }, 'Add note')),
    el('div', { class: 'row' }, chat, el('button', { onclick: () => act(async () => {
      await api('POST', `/api/branches/${encodeURIComponent(state.branchId)}/interactions`, { payload: { kind: 'chat_turn', role: 'user', content: chat.value } });
    }) }, 'Add chat turn'))));
  const list = el('ul', { class: 'plain' });
  for (const entry of ws.timeline) {
    list.append(el('li', {}, el('span', { class: 'badge' }, `#${entry.createdSeq}`), ` ${entry.label} `,
      el('span', { class: 'muted' }, `${entry.actorKind}:${entry.actorId}`), ' ',
      el('button', { onclick: () => inspect('node', entry.nodeId) }, 'Provenance')));
  }
  root.append(el('h3', {}, 'Branch timeline'), list);
}

/* ---------- inspector ---------- */

async function inspect(kind, id) {
  try {
    state.inspect = await api('GET', `/api/provenance?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
  } catch (err) {
    state.inspect = null;
    showError(err);
  }
  renderInspector();
}

function renderInspector() {
  const root = $('inspector');
  root.replaceChildren(el('h2', {}, 'Provenance & replay'));
  if (state.inspect) {
    const t = state.inspect;
    root.append(el('div', { class: 'card' },
      el('h3', {}, `${t.targetKind} ${short(t.targetId, 24)}`),
      el('dl', { class: 'kv' },
        el('dt', {}, 'branch'), el('dd', {}, t.branchId),
        el('dt', {}, 'event'), el('dd', {}, `${t.provenance.eventId} (seq ${t.provenance.eventSeq})`),
        el('dt', {}, 'actor'), el('dd', {}, `${t.provenance.actor.kind}:${t.provenance.actor.id}`),
        el('dt', {}, 'at'), el('dd', {}, t.provenance.at),
        el('dt', {}, 'ancestors'), el('dd', {}, String(t.ancestorNodeIds.length)),
        el('dt', {}, 'converged from branches'), el('dd', {}, t.convergenceSources.branchIds.join(', ') || '–'),
      ),
      el('pre', {}, JSON.stringify(t.originatingEvent, null, 2))));
  } else {
    root.append(el('div', { class: 'muted' }, 'Pick any node, surface, run or artifact to see where it came from.'));
  }
  const result = state.replay
    ? el('div', { class: state.replay.deterministic ? 'badge ok' : 'badge bad' },
      state.replay.deterministic ? `Replay identical at rev ${state.replay.revision}` : 'Replay DIVERGED')
    : null;
  root.append(el('div', { class: 'card' }, el('h3', {}, 'Deterministic replay (INV-09)'),
    el('div', { class: 'muted' }, 'Replays the event log in memory. No inference or external call is made.'),
    el('div', { class: 'row' }, el('button', { onclick: async () => {
      try { state.replay = await api('POST', '/api/replay/verify', {}); } catch (err) { showError(err); }
      renderInspector();
    } }, 'Verify replay'), result)));
}

function renderUniverse() {
  const panel = $('universe-panel');
  const body = $('universe-body');
  if (!panel || !body) return;
  body.replaceChildren();
  const universe = state.universe;
  if (!state.caps.universe || !universe || universe.readOnly !== true) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const openCheckpoints = universe.steerings.filter((item) => item.checkpoint && item.checkpoint.status === 'open');
  if (!openCheckpoints.length) {
    body.append(el('p', { class: 'muted checkpoint-card' }, 'No open steering checkpoint.'));
  }
  for (const item of openCheckpoints) {
    const target = universe.objects.find((object) => object.id === item.targetId);
    const targetText = target
      ? `${target.type}${target.label ? ` ${target.label}` : ''} · ${target.id} · rev ${target.revision}`
      : item.targetId;
    body.append(el('article', { class: 'card checkpoint-card' },
      el('h3', {}, 'Open checkpoint'),
      el('dl', { class: 'kv' },
        el('dt', {}, 'Steering'), el('dd', {}, item.id),
        el('dt', {}, 'Agent'), el('dd', {}, item.actorId),
        el('dt', {}, 'Intent'), el('dd', {}, item.intent),
        el('dt', {}, 'Target'), el('dd', {}, targetText),
        el('dt', {}, 'Suspended action'), el('dd', {}, item.checkpoint.action),
      ),
      el('p', { class: 'muted' }, 'Resume or reject sends the human decision to the engine. The suspended action stays unexecuted.'),
      el('div', { class: 'row' },
        el('button', { class: 'primary', onclick: () => act(() => api('POST', `/api/steerings/${encodeURIComponent(item.id)}/decision`, { decision: 'resume' })) }, 'Resume'),
        el('button', { class: 'danger', onclick: () => act(() => api('POST', `/api/steerings/${encodeURIComponent(item.id)}/decision`, { decision: 'reject' })) }, 'Reject'),
      )));
  }
  const objectLine = (object) => {
    const order = object.surfaceOrder && object.surfaceOrder.length ? ` · order ${object.surfaceOrder.join(', ')}` : '';
    const label = object.label ? `${object.label} · ` : '';
    return `${object.type} ${label}${object.id} · rev ${object.revision}${object.branchId ? ` · ${object.branchId}` : ''}${order}`;
  };
  const sections = [
    ['Workspaces', universe.workspaces.map((item) => `${item.title} · ${item.id} · ${item.graphId} · rev ${item.revision}`)],
    ['Objects', universe.objects.filter((item) => !item.removed).map(objectLine)],
    ['Grants', universe.grants.map((item) => `${item.id} · ${item.actorId} · ${item.mode} · ${item.actions.join(', ')} · ${item.objectId}${item.revoked ? ' · revoked' : ''}`)],
    ['Steerings', universe.steerings.map((item) => {
      const checkpoint = item.checkpoint ? ` · checkpoint ${item.checkpoint.status}/${item.checkpoint.action}` : '';
      return `${item.id} · ${item.intent} · ${item.effectiveMode} · ${item.targetId}${checkpoint}`;
    })],
    ['Links', universe.links.map((item) => `${item.type} · ${item.fromId} → ${item.toId}`)],
    ['Tombstones', universe.tombstones.map((id) => {
      const object = universe.objects.find((item) => item.id === id);
      return object ? objectLine(object) : id;
    })],
  ];
  for (const [title, lines] of sections) {
    const list = el('ul', { class: 'plain' });
    if (!lines.length) list.append(el('li', { class: 'muted' }, 'None'));
    for (const line of lines) list.append(el('li', {}, line));
    body.append(el('section', {}, el('h3', {}, title), list));
  }
}

/* ---------- live events ---------- */

let refreshTimer = null;
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; refresh(); }, 120);
}

function connectEvents() {
  const status = $('sse-status');
  const source = new EventSource('/api/events');
  source.addEventListener('hello', () => { status.textContent = 'events live'; status.className = 'badge ok'; });
  source.addEventListener('interaction', scheduleRefresh);
  source.onerror = () => { status.textContent = 'events offline'; status.className = 'badge bad'; };
}

document.addEventListener('focusout', () => {
  setTimeout(() => { if (state.pendingRender && !isEditing()) renderWorkspace(); }, 0);
});

async function boot() {
  try {
    state.caps = await api('GET', '/api/capabilities');
  } catch (err) {
    showError(err);
  }
  await refresh();
  connectEvents();
}

boot();
