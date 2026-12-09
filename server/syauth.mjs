// syauth.mjs —— 平台登录认证自适应通知（发飞书给三火）
// 场景：平台部署到新电脑后，任何需要星球登录（二维码/SSO）或账密的环节：
//  1. CDP 页签未找到/未登录 → 生成带 bot 链接的说明，请三火在 Chrome 打开并登录
//  2. 页面出现滑块/安全验证 → 截图页签 → 发图片给三火
//  3. 平台 API 要账密 → 发需求文本给三火
// AICRM 应用按企业邮箱投递，不复用组织应用的 open_id。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const AICRM_APP = 'cli_aaea1b9ba8619be0';
const SANHUO_EMAIL = 'sanhuo@byai.com';
const QR_PAGE = 'http://spagent.indata.cc:5173/aiops/planet/qr';
const LOG_DIR = path.join(os.homedir(), '.sy-auth-notify');
const exec = promisify(execFile);

async function runAicrm(args, opts = {}) {
  try {
    const { stdout } = await exec('lark-cli', ['--profile', AICRM_APP, ...args, '--as', 'bot'], { timeout: 20000, ...opts });
    const result = JSON.parse(stdout);
    return result.ok && result.identity === 'bot' ? result.data : null;
  } catch (e) {
    let code = e.code;
    try { code = JSON.parse(e.stderr || e.stdout).error.code || code; } catch { }
    log(`AICRM 通知失败 code=${code}`);
    return null;
  }
}

async function sendMessage(type, content) {
  const result = await runAicrm(['api', 'POST', '/open-apis/im/v1/messages',
    '--params', '{"receive_id_type":"email"}', '--data', JSON.stringify({
      receive_id: SANHUO_EMAIL, msg_type: type, content: JSON.stringify(content),
    })]);
  return !!result?.message_id;
}

function log(msg) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, 'notify.log'), `[${new Date().toISOString()}] ${msg}\n`);
  } catch { }
}

const NOTIFY_COOLDOWN = 5 * 60 * 1000;   // 同类通知 5 分钟内去重
let lastNotify = new Map();              // key → ts

function shouldThrottle(key) {
  const now = Date.now();
  const t = lastNotify.get(key) || 0;
  if (now - t < NOTIFY_COOLDOWN) return true;
  lastNotify.set(key, now);
  return false;
}

export function notifySanhuoText(text) {
  return sendMessage('text', { text: text.slice(0, 4000) });
}

