// syauth.mjs —— 平台登录认证自适应通知（发飞书给三火）
// 场景：平台部署到新电脑后，任何需要星球登录（二维码/SSO）或账密的环节：
//  1. CDP 页签未找到/未登录 → 生成带 bot 链接的说明，请三火在 Chrome 打开并登录
//  2. 页面出现滑块/安全验证 → 截图页签 → 发图片给三火
//  3. 平台 API 要账密 → 发需求文本给三火
// 通知统一发三火私信（ou_b2854c04f3ebf73a70e3ac0128a3fdb4，含 lark-cli 身份即为本人）
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const SANHUO_OPEN_ID = 'ou_b2854c04f3ebf73a70e3ac0128a3fdb4';
const LOG_DIR = path.join(os.homedir(), '.sy-auth-notify');

function _run(args, opts = {}) {
  try {
    const r = spawnSync('lark-cli', args, { encoding: 'utf8', timeout: 120000, ...opts });
    const out = (r.stdout || '') + (r.stderr || '');
    let ok = false;
    try { ok = !!JSON.parse(r.stdout || '{}').ok; } catch { ok = r.status === 0 && out.includes('"ok": true'); }
    return { ok, out };
  } catch (e) { return { ok: false, out: String(e) }; }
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
  log(`text: ${text.slice(0, 120)}`);
  const r = _run(['im', '+messages-send', '--user-id', SANHUO_OPEN_ID, '--text', text.slice(0, 4000)]);
  return r.ok;
}

export function notifySanhuoFile(filePath, caption) {
  try {
    const p = path.resolve(filePath);
    if (!fs.existsSync(p)) return false;
    if (caption) notifySanhuoText(caption);
    // lark-cli --file 拒绝绝对路径：cd 到文件所在目录只传文件名
    const r = _run(['im', '+messages-send', '--user-id', SANHUO_OPEN_ID, '--file', path.basename(p)], { cwd: path.dirname(p) });
    return r.ok;
  } catch { return false; }
}

// ---------- CDP 页签/登录状态探测 ----------
export async function cdpPlanetStatus() {
  const states = [];
  try {
    const res = await fetch('http://127.0.0.1:9222/json/list', { signal: AbortSignal.timeout(5000) });
    const tabs = await res.json();
    const planetTabs = tabs.filter(t => (t.url || '').includes('sh.planet.byai.com'));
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
              if (/拖动下方拼图完成验证|安全验证/.test(txt)) wall = 'captcha';
              else if (/扫码登录|密码登录|请登录|账号登录/.test(txt)) wall = 'login';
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
    const t = tabs.find(x => x.id === tabId) || tabs.find(x => (x.url || '').includes('sh.planet.byai.com'));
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
  } else if (st.kind === 'captcha') {
    lines.push(`操作：请在 Chrome 中完成该页签的安全验证（拖动滑块拼图）`);
  } else if (st.kind === 'login') {
    lines.push(`操作：请在 Chrome 中完成星球登录（飞书扫码或账密）`);
  } else if (st.kind === 'no_cdp') {
    lines.push(`操作：请启动 Chrome（带调试端口）: open -a "Google Chrome" --args --remote-debugging-port=9222`);
  } else {
    lines.push(`操作：请人工检查 planet 页签状态`);
  }
  lines.push(`—— 平台自动通知（${new Date().toLocaleString('zh-CN')}）`);

  // 截图辅助：captcha/login 墙直接发截图
  let shotFile = null;
  if (st.tab?.id) {
    const b64 = await cdpScreenshot(st.tab.id);
    if (b64) {
      shotFile = path.join(os.tmpdir(), `planet_wall_${Date.now()}.png`);
      fs.writeFileSync(shotFile, Buffer.from(b64, 'base64'));
    }
  }
  const textOk = notifySanhuoText(lines.join('\n'));
  if (shotFile) notifySanhuoFile(shotFile, '验证墙截图：');
  log(`notified: kind=${st.kind} text=${textOk} shot=${!!shotFile}`);
  return { ok: false, notified: textOk || !!shotFile, kind: st.kind };
}

// 账密需求通知（平台 API 返回 401/需要账密时）
export function notifyCredentialRequest(what, context = '') {
  if (shouldThrottle(`cred|${what}|${context}`)) return false;
  return notifySanhuoText([
    `🔑 平台需要账号密码（${context || '平台任务'}）`,
    `需求：${what}`,
    `操作：请提供对应平台的账号密码（或告知获取方式），平台将自动完成登录`,
    `—— 平台自动通知（${new Date().toLocaleString('zh-CN')}）`,
  ].join('\n'));
}
