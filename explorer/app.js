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
  loadingBranch: false,
  view: 'explorer',
  pinned: [],
  panels: [],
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
  workspaceFormActive = false;
  for (const panel of workspacePanels.values()) {
    for (const region of panel.regions) {
      if (region.root.contains(document.activeElement)) region.formActive = false;
    }
  }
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

let refreshGeneration = 0;
let inspectGeneration = 0;
let selectionGeneration = 0;
let workspacePointerDown = false;
let workspaceFormActive = false;

function selectBranch(branchId, nodeId = null) {
  selectionGeneration += 1;
  inspectGeneration += 1;
  state.inspect = null;
  state.nodeId = nodeId;
  if (state.view === 'workspace' && !state.pinned.includes(branchId) && state.pinned.length < 4) {
    state.pinned.push(branchId);
  }
  if (state.branchId !== branchId) {
    state.branchId = branchId;
    state.workspace = null;
    workspaceFormActive = false;
    state.loadingBranch = true;
    renderWorkspace(); // remove old actions immediately, even if an input had focus
  }
  renderDag();
  renderNodeActions();
  renderInspector();
  return refresh();
}

async function refresh() {
  const generation = ++refreshGeneration;
  try {
    if (state.view === 'workspace') {
      const query = state.pinned.map((id) => `branch=${encodeURIComponent(id)}`).join('&');
      const view = await api('GET', `/api/workspace${query ? '?' + query : ''}`);
      if (generation !== refreshGeneration) return;
      if (view.schemaVersion !== 'interactive-workspace/v1' ||
          view.graphRevision !== view.projection.revision ||
          view.panels.some((panel) => panel.workspace.graphRevision !== view.graphRevision) ||
          (state.pinned.length && (view.panels.length !== state.pinned.length ||
            view.panels.some((panel, i) => panel.workspace.lane.branchId !== state.pinned[i])))) {
        throw new Error('Interactive workspace snapshot mismatch');
      }
      state.projection = view.projection;
      state.panels = view.panels;
      state.pinned = view.panels.map((panel) => panel.workspace.lane.branchId);
      if (!state.projection.lanes.some((lane) => lane.branchId === state.branchId)) {
        state.branchId = state.pinned[0] ?? null;
      }
      state.loadingBranch = false;
      renderAll();
      return;
    }
    const projection = await api('GET', '/api/projection');
    if (generation !== refreshGeneration) return;
    const branchId = projection.lanes.some((l) => l.branchId === state.branchId)
      ? state.branchId : projection.lanes[0]?.branchId ?? null;
    const workspace = branchId
      ? await api('GET', `/api/branches/${encodeURIComponent(branchId)}/workspace`)
      : null;
    if (generation !== refreshGeneration) return;
    if (workspace && workspace.lane.branchId !== branchId) throw new Error('Workspace branch mismatch');
    // Publish only a coherent pair; obsolete requests cannot replace newer selections.
    state.projection = projection;
    state.branchId = branchId;
    state.workspace = workspace;
    state.loadingBranch = false;
    renderAll();
  } catch (err) {
    if (generation !== refreshGeneration) return;
    state.loadingBranch = false;
    if (!state.workspace) renderWorkspace();
    showError(err);
  }
}

function isEditing(root = $('workspace')) {
  const a = document.activeElement;
  return !!a && root.contains(a) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName);
}

function flushWorkspace() {
  if (state.pendingRender && !isEditing() && !workspaceFormActive && !workspacePointerDown) renderWorkspace();
}

