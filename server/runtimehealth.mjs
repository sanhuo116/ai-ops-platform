// 外部运行依赖只读检查。星球 API 会话与浏览器工作进程分别探测，不触发修复或写入。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const PLANET_ORIGIN = 'https://sh.planet.byai.com';
export const PLANET_SESSION_FILE = path.join(os.homedir(), '.local/share/byai-planet-cli/session.json');

export async function probePlanetSession({ sessionFile = PLANET_SESSION_FILE, fetchImpl = fetch } = {}) {
  let session;
  try {
    if (fs.statSync(sessionFile).mode & 0o077) return { ok: false, kind: 'insecure_session', msg: '星球会话文件权限应为 600，请管理员修复', expiresAt: null };
    session = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  } catch {
    return { ok: false, kind: 'auth_required', msg: '星球会话不存在或不可读，请扫码登录', expiresAt: null };
  }
  if (session.origin !== PLANET_ORIGIN || !session.cookie) return { ok: false, kind: 'auth_required', msg: '星球会话配置无效，请扫码登录', expiresAt: null };
  const { userId, name, ...status } = await verifyPlanetCookie(session.cookie, fetchImpl);
  return status.ok ? { ...status, savedAt: session.saved_at || null } : status;
}

export async function verifyPlanetCookie(cookie, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(`${PLANET_ORIGIN}/bygw/apiUser/common/user/userrole`, {
      headers: { Cookie: cookie, Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(8000),
    });
    const data = await response.json().catch(() => null);
    const profile = data?.data?.id ? data.data : data?.result;
    const ok = response.ok && String(data?.code) === '200' && data?.success !== false && !!profile?.id;
    if (ok) return { ok: true, kind: 'ready', msg: '星球 API 会话有效；服务端未提供到期时间', userId: profile.id, name: profile.userName || profile.name || '', expiresAt: null };
    const auth = [301, 302, 303, 307, 308, 401, 403].includes(response.status)
      || /用户未登录|login|auth|expired/i.test(String(data?.resultMsg || data?.message || ''));
    return { ok: false, kind: auth ? 'auth_required' : 'probe_failed', msg: auth ? '星球会话已失效，请扫码登录' : '星球身份接口未通过验证，请稍后重试', expiresAt: null };
  } catch {
    return { ok: false, kind: 'network_error', msg: '星球身份接口不可达，请检查网络后重试', expiresAt: null };
  }
}

let cachedSession = null, inflight = null;
export async function checkPlanetSession() {
  let signature = '';
  try { const s = fs.statSync(PLANET_SESSION_FILE); signature = `${s.mtimeMs}:${s.size}:${s.mode}`; } catch { }
  if (cachedSession?.signature === signature && Date.now() - cachedSession.at < 10000) return cachedSession.value;
  if (inflight?.signature === signature) return inflight.promise;
  const promise = probePlanetSession().then(value => {
    cachedSession = { signature, at: Date.now(), value }; return value;
  });
  inflight = { signature, promise };
  try { return await promise; }
  finally { if (inflight?.promise === promise) inflight = null; }
}

export async function checkCdp({ port = process.env.CDP_PORT || 9222, fetchImpl = fetch } = {}) {
  if (!/^\d+$/.test(String(port)) || Number(port) < 1 || Number(port) > 65535) return { ok: false, kind: 'bad_port', msg: '浏览器调试端口配置无效' };
  try {
    const r = await fetchImpl(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
    const d = await r.json();
    const ok = r.ok && !!d.Browser && !!d.webSocketDebuggerUrl;
    return { ok, kind: ok ? 'ready' : 'invalid_endpoint', port: Number(port), msg: ok ? '浏览器工作进程可达（登录状态需在任务执行时校验）' : '浏览器端口未返回调试协议' };
  } catch { return { ok: false, kind: 'no_cdp', port: Number(port), msg: '浏览器工作进程不可达，请管理员启动并登录所需后台' }; }
}

export function moduleReadiness(checks) {
  const defs = [
    ['keywords', '关键词生成', ['llm']],
    ['similar', '相似问泛化', ['llm']],
    ['agent', 'Agent 自动优化（平台取数）', ['python', 'llm', 'planet', 'dlc']],
    ['agentReview', 'Agent 质检', ['python', 'llm', 'planet', 'dlc', 'reviewEngine']],
    ['demo', 'Agent Demo', ['python', 'llm', 'planet']],
    ['browser', 'SaaS / 垒土 / 私有化浏览器任务', ['python', 'cdp']],
    ['reportsUpload', '巡检报告（上传数据）', ['python']],
    ['reportsFetch', '巡检报告（平台取数）', ['python', 'dlc']],
    ['reportsInbound', '呼入语义巡检（配置与全量通话）', ['python', 'llm', 'planet', 'dlc', 'pdf']],
  ];
  return defs.map(([id, name, dependencies]) => {
    const missing = [...(!checks.skillsOk ? ['skills'] : []), ...dependencies.filter(k => !checks[k]?.ok)];
    return { id, name, ok: missing.length === 0, missing, scope: '仅验证本机前置依赖，业务权限及数据仍需任务校验' };
  });
}
