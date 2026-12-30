/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

import { writeFileSync } from 'node:fs';
import { scan, loadRaw } from '../scanner.js';
import { reindex } from '../index-db.js';
import { summarizeCandidates, suggestPlacements, suggestNewFolders, withoutLoneNewFolders, listTreeDirs, applyPlacements, clearSuggestions, queueSuggestions, pendingSuggestions, smallFolders, foldFolder } from '../organize.js';
import { tagAll } from '../learn.js';
import { generateDigest, proposeKnowledgeRefreshes, pendingKnowledgeReviews, promoteKnowledge, currentKnowledge } from '../insight.js';
import { loadConfig } from '../config.js';
import { syncOnce, syncSettings, syncMode, isLlmWorker } from '../sync.js';
import { llmPreflight } from '../llm.js';
import { isSafeFolderPath, ensureDirs, UPKEEP_STATE_PATH } from '../paths.js';
import { recordMove, recordKnowledge, latestEntry, trimHistory } from '../history.js';
import { VERSION, installedVersion } from '../version.js';

// The cadence/policy layer: what runs, how often, and in what order — kept
// separate from process.js's OS-level concerns (spawning/detaching/pidfiles).
const SCAN_INTERVAL_MS = Number(process.env.MYCELIUM_SCAN_MS || 5 * 60 * 1000);
// Only matters once `mycelium sync init` has run — see syncCycle().
const SYNC_INTERVAL_MS = Number(process.env.MYCELIUM_SYNC_MS || 2 * 60 * 1000);
// Content-based classification is heavier (LLM calls) and less urgent than
// capture, so it runs on its own slower cadence rather than every scan cycle.
const SMART_ORGANIZE_INTERVAL_MS = Number(process.env.MYCELIUM_SMART_ORGANIZE_MS || 30 * 60 * 1000);
// Bounds one cycle's work so a large backlog drains gradually across many
// cycles instead of one run trying to classify everything at once.
const SMART_ORGANIZE_BATCH_LIMIT = Number(process.env.MYCELIUM_SMART_ORGANIZE_LIMIT || 100);
// A session the LLM couldn't confidently place stays unresolved — without a
// cooldown it would get re-sent to the LLM every single cycle forever (real
// cost, no resolution). See organize.js's classificationCandidates().
const SMART_ORGANIZE_COOLDOWN_MS = Number(process.env.MYCELIUM_SMART_ORGANIZE_COOLDOWN_MS || 24 * 60 * 60 * 1000);
// Same "gradual drain" reasoning as SMART_ORGANIZE_BATCH_LIMIT, applied to
// tagAll()'s auto-summarize pass — a big backlog (e.g. the very first scan)
// no longer gets attempted all in one scanCycle() call.
const TAG_BATCH_LIMIT = Number(process.env.MYCELIUM_TAG_BATCH_LIMIT || 20);
// How many `claude`/`codex` subprocesses summarizeCandidates() runs at once
// during the unattended smart-organize cycle. Kept low by default — see
// issue #3 (looked like runaway Claude console windows on Windows; the real
// cause was many of these piling up concurrently).
const SUMMARIZE_CONCURRENCY = Number(process.env.MYCELIUM_SUMMARIZE_CONCURRENCY || 3);

// Before any cycle that spawns LLM calls: one tiny call to check the agent
// CLI can answer (expired credentials and a sleeping/offline machine both make
// every call fail identically, each after up to 240s). Logs once per outage,
// not every cycle.
let lastPreflightError = null;
// Set when a failed preflight skipped tagging: later scans may import
// nothing, so without this the skipped sessions would stay untagged until the
// next import.
let tagPending = false;
async function llmReady(log, label) {
  const err = await llmPreflight();
  if (!err) {
    lastPreflightError = null;
    return true;
  }
  if (err !== lastPreflightError) log.error(`[${label}] skipped — LLM preflight failed: ${err}`);
  lastPreflightError = err;
  return false;
}

