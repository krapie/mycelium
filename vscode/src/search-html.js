/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

'use strict';
const { strings } = require('./i18n.js');
const { relativeTime, groupByRecency, agentKey, agentLabel } = require('./format.js');
const { esc } = require('./panel-html.js');
const { passesFilters } = require('./query.js');

const MAX_ROWS = 100;
const HERE_ROWS = 5;

const norm = (s) => String(s || '').normalize('NFC').toLowerCase();
const words = (text) => norm(text).split(/\s+/).filter(Boolean);
// One question and one answer: a `claude -p` call or a false start (`turns` comes with a CLI newer than 0.6.3).
const isShort = (r) => r.kind !== 'backlog' && typeof r.turns === 'number' && r.turns <= 2;

/**
 * What can be answered from the rows already in memory, on the keystroke
 * itself: sessions that pass the filters and carry every word in their title,
 * tags, folder, summary or first message. `query` is parseQuery()'s result.
 * Title matches come first and one-exchange sessions last; `rows` is newest
 * first and that order is kept within each group.
 */
function localMatches(rows, query) {
  const ws = words(query.text);
  const inTitle = [];
  const elsewhere = [];
  for (const r of rows) {
    if (!passesFilters(r, query)) continue;
    const title = norm(r.title);
    if (ws.every((w) => title.includes(w))) {
      inTitle.push(r);
      continue;
    }
    const all = [title, norm(r.folder), norm((r.tags || []).join(' ')), norm(r.summary), norm(r.preview)].join('\n');
    if (ws.every((w) => all.includes(w))) elsewhere.push(r);
  }
  const longFirst = (list) => [...list.filter((r) => !isShort(r)), ...list.filter(isShort)];
  return ws.length ? [...longFirst(inTitle), ...longFirst(elsewhere)] : inTitle;
}

/**
 * The list while nothing is typed: the latest sessions of this window's
 * project, then everything else by day. `here` holds the ids that ran in it.
 */
function recentGroups(rows, here, t, now = Date.now()) {
  const local = rows.filter((r) => here.has(r.id)).slice(0, HERE_ROWS);
  const shown = new Set(local.map((r) => r.id));
  const rest = groupByRecency(rows.filter((r) => !shown.has(r.id)), now).map((g) => ({ label: t[g.key], rows: g.rows }));
  return local.length ? [{ label: t.find.here, rows: local }, ...rest] : rest;
}

/** Full-text hits go below the instant ones, never between them: a row must not move away from under the pointer when they arrive. */
function mergeHits(local, hits) {
  const seen = new Set(local.map((r) => r.id));
  return [...local, ...hits.filter((r) => !seen.has(r.id))];
}

