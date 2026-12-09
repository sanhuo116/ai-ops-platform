// 为仍通过 CDP 访问页面的任务提供项目专用 Chrome，扫码可独立启动。
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:net';
import { REPO } from './skillpaths.mjs';
import { PLANET_ORIGIN, PLANET_SESSION_FILE, verifyPlanetCookie } from './runtimehealth.mjs';

let worker;

async function portAvailable(port) {
  const probe = createServer();
  return new Promise(resolve => {
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

async function restorePlanetSession(context) {
  try {
    if (fs.statSync(PLANET_SESSION_FILE).mode & 0o077) return;
    const { cookie, origin } = JSON.parse(fs.readFileSync(PLANET_SESSION_FILE, 'utf8'));
    if (origin !== PLANET_ORIGIN || !cookie || !(await verifyPlanetCookie(cookie)).ok) return;
    const cookies = cookie.split(';').map(pair => {
      const i = pair.indexOf('=');
      return { name: pair.slice(0, i).trim(), value: pair.slice(i + 1).trim(),
        domain: new URL(origin).hostname, path: '/', secure: true, httpOnly: true };
    });
    await context.addCookies(cookies);
  } catch { /* 未录入有效 CLI 会话时，由扫码流程完成登录。 */ }
}

export function startBrowserWorker() {
  if (process.env.AIOPS_BROWSER_WORKER === '0' || process.env.NODE_ENV !== 'production') return;
  const port = Number(process.env.CDP_PORT || 9222);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return;
  const profile = path.join(REPO, 'data/runtime/chrome');
  let launching = false;
  async function ensure() {
    if (worker || launching) return;
    launching = true;
    try {
      // 已有的浏览器继续由原启动者管理。
      if (!await portAvailable(port)) return;
      fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
      const { chromium } = await import('playwright-core');
      const context = await chromium.launchPersistentContext(profile, {
        channel: 'chrome', headless: true, timeout: 15000,
        handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false,
        args: ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port],
      });
      worker = context;
      context.once('close', () => { worker = undefined; });
      await restorePlanetSession(context);
      const page = context.pages().find(p => p.url().startsWith(PLANET_ORIGIN + '/'))
        || context.pages().find(p => p.url() === 'about:blank') || await context.newPage();
      if (page.url() === 'about:blank' || page.url().startsWith(PLANET_ORIGIN + '/login')) await page.goto(PLANET_ORIGIN, { waitUntil: 'domcontentloaded', timeout: 20000 });
    } catch {
      console.error('[aiops] 专用 Chrome 启动或星球页加载失败，请检查 Chrome 和网络');
    } finally { launching = false; }
  }
  void ensure();
  setInterval(ensure, 60000).unref();
}

export async function syncPlanetWorkerCookies(cookies) {
  if (!worker) return;
  // 仅写本服务持有的 Playwright 上下文。外部 CDP 和个人 Chrome 不参与同步。
  await worker.addCookies(cookies.map(c => ({ ...c, domain: new URL(PLANET_ORIGIN).hostname })));
  const page = worker.pages().find(p => p.url().startsWith(PLANET_ORIGIN + '/login'));
  if (page) await page.goto(PLANET_ORIGIN, { waitUntil: 'domcontentloaded', timeout: 10000 });
}
