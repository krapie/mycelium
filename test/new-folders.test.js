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
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers.js';

useTempHome();
const { emptyNeutral } = await import('../src/schema.js');
const { saveRaw, loadRaw, allRaw } = await import('../src/scanner.js');
const { saveConfig, loadConfig } = await import('../src/config.js');
const { TREE_DIR } = await import('../src/paths.js');
const { move, mkdir, pendingSuggestions, clearSuggestions } = await import('../src/organize.js');
const { smartOrganizeCycle } = await import('../src/daemon/cycles.js');
const { listHistory, undoHistory } = await import('../src/history.js');
const { __setTestProvider, __clearTestProvider } = await import('../src/llm.js');

const quiet = { log() {}, error() {} };
const seed = (id, over = {}) => {
  const n = { ...emptyNeutral(id, 'claude'), startedAt: '2026-02-01T00:00:00Z', ...over };
  n.extracted = { ...n.extracted, summary: `about ${id}` };
  saveRaw(n);
};
const auto = (on) => saveConfig({ ...loadConfig(), autoApproveSmartOrganize: on });
const folderOf = (id) => loadRaw(id).folder;

/** One cycle against canned replies; returns the grouping prompts it sent. */
async function cycle({ placements = [], folders = [] }) {
  const asked = [];
  __setTestProvider(async (p) => {
    if (p.includes('"folders":[')) {
      asked.push(p);
      return JSON.stringify({ folders });
    }
    return JSON.stringify({ placements });
  });
  await smartOrganizeCycle(quiet);
  return asked;
}

// Each test starts with nothing left to classify from the one before.
test.beforeEach(() => {
  for (const n of allRaw()) if (n.organizedBy !== 'human') move(n.id, 'Done');
});
test.afterEach(() => __clearTestProvider());

test('two unfiled sessions on a new topic get a folder, marked as new, and undoing both removes it', async () => {
  auto(true);
  mkdir('Done');
  seed('a-1');
  seed('a-2');
  seed('a-3');
  const asked = await cycle({ folders: [{ folder: 'Dev/robot', ids: ['a-1', 'a-2'], reason: 'same robot' }] });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /- Done/, 'existing folders are listed');
  assert.deepEqual(['a-1', 'a-2', 'a-3'].map(folderOf), ['Dev/robot', 'Dev/robot', null]);
  const made = listHistory().filter((e) => e.to === 'Dev/robot');
  assert.deepEqual(made.map((e) => e.reason), ['created', 'created']);
  undoHistory(made.map((e) => e.id));
  assert.equal(folderOf('a-1'), null);
  assert.equal(existsSync(join(TREE_DIR, 'Dev', 'robot')), false);
});

test('a group is refused when it is one session, unknown, taken, unsafe, reserved or too deep', async () => {
  auto(true);
  seed('b-1');
  seed('b-2');
  mkdir('Dev/API');
  const ids = ['b-1', 'b-2'];
  await cycle({
    folders: [
      { folder: 'Lone', ids: ['b-1'] },
      { folder: 'Twice', ids: ['b-1', 'b-1'] },
      { folder: 'Unknown', ids: ['b-1', 'nope'] },
      { folder: 'dev/api', ids },
      { folder: '../out', ids },
      { folder: '_archive/x', ids },
      { folder: 'a/b/c/d', ids },
      { folder: 7, ids },
      { folder: 'NoIds' },
      null,
    ],
  });
  assert.deepEqual(ids.map(folderOf), [null, null]);
});

test('a lone unfiled session does not open a folder unreviewed, but a filed one may move to a new subfolder', async () => {
  auto(true);
  seed('c-1');
  seed('c-2', { folder: 'Work', organizedBy: 'auto' });
  await cycle({ placements: [{ id: 'c-1', folder: 'Solo' }, { id: 'c-2', folder: 'Work/logging' }] });
  assert.equal(folderOf('c-1'), null);
  assert.equal(folderOf('c-2'), 'Work/logging');
});

test('the question is asked again only when a run leaves another session over', async () => {
  auto(true);
  seed('d-1');
  seed('d-2');
  assert.equal((await cycle({})).length, 1);
  assert.equal((await cycle({})).length, 0, 'both are cooling down');
  seed('d-3');
  assert.match((await cycle({}))[0], /id:d-1[\s\S]*id:d-3|id:d-3[\s\S]*id:d-1/, 'earlier leftovers are looked at with the new one');
});

test('without automatic approval the new folder waits for review', async () => {
  auto(false);
  seed('e-1');
  seed('e-2');
  await cycle({ folders: [{ folder: 'Dev/kite', ids: ['e-1', 'e-2'] }] });
  assert.deepEqual(pendingSuggestions().map((p) => p.folder), ['Dev/kite', 'Dev/kite']);
  assert.equal(folderOf('e-1'), null);
  clearSuggestions(['e-1', 'e-2']);
});