// setInterval doesn't wait for a previous async callback to finish before
// scheduling the next one — on a large backlog, a single scanCycle()/
// smartOrganizeCycle() call can easily outlast its own interval, and
// without these guards the next tick starts a second, overlapping run on
// top of it. Left unchecked over time this is exactly how issue #3's 20+
// concurrent `claude -p` processes piled up. Each cycle just skips its own
// tick (logged) if the previous one is still in flight.
let scanRunning = false;
let organizeRunning = false;

// `onScanned`, if passed, fires once after scan() and any import-triggered
// reindex(), before the much slower tagAll() call below. Real bug: an
// earlier version fired only after tagAll() too, so a caller refreshing a
// just-mounted view (tui/index.js's startUpkeepAndRecheck()) stayed built
// from pre-scan state for however long tagging took.
export async function scanCycle(log, { onScanned } = {}) {
  if (scanRunning) return log.log('[scan] skip — previous cycle still running');
  scanRunning = true;
  try {
    const res = scan();
    if (res.imported > 0) {
      // Captured sessions stay unfiled (Root) until smart-organize (below),
      // a manual move, or a launch into a folder deliberately places them.
      // Just reindex + tag.
      reindex();
      log.log(`[scan] +${res.imported} (reindexed)`);
    } else if (res.removed.length) {
      reindex();
    }
    ensureDirs();
    writeFileSync(UPKEEP_STATE_PATH, JSON.stringify({ lastScanAt: new Date().toISOString() }));
    if (onScanned) onScanned();
    // Tagging is LLM work, so only the machine that runs LLM upkeep does it
    // (sync/git.js's isLlmWorker()); the others get summaries through sync.
    const wantsTagging = isLlmWorker() && (res.imported > 0 || tagPending);
    tagPending = wantsTagging && !(await llmReady(log, 'tag'));
    if (wantsTagging && !tagPending) {
      // Tag freshly imported sessions (skips those already summarized).
      // Shares SUMMARIZE_CONCURRENCY with smartOrganizeCycle below — one
      // governing concurrency ceiling for every daemon-triggered batch of
      // LLM calls, not a second independent knob.
      const t = await tagAll({ limit: TAG_BATCH_LIMIT, concurrency: SUMMARIZE_CONCURRENCY });
      if (t.tagged > 0) {
        reindex();
        log.log(`[tag] +${t.tagged}`);
      }
    }
  } catch (err) {
    log.error(`[scan] ${err.message}`);
  } finally {
    scanRunning = false;
  }
}

// The cycles run from timers, where a throw would end the daemon.
function attempt(log, tag, fn) {
  try {
    fn();
  } catch (err) {
    log.error(`[${tag}] ${err.message}`);
  }
}

/**
 * Apply whatever is queued for review and set to be approved automatically:
 * folder suggestions (`autoApproveSmartOrganize`), knowledge updates
 * (`autoApproveKnowledge`). Also covers what was queued before the setting
 * was turned on, which would otherwise wait forever and, for suggestions,
 * keep smartOrganizeCycle() from ever running again.
 *
 * Everything applied goes into history.js, so it can be looked at and undone.
 */