function renderAll() {
  renderTopbar();
  renderDag();
  if (!isEditing($('node-actions'))) renderNodeActions();
  if (state.view === 'workspace') {
    renderInteractiveWorkspace();
  } else if (isEditing() || workspaceFormActive || workspacePointerDown) {
    state.pendingRender = true;
  } else {
    renderWorkspace();
  }
  renderInspector();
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
  const focusedKey = svg.contains(document.activeElement)
    ? document.activeElement.getAttribute('data-focus-key') : null;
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
    const y = Y_PAD + lane.laneIndex * 110 - 26;
    const selected = lane.branchId === state.branchId;
    const bg = svgEl('rect', {
      x: 4, y, width: width - 8, height: 96, rx: 8,
      class: `lane-bg${selected ? ' selected' : ''}`,
    });
    const label = svgEl('text', { x: 12, y: y + 22, class: 'lane-label',
      tabindex: 0, role: 'button', 'aria-label': `Open branch ${lane.name}`,
      'aria-pressed': selected, 'data-focus-key': `lane:${lane.branchId}` },
      `${short(lane.name, 16)} · ${lane.status}`);
    const select = () => selectBranch(lane.branchId);
    bg.addEventListener('click', select);
    activate(label, select);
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
    const g = svgEl('g', { class: classes.join(' '), tabindex: 0, role: 'button',
      'aria-label': `${n.label}: ${n.summary} — ${n.branchName}`,
      'aria-pressed': n.id === state.nodeId, 'data-focus-key': `node:${n.id}`, transform: `translate(${at.x - NODE_W / 2}, ${at.y - NODE_H / 2})` });
    g.append(
      svgEl('rect', { width: NODE_W, height: NODE_H }),
      svgEl('text', { x: 8, y: 17 }, short(n.label, 20)),
      svgEl('text', { x: 8, y: 33 }, short(n.summary, 24)),
      svgEl('title', {}, `${n.id}\n${n.summary}`),
    );
    activate(g, () => {
      void selectBranch(n.branchId, n.id);
      void inspect('node', n.id);
    });
    svg.append(g);
  }
  if (focusedKey) {
    const next = Array.from(svg.querySelectorAll('[data-focus-key]'))
      .find((item) => item.getAttribute('data-focus-key') === focusedKey);
    next?.focus({ preventScroll: true });
  }
}

