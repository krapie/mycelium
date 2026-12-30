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
import { existsSync, appendFileSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers.js';

useTempHome();
const { emptyNeutral } = await import('../src/schema.js');
const { saveRaw, loadRaw } = await import('../src/scanner.js');
const { saveConfig, loadConfig } = await import('../src/config.js');
const { TREE_DIR, HISTORY_PATH } = await import('../src/paths.js');
const { queueSuggestions, pendingSuggestions, smallFolders, move, classificationCandidates } = await import('../src/organize.js');
const { writePendingKnowledgeText, writeKnowledgeText, currentKnowledge, pendingKnowledgeReviews } = await import('../src/insight.js');
const { approveQueued, tidyFolders } = await import('../src/daemon/cycles.js');
const { listHistory, undoHistory, historyDiff, appliedToday, trimHistory } = await import('../src/history.js');
const { handle } = await import('../src/bridge.js');

const quiet = { log() {}, error() {} };
const call = async (method, params) => (await handle({ jsonrpc: '2.0', id: 1, method, params })).result;
const seed = (id, over = {}) => saveRaw({ ...emptyNeutral(id, 'claude'), startedAt: '2026-02-01T00:00:00Z', ...over });
const newest = () => listHistory()[0];
saveConfig({ ...loadConfig(), autoApproveSmartOrganize: true, autoApproveKnowledge: true });

test('an auto-filed session goes back where it was, its new folder goes away, and it is not filed again', () => {
  seed('m-1');
  queueSuggestions([{ id: 'm-1', folder: 'New/topic' }]);
  approveQueued(quiet);
  const e = newest();
  assert.deepEqual([e.kind, e.session, e.from, e.to, e.state], ['move', 'm-1', null, 'New/topic', 'applied']);
  assert.equal(appliedToday(), 1);

  assert.deepEqual(undoHistory([e.id]).undone, [e.id]);
  assert.equal(loadRaw('m-1').folder, null);
  assert.equal(existsSync(join(TREE_DIR, 'New', 'topic')), false);
  assert.equal(classificationCandidates().some((n) => n.id === 'm-1'), false);
  assert.equal(newest().state, 'undone');
  assert.equal(appliedToday(), 0);
  assert.deepEqual(undoHistory([e.id]).skipped, [{ id: e.id, reason: 'undone' }]);
});

test('a session moved by hand since is left alone', () => {
  seed('m-2');
  queueSuggestions([{ id: 'm-2', folder: 'A' }]);
  approveQueued(quiet);
  move('m-2', 'Mine');
  const e = newest();
  assert.deepEqual(undoHistory([e.id]).skipped, [{ id: e.id, reason: 'changed' }]);
  assert.equal(loadRaw('m-2').folder, 'Mine');
});

test('replaced knowledge comes back word for word; several updates unwind in order', () => {
  writeKnowledgeText('K', 'my own notes\n');
  for (const text of ['first\n', 'second\n']) {
    writePendingKnowledgeText('K', text);
    approveQueued(quiet);
  }
  assert.equal(currentKnowledge('K'), 'second\n');
  const [second, first] = listHistory();
  assert.deepEqual([first.state, second.state, second.created], ['changed', 'applied', false]);
  assert.equal(second.before, undefined, 'the list does not carry the texts');
  assert.deepEqual(historyDiff(second.id), { ok: true, folder: 'K', before: 'first\n', current: 'second\n' });
  assert.equal(undoHistory([first.id, second.id]).undone.length, 2);
  assert.equal(currentKnowledge('K'), 'my own notes\n');
});

test('undo removes knowledge that did not exist before, but never an edited one', () => {
  writePendingKnowledgeText('K2', 'made up\n');
  approveQueued(quiet);
  const e = newest();
  writeKnowledgeText('K2', 'made up, then corrected\n');
  assert.equal(undoHistory([e.id]).skipped[0].reason, 'changed');
  writeKnowledgeText('K2', 'made up\n');
  undoHistory([e.id]);
  assert.equal(currentKnowledge('K2'), null);
});

test('knowledge undone today is not applied again today: it waits for a person', () => {
  writePendingKnowledgeText('K2', 'made up again\n');
  approveQueued(quiet);
  assert.equal(currentKnowledge('K2'), null);
  assert.ok(pendingKnowledgeReviews().some((r) => r.folder === 'K2'));
});

test('only folders with one session, no subfolder and no knowledge count as small', () => {
  seed('f-1', { folder: 'F/one' });
  seed('f-2', { folder: 'F/two' });
  seed('f-3', { folder: 'F/two' });
  seed('f-4', { folder: 'F/known' });
  writeKnowledgeText('F/known', 'x');
  seed('f-5', { folder: 'F/parent' });
  seed('f-6', { folder: 'F/parent/child' });
  seed('f-7', { folder: 'Top' });
  assert.deepEqual(smallFolders().map((f) => f.folder).filter((f) => f.startsWith('F') || f === 'Top').sort(), ['F/one', 'F/parent/child']);
});

test('upkeep merges only small folders it filed itself, after a week, and not again once undone', () => {
  seed('t-1');
  queueSuggestions([{ id: 't-1', folder: 'T/auto' }]);
  approveQueued(quiet);
  assert.equal(tidyFolders(quiet), 0, 'too new');
  const lines = readFileSync(HISTORY_PATH, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  lines.at(-1).at = '2026-01-01T00:00:00.000Z';
  writeFileSync(HISTORY_PATH, lines.map((l) => JSON.stringify(l) + '\n').join(''));

  assert.equal(tidyFolders(quiet), 1);
  assert.equal(loadRaw('t-1').folder, 'T');
  assert.equal(loadRaw('f-1').folder, 'F/one', 'placed by a person');
  undoHistory([newest().id]);
  assert.equal(loadRaw('t-1').folder, 'T/auto');
  assert.equal(tidyFolders(quiet), 0);
});

test('bridge: fold on request, list, undo, and status counts', async () => {
  assert.deepEqual(await call('foldFolders', { folders: ['F/one', 'F/two'] }), { folded: 1 });
  assert.equal(loadRaw('f-1').folder, 'F');
  const [e] = await call('autoHistory', {});
  assert.equal(e.reason, 'folded');
  assert.ok((await call('upkeepStatus')).appliedToday >= 1);
  assert.deepEqual(await call('autoUndo', { ids: [e.id, 'nope'] }), { undone: [e.id], skipped: [{ id: 'nope', reason: 'missing' }] });
  assert.equal(loadRaw('f-1').folder, 'F/one');
  assert.ok((await call('sessions', { folder: 'F/one' })).some((r) => r.id === 'f-1'), 'index follows');
});

test('an entry written after a cut-off line is still readable', () => {
  appendFileSync(HISTORY_PATH, '{"id":"unfinished');
  writePendingKnowledgeText('Cut', 'text\n');
  approveQueued(quiet);
  assert.deepEqual([newest().folder, newest().state], ['Cut', 'applied']);
});

test('one change that cannot be applied stops neither the others nor the cycle', async () => {
  writeFileSync(join(TREE_DIR, 'Blocked'), 'a file, not a folder');
  seed('x-1');
  seed('x-2');
  queueSuggestions([{ id: 'x-1', folder: 'Blocked/in' }, { id: 'x-2', folder: 'Fine' }]);
  const errors = [];
  approveQueued({ log() {}, error: (l) => errors.push(l) });
  assert.equal(loadRaw('x-1').folder, null, 'not left half moved');
  assert.equal(loadRaw('x-2').folder, 'Fine');
  assert.equal(errors.length, 1);
  assert.equal(pendingSuggestions().length, 0, 'not retried forever');
});

test('applying the queue never turns approval back on', async () => {
  saveConfig({ ...loadConfig(), autoApproveSmartOrganize: false, autoApproveKnowledge: false });
  seed('q-1');
  queueSuggestions([{ id: 'q-1', folder: 'Q' }]);
  assert.deepEqual(await call('upkeepApplyQueued'), { filed: 0, knowledge: 0, errors: [] });
  assert.equal(loadRaw('q-1').folder, null);
  assert.equal(loadConfig().autoApproveSmartOrganize, false);
  saveConfig({ ...loadConfig(), autoApproveSmartOrganize: true, autoApproveKnowledge: true });
  assert.equal((await call('upkeepApplyQueued')).filed, 1);
  const [e] = await call('autoHistory', {});
  await call('autoUndo', { ids: [e.id] });
  assert.equal((await call('autoHistory', { limit: 1 }))[0].state, 'undone');
  assert.notEqual((await call('autoHistory', { limit: 1, standing: true }))[0].id, e.id, 'undone ones take no place');
});

test('a damaged line is skipped, and trimming keeps the newest entries with their undo marks', () => {
  const last = newest().id;
  appendFileSync(HISTORY_PATH, '{"id":"cut');
  appendFileSync(HISTORY_PATH, '\n');
  const before = listHistory({ limit: 5 });
  assert.equal(before[0].id, last);
  for (let i = 0; i < 620; i++) appendFileSync(HISTORY_PATH, JSON.stringify({ id: `x${i}`, at: '2026-01-02T00:00:00.000Z', kind: 'move', session: 'gone', from: null, to: 'Z', reason: 'suggested' }) + '\n');
  appendFileSync(HISTORY_PATH, JSON.stringify({ undo: 'x619', at: '2026-01-03T00:00:00.000Z' }) + '\n');
  trimHistory();
  const kept = listHistory({ limit: 1000 });
  assert.equal(kept.length, 300);
  assert.deepEqual([kept[0].id, kept[0].state], ['x619', 'undone']);
  assert.equal(pendingSuggestions().length, 0);
});
