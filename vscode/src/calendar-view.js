/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

'use strict';
const { randomBytes } = require('node:crypto');
const { strings } = require('./i18n.js');
const { monthGrid } = require('./calendar-html.js');
const { renderCalendarView, monthCounts, dayInQuery, dayKey } = require('./calendar-view-html.js');
const { handleError } = require('./state.js');

const VIEW_ID = 'mycelium.calendarBox';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The sidebar's month. It has no list of its own: picking a day limits the
 * session list above to that day, by way of its search box, and the marked
 * day is read back from there. So the two can't disagree.
 */
class CalendarView {
  constructor(search, { language, now = Date.now }) {
    this.search = search;
    this.language = language;
    this.now = now;
    this.view = null;
    this.ready = false;
    this.seq = 0;
    this.day = null;
    this.goTo(dayKey(now()));
    search.onQuery = (q) => this.onQuery(q);
  }

  goTo(date) {
    [this.year, this.month] = date.split('-').map(Number);
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((m) => this.onMessage(m));
    view.onDidChangeVisibility(() => {
      if (!view.visible) this.ready = false;
    });
    view.onDidDispose(() => {
      this.view = null;
      this.ready = false;
    });
    view.webview.html = renderCalendarView({ nonce: randomBytes(16).toString('hex'), language: this.language });
  }

  /** Something was typed, or a day picked: every keystroke comes through here, so redraw only for a new day. */
  onQuery(q) {
    const day = dayInQuery(q);
    if (day === this.day) return;
    this.day = day;
    if (day) this.goTo(day);
    return this.render();
  }

  refresh() {
    return this.render();
  }

  async render(focus) {
    if (!this.ready) return;
    const mine = ++this.seq;
    try {
      const rows = await this.search.allRows();
      if (mine !== this.seq) return;
      const { year, month, language } = this;
      const c = strings(language).cal;
      const html = monthGrid({ year, month, language, counts: monthCounts(rows, year, month), selected: this.day, today: dayKey(this.now()) });
      this.view?.webview.postMessage({ type: 'month', title: c.title(year, c.months[month - 1]), html, focus });
    } catch (err) {
      handleError(err);
    }
  }

  async onMessage(m) {
    if (!m) return;
    if (m.type === 'ready') {
      this.ready = true;
      return this.render();
    }
    if (m.type === 'day' && DATE.test(m.date)) return this.search.setDay(m.date === this.day ? null : m.date);
    if (m.type === 'today') this.goTo(dayKey(this.now()));
    else if (m.type === 'month') this.goTo(dayKey(new Date(this.year, this.month - 1 + (m.delta < 0 ? -1 : 1), 1).getTime()));
    else return;
    return this.render(DATE.test(m.focus) ? m.focus : undefined);
  }
}

module.exports = { CalendarView, VIEW_ID };
