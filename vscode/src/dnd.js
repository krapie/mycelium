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

const MIME = 'application/vnd.mycelium.sessions';

/**
 * Drag sessions within the Folders view onto a folder (or New) to file them. Dropping on a session files into that
 * session's folder, which is what people expect from "drop on this row".
 */
function dndController(client, { onMoved }) {
  return {
    dragMimeTypes: [MIME],
    dropMimeTypes: [MIME],
    handleDrag(source, dataTransfer) {
      const ids = source.filter((e) => e.type === 'session').map((e) => e.row.id);
      if (ids.length) dataTransfer.set(MIME, new vscode.DataTransferItem(ids));
    },
    async handleDrop(target, dataTransfer) {
      const item = dataTransfer.get(MIME);
      if (!item || !target) return;
      let folder;
      if (target.type === 'inbox') folder = '';
      else if (target.type === 'folder') folder = target.path;
      else if (target.type === 'session') folder = target.row.folder || '';
      else return;
      try {
        await client.request('move', { ids: item.value, folder });
        await onMoved();
      } catch (err) {
        vscode.window.showErrorMessage(`Mycelium: ${err.message}`);
      }
    },
  };
}

module.exports = { dndController };
