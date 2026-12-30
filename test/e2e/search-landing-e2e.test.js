/*
 * Copyright 2026 The Mycelium Authors. All rights reserved.
 *
 * Use of this source code is governed by the MIT License
 * that can be found in the LICENSE file.
 *
 * SPDX-License-Identifier: MIT
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from '../helpers.js';
import { createTestApp, sendKey, sendKeys } from '../tui-helpers.js';

useTempHome();

const { createApp } = await import('../../src/tui/app.js');
const { sessionsView } = await import('../../src/tui/views/sessions.js');
const { saveRaw } = await import('../../src/scanner.js');
const { emptyNeutral } = await import('../../src/schema.js');
const { reindex } = await import('../../src/index-db.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (const [id, word, day] of [['old', 'zebra', 1], ['new', 'quokka', 2]]) {
  saveRaw({ ...emptyNeutral(id, 'claude'), startedAt: `2026-02-0${day}T00:00:00Z`, turns: Array.from({ length: 4 }, () => ({ role: 'user', text: `${word} talk` })) });
}
reindex();

test('the TUI opens on the latest sessions, and / narrows the list while typing', async () => {
  const { input, output } = createTestApp();
  const app = createApp({ input, output });
  let api;
  try {
    await app.show(sessionsView({ start: 'sessions', onReady: (a) => (api = a) }));
    assert.equal(app.screen.focused, api.listBox);
    assert.equal(api.row.id, 'new');

    sendKey(input, '/');
    await wait(60);
    await sendKeys(input, ['z', 'e', 'b'], 15);
    await wait(150);
    assert.equal(api.state.query, 'zeb', 'applied before Enter');
    assert.equal(api.row.id, 'old');

    sendKey(input, 'enter');
    await wait(80);
    assert.equal(api.state.query, 'zeb');
    assert.equal(app.screen.focused, api.listBox);

    // Esc leaves the search that was there before.
    sendKey(input, '/');
    await wait(60);
    await sendKeys(input, ['x', 'x'], 15);
    await wait(150);
    assert.equal(api.state.query, 'zebxx');
    sendKey(input, 'escape');
    await wait(700);
    assert.equal(api.state.query, 'zeb');
  } finally {
    app.screen.destroy();
  }
});
