// planetsession.mjs —— 星球（sh.planet.byai.com）会话自愈
// 背景：planet.py 的登录 cookie 存在 ~/.local/share/byai-planet-cli/session.json，
//       平台会话约 7 天过期；过期后所有依赖接口的操作统一报 `API_ERROR: code=400; 用户未登录`。
// 策略：任务调用 planet.py 前先 auth status 校验 →
//       失效则从本机 Chrome（127.0.0.1:9222）已登录的星球标签页用 CDP Network.getCookies 提取会话写回 →
//       再校验；仍失败则给出明确人工登录指引（不阻塞任务，由调用方决定是否降级）。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { planetScript } from './skillpaths.mjs';
import { checkPlanetSession, verifyPlanetCookie, PLANET_ORIGIN as ORIGIN, PLANET_SESSION_FILE } from './runtimehealth.mjs';

export const PLANET_STATE = PLANET_SESSION_FILE;
// 技能脚本位置：按优先级探测（与 aorunner 的 VO_AGENT_SKILL_DIR 保持一致）
const PLANET_PY = planetScript();
export { PLANET_PY };
const CDP = `http://127.0.0.1:${process.env.CDP_PORT || 9222}`;

// 直接验证账号身份，不依赖某个固定 bot 或 Chrome 页签，且不阻塞 HTTP 进程。
export async function planetSessionAlive() {
  const st = await checkPlanetSession();
  return st.ok ? { ok: true } : { ok: false, reason: st.msg };
}

// CDP：从已登录的星球标签页提取全部 cookie（含 HttpOnly）
async function cookiesFromChrome() {
  let tabs;
  try {
    tabs = await (await fetch(`${CDP}/json/list`)).json();
  } catch {
    throw new Error('Chrome 调试端口 9222 不可用：请确认已用 --remote-debugging-port=9222 启动');
  }
  const pages = tabs.filter(t => t.type === 'page');
  // 优先 planet 标签页，其次任意 cos 标签页（同租户体系）
  const tab = pages.find(t => (t.url || '').includes('sh.planet.byai.com'))
    || pages.find(t => (t.url || '').includes('cos.byai.com'));
  if (!tab) throw new Error('未找到星球已登录标签页：请先在 Chrome 打开 sh.planet.byai.com 并登录');

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let id = 0;
  const pend = new Map();
  const send = (method, params = {}) => new Promise(res => {
    const i = ++id; pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('CDP WebSocket 连接失败'));
    setTimeout(() => rej(new Error('CDP 连接超时')), 15000);
  });
  ws.onmessage = e => {
    const d = JSON.parse(e.data);
    if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); }
  };
  try {
    const r = await send('Network.getCookies', { urls: [ORIGIN] });
    const cookies = r.result?.cookies || [];
    if (!cookies.length) throw new Error('星球标签页无 cookie（该标签页未登录或已退出）');
    const names = cookies.map(c => c.name);
    if (!names.some(n => /SESSION/i.test(n))) {
      throw new Error(`标签页缺少会话 cookie（现有：${names.join(',')}）——请在 Chrome 完成星球登录`);
    }
    return { cookie: cookies.map(c => `${c.name}=${c.value}`).join('; '), names, tabUrl: tab.url };
  } finally { try { ws.close(); } catch { } }
}

// 先验证即将保存的同一份 cookie，再以原子替换提交，旧会话在失败时仍可使用。
export function savePlanetSession(cookie, userId, source, sessionFile = PLANET_STATE) {
  const dir = path.dirname(sessionFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.session-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify({ origin: ORIGIN, cookie, user_id: userId,
      saved_via: source, saved_at: new Date().toISOString() }), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, sessionFile);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

// 主入口：确保会话可用（自愈）。返回 {ok, repaired, reason, detail}
// force: 跳过首次校验直接刷新（任务已因会话失效失败时用）
export async function ensurePlanetSession({ log = () => { }, force = false } = {}) {
  if (!force) {
    const st = await planetSessionAlive();
    if (st.ok) { log('星球会话正常'); return { ok: true, repaired: false }; }
    log(`星球会话失效（${st.reason}）→ 尝试自愈`);
  } else {
    log('星球会话强制刷新');
  }
  let ck;
  try {
    ck = await cookiesFromChrome();
  } catch (e) {
    const reason = String(e.message || e);
    log(`会话自愈失败：${reason}`);
    return { ok: false, repaired: false, reason, hint: '请在 Chrome 打开并登录 sh.planet.byai.com，然后重试' };
  }
  log(`已从标签页提取 cookie（${ck.names.join(',')}）`);
  const st2 = await verifyPlanetCookie(ck.cookie);
  if (st2.ok) { savePlanetSession(ck.cookie, st2.userId, 'chrome-repair'); log('星球会话已修复'); return { ok: true, repaired: true, cookieNames: ck.names }; }
  log(`会话校验失败：${st2.msg}`);
  return { ok: false, repaired: false, reason: st2.msg, hint: '提取的 cookie 已过期：请在 Chrome 重新登录星球后重试' };
}

// planet.py 输出里判断是否会话过期类错误
export function isSessionExpired(out) {
  const s = String(out || '');
  return /用户未登录/.test(s) || /AUTH_REQUIRED/.test(s) || /code=40[13]/.test(s);
}
