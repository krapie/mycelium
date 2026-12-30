/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

'use strict';
const vscode = require('vscode');
const { strings } = require('./i18n.js');

// id -> [codicon, command], left to right.
const ITEMS = {
  upkeep: ['pulse', 'mycelium.upkeepMenu'],
  applied: ['history', 'mycelium.autoHistory'],
  organize: ['wand', 'mycelium.organize'],
  review: ['bell-dot', 'mycelium.reviewKnowledge'],
};

/**
 * What the window's status bar says: whether Mycelium is looking after
 * itself, what it did today, and what it needs from you. Each entry is here
 * only while it has something to say.
 */
function statusItems(s, language) {
  if (!s) return [];
  const t = strings(language);
  const scanned = s.upkeep && s.lastScanAt && t.lastScan(new Date(s.lastScanAt).toLocaleString(language, { dateStyle: 'short', timeStyle: 'short' }));
  const item = (id, text, ...tip) => ({ id, text: `$(${ITEMS[id][0]}) ${text}`, command: ITEMS[id][1], name: `Mycelium: ${t.actions[id].label}`, tooltip: [`Mycelium: ${t.actions[id].label}`, t.actions[id].tip, ...tip].filter(Boolean).join('\n\n') });
  return [
    item('upkeep', `${t.actions.upkeep.label} ${s.upkeep ? t.upkeepOn : t.upkeepOff}`, s.upkeepLine, scanned),
    s.appliedToday > 0 && item('applied', t.appliedN(s.appliedToday)),
    s.suggestions > 0 && item('organize', t.suggestedN(s.suggestions)),
    s.pending > 0 && item('review', t.waitingN(s.pending)),
  ].filter(Boolean);
}

class StatusBar {
  constructor({ language }) {
    this.language = language;
    this.items = new Map(Object.keys(ITEMS).map((id, i) => [id, vscode.window.createStatusBarItem(`mycelium.${id}`, vscode.StatusBarAlignment.Right, 50 - i)]));
  }

  /** `stats` null: no usable CLI, so nothing to say. */
  set(stats) {
    const shown = new Map(statusItems(stats, this.language).map((x) => [x.id, x]));
    for (const [id, item] of this.items) {
      const x = shown.get(id);
      if (x) Object.assign(item, { text: x.text, command: x.command, name: x.name, tooltip: x.tooltip }).show();
      else item.hide();
    }
  }

  dispose() {
    for (const item of this.items.values()) item.dispose();
  }
}

module.exports = { StatusBar, statusItems };
