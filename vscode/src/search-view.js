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
const { randomBytes } = require('node:crypto');
const { strings } = require('./i18n.js');
const { localMatches, mergeHits, renderRows, renderSearch, MAX_ROWS } = require('./search-html.js');
const { handleError } = require('./state.js');

const VIEW_ID = 'mycelium.searchBox';
const FULL_TEXT_DELAY = 120;
const ACTIONS = ['open', 'resume', 'handoff', 'backlogStart'];

/**
 * The search box at the top of the sidebar. Each keystroke is answered twice:
 * at once from the session list held here (titles, tags, folders, summaries),
 * then from the CLI's full-text index, which takes 50-300ms on a real store.
 */
class SearchView {
  constructor(client, { language }) {
    this.client = client;
    this.language = language;
    this.f = strings(language).find;
    this.view = null;
    this.ready = false;
    this.wantFocus = false;
    this.query = '';
    this.seq = 0;
    this.rows = null; // promise of every session, newest first; dropped by refresh()
    this.shown = [];
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((m) => this.onMessage(m));
    // A hidden view's page is torn down and loads again when shown, so it is
    // not listening until its next `ready`.
    view.onDidChangeVisibility(() => {
      if (!view.visible) this.ready = false;
    });
    view.onDidDispose(() => {
      clearTimeout(this.timer);
      this.seq++;
      this.view = null;
      this.ready = false;
    });
    view.webview.html = renderSearch({ nonce: randomBytes(16).toString('hex'), language: this.language });
  }

  /** Opens the sidebar (and this view, if hidden) with the cursor in the box. */
  async focus() {
    this.wantFocus = true;
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
    this.giveFocus();
  }

  giveFocus() {
    if (!this.ready || !this.wantFocus) return;
    this.wantFocus = false;
    this.view.webview.postMessage({ type: 'focus' });
  }

  /** Sessions changed on disk: forget the list and redo the current search. */
  refresh() {
    this.rows = null;
    if (this.ready) return this.search(this.query);
  }

  async onMessage(m) {
    if (!m) return;
    if (m.type === 'ready') {
      this.ready = true;
      this.giveFocus();
    }
    if (m.type === 'ready' || m.type === 'query') return this.search(String(m.q || ''));
    if (m.type === 'run' && ACTIONS.includes(m.action)) {
      const row = this.shown.find((r) => r.id === m.id);
      if (row) await vscode.commands.executeCommand(`mycelium.${m.action}`, { type: 'session', row });
    }
  }

  post(rows, status) {
    this.shown = rows;
    this.view?.webview.postMessage({ type: 'results', q: this.query, html: renderRows(rows, { query: this.query, language: this.language }), status });
  }

  allRows() {
    if (!this.rows) {
      const loading = this.client.request('sessions', {});
      this.rows = loading;
      loading.catch(() => {
        if (this.rows === loading) this.rows = null; // ask again next time
      });
    }
    return this.rows;
  }

  async search(query) {
    const mine = ++this.seq;
    clearTimeout(this.timer);
    this.query = query;
    const text = query.trim();
    try {
      const rows = await this.allRows(); // also warms the list before the first keystroke
      if (mine !== this.seq) return;
      if (!text) return this.post([], this.f.hint);
      const local = localMatches(rows, text).slice(0, MAX_ROWS);
      // One Latin letter is a prefix of nearly every session: the slowest query there is, and no help.
      if (/^[\x20-\x7e]$/.test(text)) return this.post(local, this.f.count(local.length));
      this.post(local, this.f.searching);
      await new Promise((resolve) => {
        this.timer = setTimeout(resolve, FULL_TEXT_DELAY);
      });
      const hits = await this.client.request('sessions', { query: text, limit: MAX_ROWS });
      if (mine !== this.seq) return;
      const merged = mergeHits(local, hits).slice(0, MAX_ROWS);
      this.post(merged, this.f.count(merged.length));
    } catch (err) {
      if (mine !== this.seq) return;
      this.post([], '');
      handleError(err);
    }
  }
}

module.exports = { SearchView, VIEW_ID };
