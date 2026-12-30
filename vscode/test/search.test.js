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
const { localMatches, mergeHits, highlight, renderRows, renderSearch } = require('../src/search-html.js');

const executed = [];
const fake = { env: { language: 'en' }, window: { showErrorMessage: () => {} }, commands: { executeCommand: async (...a) => { executed.push(a); } } };
const orig = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? fake : orig.call(this, request, ...rest); };
const { SearchView } = require('../src/search-view.js');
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
  assert.deepEqual(ids(localMatches(rows, 'api pool')), ['b', 'e', 'a', 'c']);
  assert.deepEqual(localMatches(rows, '  '), []);
});

test('localMatches finds tags with or without #, and Korean typed in either normalization form', () => {
  const rows = [row('a', { tags: ['infra'] }), row('b', { title: '검색을 빠르게' })];
  assert.deepEqual(ids(localMatches(rows, '#infra')), ['a']);
  assert.deepEqual(ids(localMatches(rows, '검색'.normalize('NFD'))), ['b']);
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
  assert.equal(posted[0].type, 'focus');
  executed.length = 0;
  await view.onMessage({ type: 'run', action: 'delete', id: 'a' });
  await view.onMessage({ type: 'run', action: 'open', id: 'nope' });
  assert.equal(executed.length, 0);
  await view.onMessage({ type: 'run', action: 'open', id: 'a' });
  assert.deepEqual([executed[0][0], executed[0][1].row.id], ['mycelium.open', 'a']);
});