/** Escaped text with the query's words marked. */
function highlight(text, query) {
  const s = String(text || '').normalize('NFC');
  const ws = words(query).sort((a, b) => b.length - a.length);
  if (!ws.length) return esc(s);
  const re = new RegExp(`(${ws.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return s.split(re).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('');
}

const svg = (d) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;
const PLAY = svg('M5 3.5v9l7.5-4.5z');
const SWAP = svg('M3 5h9.5M10 2.5L12.5 5 10 7.5M13 11H3.5M6 8.5L3.5 11 6 13.5');

// What a row's right-click menu gets: the commands take the same element the
// folder tree hands them, and `viewItem` picks the entries (package.json).
function menuContext(r, key) {
  const row = { id: r.id, title: r.title, folder: r.folder, source: r.source, kind: r.kind, mergedFrom: r.mergedFrom, splitFrom: r.splitFrom };
  return JSON.stringify({ webviewSection: key === 'backlog' ? 'backlog' : key === 'merged' ? 'product' : 'session', type: 'session', row, preventDefaultContextMenuItems: true });
}

function renderGroups(groups, opts) {
  return groups.map((g) => `<li class="group" role="presentation">${esc(g.label)}</li>${renderRows(g.rows, opts)}`).join('');
}

function renderRows(rows, { query, language = 'en', now = Date.now() }) {
  const t = strings(language);
  return rows.slice(0, MAX_ROWS).map((r) => {
    const key = agentKey(r);
    const label = r.title || (r.preview || '').slice(0, 70) || r.id.slice(0, 8);
    const meta = [relativeTime(r.endedAt || r.startedAt, now, language), r.folder || t.unfiled, agentLabel(r)].filter(Boolean).join(' · ');
    const act = (action, name, icon) => `<button class="act" tabindex="-1" data-action="${action}" title="${esc(name)}" aria-label="${esc(name)}">${icon}</button>`;
    // Same rule as the tree's inline icons: a backlog note only starts, a merge/split product can't be resumed.
    const acts = key === 'backlog' ? act('backlogStart', t.backlogStart, PLAY) : (key === 'merged' ? '' : act('resume', t.resume, PLAY)) + act('handoff', t.handoff, SWAP);
    return `<li class="row agent-${key}" id="r-${esc(r.id)}" role="option" aria-selected="false" data-id="${esc(r.id)}" data-vscode-context="${esc(menuContext(r, key))}" title="${esc(r.summary || label)}">`
      + `<span class="dot"></span><span class="text"><span class="title">${highlight(label, query)}</span><span class="meta">${esc(meta)}</span>`
      + `${r.snippet ? `<span class="snip">${highlight(r.snippet, query)}</span>` : ''}</span><span class="acts">${acts}</span></li>`;
  }).join('');
}

const CSS = `
* { box-sizing: border-box; }
html, body { height: 100%; }
body { margin: 0; padding: 0; display: flex; flex-direction: column; color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
.box { flex: none; padding: 6px 12px 4px; }
input { width: 100%; padding: 4px 6px; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background);
  border: 1px solid var(--vscode-input-border, transparent); border-radius: 2px; }
input::placeholder { color: var(--vscode-input-placeholderForeground); }
input:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
input::-webkit-search-cancel-button { display: none; }
#status:empty { display: none; }
#status { flex: none; padding: 0 12px 4px; font-size: 0.88em; color: var(--vscode-descriptionForeground); }
#list { flex: 1; min-height: 0; overflow-y: auto; margin: 0; padding: 0; list-style: none; }
.group { padding: 8px 12px 2px; font-size: 0.85em; font-weight: 600; color: var(--vscode-descriptionForeground); }
.row { --agent: var(--vscode-mycelium-agent-claude, #8ab4d8); position: relative; display: flex; gap: 8px; padding: 4px 12px; cursor: pointer; }
.agent-codex { --agent: var(--vscode-mycelium-agent-codex, #d4a24e); }
.agent-kiro { --agent: var(--vscode-mycelium-agent-kiro, #e08fb0); }
.agent-opencode { --agent: var(--vscode-mycelium-agent-opencode, #6bcf8f); }
.agent-merged { --agent: var(--vscode-mycelium-agent-merged, #a8c25a); }
.agent-backlog { --agent: var(--vscode-mycelium-agent-backlog, #7fe0c4); }
.row:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-list-hoverForeground, inherit); }
.row.active { background: var(--vscode-list-inactiveSelectionBackground); color: var(--vscode-list-inactiveSelectionForeground, inherit); outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.dot { flex: none; width: 8px; height: 8px; margin-top: 5px; border-radius: 50%; background: var(--agent); }
.text { flex: 1; min-width: 0; }
.text > span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta, .snip { font-size: 0.88em; color: var(--vscode-descriptionForeground); }
mark { color: inherit; background: var(--vscode-editor-findMatchHighlightBackground); }
.acts { display: none; flex: none; align-items: flex-start; gap: 2px; }
.row:hover .acts, .row.active .acts { display: flex; }
.act { display: flex; padding: 3px; border: 0; border-radius: 4px; color: inherit; background: none; cursor: pointer; }
.act:hover { background: var(--vscode-toolbar-hoverBackground); }
.act svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
`;

// Enter while an IME is composing commits the syllable (Korean, Japanese…); it must not also open a session.
const SCRIPT = `const vscode = acquireVsCodeApi();
const q = document.getElementById('q'), list = document.getElementById('list'), status = document.getElementById('status');
let active = null;
const rows = () => [...list.querySelectorAll('.row')];
function setActive(row, scroll) {
  for (const r of rows()) { r.classList.toggle('active', r === row); r.setAttribute('aria-selected', String(r === row)); }
  active = row ? row.dataset.id : null;
  if (row) { q.setAttribute('aria-activedescendant', row.id); if (scroll) row.scrollIntoView({ block: 'nearest' }); }
  else q.removeAttribute('aria-activedescendant');
}
function changed() { active = null; list.scrollTop = 0; vscode.setState({ q: q.value }); vscode.postMessage({ type: 'query', q: q.value }); }
q.addEventListener('input', changed);
q.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const all = rows(), at = all.findIndex((r) => r.dataset.id === active);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (all.length) setActive(all[Math.max(0, Math.min(all.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))], true);
  } else if (e.key === 'Enter') {
    const row = all[at];
    if (row) vscode.postMessage({ type: 'run', action: 'open', id: row.dataset.id });
  } else if (e.key === 'Escape' && q.value) { q.value = ''; changed(); }
});
list.addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  const act = e.target.closest('[data-action]');
  setActive(row);
  vscode.postMessage({ type: 'run', action: act ? act.dataset.action : 'open', id: row.dataset.id });
});
window.addEventListener('message', ({ data: m }) => {
  if (m.type === 'focus') { q.focus(); q.select(); }
  if (m.type === 'setQuery') { q.value = m.q; changed(); }
  if (m.type === 'results' && m.q === q.value) {
    list.innerHTML = m.html;
    status.textContent = m.status;
    // Nothing typed: no row is marked until an arrow key asks for one.
    setActive(rows().find((r) => r.dataset.id === active) || (q.value.trim() && rows()[0]) || null);
  }
});
q.value = (vscode.getState() || {}).q || '';
vscode.postMessage({ type: 'ready', q: q.value });`;

/** The sidebar search page: an input and an empty list. Results arrive as messages, so typing never reloads the page (which would drop focus). */
function renderSearch({ nonce, language = 'en' }) {
  const f = strings(language).find;
  return `<!DOCTYPE html>
<html lang="${esc(language)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">${CSS}</style></head>
<body>
<div class="box"><input id="q" type="search" autocomplete="off" spellcheck="false" placeholder="${esc(f.placeholder)}" title="${esc(f.tip)}" aria-label="${esc(f.placeholder)}" role="combobox" aria-expanded="true" aria-controls="list"></div>
<div id="status" role="status"></div>
<ul id="list" role="listbox" aria-label="${esc(f.results)}"></ul>
<script nonce="${nonce}">${SCRIPT}</script>
</body></html>`;
}

module.exports = { recentGroups, renderGroups, localMatches, mergeHits, highlight, renderRows, renderSearch, MAX_ROWS };