async function notifyScreenshot(png) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-planet-wall-'));
  try {
    fs.writeFileSync(path.join(dir, 'wall.png'), Buffer.from(png, 'base64'), { mode: 0o600 });
    const image = await runAicrm(['im', 'images', 'create', '--data', '{"image_type":"message"}',
      '--file', 'wall.png'], { cwd: dir });
    return !!image?.image_key && await sendMessage('image', { image_key: image.image_key });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---------- CDP 页签/登录状态探测 ----------
export async function cdpPlanetStatus() {
  const states = [];
  try {
    const res = await fetch('http://127.0.0.1:9222/json/list', { signal: AbortSignal.timeout(5000) });
    const tabs = await res.json();
    const planetTabs = tabs.filter(t => t.type === 'page' && (t.url || '').startsWith('https://sh.planet.byai.com/'));
    if (!planetTabs.length) return { ok: false, kind: 'no_tab', msg: 'Chrome 无 sh.planet.byai.com 页签' };
    // 逐页签检查是否有登录墙/验证墙（读 body 文本特征）
    for (const t of planetTabs.slice(0, 5)) {
      try {
        const ws = new WebSocket(t.webSocketDebuggerUrl);
        const st = await new Promise((resolve) => {
          const to = setTimeout(() => { try { ws.close(); } catch { } resolve({ id: t.id, url: t.url, title: t.title, wall: 'timeout' }); }, 8000);
          let id = 0;
          ws.onopen = () => {
            ws.send(JSON.stringify({ id: ++id, method: 'Runtime.evaluate', params: { expression: `document.body ? document.body.innerText.slice(0, 600) : ''`, returnByValue: true } }));
          };
          ws.onmessage = ev => {
            const m = JSON.parse(ev.data);
            if (m.id) {
              clearTimeout(to);
              const txt = (m.result?.result?.value || '');
              let wall = null;
              // 滑块验证常在后台页签出现，不影响页签内 fetch 调用（实测 API 正常）→ 不算阻断
              if (/扫码登录|密码登录|请登录|账号登录|login-loading/.test(txt)) wall = 'login';
              resolve({ id: t.id, url: t.url, title: t.title, wall, snippet: txt.slice(0, 100) });
              try { ws.close(); } catch { }
            }
          };
          ws.onerror = () => { clearTimeout(to); resolve({ id: t.id, url: t.url, title: t.title, wall: 'ws_error' }); };
        });
        states.push(st);
        if (st.wall) return { ok: false, kind: st.wall, tab: st, msg: `页签「${st.title || st.url}」出现${st.wall === 'captcha' ? '安全验证（滑块）' : '登录墙'}` };
      } catch { states.push({ id: t.id, url: t.url, wall: 'probe_fail' }); }
    }
    return { ok: true, kind: 'ready', tabs: states.length, msg: 'planet 页签就绪' };
  } catch (e) {
    return { ok: false, kind: 'no_cdp', msg: `CDP 9222 不可达：${String(e.message || e).slice(0, 80)}` };
  }
}

// 截图 planet 页签（有验证墙的那个）
export async function cdpScreenshot(tabId) {
  try {
    const res = await fetch('http://127.0.0.1:9222/json/list', { signal: AbortSignal.timeout(5000) });
    const tabs = await res.json();
    const t = tabs.find(x => x.id === tabId && (x.url || '').startsWith('https://sh.planet.byai.com/'));
    if (!t) return null;
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const shot = await new Promise((resolve) => {
      const to = setTimeout(() => resolve(null), 10000);
      let id = 0;
      ws.onopen = () => ws.send(JSON.stringify({ id: ++id, method: 'Page.captureScreenshot', params: { format: 'png' } }));
      ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.id && m.result?.data) { clearTimeout(to); resolve(m.result.data); try { ws.close(); } catch { } }
      };
      ws.onerror = () => { clearTimeout(to); resolve(null); };
    });
    return shot;
  } catch { return null; }
}

// ---------- 对外主入口：确保平台可用，不可用则通知三火 ----------
// 返回 {ok, notified, kind}
export async function ensurePlanetOrNotify(context = '') {
  const st = await cdpPlanetStatus();
  if (st.ok) return { ok: true, notified: false, kind: 'ready' };
  const key = `${st.kind}|${context}`;
  if (shouldThrottle(key)) return { ok: false, notified: false, kind: st.kind, throttled: true };

  const lines = [];
  lines.push(`⚠️ 星球平台访问受阻（${context || '平台任务'}）`);
  lines.push(`问题：${st.msg}`);
  if (st.kind === 'no_tab') {
    lines.push(`操作：请在 Chrome 打开 https://sh.planet.byai.com/byplanet/customer/manage 并完成登录（或用手机飞书扫码登录）`);
  } else if (st.kind === 'login') {
    lines.push(`操作：请在工作台打开 ${QR_PAGE} 并用飞书确认。自管 Chrome 请在对应浏览器登录。`);
  } else if (st.kind === 'no_cdp') {
    lines.push(`操作：请在工作台检查浏览器工作进程，确认服务主机已安装 Chrome。`);
  } else {
    lines.push(`操作：请人工检查 planet 页签状态`);
  }
  lines.push(`—— 平台自动通知（${new Date().toLocaleString('zh-CN')}）`);

  const textOk = await notifySanhuoText(lines.join('\n'));
  const screenshot = st.tab?.id && await cdpScreenshot(st.tab.id);
  const imageOk = screenshot ? await notifyScreenshot(screenshot) : false;
  log(`notified: kind=${st.kind} text=${textOk} image=${imageOk}`);
  return { ok: false, notified: textOk || imageOk, kind: st.kind };
}

// 账密需求通知（平台 API 返回 401/需要账密时）
export function notifyCredentialRequest(what, context = '') {
  if (shouldThrottle(`cred|${what}|${context}`)) return false;
  return notifySanhuoText([
    `🔑 平台需要账号密码（${context || '平台任务'}）`,
    `需求：${what}`,
    `操作：请在对应平台完成登录后重试任务`,
    `—— 平台自动通知（${new Date().toLocaleString('zh-CN')}）`,
  ].join('\n'));
}
