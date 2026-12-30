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
const { esc } = require('./panel-html.js');

const pad2 = (n) => String(n).padStart(2, '0');
const dayKey = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

/** Sessions per day of one month, by last activity in local time: the day `when:` finds them under. */
function monthCounts(rows, year, month) {
  const prefix = `${year}-${pad2(month)}-`;
  const counts = {};
  for (const r of rows) {
    const at = Date.parse(r.endedAt || r.startedAt || '');
    if (Number.isNaN(at)) continue;
    const key = dayKey(at);
    if (key.startsWith(prefix)) counts[Number(key.slice(8))] = (counts[Number(key.slice(8))] || 0) + 1;
  }
  return counts;
}

const PERIOD = /(^|\s)(?:when:\S+|(?:last|this) week|지난주|이번주)(?=\s|$)/gi;

/** The day a search is limited to with `when:2026-12-24`, or null. */
const dayInQuery = (query) => /(?:^|\s)when:(\d{4}-\d{2}-\d{2})(?=\s|$)/i.exec(query || '')?.[1] ?? null;

/** The same search limited to `date` instead of any period it had; null removes the period. */
function withDay(query, date) {
  const rest = String(query || '').normalize('NFC').replace(PERIOD, '$1').split(/\s+/).filter(Boolean);
  return [...rest, ...(date ? [`when:${date}`] : [])].join(' ');
}

const CSS = `
* { box-sizing: border-box; }
body { margin: 0; padding: 4px 12px 8px; color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.head { display: flex; align-items: center; margin-bottom: 2px; }
#title { margin-right: auto; padding: 2px 0; font-weight: 600; }
.nav { width: 24px; height: 22px; padding: 0; border-radius: 4px; }
.nav:hover { background: var(--vscode-toolbar-hoverBackground); }
#grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; }
.wd { text-align: center; font-size: 0.8em; color: var(--vscode-descriptionForeground); }
.day { --lv: 0; height: 24px; padding: 0; text-align: center; border-radius: 3px;
  background: color-mix(in srgb, var(--vscode-textLink-foreground) calc(var(--lv) * 17%), transparent); }
.day.lv0 { color: var(--vscode-descriptionForeground); }
.day.lv1 { --lv: 1; } .day.lv2 { --lv: 2; } .day.lv3 { --lv: 3; }
.day:hover { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.day.today .d { font-weight: 700; text-decoration: underline; text-underline-offset: 3px; }
.day.selected { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
.day .n { display: none; }
`;

const SCRIPT = `const vscode = acquireVsCodeApi();
const grid = document.getElementById('grid'), title = document.getElementById('title');
const at = (date) => grid.querySelector('[data-date="' + date + '"]');
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el) vscode.postMessage({ type: el.dataset.action, date: el.dataset.date, delta: Number(el.dataset.delta) });
});
grid.addEventListener('keydown', (e) => {
  const el = e.target.closest('.day');
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
  if (!el || !step) return;
  e.preventDefault();
  const d = new Date(el.dataset.date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + step);
  const date = d.toISOString().slice(0, 10);
  if (at(date)) at(date).focus();
  else vscode.postMessage({ type: 'month', delta: Math.sign(step), focus: date });
});
window.addEventListener('message', ({ data: m }) => {
  if (m.type !== 'month') return;
  const focus = m.focus || (document.activeElement && document.activeElement.dataset.date);
  title.textContent = m.title;
  grid.setAttribute('aria-label', m.title);
  grid.innerHTML = m.html;
  if (focus && at(focus)) at(focus).focus();
});
vscode.postMessage({ type: 'ready' });`;

/** The sidebar calendar page. The month arrives as a message, so changing it never reloads the page (which would drop focus). */
function renderCalendarView({ nonce, language = 'en' }) {
  const c = strings(language).cal;
  return `<!DOCTYPE html>
<html lang="${esc(language)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">${CSS}</style></head>
<body>
<div class="head"><button id="title" data-action="today" title="${esc(c.today)}"></button>
<button class="nav" data-action="month" data-delta="-1" aria-label="${esc(c.prev)}">‹</button>
<button class="nav" data-action="month" data-delta="1" aria-label="${esc(c.next)}">›</button></div>
<div id="grid" role="group"></div>
<script nonce="${nonce}">${SCRIPT}</script>
</body></html>`;
}

module.exports = { renderCalendarView, monthCounts, dayInQuery, withDay, dayKey };