export function approveQueued(log) {
  const cfg = loadConfig();
  let filed = 0;
  let knowledge = 0;
  if (cfg.autoApproveSmartOrganize) {
    const queued = pendingSuggestions();
    if (queued.length) {
      const existing = new Set(listTreeDirs());
      // Nobody looks at these paths first, and a synced record skipped suggestPlacements()'s own check.
      for (const p of queued) {
        if (!isSafeFolderPath(p.folder)) continue;
        try {
          const from = loadRaw(p.id)?.folder;
          if (!applyPlacements([p])) continue;
          recordMove({ session: p.id, from, to: p.folder, reason: existing.has(p.folder) ? 'suggested' : 'created' });
          filed++;
        } catch (err) {
          log.error(`[organize] could not file ${p.id} into ${p.folder}: ${err.message}`);
        }
      }
      clearSuggestions(queued.map((p) => p.id)); // one that couldn't be applied must not block the queue
      reindex();
      log.log(`[organize] auto-applied ${filed} smart placements`);
    }
  }
  if (cfg.autoApproveKnowledge) {
    for (const { folder, text, stagedAt } of pendingKnowledgeReviews()) {
      // An update that was undone is proposed again from the same sessions if
      // the daemon restarts that day. This time it waits for a person.
      const last = latestEntry((e) => e.kind === 'knowledge' && e.folder === folder);
      if (last?.undoneAt && last.undoneAt.slice(0, 10) === stagedAt.slice(0, 10)) continue;
      try {
        recordKnowledge({ folder, before: currentKnowledge(folder), after: text });
        const res = promoteKnowledge(folder);
        if (!res.ok) throw new Error(res.error);
        knowledge++;
        log.log(`[knowledge] auto-approved the update for ${folder}`);
      } catch (err) {
        log.error(`[knowledge] auto-approve failed for ${folder}: ${err.message}`);
      }
    }
  }
  return { filed, knowledge };
}

// How long a folder upkeep created may stay at one session before it is
// merged into its parent: a new topic needs time to get a second one.
const FOLD_AFTER_MS = Number(process.env.MYCELIUM_FOLD_AFTER_MS || 7 * 24 * 60 * 60 * 1000);

/**
 * Merge folders that never got past one session into their parent. Only ones
 * upkeep filed itself, by the same setting: a folder a person chose stays, and
 * so does one whose merge was undone (its latest entry is then an undone one).
 */
export function tidyFolders(log) {
  if (!loadConfig().autoApproveSmartOrganize) return 0;
  let folded = 0;
  for (const f of smallFolders()) {
    const last = latestEntry((e) => e.kind === 'move' && e.session === f.id);
    if (!last || last.undoneAt || last.to !== f.folder || Date.now() - Date.parse(last.at) < FOLD_AFTER_MS) continue;
    if (!foldFolder(f)) continue;
    recordMove({ session: f.id, from: f.folder, to: f.parent, reason: 'folded' });
    log.log(`[organize] merged ${f.folder} (1 session) into ${f.parent}`);
    folded++;
  }
  if (folded) reindex();
  return folded;
}

/**
 * Content-based folder suggestions for whatever still needs one. Never runs
 * while there's already a queued-but-unreviewed batch — piling up a second
 * round of guesses on top of an unreviewed one would just make the eventual
 * review screen confusing. Default: queue for the human to review (same
 * trust model as w/i and the manual `o` key) — auto-applying is opt-in via
 * config.json's `autoApproveSmartOrganize`.
 */
export async function smartOrganizeCycle(log) {
  if (!isLlmWorker()) return;
  attempt(log, 'organize', () => approveQueued(log));
  attempt(log, 'organize', () => tidyFolders(log));
  attempt(log, 'organize', trimHistory);
  if (pendingSuggestions().length) return;
  if (organizeRunning) return log.log('[organize] skip — previous cycle still running');
  organizeRunning = true;
  try {
    if (!(await llmReady(log, 'organize'))) return;
    await summarizeCandidates({ concurrency: SUMMARIZE_CONCURRENCY });
    const res = await suggestPlacements({
      batchSize: 25,
      limit: SMART_ORGANIZE_BATCH_LIMIT,
      cooldownMs: SMART_ORGANIZE_COOLDOWN_MS,
    });
    if (!res.ok) {
      log.error(`[organize] ${res.error}`);
      return;
    }
    const auto = loadConfig().autoApproveSmartOrganize;
    let queued = queueSuggestions(auto ? withoutLoneNewFolders(res.placements) : res.placements);
    const topics = await suggestNewFolders({ examined: res.examined });
    if (!topics.ok) log.error(`[organize] new folders: ${topics.error}`);
    queued += queueSuggestions(topics.placements);
    if (!queued) return;
    if (auto) approveQueued(log);
    else log.log(`[organize] queued ${queued} smart placement suggestions`);
  } catch (err) {
    log.error(`[organize] ${err.message}`);
  } finally {
    organizeRunning = false;
  }
}

