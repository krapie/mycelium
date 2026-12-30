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

const fake = {
  EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
  ThemeIcon: class {}, ThemeColor: class {}, TreeItem: class { constructor(label) { this.label = label; } }, TreeItemCollapsibleState: { None: 0 }, env: { language: 'en', shell: '/bin/zsh' },
  workspace: { getConfiguration: () => ({ get: () => undefined }) },
  StatusBarAlignment: { Left: 1, Right: 2 },
  window: { createStatusBarItem: (id) => ({ id, visible: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {} }) },
};
const orig = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? fake : orig.call(this, request, ...rest); };
const { upkeepDecision, readyCount, isOldCli, describeStatus } = require('../src/upkeep.js');
const { strings } = require('../src/i18n.js');
const { statusItems, StatusBar } = require('../src/status-bar.js');
Module._load = orig;

test('"on" starts the daemon every time; "off" never touches it', () => {
  assert.equal(upkeepDecision({ setting: 'on', asked: false }), 'start');
  assert.equal(upkeepDecision({ setting: 'on', asked: true }), 'start');
  assert.equal(upkeepDecision({ setting: 'off', asked: false }), 'none');
});

test('"ask" asks exactly once, then stays quiet', () => {
  assert.equal(upkeepDecision({ setting: 'ask', asked: false }), 'ask');
  assert.equal(upkeepDecision({ setting: 'ask', asked: true }), 'none');
});

test('readyCount adds suggestions and knowledge updates, and tolerates no status', () => {
  assert.equal(readyCount({ suggestions: 3, knowledge: 2 }), 5);
  assert.equal(readyCount({ running: true }), 0);
  assert.equal(readyCount(null), 0);
});

test('only an "unknown method" error means the CLI is too old', () => {
  assert.equal(isOldCli(new Error('unknown method: upkeepStatus')), true);
  assert.equal(isOldCli(new Error('boom')), false);
  assert.equal(isOldCli(undefined), false);
});

test('the status bar says only what there is to say, and nothing without a CLI', () => {
  const bar = new StatusBar({ language: 'en' });
  const quiet = { upkeep: true, pending: 0, suggestions: 0, appliedToday: 0 };
  const shown = (stats) => { bar.set(stats); return [...bar.items.values()].filter((i) => i.visible).map((i) => i.text); };
  assert.deepEqual(shown(quiet), ['$(pulse) Upkeep on']);
  assert.deepEqual(shown({ ...quiet, upkeep: false }), ['$(pulse) Upkeep off']);
  assert.deepEqual(shown({ ...quiet, appliedToday: 2 }), ['$(pulse) Upkeep on', '$(history) 2 applied today']);
  assert.deepEqual(shown({ ...quiet, suggestions: 1, pending: 3 }), ['$(pulse) Upkeep on', '$(wand) 1 suggested', '$(bell-dot) 3 to review']);
  assert.deepEqual(shown(null), []);
});

test('every status bar entry has its text, tooltip and command in both languages', () => {
  for (const language of ['en', 'ko']) {
    const items = statusItems({ upkeep: true, pending: 1, suggestions: 1, appliedToday: 5, lastScanAt: '2026-07-15T11:55:00Z', upkeepLine: 'Running (pid 4)' }, language);
    assert.equal(items.length, 4);
    for (const i of items) assert.ok(i.text && i.tooltip && i.name && i.command && !/undefined/.test(i.text + i.tooltip), i.id);
    assert.match(items[0].tooltip, /Running \(pid 4\)[\s\S]*(Last scan|마지막 스캔): .*\d/);
  }
});

test('describeStatus says whether the daemon runs, which process, and what is queued', () => {
  const t = strings('en');
  assert.equal(describeStatus(null, t), 'Status unavailable');
  assert.equal(describeStatus({ running: false }, t), 'Not running');
  assert.equal(describeStatus({ running: true, pid: 42, version: '0.5.6', suggestions: 0, knowledge: 0 }, t), 'Running (pid 42, v0.5.6) · nothing waiting for review');
  assert.equal(describeStatus({ running: true, pid: 42, suggestions: 2, knowledge: 1 }, t), 'Running (pid 42) · 2 sessions ready to file · 1 knowledge update');
  assert.match(describeStatus({ running: true, pid: 7, version: '1', suggestions: 1, knowledge: 0 }, strings('ko')), /^실행 중 \(pid 7, v1\)/);
});

test('describeStatus says when upkeep approves its own changes', () => {
  const s = { running: true, pid: 7, version: '1.0.0' };
  const t = strings('en');
  assert.match(describeStatus({ ...s, autoApprove: true }, t), /approves automatically/);
  assert.doesNotMatch(describeStatus(s, t), /approves automatically/);
  assert.match(strings('ko').autoApproveTurnedOn(2, 1), /세션 2개 정리/);
});
