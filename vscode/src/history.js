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
const { relativeTime } = require('./format.js');
const { openKnowledgeDiff } = require('./ai.js');

/** One QuickPick row for a change upkeep made (bridge `autoHistory`). Pure apart from the `buttons` the caller adds. */
function historyItem(e, { t, language, now = Date.now() }) {
  const when = relativeTime(e.at, now, language);
  const changed = e.state === 'changed' ? ` · ${t.historyChanged}` : '';
  if (e.kind === 'knowledge') return { label: `$(book) ${e.folder}`, description: `${e.created ? t.historyKnowledgeNew : t.historyKnowledge} · ${when}${changed}`, e };
  const from = e.from || t.unfiled;
  return { label: `$(folder) ${e.title || e.session.slice(0, 8)}`, description: `${from} → ${e.to}${{ folded: ` (${t.historyFolded})`, created: ` (${t.historyNewFolder})` }[e.reason] || ''} · ${when}${changed}`, e };
}

/** What upkeep applied without asking, and merging one-session folders: the two things that end up in that history. */
function registerHistory({ client, refresh, run, t, language }) {
  const request = async (method, params) => {
    try {
      return await client.request(method, params);
    } catch (err) {
      if (/unknown method/.test(err.message)) throw new Error(t.historyOld, { cause: err });
      throw err;
    }
  };

  const undo = async (ids) => {
    const r = await request('autoUndo', { ids });
    await refresh();
    const kept = r.skipped.length ? ` ${t.historySkipped(r.skipped.length)}` : '';
    vscode.window.showInformationMessage(`Mycelium: ${t.historyUndone(r.undone.length)}${kept}`);
  };

  run('mycelium.autoHistory', async () => {
    const entries = await request('autoHistory', { standing: true, limit: 1000 }); // more than are ever kept
    if (!entries.length) return vscode.window.showInformationMessage(`Mycelium: ${t.historyEmpty}`);
    const openButton = { iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: t.historyOpen };
    const diffButton = { iconPath: new vscode.ThemeIcon('diff'), tooltip: t.historyDiff };
    const qp = vscode.window.createQuickPick();
    qp.canSelectMany = true;
    qp.matchOnDescription = true;
    qp.title = t.historyTitle;
    qp.placeholder = t.historyPlaceholder;
    qp.items = entries.map((e) => ({ ...historyItem(e, { t, language }), buttons: [e.kind === 'knowledge' ? diffButton : openButton] }));
    const failed = (err) => vscode.window.showErrorMessage(`Mycelium: ${err.message}`);
    qp.onDidTriggerItemButton(async ({ item: { e } }) => {
      qp.hide();
      try {
        if (e.kind === 'move') return await vscode.commands.executeCommand('mycelium.open', { type: 'session', row: { id: e.session } });
        const d = await request('autoHistoryDiff', { id: e.id });
        await openKnowledgeDiff(d.folder, d.before, d.current, `KNOWLEDGE.md — ${d.folder} (${t.historyBeforeNow})`);
      } catch (err) {
        failed(err);
      }
    });
    qp.onDidAccept(() => {
      const ids = qp.selectedItems.map((i) => i.e.id);
      qp.hide();
      if (ids.length) undo(ids).catch(failed);
    });
    qp.onDidHide(() => qp.dispose());
    qp.show();
  });

  run('mycelium.foldFolders', async () => {
    const list = await request('smallFolders');
    if (!list.length) return vscode.window.showInformationMessage(`Mycelium: ${t.foldNone}`);
    const picks = await vscode.window.showQuickPick(
      list.map((f) => ({ label: f.folder, description: `→ ${f.parent}`, detail: f.title || undefined, picked: true })),
      { canPickMany: true, matchOnDetail: true, title: t.foldTitle, placeHolder: t.foldPlaceholder },
    );
    if (!picks || !picks.length) return;
    const { folded } = await request('foldFolders', { folders: picks.map((p) => p.label) });
    await refresh();
    const pick = await vscode.window.showInformationMessage(`Mycelium: ${t.foldDone(folded)}`, t.historySee);
    if (pick) await vscode.commands.executeCommand('mycelium.autoHistory');
  });
}

module.exports = { registerHistory, historyItem };