let lastDigestDay = null;
export async function digestCycle(log) {
  if (!isLlmWorker()) return;
  const today = new Date().toISOString().slice(0, 10);
  // Once per local day, generate yesterday's digest (the day is complete).
  if (lastDigestDay === today) return;
  if (!(await llmReady(log, 'digest'))) return;
  lastDigestDay = today;
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  try {
    const r = await generateDigest({ period: 'day', date: yesterday });
    if (r.ok) log.log(`[digest] ${r.keyed} (${r.count} sessions)`);
  } catch (err) {
    log.error(`[digest] ${err.message}`);
  }
}

/**
 * Independent of digestCycle above — a separate feature (`k` in the TUI,
 * not `d`) that happens to share the same "once per local day, for
 * yesterday" cadence for the same reason: the TUI's `k` command is the
 * expected, primary way to review a day's knowledge-refresh proposals
 * (computed fresh, for TODAY, the moment a human presses it — see
 * insight.js's proposeKnowledgeRefreshes() and sessions.js's `k` handler);
 * this cycle is the fallback for whenever a human didn't get to it before
 * the day rolled over, catching up on YESTERDAY once it's complete. Both
 * paths call the exact same insight.js function, so which one actually ran
 * produces an identical result — that's the whole point of sharing it
 * rather than each having its own copy.
 */
let lastKnowledgeReviewDay = null;
export async function knowledgeReviewCycle(log) {
  if (!isLlmWorker()) return;
  attempt(log, 'knowledge', () => approveQueued(log)); // before the once-a-day gate: the TUI's `k` can stage updates at any time
  const today = new Date().toISOString().slice(0, 10);
  if (lastKnowledgeReviewDay === today) return;
  if (!(await llmReady(log, 'knowledge'))) return;
  lastKnowledgeReviewDay = today;
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const res = await proposeKnowledgeRefreshes(yesterday);
  if (res.proposed) log.log(`[knowledge] ${res.proposed} folder(s) have knowledge ready for review`);
  attempt(log, 'knowledge', () => approveQueued(log));
  for (const f of res.failed) log.error(`[knowledge] proposal failed for ${f.folder}: ${f.error}`);
}

/**
 * Pull other machines' changes into this store and push ours (sync/cycle.js).
 * A no-op until `mycelium sync init` has run. Sessions captured on other
 * machines arrive here rather than through scan(), so the worker machine
 * tags them here too — otherwise only its own captures would ever get
 * summarized. `onSynced(changedIds)` lets the TUI refresh what it shows.
 */
let syncRunning = false;
export async function syncCycle(log, { onSynced } = {}) {
  if (!syncSettings() || syncRunning) return;
  syncRunning = true;
  try {
    const res = await syncOnce();
    if (res.skipped) return;
    if (!res.ok) return log.error(`[sync] ${res.error}`);
    const pulled = res.changed === null ? 'all' : res.changed.length;
    if (pulled) log.log(`[sync] pulled ${pulled} session change(s)`);
    if (pulled && onSynced) onSynced(res.changed);
    if (pulled && isLlmWorker() && (await llmReady(log, 'tag'))) {
      const t = await tagAll({ limit: TAG_BATCH_LIMIT, concurrency: SUMMARIZE_CONCURRENCY });
      if (t.tagged > 0) {
        reindex();
        log.log(`[tag] +${t.tagged} (synced in)`);
      }
    }
  } catch (err) {
    log.error(`[sync] ${err.message}`);
  } finally {
    syncRunning = false;
  }
}

