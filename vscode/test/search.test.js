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
const { localMatches, recentGroups, mergeHits, highlight, renderRows, renderSearch } = require('../src/search-html.js');

const { parseQuery } = require('../src/query.js');
const { mainFolder } = require('../src/format.js');
const { strings } = require('../src/i18n.js');

const executed = [];
const fake = { env: { language: 'en' }, workspace: { workspaceFolders: [{ uri: { fsPath: '/repo' } }] }, window: { showErrorMessage: () => {} }, commands: { executeCommand: async (...a) => { executed.push(a); } } };
const orig = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? fake : orig.call(this, request, ...rest); };
const { SearchView } = require('../src/search-view.js');
const { historyItem } = require('../src/history.js');
Module._load = orig;

const row = (id, o = {}) => ({ id, title: null, folder: null, tags: [], summary: null, preview: null, source: 'claude-code', ...o });
const ids = (rows) => rows.map((r) => r.id);

test('localMatches needs every word, puts title matches first and keeps newest-first order', () => {
  const rows = [
    row('a', { summary: 'the api pool' }),
    row('b', { title: 'API pool sizing' }),
    row('c', { title: 'Pool', folder: 'Projects/api' }),
    row('d', { title: 'api only' }),
    row('e', { title: 'pool for the API' }),
  ];
  assert.deepEqual(ids(localMatches(rows, parseQuery('api pool'))), ['b', 'e', 'a', 'c']);
});

test('localMatches finds a tag as a word or as a #filter, and Korean typed in either normalization form', () => {
  const rows = [row('a', { tags: ['infra'] }), row('b', { title: '검색을 빠르게' })];
  assert.deepEqual(ids(localMatches(rows, parseQuery('#infra'))), ['a']);
  assert.deepEqual(ids(localMatches(rows, parseQuery('infra'))), ['a']);
  assert.deepEqual(ids(localMatches(rows, parseQuery('검색'.normalize('NFD')))), ['b']);
});

test('mergeHits only appends, so rows already on screen stay put', () => {
  assert.deepEqual(ids(mergeHits([row('a'), row('b')], [row('c'), row('b'), row('d')])), ['a', 'b', 'c', 'd']);
});

test('highlight escapes transcript text and treats the query literally', () => {
  assert.equal(highlight('<b>a.b</b>', 'a.b'), '&lt;b&gt;<mark>a.b</mark>&lt;/b&gt;');
  assert.equal(highlight('axb', 'a.b'), 'axb');
  assert.equal(highlight('R&D amp', 'amp'), 'R&amp;D <mark>amp</mark>');
});

