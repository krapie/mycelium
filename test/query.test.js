/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseQuery, hasFilters, passesFilters } from '../src/query.js';
import { useTempHome } from './helpers.js';

useTempHome();
const ext = createRequire(import.meta.url)('../vscode/src/query.js');
const { emptyNeutral } = await import('../src/schema.js');
const { saveRaw } = await import('../src/scanner.js');
const { reindex, search } = await import('../src/index-db.js');

const NOW = new Date(2026, 6, 15, 14, 0).getTime(); // a Wednesday
const day = (d) => new Date(2026, 6, d).getTime();

test('filters are taken out of the text; what is not a filter stays a word', () => {
  const q = parseQuery('agent:Codex pool #Infra folder:API size when:nonsense http://x #', NOW);
  assert.deepEqual(q, { text: 'pool size when:nonsense http://x #', agent: 'codex', folder: 'api', tags: ['infra'], since: null, until: null });
  assert.equal(hasFilters(parseQuery('plain words')), false);
});

test('periods are local calendar days, weeks starting on Monday', () => {
  const range = (s) => { const { since, until } = parseQuery(s, NOW); return [since, until]; };
  assert.deepEqual(range('when:today'), [day(15), null]);
  assert.deepEqual(range('when:yesterday'), [day(14), day(15)]);
  assert.deepEqual(range('when:week'), [day(13), null]);
  assert.deepEqual(range('last week'), [day(6), day(13)]);
  assert.deepEqual(range('지난주 배포'), [day(6), day(13)]);
  assert.deepEqual(range('when:month'), [day(1), null]);
  assert.deepEqual(range('when:7d'), [NOW - 7 * 86400000, null]);
  assert.deepEqual(range('when:2026-07-06'), [day(6), day(7)]);
  assert.equal(parseQuery('when:2026-02-31', NOW).text, 'when:2026-02-31');
});

test('the extension’s copy behaves the same', () => {
  const row = { source: 'codex', folder: 'Projects/API', tags: ['infra'], endedAt: new Date(2026, 6, 14, 10).toISOString() };
  for (const s of ['', 'a b', 'agent:codex', 'agent:claude x', 'folder:api #inf', '#nope', 'when:yesterday', 'last week foo', '이번주', 'when:2d', 'when:2026-07-14', 'when:2026-13-01', 'when:', 'agent:']) {
    assert.deepEqual(ext.parseQuery(s, NOW), parseQuery(s, NOW), s);
    assert.equal(ext.passesFilters(row, ext.parseQuery(s, NOW)), passesFilters(row, parseQuery(s, NOW)), s);
  }
});

test('search ranks sessions with every word first and one-exchange sessions last, and applies filters', () => {
  const talk = (n, text) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text }));
  const seed = (id, turns, over = {}) => saveRaw({ ...emptyNeutral(id, over.source || 'claude'), startedAt: '2026-02-01T00:00:00Z', turns, ...over });
  seed('one-word', talk(4, 'zebra zebra zebra zebra'));
  seed('both', talk(4, `zebra ${'filler '.repeat(200)} quokka`));
  seed('both-short', talk(2, 'zebra quokka'), { source: 'codex' });
  reindex();
  const ids = (query) => search({ query }).map((r) => r.id);
  assert.deepEqual(ids('zebra quokka'), ['both', 'both-short', 'one-word']);
  assert.deepEqual(ids('zebra agent:codex'), ['both-short']);
  assert.deepEqual(ids('agent:codex'), ['both-short']);
  assert.ok(search({ query: 'quokka' })[0].snippet.includes('quokka'));
});