/**
 * The actual upkeep loop (scan → organize → tag, smart-organize, digest) on
 * its four cadences. Used both by the standalone `mycelium daemon` process
 * and by the TUI's own in-process routine (see process.js's startTuiRoutine())
 * — `log` defaults to the real console for the former; the TUI passes a file
 * logger instead, since blessed owns the terminal and raw stdout writes
 * would corrupt the screen.
 *
 * `onFirstScanDone`, if passed, fires once — right after the very first
 * scanCycle() above's own scan()+reindex() (see scanCycle()'s own comment
 * for why it's threaded in there now, not called out here after the whole
 * cycle including tagAll() finishes), not any of the later periodic ones.
 * startTuiRoutine() (process.js) calls this without awaiting it, so a
 * genuinely fresh store (nothing scanned yet) mounts the sessions view and
 * evaluates notifyPostMount() before this first scan has imported anything
 * — the list reads 0 sessions and the first-scan modal's threshold check
 * never clears. This hook lets the TUI re-check once real data actually
 * exists, without blocking the initial paint on a full scan (see
 * tui/index.js).
 */
// Interval between checks that the installed package is still the version this
// process loaded. Cheap (one small file read), so it is not tied to a cycle.
const VERSION_CHECK_MS = Number(process.env.MYCELIUM_VERSION_CHECK_MS || 60 * 1000);

/**
 * True when the installed package is a different version than the one this
 * process loaded. An unreadable package.json (mid-reinstall) is "no change".
 */
export function upgradedOnDisk(running = VERSION, onDisk = installedVersion()) {
  return onDisk !== null && onDisk !== running;
}

/**
 * `onUpgrade(from, to)`, if passed, fires once when a CLI update lands under
 * this running process (#203): the in-memory code is stale from then on, so
 * the standalone daemon uses it to hand over to a fresh process. The TUI's
 * in-process upkeep omits it, since quitting the TUI already picks up new code.
 */
export async function runDaemon({ log = console, onFirstScanDone, onSynced, onUpgrade } = {}) {
  log.log('Mycelium daemon starting (background upkeep: scan + digest + knowledge review + smart organize).');
  log.log(`  scan interval: ${SCAN_INTERVAL_MS}ms (tag batch limit ${TAG_BATCH_LIMIT})`);
  log.log(
    `  smart organize interval: ${SMART_ORGANIZE_INTERVAL_MS}ms (batch limit ${SMART_ORGANIZE_BATCH_LIMIT}, cooldown ${SMART_ORGANIZE_COOLDOWN_MS}ms, concurrency ${SUMMARIZE_CONCURRENCY})`,
  );

  // Armed before the first cycles: those can run for a long time on a big backlog.
  if (onUpgrade) {
    let pending = null;
    const timer = setInterval(() => {
      const to = installedVersion();
      if (!upgradedOnDisk(VERSION, to)) {
        pending = null;
        return;
      }
      // npm can write package.json before the rest of the install; wait one
      // more interval so a half-finished reinstall isn't launched against.
      if (pending !== to) {
        pending = to;
        return;
      }
      clearInterval(timer);
      log.log(`[upgrade] installed version changed ${VERSION} -> ${to}; handing over to a fresh daemon`);
      onUpgrade(VERSION, to);
    }, VERSION_CHECK_MS);
  }

  const sync = syncSettings();
  if (sync) log.log(`  sync: ${syncMode()} → ${sync.remote} every ${SYNC_INTERVAL_MS}ms (this machine runs LLM upkeep: ${isLlmWorker() ? 'yes' : 'no'})`);

  // Pull first, so this machine's first scan and LLM passes see what the
  // others already did. Only awaited when sync is on: without it the first
  // scan must still start synchronously (onFirstScanDone's timing, above).
  if (sync) await syncCycle(log, { onSynced });
  await scanCycle(log, { onScanned: onFirstScanDone });
  await digestCycle(log);
  await knowledgeReviewCycle(log);
  await smartOrganizeCycle(log);

  setInterval(() => scanCycle(log), SCAN_INTERVAL_MS);
  setInterval(() => syncCycle(log, { onSynced }), SYNC_INTERVAL_MS);
  setInterval(() => digestCycle(log), 60 * 60 * 1000); // hourly check; fires once/day
  setInterval(() => knowledgeReviewCycle(log), 60 * 60 * 1000); // same cadence, independent gate
  setInterval(() => smartOrganizeCycle(log), SMART_ORGANIZE_INTERVAL_MS);
}
