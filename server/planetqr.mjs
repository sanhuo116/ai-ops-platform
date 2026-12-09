import { setTimeout as delay } from 'node:timers/promises';
import { checkPlanetSession, verifyPlanetCookie, PLANET_ORIGIN as ORIGIN } from './runtimehealth.mjs';
import { savePlanetSession } from './planetsession.mjs';

import { syncPlanetWorkerCookies } from './browserworker.mjs';

const CLIENT_ID = 'cli_a6f7d833b67c5013';

export function planetQrAuthorizeUrl(redirectUri) {
  return `https://passport.feishu.cn/suite/passport/oauth/authorize?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&state=STATE`;
}

// 探测 planet 会话是否有效（跑 planet CLI 的轻量 identity 请求）
export async function planetSessionStatus() {
  const st = await checkPlanetSession();
  return { valid: st.ok, auth_required: st.kind === 'auth_required', detail: st.msg };
}

// code → 星球会话 cookie → 写 session.json。返回 {ok, message?}
export async function planetQrExchange(code) {
  if (!code || !/^[A-Za-z0-9._-]{4,}$/.test(code)) return { ok: false, message: 'code 无效' };
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
  // ① feiShu/login：code → 会话（Set-Cookie 在响应头）
  const resp = await fetch(`${ORIGIN}/bygw/apiUser/common/feiShu/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Origin': ORIGIN, 'Referer': `${ORIGIN}/login-loading`, 'User-Agent': ua },
    body: JSON.stringify({ code: String(code).slice(0, 128) }),
    redirect: 'manual', signal: AbortSignal.timeout(10000),
  });
  const setCookies = (resp.headers.getSetCookie?.() || []).filter(Boolean);
  let body = {};
  try { body = await resp.json(); } catch { }
  if (body.code !== 200 || !setCookies.length) {
    const msg = body.resultMsg || `HTTP ${resp.status}`;
    // 一次性 code 不可重放：区分提示
    const hint = /二维码|过期|失效|invalid|expired/i.test(msg) ? '（二维码/code 已过期，请刷新重扫）' : '';
    return { ok: false, message: `飞书登录失败：${msg}${hint}` };
  }
  const cookie = setCookies.map(c => c.split(';')[0]).join('; ');
  const status = await verifyPlanetCookie(cookie);
  if (!status.ok) return { ok: false, message: status.msg };
  savePlanetSession(cookie, status.userId, 'platform-qr');
  return { ok: true, userId: status.userId, name: status.name };
}

// 让星球原页处理飞书 postMessage 和已登记的回调，扫码图像只随当前请求返回。
async function launchChrome() {
  const { chromium } = await import('playwright-core');
  return chromium.launch({ channel: 'chrome', headless: true, timeout: 15000,
    handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false });
}

export async function runPlanetQr(send, signal, {
  launch = launchChrome, verify = verifyPlanetCookie, save = savePlanetSession, syncWorker = syncPlanetWorkerCookies,
  pollMs = 1200, ttlMs = 120000,
} = {}) {
  let browser;
  let previous = '';
  const close = () => browser?.close().catch(() => {});
  signal.addEventListener('abort', close, { once: true });
  let failure = '无法启动扫码浏览器，请确认服务主机已安装 Chrome';
  try {
    browser = await launch();
    if (signal.aborted) return;
    failure = '暂时无法打开星球登录页，请重试';
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    await page.goto(ORIGIN, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const selector = 'iframe[src^="https://passport.feishu.cn/"]';
    const frame = page.locator(selector).first();
    const canvas = frame.contentFrame().locator('canvas').first();
    const start = Date.now();
    while (!signal.aborted && Date.now() - start < ttlMs) {
      const cookies = (await page.context().cookies(ORIGIN)).filter(c => c.path === '/');
      const cookie = cookies.map(c => c.name + '=' + c.value).join('; ');
      if (cookie) {
        const status = await verify(cookie);
        if (signal.aborted) return;
        if (status.ok) {
          failure = '星球登录成功，会话保存失败，请检查服务账号的目录权限';
          save(cookie, status.userId, 'playwright-qr');
          // CLI 会话已经提交，工作进程刷新失败不影响本次扫码结果。
          await syncWorker(cookies).catch(() => console.error('[aiops] 星球已验证，工作浏览器登录状态同步失败'));
          if (!signal.aborted) send({ type: 'ready' });
          return;
        }
      }
      if (await canvas.isVisible()) {
        const image = await frame.screenshot({ timeout: 2500 }).catch(() => null);
        const png = image?.toString('base64');
        if (png && png !== previous && !signal.aborted) {
          previous = png;
          send({ type: 'qr', png });
        }
      }
      if (!previous && Date.now() - start > 30000) break;
      await delay(pollMs, undefined, { signal });
    }
    if (!signal.aborted) send({ type: 'error', message: previous ? '二维码已过期，请刷新二维码' : '星球未生成二维码，请重试' });
  } catch {
    if (!signal.aborted) send({ type: 'error', message: failure });
  } finally {
    signal.removeEventListener('abort', close);
    await close();
  }
}

let active = null;
export async function streamPlanetQr(res) {
  if (active) {
    res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '已有星球扫码窗口，请完成或关闭后重试' }));
    return;
  }
  const stop = new AbortController();
  active = stop;
  const cancel = () => {
    stop.abort();
    if (active === stop) active = null;
  };
  res.once('close', cancel);
  try {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    await runPlanetQr(event => res.write(JSON.stringify(event) + '\n'), stop.signal);
  } finally {
    cancel();
    res.off('close', cancel);
    res.end();
  }
}