test('renderRows escapes everything and offers only the actions a session has', () => {
  const html = renderRows([row('"><img src=x>', { title: '<script>x</script>', folder: '<i>', snippet: '<u>hit' })], { query: 'hit' });
  assert.doesNotMatch(html, /<script|<img|<i>|<u>/);
  const acts = (r) => [...renderRows([r], { query: 'x' }).matchAll(/data-action="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(acts(row('a')), ['resume', 'handoff']);
  assert.deepEqual(acts(row('a', { mergedFrom: ['x', 'y'] })), ['handoff']);
  assert.deepEqual(acts(row('a', { kind: 'backlog' })), ['backlogStart']);
});

test('the page script parses and runs only under its nonce', () => {
  const html = renderSearch({ nonce: 'abc', language: 'ko' });
  assert.match(html, /default-src 'none'/);
  assert.doesNotThrow(() => new Function(html.match(/<script nonce="abc">([\s\S]*?)<\/script>/)[1]));
});

function open(request) {
  const view = new SearchView({ request }, { language: 'en' });
  const posted = [];
  view.resolveWebviewView({ visible: true, webview: { onDidReceiveMessage() {}, postMessage: (m) => posted.push(m) }, onDidChangeVisibility() {}, onDidDispose() {} });
  return { view, posted, results: () => posted.filter((m) => m.type === 'results') };
}

test('a keystroke is answered from memory first, then full-text hits are added below', async () => {
  const { view, results } = open(async (_m, p) => (p.query ? [row('body', { snippet: 'pool' })] : [row('title', { title: 'pool' })]));
  await view.onMessage({ type: 'query', q: 'pool' });
  const [first, second] = results();
  assert.match(first.html, /id="r-title"/);
  assert.doesNotMatch(first.html, /id="r-body"/);
  assert.ok(second.html.indexOf('r-title') < second.html.indexOf('r-body'));
});

test('typing on asks the full-text index once, for the last query', async () => {
  const asked = [];
  const { view } = open(async (_m, p) => { if (p.query) asked.push(p.query); return []; });
  view.onMessage({ type: 'query', q: 'po' });
  view.onMessage({ type: 'query', q: 'poo' });
  await view.onMessage({ type: 'query', q: 'pool' });
  assert.deepEqual(asked, ['pool']);
});

test('a full-text answer that arrives after the query changed is dropped', async () => {
  let release;
  const { view, results } = open((_m, p) => (p.query ? new Promise((r) => { release = () => r([row('late')]); }) : Promise.resolve([])));
  const slow = view.onMessage({ type: 'query', q: 'pool' });
  while (!release) await new Promise((r) => setTimeout(r, 10));
  await view.onMessage({ type: 'query', q: '' });
  release();
  await slow;
  assert.ok(results().every((m) => !m.html.includes('late')));
});

test('focus waits for the page to load; only listed actions on shown rows run', async () => {
  const { view, posted } = open(async () => [row('a', { title: 'pool' })]);
  await view.focus();
  assert.equal(posted.length, 0);
  await view.onMessage({ type: 'ready', q: 'pool' });
  assert.equal(posted.filter((m) => m.type === 'focus').length, 1);
  executed.length = 0;
  await view.onMessage({ type: 'run', action: 'delete', id: 'a' });
  await view.onMessage({ type: 'run', action: 'open', id: 'nope' });
  assert.equal(executed.length, 0);
  await view.onMessage({ type: 'run', action: 'open', id: 'a' });
  assert.deepEqual([executed[0][0], executed[0][1].row.id], ['mycelium.open', 'a']);
});

test('one-exchange sessions rank below the rest; a CLI that sends no turn count changes nothing', () => {
  const rows = [row('short', { title: 'pool', turns: 2 }), row('long', { title: 'pool', turns: 9 }), row('note', { title: 'pool', turns: 0, kind: 'backlog' })];
  assert.deepEqual(ids(localMatches(rows, parseQuery('pool'))), ['long', 'note', 'short']);
  assert.deepEqual(ids(localMatches(rows.map(({ turns: _t, ...r }) => r), parseQuery('pool'))), ['short', 'long', 'note']);
});

test('with nothing typed: this project first, then the rest by day, nothing twice', () => {
  const now = new Date(2026, 6, 15, 12).getTime();
  const at = (d) => new Date(2026, 6, d, 9).toISOString();
  const rows = [row('t', { endedAt: at(15) }), row('here', { endedAt: at(15) }), row('y', { endedAt: at(14) }), row('here-old', { endedAt: '2026-01-01T00:00:00Z' })];
  const groups = recentGroups(rows, new Set(['here', 'here-old']), strings('en'), now);
  assert.deepEqual(groups.map((g) => [g.label, ids(g.rows)]), [['This project', ['here', 'here-old']], ['Today', ['t']], ['Yesterday', ['y']]]);
});

test('filters hold for full-text hits too, whatever the CLI returns', async () => {
  const asked = [];
  const { view, results } = open(async (_m, p) => {
    if (p.query) asked.push(p.query);
    return p.query ? [row('cx', { source: 'codex' }), row('cl')] : [];
  });
  await view.onMessage({ type: 'query', q: 'pool agent:codex' });
  assert.deepEqual(asked, ['pool']);
  assert.match(results().at(-1).html, /id="r-cx"/);
  assert.doesNotMatch(results().at(-1).html, /id="r-cl"/);
});

test('a row’s right-click menu carries the element the commands expect', () => {
  const html = renderRows([row('a', { title: 'say "hi" & <b>' })], { query: '' });
  const attr = html.match(/data-vscode-context="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const el = JSON.parse(attr);
  assert.deepEqual([el.webviewSection, el.type, el.row.id, el.row.title], ['session', 'session', 'a', 'say "hi" & <b>']);
});

test('the folder whose knowledge a new session gets is the one most sessions here are filed in', () => {
  assert.equal(mainFolder([row('a', { folder: 'X' }), row('b', { folder: 'Y' }), row('c', { folder: 'Y' }), row('d'), row('e')]), 'Y');
  assert.equal(mainFolder([row('a'), row('b', { folder: '_archive/old' })]), null);
});

test('a history row says what changed, where, and when it can no longer be undone', () => {
  const t = strings('en');
  const now = Date.parse('2026-07-15T12:00:00Z');
  const e = { id: '1', at: '2026-07-15T11:00:00Z', kind: 'move', session: 'abcdefghij', from: null, to: 'P/api', reason: 'suggested', state: 'applied' };
  assert.equal(historyItem(e, { t, language: 'en', now }).description, 'New → P/api · 1h ago');
  assert.equal(historyItem({ ...e, reason: 'created' }, { t, language: 'en', now }).description, 'New → P/api (new folder) · 1h ago');
  assert.match(historyItem({ ...e, state: 'changed' }, { t, language: 'en', now }).description, /can’t be undone/);
  assert.match(historyItem({ ...e, kind: 'knowledge', folder: 'P', created: true }, { t, language: 'en', now }).description, /knowledge created/);
});
