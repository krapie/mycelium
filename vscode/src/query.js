/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

'use strict';
const DAY = 86400000;
const startOfDay = (ms) => new Date(ms).setHours(0, 0, 0, 0);
// Days are stepped through the calendar, not by 24h, so a clock change doesn't shift the edge.
const addDays = (ms, n) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
};

const PERIODS = {
  today: (now) => ({ since: startOfDay(now) }),
  yesterday: (now) => ({ since: addDays(now, -1), until: startOfDay(now) }),
  week: (now) => ({ since: monday(now) }),
  lastweek: (now) => ({ since: addDays(monday(now), -7), until: monday(now) }),
  month: (now) => ({ since: new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime() }),
};
const monday = (now) => addDays(now, -((new Date(now).getDay() + 6) % 7));
const PERIOD_NAMES = { 오늘: 'today', 어제: 'yesterday', 이번주: 'week', 지난주: 'lastweek', 이번달: 'month', thisweek: 'week', 'last-week': 'lastweek', 'this-week': 'week' };

function period(value, now) {
  const v = value.toLowerCase();
  const days = /^(\d{1,4})d$/.exec(v);
  if (days) return { since: now - Number(days[1]) * DAY };
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (day) {
    const [y, m, d] = day.slice(1).map(Number);
    const since = new Date(y, m - 1, d);
    // Date rolls 02-31 over into March; that is a typo, not a day.
    return since.getMonth() === m - 1 && since.getDate() === d ? { since: since.getTime(), until: addDays(since.getTime(), 1) } : null;
  }
  const name = PERIOD_NAMES[v] || v;
  return Object.hasOwn(PERIODS, name) ? PERIODS[name](now) : null;
}

/**
 * Split a search box's text into words to look for and filters:
 * `agent:codex`, `folder:api`, `#tag`, `when:today|yesterday|week|lastweek|
 * month|7d`, and the bare phrases "last week" / "this week" / 지난주 / 이번주.
 * Anything that doesn't parse as a filter stays a search word.
 *
 * A copy of the CLI's src/query.js, which the extension can't import;
 * test/query.test.js in the repository root holds the two together.
 */
function parseQuery(input, now = Date.now()) {
  const out = { text: '', agent: null, folder: null, tags: [], since: null, until: null };
  const rest = [];
  const source = String(input || '').normalize('NFC').replace(/(^|\s)(last|this) week(?=\s|$)/gi, (_m, pre, which) => `${pre}when:${which.toLowerCase() === 'last' ? 'lastweek' : 'week'}`);
  for (const token of source.split(/\s+/).filter(Boolean)) {
    const m = /^(agent|folder|when):(.+)$/i.exec(token);
    const when = m && m[1].toLowerCase() === 'when' ? period(m[2], now) : token === '지난주' || token === '이번주' ? period(token, now) : null;
    if (when) Object.assign(out, { since: null, until: null }, when);
    else if (m && m[1].toLowerCase() === 'agent') out.agent = m[2].toLowerCase();
    else if (m && m[1].toLowerCase() === 'folder') out.folder = m[2].toLowerCase();
    else if (/^#[^#\s]/.test(token)) out.tags.push(token.slice(1).toLowerCase());
    else rest.push(token);
  }
  out.text = rest.join(' ');
  return out;
}

const hasFilters = (q) => !!(q.agent || q.folder || q.tags.length || q.since !== null || q.until !== null);

/** `row`: source, folder, tags (array), endedAt, startedAt. */
function passesFilters(row, q) {
  if (q.agent && !String(row.source || '').toLowerCase().startsWith(q.agent)) return false;
  if (q.folder && !String(row.folder || '').normalize('NFC').toLowerCase().includes(q.folder)) return false;
  const tags = (row.tags || []).map((t) => String(t).normalize('NFC').toLowerCase());
  if (!q.tags.every((want) => tags.some((t) => t.startsWith(want)))) return false;
  if (q.since === null && q.until === null) return true;
  const at = Date.parse(row.endedAt || row.startedAt || '');
  return !Number.isNaN(at) && (q.since === null || at >= q.since) && (q.until === null || at < q.until);
}

module.exports = { parseQuery, hasFilters, passesFilters };
