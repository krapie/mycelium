/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

import { VERSION } from './version.js';
import { collectDiagnostics } from './doctor.js';
import { scan, findSession, loadRaw, sourceSessionExists } from './scanner.js';
import { autoTagSession, tagAll } from './learn.js';
import { killInFlight, providerBin, withAgentPath } from './llm.js';
import { organizeLimit, loadConfig, saveConfig } from './config.js';
import { listTreeDirs } from './organize.js';
import {
  buildKnowledgeText,
  currentKnowledge,
  proposeKnowledgeRefreshes,
  writeKnowledgeText,
  pendingKnowledgeReviews,
  promoteKnowledge,
  dismissPendingKnowledge,
} from './insight.js';
import { mkdir, move, tag, deleteSession, setContent, reviewablePlacements, applyPlacements, clearSuggestions, pendingSuggestions, smallFolders, foldFolder } from './organize.js';
import { listHistory, historyDiff, undoHistory, appliedToday, recordMove } from './history.js';
import { daemonStatus, spawnDetachedDaemon, stopDetachedDaemon, approveQueued } from './daemon.js';
import { createBacklog, buildBacklogSeed, markBacklogEntered } from './backlog.js';
import { isBacklog } from './schema.js';
import { dirsForFolder, injectAgentsMd, assembleContext } from './reuse.js';
import { buildHandoff } from './handoff.js';
import { AGENTS, which, resumeCommandLine, newCommandLine } from './agents.js';
import { existsSync, readFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { isSafeFolderPath, HOME, TREE_DIR, UPKEEP_STATE_PATH } from './paths.js';
import * as data from './tui/data.js';

/**
 * Method table behind `mycelium serve` (cli/serve.js) — the one seam an
 * editor integration (vscode/) talks to, so it never has to import this
 * package's modules (node:sqlite needs the user's own Node, not an editor's
 * embedded one) or duplicate any store-writing logic. Every entry only maps
 * onto a function the TUI/CLI already call; nothing here owns behavior.
 *
 * A handler returns plain JSON-able data, or throws BridgeError for a
 * failure the caller should see as a message (the `{ ok: false, error }`
 * shape the underlying modules already use).
 */
export const PROTOCOL = 1;

export class BridgeError extends Error {}

const ok = (res) => {
  if (res && res.ok === false) throw new BridgeError(res.error || 'failed');
  return res;
};

const need = (cond, msg) => {
  if (!cond) throw new BridgeError(msg);
};

const safeFolder = (folder) => {
  need(isSafeFolderPath(folder), `invalid folder path: ${folder}`);
  return folder;
};

// The detail view never shows raw turns; sending a long transcript over the
// pipe for every click would only slow the tree down.
const withoutTurns = (n) => {
  const { turns, toolActivity: _t, ...rest } = n;
  return { ...rest, turnCount: turns.length };
};

// Neighbours in the session's lineage as {id, title, source}, so the client
// can label a link without a request per id (tui/render.js's refLabel() does
// the same for the TUI). A neighbour that no longer exists is dropped.
const refs = (ids) =>
  (ids || [])
    .map((id) => loadRaw(id))
    .filter(Boolean)
    .map((r) => ({ id: r.id, title: r.extracted.title || null, source: r.source }));
const lineageOf = (n) => ({
  continuationOf: refs(n.continuationOf ? [n.continuationOf] : []),
  continuedTo: refs(n.continuedTo),
  mergedFrom: refs(n.mergedFrom),
  splitFrom: refs(n.splitFrom ? [n.splitFrom] : []),
  splitInto: refs(n.splitInto),
});

// Methods that call an LLM run for minutes; serve.js runs these outside its
// one-at-a-time queue so a refresh isn't stuck behind them. They report
// through ctx.notify, tagged with the caller's `token` so it can tell which
// request a progress line belongs to.
export const LONG = new Set(['autotag', 'organizeSuggest', 'knowledgeBuild', 'knowledgePropose']);

const lastScanAt = () => {
  try {
    return JSON.parse(readFileSync(UPKEEP_STATE_PATH, 'utf8')).lastScanAt || null;
  } catch {
    return null; // no upkeep has run yet
  }
};

const reporter = (ctx, params) => (info) => ctx.notify('progress', { token: params.token, ...info });

// `extraPath` (directories) lets a client that knows more about the user's
// PATH than this process was started with — the editor, which may never have
// received the login shell's — have agents looked up there too. Only the
// lookup changes: the command line still names the program, which runs in the
// user's own terminal.
const extraDirs = (extraPath) => (Array.isArray(extraPath) && extraPath.length && extraPath.every((d) => typeof d === 'string') ? extraPath : null);
const pathEnv = (extraPath) => {
  const dirs = extraDirs(extraPath);
  return dirs ? { ...process.env, PATH: [...dirs, process.env.PATH].filter(Boolean).join(delimiter) } : undefined;
};

// The LLM steps spawn the user's agent CLI. Fail fast with the same
// "<bin> not installed" the other methods give (the extension retries that
// with the login shell's PATH sent as `extraPath`), instead of letting every
// item fail on its own and be reported as a generic LLM failure.
const llmStep = (fn) => (p, ctx) => {
  const bin = providerBin();
  if (bin && !which(bin, { env: pathEnv(p.extraPath) })) throw new BridgeError(`${bin} not installed`);
  return withAgentPath(extraDirs(p.extraPath), () => fn(p, ctx));
};

export const METHODS = {
  hello: () => ({ version: VERSION, protocol: PROTOCOL, home: HOME }),

  // Same report as `mycelium doctor --json`; the extension adds its own side (CLI it resolved, VS Code version) before copying it.
  doctor: ({ extraPath } = {}) => collectDiagnostics({ extraPath: extraDirs(extraPath) ?? undefined }),

  folders: () => {
    const f = data.folders();
    // Which folders already carry a KNOWLEDGE.md, so a client can mark them.
    const knowledge = f.list.filter((p) => existsSync(join(TREE_DIR, ...p.split('/'), 'KNOWLEDGE.md')));
    return { list: f.list, counts: Object.fromEntries(f.counts), inbox: f.inbox, total: f.total, knowledge };
  },

  sessions: ({ folder, query, tags, date, dir, limit } = {}) => {
    const rows = data.sessions({ folder, query, tags, date, dir });
    return limit ? rows.slice(0, limit) : rows;
  },

  detail: ({ id, turns = false }) => {
    const n = ok(findSession(id)).session;
    return { ...(turns ? n : withoutTurns(n)), lineage: lineageOf(n) };
  },

  tags: () => data.tags(),

  // Sessions per day of one month ({ "20": 3, … }), by each session's last
  // activity; a day's sessions come from `sessions({ date: 'YYYY-MM-DD' })`.
  calendar: ({ year, month }) => {
    need(Number.isInteger(year) && year >= 1970 && year <= 9999, `invalid year: ${year}`);
    need(Number.isInteger(month) && month >= 1 && month <= 12, `invalid month: ${month}`);
    return { year, month, counts: Object.fromEntries(data.sessionCountsByDay(year, month)) };
  },

  scan: () => {
    const summary = scan();
    data.refresh();
    return summary;
  },

  mkdir: ({ folder }) => {
    mkdir(safeFolder(folder));
    return { ok: true };
  },

  move: ({ ids, folder }) => {
    need(Array.isArray(ids) && ids.length, 'no sessions given');
    if (folder) safeFolder(folder);
    for (const id of ids) ok(move(id, folder || null));
    data.refreshMany(ids);
    return { ok: true, moved: ids.length };
  },

  // Mycelium's own record only (the agent's log stays); deleteSession() puts
  // the id on the exclude list so a rescan won't bring it back. Sessions that
  // pointed at a deleted one had their lineage links cleared, so those are
  // refreshed too. A failure part-way still refreshes what was already gone.
  delete: ({ ids }) => {
    need(Array.isArray(ids) && ids.length, 'no sessions given');
    const touched = new Set(ids);
    try {
      for (const id of ids) for (const other of ok(deleteSession(id)).touchedIds || []) touched.add(other);
    } finally {
      data.refreshMany([...touched]);
    }
    return { ok: true, deleted: ids.length };
  },

  tag: ({ ids, add = [], remove = [] }) => {
    need(Array.isArray(ids) && ids.length, 'no sessions given');
    for (const id of ids) ok(tag(id, add, remove));
    data.refreshMany(ids);
    return { ok: true };
  },

  // Only the agents whose program is on PATH, unless `all`: then every agent,
  // each with `onPath`, so a client that has another way to run one (Claude
  // Code's own panel runs Claude without a CLI) can still offer it.
  agents: ({ all = false, extraPath } = {}) => {
    const env = pathEnv(extraPath);
    return Object.entries(AGENTS)
      .map(([key, a]) => ({ key, label: a.label, bin: a.bin, onPath: which(a.bin, { env }) }))
      .filter((a) => all || a.onPath);
  },

  // Same refusals as `mycelium resume` (cli/reuse.js): a merge/split product
  // has no agent-native id to resume, and a pruned transcript would only make
  // the agent's own --resume fail once run. The caller offers handoff instead.
  resumeCommand: ({ id, force = false, allowMissingBin = false, extraPath }) => {
    const { session } = ok(findSession(id));
    if (session.mergedFrom?.length || session.splitFrom) {
      throw new BridgeError('merged/split session — not resumable, use handoff');
    }
    if (!force && !sourceSessionExists(session.source, session.id)) {
      throw new BridgeError(`${AGENTS[session.source]?.label || session.source} no longer has this session on this machine — use handoff`);
    }
    return ok(resumeCommandLine(session, { requireBin: !allowMissingBin, env: pathEnv(extraPath) }));
  },

  newCommand: ({ agentKey, dir, seed, allowMissingBin = false, extraPath }) => ok(newCommandLine({ agentKey, dir, seed }, { requireBin: !allowMissingBin, env: pathEnv(extraPath) })),

  handoff: ({ id }) => ok(buildHandoff(ok(findSession(id)).session.id)),

  dirsForFolder: ({ folder }) => dirsForFolder(folder),

  context: ({ folder }) => ({ context: assembleContext(folder) }),

  inject: ({ dir, folder }) => {
    need(dir && folder, 'dir and folder are required');
    return ok(injectAgentsMd(dir, folder));
  },

  // --- Backlog: a note written before any agent has run ---

  backlogAdd: ({ title, description = '', folder = null }) => {
    if (folder) safeFolder(folder);
    const res = ok(createBacklog({ title, description, folder: folder || null }));
    data.refreshMany([res.session.id]);
    return { id: res.session.id };
  },

  backlogUpdate: ({ id, title, description }) => {
    const { session } = ok(findSession(id));
    need(isBacklog(session), `not a backlog item: ${id}`);
    need(typeof title !== 'string' || title.trim(), 'backlog needs a title');
    ok(setContent(session.id, { title, summary: description }));
    data.refreshMany([session.id]);
    return { ok: true };
  },

  // Same steps as `mycelium backlog open`: seed the folder's knowledge into
  // the project's AGENTS.md (best effort), compose the seed, stamp the item as
  // started. The seed carries the item's marker, so whichever terminal runs
  // it, the next scan swaps the item for the session it became. `prompt` is
  // returned too, for a client that puts it somewhere other than argv.
  backlogOpen: ({ id, agentKey, dir, allowMissingBin = false, extraPath }) => {
    const { session } = ok(findSession(id));
    need(isBacklog(session), `not a backlog item: ${id}`);
    const seed = ok(buildBacklogSeed(session.id));
    const cmd = ok(newCommandLine({ agentKey, dir, seed: seed.prompt }, { requireBin: !allowMissingBin, env: pathEnv(extraPath) }));
    if (session.folder) {
      try {
        injectAgentsMd(dir, session.folder);
      } catch {
        /* no KNOWLEDGE yet: the agent just starts fresh */
      }
    }
    ok(markBacklogEntered(session.id));
    data.refreshMany([session.id]);
    return { ...cmd, prompt: seed.prompt };
  },

  // --- LLM steps (auto-summarize, smart organize, folder knowledge) ---

  // ids → summarize those; otherwise whatever lacks an up-to-date summary,
  // oldest first, bounded by `limit` (tagAll()'s own ordering and circuit
  // breaker apply either way).
  autotag: llmStep(async (p, ctx) => {
    const report = reporter(ctx, p);
    let tagged = 0;
    let failed = 0;
    if (Array.isArray(p.ids) && p.ids.length) {
      for (const id of p.ids) {
        const res = await autoTagSession(id);
        if (res.ok) tagged++;
        else failed++;
        report({ done: tagged + failed, total: p.ids.length });
      }
      data.refreshMany(p.ids);
      return { tagged, failed };
    }
    const res = await tagAll({
      limit: p.limit,
      concurrency: 2,
      onProgress: (s, err) => {
        if (s) tagged++;
        else if (err) failed++;
        report({ done: tagged + failed, total: p.limit || undefined });
      },
    });
    data.refresh();
    return { tagged: res.tagged, skipped: res.skipped, failed: res.failed, stoppedEarly: !!res.stoppedEarly };
  }),

  organizeSuggest: llmStep(async (p, ctx) => {
    const report = reporter(ctx, p);
    const res = await reviewablePlacements({
      folder: p.folder || undefined,
      limit: p.limit || organizeLimit(),
      onEvent: (e) => {
        if (e.type === 'summarizing') report({ message: 'summarizing', total: e.count });
        else if (e.type === 'summarized') report({ message: 'summarized', id: e.id });
        else if (e.type === 'classifying') report({ message: 'classifying' });
        else if (e.type === 'batch') report({ message: 'classifying', done: e.done, total: e.total });
      },
    });
    ok(res);
    data.refresh(); // summaries were written along the way
    const existing = new Set(listTreeDirs());
    return res.placements
      .filter((x) => x.folder)
      .map((x) => {
        const n = loadRaw(x.id);
        return {
          id: x.id,
          title: n?.extracted.title || null,
          preview: n?.turns.find((t) => t.role === 'user')?.text?.slice(0, 120) || null,
          from: n?.folder || null,
          folder: x.folder,
          reason: x.reason || '',
          newFolder: !existing.has(x.folder),
        };
      });
  }),

  // accept: [{id, folder}] get filed; reject: [id] just stop being suggested.
  organizeApply: ({ accept = [], reject = [] }) => {
    for (const a of accept) safeFolder(a.folder);
    const applied = applyPlacements(accept);
    clearSuggestions([...accept.map((a) => a.id), ...reject]);
    data.refreshMany([...accept.map((a) => a.id), ...reject]);
    return { applied };
  },

  knowledgeBuild: llmStep(async ({ folder }) => {
    safeFolder(folder);
    const gen = ok(await buildKnowledgeText(folder));
    return { folder, text: gen.text, count: gen.count, current: currentKnowledge(folder) || '' };
  }),

  // Stages proposals for every folder active on `date` (default today), the
  // same call the TUI's `k` makes; they are then reviewed via knowledgePending.
  knowledgePropose: llmStep(async ({ date }) => {
    const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10);
    const res = await proposeKnowledgeRefreshes(day);
    return { proposed: res.proposed, failed: res.failed.length };
  }),

  knowledgeSave: ({ folder, text }) => {
    safeFolder(folder);
    need(typeof text === 'string' && text.trim(), 'empty knowledge text');
    return writeKnowledgeText(folder, text);
  },

  // The daemon's overnight proposals waiting for a human to look at them.
  knowledgePending: () => pendingKnowledgeReviews().map((r) => ({ folder: r.folder, text: r.text, current: currentKnowledge(r.folder) || '' })),

  knowledgePromote: ({ folder }) => ok(promoteKnowledge(safeFolder(folder))),

  knowledgeDismiss: ({ folder }) => dismissPendingKnowledge(safeFolder(folder)),

  // --- Background upkeep (the detached daemon) ---

  // What the daemon has queued for a human, plus whether it is running and
  // whether it approves its own suggestions and knowledge updates.
  upkeepStatus: () => {
    const cfg = loadConfig();
    return { ...daemonStatus(), suggestions: pendingSuggestions().length, knowledge: pendingKnowledgeReviews().length, autoApprove: !!(cfg.autoApproveSmartOrganize && cfg.autoApproveKnowledge), appliedToday: appliedToday(), lastScanAt: lastScanAt() };
  },

  // Turning it on also applies what is already queued. The daemon reads the
  // config on every cycle, so it needs no restart. stdout belongs to
  // JSON-RPC, hence the silent log; the counts are returned instead.
  upkeepAutoApprove: ({ on }) => {
    need(typeof on === 'boolean', 'on must be true or false');
    saveConfig({ ...loadConfig(), autoApproveSmartOrganize: on, autoApproveKnowledge: on });
    const errors = [];
    const done = on ? approveQueued({ log() {}, error: (l) => errors.push(l) }) : { filed: 0, knowledge: 0 };
    return { autoApprove: on, ...done, errors };
  },

  // Applies what is queued, as far as approval is on right now. Never turns
  // it on: it may have been turned off while the caller's run was going.
  upkeepApplyQueued: () => {
    const errors = [];
    return { ...approveQueued({ log() {}, error: (l) => errors.push(l) }), errors };
  },

  upkeepStart: () => spawnDetachedDaemon(),

  upkeepStop: () => stopDetachedDaemon(),

  // --- What upkeep applied on its own, and taking it back (history.js) ---

  autoHistory: ({ limit, standing } = {}) => listHistory({ limit, standing }),

  autoHistoryDiff: ({ id }) => ok(historyDiff(id)),

  // skipped: [{id, reason}], 'changed' when something newer would be lost.
  autoUndo: ({ ids }) => {
    need(Array.isArray(ids) && ids.length, 'no changes given');
    const { undone, skipped, touched } = undoHistory(ids);
    if (touched.length) data.refreshMany(touched);
    return { undone, skipped };
  },

  // Folders with one session in them, which could be merged into their parent.
  smallFolders: () => smallFolders(),

  // Only folders that still qualify; recorded in the history, so it can be undone.
  foldFolders: ({ folders }) => {
    need(Array.isArray(folders) && folders.length, 'no folders given');
    const folded = smallFolders().filter((f) => folders.includes(f.folder) && foldFolder(f));
    for (const f of folded) recordMove({ session: f.id, from: f.folder, to: f.parent, reason: 'folded' });
    if (folded.length) data.refreshMany(folded.map((f) => f.id));
    return { folded: folded.length };
  },

  // Best-effort: ends the in-flight claude/codex children; the caller's
  // consecutive-failure breaker then stops the rest of the batch.
  cancel: () => {
    killInFlight();
    return { ok: true };
  },

  // Cheap existence probe so a client can tell a deleted session from a
  // transient error without pulling the whole record.
  exists: ({ id }) => ({ exists: !!loadRaw(id) }),
};

/**
 * Run one JSON-RPC 2.0 request object, returning the response object (or
 * null for a notification, which has no id and gets no reply).
 */
export async function handle(req, ctx = { notify() {} }) {
  const id = req && req.id !== undefined ? req.id : null;
  const reply = (body) => (req && req.id === undefined ? null : { jsonrpc: '2.0', id, ...body });
  if (!req || typeof req.method !== 'string') {
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'invalid request' } };
  }
  const fn = Object.hasOwn(METHODS, req.method) ? METHODS[req.method] : null;
  if (!fn) return reply({ error: { code: -32601, message: `unknown method: ${req.method}` } });
  try {
    return reply({ result: await fn(req.params || {}, ctx) });
  } catch (err) {
    const known = err instanceof BridgeError;
    return reply({ error: { code: known ? -32000 : -32603, message: err.message } });
  }
}