function activate(node, action) {
  node.addEventListener('click', action);
  node.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) action();
    }
  });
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
          const selection = selectionGeneration;
          const res = await api('POST', '/api/branches', { name, fromNodeId: node.id });
          if (selection === selectionGeneration) await selectBranch(res.branch.id);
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
          const selection = selectionGeneration;
          const sources = [...state.marked];
          const res = await api('POST', '/api/converge', {
            name: name.value.trim() || 'converged', sourceNodeIds: sources,
          });
          if (selection === selectionGeneration) {
            state.marked.clear();
            await selectBranch(res.targetBranch.id);
          }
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
    root.append(el('div', { class: 'muted', role: 'status' }, state.loadingBranch ? 'Loading branch…' : 'No branch selected.'));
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
    tabs.append(el('button', { class: state.tab === id ? 'active' : '', onclick: () => { workspaceFormActive = false; state.tab = id; renderWorkspace(); } }, label));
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
    renderStateEditor(card, surface, branchId);
  } else if (surface.mode === 'declarative' && surface.descriptor.dialect === 'iui-declarative/v1') {
    card.append(el('div', { class: 'muted' }, 'Interactive declarative surface · explicit actions only'));
    card.append(renderDeclarative(surface, branchId));
  } else if (surface.mode === 'declarative' && surface.descriptor.dialect === 'iui-minimal/v1') {
    card.append(el('div', { class: 'muted' }, `dialect ${surface.descriptor.dialect} — minimal safe preview, not a full A2UI renderer`));
    const blocks = Array.isArray(surface.descriptor.spec.blocks) ? surface.descriptor.spec.blocks : [];
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'metric') card.append(el('div', { class: 'block-metric' }, `${block.label ?? ''} ${block.value ?? ''}`));
      else if (block.type === 'status') card.append(el('div', { class: 'block-status' }, `● ${block.label ?? ''}`));
      else card.append(el('div', {}, block.text ?? ''));
    }
    card.append(el('pre', {}, JSON.stringify(surface.state, null, 2)));
    card.append(el('div', { class: 'muted' }, 'Edit local state — no inference is triggered.'));
    renderStateEditor(card, surface, branchId);
  } else if (surface.mode === 'declarative') {
    card.append(el('div', { class: 'notice' }, 'Unsupported declarative dialect: metadata only.'));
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

function renderDeclarative(surface, branchId) {
  const { fields, components } = surface.descriptor.spec;
  const disabled = surface.status !== 'active';
  const submit = (label, component, read, unavailable = false) => {
    let busy = false;
    const button = el('button', { disabled: disabled || unavailable, onclick: () => {
      if (disabled || unavailable || busy) return;
      busy = true;
      button.disabled = true;
      act(async () => {
        const body = { componentId: component.id, expectedSurfaceRevision: surface.revision };
        if (read) body.value = read();
        await api('POST', `/api/branches/${encodeURIComponent(branchId)}/surfaces/${encodeURIComponent(surface.id)}/actions`, body);
      }).finally(() => { busy = false; button.disabled = disabled || unavailable; });
    } }, label);
    return button;
  };
  const render = (c) => {
    if (c.type === 'text') return el('p', { class: 'decl-text' }, c.text);
    if (c.type === 'divider') return el('hr', {});
    if (c.type === 'row' || c.type === 'column') return el('div', { class: `decl-${c.type}` }, c.children.map(render));
    if (c.type === 'button') {
      const infer = c.action.kind === 'infer';
      return el('div', { class: 'decl-action' },
        submit(c.label, c, null, infer && !state.caps.runs),
        infer ? el('small', { class: 'muted decl-text' },
          `Inference: ${c.action.prompt} · saved fields: ${c.action.contextKeys.join(', ') || 'none'} · target: ${c.action.target}`) :
          el('small', { class: 'muted' }, 'Local change only'));
    }
    const value = surface.state[c.key];
    if (c.type !== 'input') return el('div', { class: 'decl-value' },
      el('span', { class: 'muted' }, c.label),
      el('div', { class: c.type === 'metric' ? 'block-metric' : c.type === 'status' ? 'badge' : 'decl-text' }, String(value)));
    const field = fields[c.key];
    const props = { 'aria-label': c.label, disabled };
    let control;
    let read;
    if (field.type === 'boolean') {
      control = el('input', { ...props, type: 'checkbox' });
      control.checked = value;
      read = () => control.checked;
    } else if (field.type === 'choice') {
      control = el('select', props, field.options.map((v) => el('option', { value: v }, v)));
      control.value = value;
      read = () => control.value;
    } else if (field.type === 'number') {
      control = el('input', { ...props, type: 'number', min: field.min, max: field.max, step: 'any', value });
      read = () => {
        const n = Number(control.value);
        if (!String(control.value).trim() || !Number.isFinite(n)) throw new Error('Enter a finite number');
        return n;
      };
    } else {
      control = el('textarea', { ...props, maxlength: field.maxLength, value });
      read = () => control.value;
    }
    return el('div', { class: 'decl-input' }, el('label', {}, c.label, control), submit('Apply', c, read));
  };
  return el('div', { class: 'decl-column' }, components.map(render));
}

function renderStateEditor(card, surface, branchId) {
  for (const [key, value] of Object.entries(surface.state)) {
    const input = el(key === 'text' && typeof value === 'string' ? 'textarea' : 'input', {
      value: typeof value === 'string' ? value : JSON.stringify(value),
      'aria-label': `${surface.title}: ${key}`,
    });
    card.append(el('div', { class: 'row' }, el('span', { class: 'muted' }, key), input,
      el('button', { onclick: () => act(() => mutate(branchId, surface, {
        [key]: typeof value === 'string' ? input.value : parseValue(input.value),
      })) }, 'Apply')));
  }
  const k = el('input', { placeholder: 'key', 'aria-label': 'New state key' });
  const v = el('input', { placeholder: 'value (JSON or text)', 'aria-label': 'New state value' });
  card.append(el('div', { class: 'row' }, k, v, el('button', { onclick: () => {
    if (!k.value.trim()) return;
    act(() => mutate(branchId, surface, { [k.value.trim()]: parseValue(v.value) }));
  } }, 'Set')));
}

function mutate(branchId, surface, patch) {
  return api('POST', `/api/branches/${encodeURIComponent(branchId)}/surfaces/${encodeURIComponent(surface.id)}/mutate`, {
    statePatch: patch, expectedSurfaceRevision: surface.revision, recordNode: true,
  });
}

function renderSurfaces(root, ws) {
  if (!ws.surfaces.length) root.append(el('div', { class: 'muted' }, 'No surface on this branch yet.'));
  for (const surface of ws.surfaces) root.append(renderSurface(surface, ws.lane.branchId));
  const title = el('input', { placeholder: 'Surface title', 'aria-label': 'Surface title' });
  const mode = el('select', { 'aria-label': 'Surface mode' },
    el('option', { value: 'component-based' }, 'component-based'),
    el('option', { value: 'declarative' }, 'declarative (legacy)'),
    el('option', { value: 'interactive' }, 'interactive declarative'),
    el('option', { value: 'code-based' }, 'code-based (metadata only)'));
  const init = el('textarea', { placeholder: 'Initial state as JSON (optional)', 'aria-label': 'Initial state' });
  const spec = el('textarea', { 'aria-label': 'Interactive spec JSON', value: JSON.stringify({
    fields: { text: { type: 'text', maxLength: 16000 } },
    components: [{ id: 'note', type: 'input', key: 'text', label: 'Note' }],
  }, null, 2) });
  const schema = el('div', { hidden: true }, el('label', {}, 'Interactive spec JSON', spec));
  mode.addEventListener('change', () => { schema.hidden = mode.value !== 'interactive'; });
  root.append(el('div', { class: 'card' }, el('h3', {}, 'Add surface'), el('div', { class: 'row' }, title, mode), schema, init,
    el('button', { onclick: () => act(async () => {
      const name = title.value.trim() || 'Untitled surface';
      const parsed = init.value.trim() ? JSON.parse(init.value) : mode.value === 'interactive' ? { text: '' } : {};
      let descriptor;
      if (mode.value === 'component-based') descriptor = { mode: 'component-based', componentId: 'GenericPanel', props: {} };
      else if (mode.value === 'declarative') descriptor = { mode: 'declarative', dialect: 'iui-minimal/v1', spec: { blocks: [{ type: 'text', text: name }] } };
      else if (mode.value === 'interactive') descriptor = { mode: 'declarative', dialect: 'iui-declarative/v1', spec: JSON.parse(spec.value) };
      else descriptor = { mode: 'code-based', runtime: 'none', sandboxPolicy: 'not-executed', entryRef: 'inline:explorer' };
      await api('POST', `/api/branches/${encodeURIComponent(ws.lane.branchId)}/surfaces`, {
        surfaceKind: descriptor.mode, title: name, descriptor, initialState: parsed,
      });
    }) }, 'Create surface')));
}

function renderRuns(root, ws) {
  renderRunComposer(root, ws);
  renderRunResults(root, ws);
}

function renderRunComposer(root, ws) {
  if (state.caps.runs) {
    const prompt = el('input', { placeholder: 'Prompt (include "approve" in simulated mode to trigger an approval)', 'aria-label': 'Run prompt', class: 'grow' });
    const target = el('select', { 'aria-label': 'Target surface' }, el('option', { value: '' }, 'No target surface'),
      ws.surfaces.filter((s) => s.mode === 'declarative').map((s) => el('option', { value: s.id }, `${s.title} (${s.id})`)));
    root.append(el('div', { class: 'card' }, el('h3', {}, 'Start inference run'),
      el('div', { class: 'row' }, prompt, target, el('button', { class: 'primary', onclick: () => act(async () => {
        if (prompt.value.trim() === '') throw new Error('Enter a prompt');
        await api('POST', `/api/branches/${encodeURIComponent(ws.lane.branchId)}/runs`, {
          prompt: prompt.value, targetSurfaceId: target.value || null,
        });
        prompt.value = '';
      }) }, 'Run')),
      el('div', { class: 'muted' }, 'Edit the target in Surfaces while it streams (or during simulated approval). A successful local edit cannot be overwritten by late updates.')));
  } else {
    root.append(el('div', { class: 'notice' }, 'No run dispatcher configured: runs are read-only in this session.'));
  }
}

function renderRunResults(root, ws) {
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
  const note = el('input', { placeholder: 'Add a note', 'aria-label': 'Note', class: 'grow' });
  const chat = el('input', { placeholder: 'Optional chat turn (user)', 'aria-label': 'Chat turn', class: 'grow' });
  root.append(el('div', { class: 'card' },
    el('div', { class: 'muted' }, 'A chat turn is just one interaction kind among others; it is entirely optional.'),
    el('div', { class: 'row' }, note, el('button', { onclick: () => act(async () => {
      await api('POST', `/api/branches/${encodeURIComponent(ws.lane.branchId)}/interactions`, { payload: { kind: 'system_note', message: note.value } });
    }) }, 'Add note')),
    el('div', { class: 'row' }, chat, el('button', { onclick: () => act(async () => {
      await api('POST', `/api/branches/${encodeURIComponent(ws.lane.branchId)}/interactions`, { payload: { kind: 'chat_turn', role: 'user', content: chat.value } });
    }) }, 'Add chat turn'))));
  const list = el('ul', { class: 'plain' });
  for (const entry of ws.timeline) {
    list.append(el('li', {}, el('span', { class: 'badge' }, `#${entry.createdSeq}`), ` ${entry.label} `,
      el('span', { class: 'muted' }, `${entry.actorKind}:${entry.actorId}`), ' ',
      el('button', { onclick: () => inspect('node', entry.nodeId) }, 'Provenance')));
  }
  root.append(el('h3', {}, 'Branch timeline'), list);
}

/* ---------- interactive workspace (IUI-4) ---------- */

const workspacePanels = new Map();
let toolbarSignature = '';
let panelOrderSignature = '';

function switchView(view) {
  if (view !== 'workspace' && view !== 'explorer') return;
  selectionGeneration += 1;
  inspectGeneration += 1;
  state.inspect = null;
  state.view = view;
  if (view === 'explorer') {
    state.workspace = null;
    state.loadingBranch = true;
    workspaceFormActive = false;
    workspacePointerDown = false;
    renderWorkspace();
  }
  $('multi-workspace').hidden = view !== 'workspace';
  $('workspace').hidden = view !== 'explorer';
  $('layout').setAttribute('data-view', view);
  $('view-workspace').setAttribute('aria-pressed', String(view === 'workspace'));
  $('view-explorer').setAttribute('aria-pressed', String(view === 'explorer'));
  return refresh();
}

function pinBranch(branchId) {
  if (state.pinned.includes(branchId) || state.pinned.length >= 4) return;
  selectionGeneration += 1;
  state.pinned.push(branchId);
  toolbarSignature = '';
  renderInteractiveWorkspace();
  return refresh();
}

function unpinBranch(branchId) {
  if (state.pinned.length <= 1) return;
  selectionGeneration += 1;
  state.pinned = state.pinned.filter((id) => id !== branchId);
  state.panels = state.panels.filter((panel) => panel.workspace.lane.branchId !== branchId);
  toolbarSignature = '';
  renderInteractiveWorkspace();
  return refresh();
}

function makeRegion(title) {
  const root = el('section', { class: 'panel-region', 'aria-label': title });
  const region = { root, formActive: false, pointerDown: false, signature: null, pending: null };
  root.addEventListener('focusin', () => {
    if (isEditing(root)) region.formActive = true;
  });
  root.addEventListener('focusout', (event) => {
    if (!root.contains(event.relatedTarget)) region.formActive = false;
    setTimeout(() => flushRegion(region), 0);
  });
  root.addEventListener('pointerdown', () => { region.pointerDown = true; });
  return region;
}

function flushRegion(region) {
  if (!region.pending || region.formActive || region.pointerDown || isEditing(region.root)) return;
  const { signature, draw } = region.pending;
  region.pending = null;
  if (signature === region.signature) return;
  region.root.replaceChildren();
  draw(region.root);
  region.signature = signature;
}

function updateRegion(region, key, draw) {
  const signature = JSON.stringify(key);
  region.pending = { signature, draw };
  flushRegion(region);
}

function createPanel(branchId) {
  const root = el('article', { class: 'branch-panel', 'data-branch-id': branchId });
  const header = el('header', { class: 'branch-header' });
  const surfaces = makeRegion('Surfaces');
  const composer = makeRegion('Inference composer');
  const runs = makeRegion('Live runs and artifacts');
  const chat = makeRegion('Contextual chat');
  const history = makeRegion('Branch chat history');
  const details = el('details', { class: 'branch-context' }, el('summary', {}, 'Context scope'));
  // Keep form regions separate from monitoring so typing does not freeze another
  // section of this branch, let alone another pinned branch.
  root.append(header, details, composer.root, runs.root, surfaces.root, chat.root, history.root);
  return { root, header, details, surfaces, composer, runs, chat, history,
    regions: [surfaces, composer, runs, chat, history], headerSignature: null };
}

function renderInteractiveWorkspace() {
  const p = state.projection;
  if (!p) return;
  const toolbar = $('workspace-toolbar');
  const signature = JSON.stringify([state.pinned, p.lanes.map((l) => [l.branchId, l.name])]);
  if (toolbarSignature !== signature) {
    toolbarSignature = signature;
    const options = p.lanes.filter((l) => !state.pinned.includes(l.branchId));
    const picker = el('select', { 'aria-label': 'Branch to pin', disabled: !options.length || state.pinned.length >= 4 },
      el('option', { value: '' }, 'Choose a branch'),
      options.map((lane) => el('option', { value: lane.branchId }, lane.name)));
    const name = el('input', { placeholder: 'Convergence name', 'aria-label': 'Workspace convergence name' });
    toolbar.replaceChildren(
      el('div', { class: 'row' },
        el('span', { class: 'badge violet' }, `${state.pinned.length}/4 branches pinned`),
        picker, el('button', { disabled: !options.length || state.pinned.length >= 4,
          onclick: () => { if (picker.value) void pinBranch(picker.value); } }, 'Pin branch')),
      el('div', { class: 'row' }, name,
        el('button', { class: 'primary', disabled: state.pinned.length < 2,
          onclick: () => act(async () => {
            // Convergence is a user command against precisely the displayed heads.
            const selected = state.panels.filter((panel) => state.pinned.includes(panel.workspace.lane.branchId));
            if (selected.length !== state.pinned.length || selected.length < 2) throw new Error('Wait for all pinned branches to load');
            const selection = selectionGeneration;
            const result = await api('POST', '/api/converge', {
              name: name.value.trim() || 'workspace-convergence',
              sourceNodeIds: selected.map((panel) => panel.workspace.lane.headNodeId),
              strategy: 'comparison',
            });
            name.value = '';
            // Never silently remove a source pin or undo a newer selection.
            if (selection === selectionGeneration && state.view === 'workspace') {
              await selectBranch(result.targetBranch.id);
            }
          }) }, 'Converge pinned heads')),
    );
  }
  const grid = $('workspace-grid');
  for (const id of workspacePanels.keys()) {
    if (!state.pinned.includes(id)) workspacePanels.delete(id);
  }
  for (const id of state.pinned) {
    if (!workspacePanels.has(id)) workspacePanels.set(id, createPanel(id));
  }
  const order = JSON.stringify(state.pinned);
  if (panelOrderSignature !== order) {
    panelOrderSignature = order;
    grid.replaceChildren(...state.pinned.map((id) => workspacePanels.get(id).root));
  }
  for (const id of state.pinned) {
    const panel = workspacePanels.get(id);
    const view = state.panels.find((item) => item.workspace.lane.branchId === id);
    if (!view) {
      panel.header.replaceChildren(el('div', { role: 'status', class: 'muted' }, 'Loading branch…'));
      continue;
    }
    const ws = view.workspace;
    const lane = ws.lane;
    const headerKey = JSON.stringify([lane.name, lane.status, lane.revision, state.pinned.length, ws.isolation]);
    if (panel.headerSignature !== headerKey) {
      panel.headerSignature = headerKey;
      panel.header.replaceChildren(
        el('div', { class: 'row' }, el('h2', {}, lane.name),
          el('span', { class: 'badge' }, lane.status), el('span', { class: 'badge' }, `rev ${lane.revision}`),
          el('button', { disabled: state.pinned.length === 1, 'aria-label': `Unpin ${lane.name}`,
            onclick: () => void unpinBranch(id) }, 'Unpin')),
      );
      if (lane.lastError) panel.header.append(el('div', { class: 'notice' }, lane.lastError.message));
      panel.details.replaceChildren(el('summary', {}, 'Context scope'),
        el('div', { class: 'muted' }, `${ws.isolation.ancestorCount} ancestors · session ${lane.nativeSessionMode}`),
        el('div', {}, `Included: ${ws.isolation.includedBranchIds.join(', ')}`),
        el('div', {}, `Excluded siblings: ${ws.isolation.excludedSiblingBranchIds.join(', ') || '–'}`));
    }
    updateRegion(panel.surfaces, ws.surfaces, (root) => {
      root.append(el('h3', {}, `Surfaces · ${ws.surfaces.length}`)); renderSurfaces(root, ws);
    });
    updateRegion(panel.composer, [state.caps, ws.surfaces.map((s) => [s.id, s.title, s.mode])],
      (root) => renderRunComposer(root, ws));
    updateRegion(panel.runs, [state.caps, ws.runs, ws.artifacts], (root) => {
      root.append(el('h3', {}, `Runs · ${ws.runs.length}`)); renderRunResults(root, ws);
    });
    updateRegion(panel.chat, id, (root) => {
      const text = el('textarea', { placeholder: 'Add context for this branch…', 'aria-label': `Chat turn for ${lane.name}` });
      const send = (kind) => act(async () => {
        const content = text.value.trim();
        if (!content) throw new Error('Enter context text');
        await api('POST', `/api/branches/${encodeURIComponent(id)}/interactions`, {
          payload: kind === 'chat_turn' ? { kind, role: 'user', content } : { kind, message: content },
        });
        text.value = '';
      });
      root.append(el('h3', {}, 'Contextual chat'),
        el('div', { class: 'muted' }, 'Record a turn or note locally. Use the inference composer to ask this branch.'),
        text, el('div', { class: 'row' },
          el('button', { onclick: () => send('chat_turn') }, 'Record turn'),
          el('button', { onclick: () => send('system_note') }, 'Add note')));
    });
    updateRegion(panel.history, view.turns, (root) => {
      root.append(el('h3', {}, 'Branch-local turns'));
      if (!view.turns.length) root.append(el('div', { class: 'muted' }, 'No recorded turns.'));
      for (const turn of view.turns) {
        root.append(el('div', { class: 'chat-turn' },
          el('span', { class: 'badge' }, turn.role),
          el('p', {}, turn.content),
          el('button', { onclick: () => inspect('node', turn.nodeId) }, 'Provenance')));
      }
    });
  }
}

/* ---------- inspector ---------- */

async function inspect(kind, id) {
  const generation = ++inspectGeneration;
  try {
    const result = await api('GET', `/api/provenance?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
    if (generation !== inspectGeneration) return;
    state.inspect = result;
  } catch (err) {
    if (generation !== inspectGeneration) return;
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

/* ---------- live events ---------- */

let refreshTimer = null;
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; refresh(); }, 120);
}

function connectEvents() {
  const status = $('sse-status');
  const source = new EventSource('/api/events');
  source.addEventListener('hello', () => { status.textContent = 'events live'; status.className = 'badge ok'; scheduleRefresh(); });
  source.addEventListener('interaction', scheduleRefresh);
  source.onerror = () => { status.textContent = 'events offline'; status.className = 'badge bad'; };
}

// A live refresh must not remove a button between pointer-down and its click.
$('workspace').addEventListener('pointerdown', () => { workspacePointerDown = true; });
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => {
    workspacePointerDown = false;
    setTimeout(flushWorkspace, 0);
    for (const panel of workspacePanels.values()) for (const region of panel.regions) {
      region.pointerDown = false;
      setTimeout(() => flushRegion(region), 0);
    }
  });
}
$('workspace').addEventListener('focusin', () => {
  if (isEditing()) workspaceFormActive = true;
});
document.addEventListener('focusout', (event) => {
  // Keep the form mounted when Tab moves from a field to its Apply button.
  if (!$('workspace').contains(event.relatedTarget)) workspaceFormActive = false;
  setTimeout(flushWorkspace, 0);
});

$('view-workspace').addEventListener('click', () => void switchView('workspace'));
$('view-explorer').addEventListener('click', () => void switchView('explorer'));

async function boot() {
  try {
    state.caps = await api('GET', '/api/capabilities');
  } catch (err) {
    showError(err);
  }
  await switchView('workspace');
  connectEvents();
}

boot();
