/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { ensureDirs, HISTORY_PATH } from './paths.js';
import { loadRaw } from './scanner.js';
import { move, removeIfEmpty } from './organize.js';
import { currentKnowledge, restoreKnowledge } from './insight.js';

/**
 * What upkeep changed without asking, and how to take it back. One JSON
 * object per line, append-only: the daemon, the TUI and the editor's `serve`
 * all write here, and an append can't lose another process's line the way
 * rewriting the file could. An undo is a line of its own. Machine-local (see
 * paths.js's LOCAL_DIR).
 */
const MAX_ENTRIES = 300;

const hash = (text) => createHash('sha256').update(text).digest('hex');

// A crash can leave the last line unfinished. Joined to it, the next entry
// would be unreadable too, and with it the text it keeps for undo.
function endsMidLine() {
  if (!existsSync(HISTORY_PATH)) return false;
  const fd = openSync(HISTORY_PATH, 'r');
  try {
    const { size } = fstatSync(fd);
    const last = Buffer.alloc(1);
    return size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
  } finally {
    closeSync(fd);
  }
}

function append(line) {
  ensureDirs();
  appendFileSync(HISTORY_PATH, (endsMidLine() ? '\n' : '') + JSON.stringify(line) + '\n');
}

function readEntries() {
  if (!existsSync(HISTORY_PATH)) return [];
  const byId = new Map();
  for (const line of readFileSync(HISTORY_PATH, 'utf8').split('\n')) {
    if (!line) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // a line cut short by a crash
    }
    if (e.undo) {
      const target = byId.get(e.undo);
      if (target) target.undoneAt = e.at;
    } else byId.set(e.id, e);
  }
  return [...byId.values()];
}

/** Keeps the file bounded. Run by the daemon only, once per cycle, so a rewrite rarely meets another writer. */
export function trimHistory() {
  const entries = readEntries();
  if (entries.length <= MAX_ENTRIES * 2) return;
  const tmp = `${HISTORY_PATH}.tmp`;
  const lines = entries.slice(-MAX_ENTRIES).flatMap(({ undoneAt, ...e }) => (undoneAt ? [e, { undo: e.id, at: undoneAt }] : [e]));
  writeFileSync(tmp, lines.map((l) => JSON.stringify(l) + '\n').join(''));
  renameSync(tmp, HISTORY_PATH);
}

/** A session upkeep filed. `reason`: 'suggested' (smart organize), 'created' (same, into a folder made for it) or 'folded' (its one-session folder was merged into the parent). */
export function recordMove({ session, from, to, reason }) {
  append({ id: randomUUID(), at: new Date().toISOString(), kind: 'move', session, from: from || null, to, reason });
}

/** Call BEFORE overwriting KNOWLEDGE.md: this entry holds the only copy of the text being replaced. */
export function recordKnowledge({ folder, before, after }) {
  append({ id: randomUUID(), at: new Date().toISOString(), kind: 'knowledge', folder, before, after: hash(after) });
}

// 'changed': someone (or a later update) has touched it since, so putting the
// old state back would destroy that newer work.
function stateOf(e, load = loadRaw) {
  if (e.undoneAt) return 'undone';
  if (e.kind === 'move') {
    const n = load(e.session);
    return n && n.folder === e.to ? 'applied' : 'changed';
  }
  const text = currentKnowledge(e.folder);
  return text !== null && hash(text) === e.after ? 'applied' : 'changed';
}

/** Newest first, without the knowledge texts (see historyDiff()). `standing` leaves out what was undone, before `limit` counts. */
export function listHistory({ limit = 100, standing = false } = {}) {
  const seen = new Map(); // one session is often in several entries, and records can be large
  const load = (id) => {
    if (!seen.has(id)) seen.set(id, loadRaw(id));
    return seen.get(id);
  };
  return readEntries()
    .filter((e) => !standing || !e.undoneAt)
    .reverse()
    .slice(0, limit)
    .map(({ before, after: _after, ...e }) => {
      const n = e.kind === 'move' ? load(e.session) : null;
      return {
        ...e,
        state: stateOf({ ...e, before, after: _after }, load),
        ...(e.kind === 'move' ? { title: n?.extracted.title || null, source: n?.source || null } : { created: before === null }),
      };
    });
}

/** How many changes made since local midnight still stand. */
export function appliedToday(now = new Date()) {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  return readEntries().filter((e) => e.at >= midnight && !e.undoneAt).length;
}

/** The newest entry matching `match`, undone or not. */
export function latestEntry(match) {
  return readEntries().reverse().find(match) || null;
}

/** Both sides of a knowledge change. */
export function historyDiff(id) {
  const e = readEntries().find((x) => x.id === id && x.kind === 'knowledge');
  if (!e) return { ok: false, error: `no knowledge change ${id}` };
  return { ok: true, folder: e.folder, before: e.before || '', current: currentKnowledge(e.folder) || '' };
}

/**
 * Take changes back, newest first so that several to one folder unwind in
 * order. A session goes back through move(), i.e. as a person's decision:
 * anything weaker and the next cycle would file it in the same place again.
 */
export function undoHistory(ids) {
  const wanted = new Set(ids);
  const undone = [];
  const skipped = [];
  const touched = [];
  for (const e of readEntries().reverse()) {
    if (!wanted.delete(e.id)) continue;
    const state = stateOf(e);
    if (state !== 'applied') {
      skipped.push({ id: e.id, reason: state });
      continue;
    }
    if (e.kind === 'move') {
      move(e.session, e.from);
      removeIfEmpty(e.to);
      touched.push(e.session);
    } else restoreKnowledge(e.folder, e.before);
    append({ undo: e.id, at: new Date().toISOString() });
    undone.push(e.id);
  }
  for (const id of wanted) skipped.push({ id, reason: 'missing' });
  return { undone, skipped, touched };
}
