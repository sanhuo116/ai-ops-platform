import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runPlanetQr } from '../server/planetqr.mjs';
import { savePlanetSession } from '../server/planetsession.mjs';

function browserFixture() {
  const state = { closed: false, cookies: [] };
  const canvas = { isVisible: async () => true };
  const frame = {
    contentFrame: () => ({ locator: () => ({ first: () => canvas }) }),
    screenshot: async () => Buffer.from('sample-image'),
  };
  const page = {
    goto: async url => assert.equal(url, 'https://sh.planet.byai.com'),
    locator: () => ({ first: () => frame }),
    context: () => ({ cookies: async () => state.cookies }),
  };
  return { state, launch: async () => ({ newPage: async () => page, close: async () => { state.closed = true; } }) };
}

test('原页扫码后验证被保存的 Cookie，仅返回二维码和完成状态', async () => {
  const { state, launch } = browserFixture();
  const events = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-qr-test-'));
  const file = path.join(dir, 'session.json');
  try {
    fs.writeFileSync(file, 'previous', { mode: 0o644 });
    await runPlanetQr(event => {
      events.push(event);
      if (event.type === 'qr') state.cookies = [{ name: 'SESSION', value: 'fixture', path: '/' },
        { name: 'other', value: 'ignore', path: '/other' }];
    }, new AbortController().signal, {
      launch, pollMs: 1, ttlMs: 1000,
      verify: async cookie => {
        assert.equal(cookie, 'SESSION=fixture');
        assert.equal(fs.readFileSync(file, 'utf8'), 'previous');
        return { ok: true, userId: 123 };
      },
      save: (...args) => savePlanetSession(...args, file),
      syncWorker: async cookies => assert.deepEqual(cookies, state.cookies.slice(0, 1)),
    });
    assert.deepEqual(events.map(e => e.type), ['qr', 'ready']);
    assert.deepEqual(events[1], { type: 'ready' });
    assert.equal(JSON.parse(fs.readFileSync(file)).cookie, 'SESSION=fixture');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(dir), ['session.json']);
    assert.equal(state.closed, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('无效会话超时、关闭页面期间身份验证返回均不会写入', async () => {
  for (const cancel of [false, true]) {
    const { state, launch } = browserFixture();
    const stop = new AbortController();
    const events = [];
    let saves = 0;
    state.cookies = [{ name: 'SESSION', value: 'expired', path: '/' }];
    await runPlanetQr(event => events.push(event), stop.signal, {
      launch, pollMs: 1, ttlMs: 60,
      verify: async () => { if (cancel) stop.abort(); return { ok: cancel }; },
      save: () => { saves++; },
    });
    assert.equal(saves, 0);
    assert.equal(state.closed, true);
    assert.deepEqual(events.map(e => e.type), cancel ? [] : ['qr', 'error']);
  }
});
