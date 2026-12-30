/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { renderCalendarView, monthCounts, dayInQuery, withDay } = require('../src/calendar-view-html.js');

const executed = [];
const fake = { env: { language: 'en' }, workspace: { workspaceFolders: [] }, window: { showErrorMessage: () => {} }, commands: { executeCommand: async (...a) => { executed.push(a); } } };
const orig = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? fake : orig.call(this, request, ...rest); };
const { SearchView } = require('../src/search-view.js');
const { CalendarView } = require('../src/calendar-view.js');
Module._load = orig;

const NOW = new Date(2026, 6, 15, 12).getTime();
const at = (m, d, h = 9) => new Date(2026, m - 1, d, h).toISOString();
const ROWS = [
  { id: 'a', title: 'pool', source: 'codex', tags: [], endedAt: at(7, 14, 23) },
  { id: 'b', title: 'other', source: 'claude', tags: [], startedAt: at(7, 14, 0) },
  { id: 'c', title: 'pool', source: 'claude', tags: [], endedAt: at(6, 30) },
  { id: 'd', title: 'no date', source: 'claude', tags: [] },
];

const webview = (posted) => ({ visible: true, webview: { onDidReceiveMessage() {}, postMessage: (m) => posted.push(m) }, onDidChangeVisibility() {}, onDidDispose() {} });

/** Both views, wired as extension.js does; `apply` is what the search page does with a `setQuery`. */
async function open() {
  const search = new SearchView({ request: async (_m, p) => (p.dir ? [] : ROWS) }, { language: 'en' });
  const calendar = new CalendarView(search, { language: 'en', now: () => NOW });
  const list = [];
  const grid = [];
  search.resolveWebviewView(webview(list));
  calendar.resolveWebviewView(webview(grid));
  const apply = async () => {
    const set = list.filter((m) => m.type === 'setQuery').at(-1);
    await search.onMessage({ type: 'query', q: set.q });
    await new Promise((r) => setImmediate(r));
    return set.q;
  };
  return { search, calendar, list, grid, apply };
}
const marked = (m) => m.html.match(/class="day[^"]*selected" data-action="day" data-date="([^"]+)"/)?.[1];

test('a month counts sessions on the local day they were last active', () => {
  assert.deepEqual(monthCounts(ROWS, 2026, 7), { 14: 2 });
  assert.deepEqual(monthCounts(ROWS, 2026, 6), { 30: 1 });
});

test('a day replaces whatever period the search had and keeps the rest', () => {
  assert.equal(withDay('pool when:7d agent:codex', '2026-07-14'), 'pool agent:codex when:2026-07-14');
  assert.equal(withDay('지난주 배포', '2026-07-14'), '배포 when:2026-07-14');
  assert.equal(withDay('last week when:today', null), '');
  assert.equal(dayInQuery('pool when:2026-07-14'), '2026-07-14');
  assert.equal(dayInQuery('pool when:7d'), null);
});

test('picking a day limits the list to it, marks it, and picking it again lifts it', async () => {
  const { search, calendar, list, grid, apply } = await open();
  await search.onMessage({ type: 'ready', q: 'agent:codex' });
  await calendar.onMessage({ type: 'ready' });
  assert.equal(grid.at(-1).title, 'July 2026');
  await calendar.onMessage({ type: 'day', date: '2026-07-14' });
  assert.equal(await apply(), 'agent:codex when:2026-07-14');
  assert.match(list.at(-1).html, /id="r-a"/);
  assert.doesNotMatch(list.at(-1).html, /id="r-(b|c|d)"/);
  assert.equal(marked(grid.at(-1)), '2026-07-14');
  await calendar.onMessage({ type: 'day', date: '2026-07-14' });
  assert.equal(await apply(), 'agent:codex');
  assert.equal(marked(grid.at(-1)), undefined);
});

test('a day typed into the box moves the calendar to its month; other typing does not redraw it', async () => {
  const { search, calendar, grid } = await open();
  await calendar.onMessage({ type: 'ready' });
  await search.onMessage({ type: 'ready', q: 'when:2026-06-30' });
  await new Promise((r) => setImmediate(r));
  assert.equal(grid.at(-1).title, 'June 2026');
  const drawn = grid.length;
  await search.onMessage({ type: 'query', q: 'when:2026-06-30 agent:claude' });
  assert.equal(grid.length, drawn);
});

test('a day picked while the session list is closed opens it and is applied once it has loaded', async () => {
  const { search, calendar, list } = await open();
  executed.length = 0;
  await calendar.onMessage({ type: 'day', date: '2026-07-14' });
  assert.deepEqual(executed, [['mycelium.searchBox.focus']]);
  assert.equal(list.length, 0);
  await search.onMessage({ type: 'ready', q: 'pool' });
  assert.equal(list.find((m) => m.type === 'setQuery').q, 'pool when:2026-07-14');
});

test('months roll over the year, and messages that are not a day are ignored', async () => {
  const { search, calendar, grid } = await open();
  await search.onMessage({ type: 'ready', q: '' });
  await calendar.onMessage({ type: 'ready' });
  for (let i = 0; i < 7; i++) await calendar.onMessage({ type: 'month', delta: -1 });
  assert.equal(grid.at(-1).title, 'December 2025');
  await calendar.onMessage({ type: 'today' });
  assert.equal(grid.at(-1).title, 'July 2026');
  await calendar.onMessage({ type: 'day', date: '"><img>' });
  assert.equal(search.wantDay, undefined);
});

test('the page script parses and runs only under its nonce', () => {
  const html = renderCalendarView({ nonce: 'abc', language: 'ko' });
  assert.match(html, /default-src 'none'/);
  assert.doesNotThrow(() => new Function(html.match(/<script nonce="abc">([\s\S]*?)<\/script>/)[1]));
});
