import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKeyResolver } from '../skills/zhengze-shengcheng/scripts/llm-credentials.mjs';
import { probePlanetSession, checkCdp, moduleReadiness } from '../server/runtimehealth.mjs';
import { planetScript, pythonBin } from '../server/skillpaths.mjs';
import { generateOne } from '../server/gen.mjs';

test('LLM 环境变量优先、标准钥匙串优先并兼容旧条目，状态不泄漏密钥', () => {
  let calls = [];
  const env = { BYAI_API_KEY: ' fixture-secret ' };
  const r = createKeyResolver({ env, read: (service, account) => { calls.push([service, account]); return { key: 'legacy-secret' }; } });
  assert.equal(r.getKey(), 'fixture-secret'); assert.equal(calls.length, 0);
  assert.ok(!JSON.stringify(r.status()).includes('fixture-secret'));
  delete env.BYAI_API_KEY;
  assert.equal(r.getKey(), 'legacy-secret');
  assert.deepEqual(calls[0], ['dsh-llm', 'BYAI_API_KEY']);
  const old = createKeyResolver({ env: {}, read: (s, a) => ({ key: s === 'BYAI_API_KEY' && a === 'dsh-llm' ? 'old-secret' : null }) });
  assert.equal(old.status().source, 'keychain-legacy');
  assert.ok(!JSON.stringify(old.status()).includes('old-secret'));
});

test('缺失凭据可在录入后重新检测，不可读与未录入分开显示', () => {
  let key = null;
  const r = createKeyResolver({ env: {}, read: () => ({ key }) });
  assert.equal(r.status().kind, 'missing_credentials');
  key = 'new-secret';assert.equal(r.getKey(), key);
  const blocked = createKeyResolver({ env: {}, read: () => ({ key: null, unavailable: true }) });
  assert.equal(blocked.status().kind, 'credential_unreadable');
});

test('模型认证失败直接传播，不以兜底正则掩盖环境错误', async () => {
  const before = process.env.BYAI_API_KEY;
  const realFetch = globalThis.fetch;
  let calls = 0;
  try {
    process.env.BYAI_API_KEY = 'synthetic-test-key';
    globalThis.fetch = async () => { calls++; return new Response('unauthorized', { status: 401 }); };
    await assert.rejects(generateOne('合成测试问句'), /LLM HTTP 401/);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = realFetch;
    if (before === undefined) delete process.env.BYAI_API_KEY;
    else process.env.BYAI_API_KEY = before;
  }
});

test('星球直接验证账号会话，不依赖固定 bot/CDP，不虚构到期日', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-session-test-'));
  const sessionFile = path.join(dir, 'session.json');
  const secret = 'fixture-cookie-secret';
  try {
    fs.writeFileSync(sessionFile, JSON.stringify({ origin: 'https://sh.planet.byai.com', cookie: secret }), { mode: 0o600 });
    const fetchImpl = async (url, opts) => {
      assert.match(url, /\/user\/userrole$/);
      assert.equal(opts.headers.Cookie, secret);
      return Response.json({ code: 200, data: { id: 1 } });
    };
    const st = await probePlanetSession({ sessionFile, fetchImpl });
    assert.equal(st.ok, true);assert.equal(st.expiresAt, null);
    assert.ok(!JSON.stringify(st).includes(secret));
    const expired = await probePlanetSession({ sessionFile, fetchImpl: async () => Response.json({ code: 400, resultMsg: '用户未登录' }) });
    assert.equal(expired.kind, 'auth_required');
    const down = await probePlanetSession({ sessionFile, fetchImpl: async () => { throw new Error(secret); } });
    assert.equal(down.kind, 'network_error');assert.ok(!JSON.stringify(down).includes(secret));
    fs.chmodSync(sessionFile, 0o644);
    assert.equal((await probePlanetSession({ sessionFile, fetchImpl: async () => { throw new Error('should not call'); } })).kind, 'insecure_session');
    fs.unlinkSync(sessionFile);
    assert.equal((await probePlanetSession({ sessionFile })).kind, 'auth_required');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CDP 可达不等于星球登录；模块指出真实缺失依赖', async () => {
  const cdp = await checkCdp({ fetchImpl: async () => Response.json({ Browser: 'fixture', webSocketDebuggerUrl: 'ws://127.0.0.1/fixture' }) });
  assert.equal(cdp.ok, true);
  const checks = { skillsOk: true, python: { ok: true }, dlc: { ok: true }, llm: { ok: false }, planet: { ok: false }, cdp, reviewEngine: { ok: false } };
  const modules = moduleReadiness(checks);
  assert.equal(modules.find(x => x.id === 'reportsUpload').ok, true);
  assert.equal(modules.find(x => x.id === 'browser').ok, true);
  assert.deepEqual(modules.find(x => x.id === 'agentReview').missing, ['llm', 'planet', 'reviewEngine']);
  assert.equal((await checkCdp({ port: 'bad' })).kind, 'bad_port');
  assert.ok(fs.existsSync(planetScript()));assert.ok(fs.existsSync(pythonBin()));
});
