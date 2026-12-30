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
const { localMatches, recentGroups, mergeHits, renderRows, renderGroups, renderSearch, MAX_ROWS } = require('./search-html.js');
const { parseQuery, hasFilters, passesFilters } = require('./query.js');
const { withDay } = require('./calendar-view-html.js');
const { workspaceDirs } = require('./views.js');
const { handleError } = require('./state.js');

const VIEW_ID = 'mycelium.searchBox';
const FULL_TEXT_DELAY = 120;
const ACTIONS = ['open', 'resume', 'handoff', 'backlogStart'];

/**
 * The sidebar's session list: recent sessions, or search results once
 * something is typed. Each keystroke is answered twice: at once from the list
 * held here (titles, tags, folders, summaries), then from the CLI's full-text
 * index, which has to read the conversations.
 */
class SearchView {
  constructor(client, { language }) {
    this.client = client;
    this.language = language;
    this.t = strings(language);
    this.f = this.t.find;
    this.view = null;
    this.ready = false;
    this.wantFocus = false;
    this.query = '';
    this.seq = 0;
    this.rows = null; // promise of every session, newest first; dropped by refresh()
    this.shown = [];
    this.description = '';
    this.wantDay = undefined;
    this.onQuery = () => {}; // set by the calendar, which marks the day being searched
  }

  resolveWebviewView(view) {
    this.view = view;
    view.description = this.description;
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

  /** Which store this is, beside the view's title. */
  setDescription(text) {
    this.description = text;
    if (this.view) this.view.description = text;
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

  /** Limits the list to one day ('2026-12-24'), keeping the words typed; null lifts it. Opens the view if it is closed. */
  async setDay(date) {
    this.wantDay = date;
    if (!this.ready) await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
    this.giveDay();
  }

  giveDay() {
    if (!this.ready || this.wantDay === undefined) return;
    const q = withDay(this.query, this.wantDay);
    this.wantDay = undefined;
    this.view.webview.postMessage({ type: 'setQuery', q });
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
      this.query = String(m.q || '');
      this.giveFocus();
      this.giveDay();
    }
    if (m.type === 'ready' || m.type === 'query') return this.search(String(m.q || ''));
    if (m.type === 'run' && ACTIONS.includes(m.action)) {
      const row = this.shown.find((r) => r.id === m.id);
      if (row) await vscode.commands.executeCommand(`mycelium.${m.action}`, { type: 'session', row });
    }
  }

  post(rows, status, html = renderRows(rows, { query: parseQuery(this.query).text, language: this.language })) {
    this.shown = rows;
    this.view?.webview.postMessage({ type: 'results', q: this.query, html, status });
  }

  async postRecent(rows, mine) {
    const here = new Set();
    for (const dir of workspaceDirs()) for (const r of await this.client.request('sessions', { dir })) here.add(r.id);
    if (mine !== this.seq) return;
    const groups = recentGroups(rows, here, this.t);
    this.post(groups.flatMap((g) => g.rows), groups.length ? '' : this.f.empty, renderGroups(groups, { query: '', language: this.language }));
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
    this.onQuery(query);
    const q = parseQuery(query);
    const { text } = q;
    try {
      const rows = await this.allRows(); // also warms the list before the first keystroke
      if (mine !== this.seq) return;
      if (!text && !hasFilters(q)) return await this.postRecent(rows, mine);
      const local = localMatches(rows, q).slice(0, MAX_ROWS);
      if (!text) return this.post(local, this.f.count(local.length));
      // One Latin letter is a prefix of nearly every session: the slowest query there is, and no help.
      if (/^[\x20-\x7e]$/.test(text)) return this.post(local, this.f.count(local.length));
      this.post(local, this.f.searching);
      await new Promise((resolve) => {
        this.timer = setTimeout(resolve, FULL_TEXT_DELAY);
      });
      // Filtered here, not by the CLI, so filters work with any version of it.
      const hits = (await this.client.request('sessions', { query: text, limit: hasFilters(q) ? undefined : MAX_ROWS })).filter((r) => passesFilters(r, q));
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
