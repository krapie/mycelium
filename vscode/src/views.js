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
const path = require('node:path');

const workspaceDirs = () => (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);

/** Sessions that ran in (or below) an open workspace folder, grouped per folder when there are several. */
async function workspaceGroups(client) {
  const dirs = workspaceDirs();
  const out = [];
  for (const dir of dirs) {
    const rows = await client.request('sessions', { dir });
    if (rows.length) out.push({ key: dir, label: dirs.length > 1 ? path.basename(dir) : null, rows });
  }
  return out;
}

module.exports = { workspaceGroups, workspaceDirs };
