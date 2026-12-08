'use strict';

const state = { view: null };

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function showError(err) {
  const banner = document.getElementById('error');
  if (!err) {
    banner.hidden = true;
    banner.textContent = '';
    return;
  }
  banner.hidden = false;
  banner.textContent = err.message || 'Exploration impossible';
}

async function api(method, path, body) {
  const init = { method, headers: { accept: 'application/json' } };
  if (method === 'POST') {
    init.headers['content-type'] = 'application/json';
    init.headers['x-iui-playground'] = '1';
    init.body = JSON.stringify(body || {});
  }
  const response = await fetch(path, init);
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error((data && data.message) || `HTTP ${response.status}`);
  return data;
}

function render() {
  const view = state.view;
  if (!view) return;
  document.getElementById('title').textContent = view.title;
  const root = document.getElementById('document');
  root.replaceChildren();
  for (const paragraph of view.paragraphs) {
    const results = view.results.filter((result) => result.paragraphId === paragraph.id);
    const notes = results.map((result) => el('aside', { class: 'result' },
      el('h2', {}, 'Résultat'),
      el('p', {}, result.text)));
    root.append(el('article', { class: 'passage' },
      el('p', { class: 'reading' }, paragraph.text),
      el('button', { type: 'button', onclick: () => explore(paragraph.id) }, 'Explorer ce passage'),
      notes.length ? el('div', { class: 'results' }, notes) : null));
  }
}

async function explore(paragraphId) {
  try {
    showError(null);
    state.view = await api('POST', `/api/paragraphs/${encodeURIComponent(paragraphId)}/explore`, {});
    render();
  } catch (err) {
    showError(err);
  }
}

async function boot() {
  try {
    state.view = await api('GET', '/api/document');
    render();
  } catch (err) {
    showError(err);
  }
}

boot();
