// 垒土 skill 核心工具库：CDP 页面求值 + 会话管理（切马甲登录）
// 用法见同目录各脚本；本文件只导出函数，需被 import 使用。
// 依赖：本机 Chrome 已开启 127.0.0.1:9222 调试端口。

const CDP_PORT = process.env.CDP_PORT || 9222;

// ---------- CDP 基础 ----------
export async function listTabs() {
  return (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
}

// 在匹配 urlSub 的标签页里执行 async JS 并返回值（字符串则原样，否则 JSON）
// urlSub 可以是标签页 id（前缀匹配）或 URL 子串
export async function evalOnTab(urlSub, code, { timeoutMs = 45000 } = {}) {
  const tabs = await listTabs();
  const pages = tabs.filter(t => t.type === 'page');
  const tab = pages.find(t => t.id.startsWith(urlSub)) || pages.find(t => (t.url || '').includes(urlSub));
  if (!tab) throw new Error(`no page matching: ${urlSub}；当前标签页：` +
    pages.map(t => t.id.slice(0, 8) + ' ' + t.url.slice(0, 80)).join(' | '));
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  const send = (m, p = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  await new Promise(r => ws.onopen = r);
  ws.onmessage = e => { const d = JSON.parse(e.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  try {
    const r = await Promise.race([
      send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, returnByValue: true, awaitPromise: true, userGesture: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('CDP eval timeout')), timeoutMs)),
    ]);
    if (r.result?.exceptionDetails) throw new Error('EXCEPTION: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
    return r.result?.result?.value;
  } finally { try { ws.close(); } catch {} }
}

// 打开新标签页并等待加载，返回 {id,url}
export async function openTab(url, waitMs = 12000) {
  const t = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${url}`, { method: 'PUT' })).json();
  await new Promise(r => setTimeout(r, waitMs));
  return t;
}

export async function closeTab(tabId) {
  await fetch(`http://127.0.0.1:${CDP_PORT}/json/close/${tabId}`);
}

// 清理本 skill 产生的标签页：/loading?tabTokenCode= 登录页与多余 /500 错误页。
// 保留用户自己的业务页（不在本函数删除范围）。
export async function cleanupSkillTabs() {
  const tabs = await listTabs();
  let closed = 0;
  for (const t of tabs.filter(t => t.type === 'page')) {
    const u = t.url || '';
    if (u.includes('/loading?tabTokenCode=') || /\/500\?time=/.test(u)) {
      try { await closeTab(t.id); closed++; } catch {}
    }
  }
  return closed;
}

// ---------- 会话管理（切马甲） ----------
const COS_API_BASE = '/bygw/api/crm/botlab';

// 健康检查：会话是否可用 + 返回会话所属 companyId（防止复用错误租户的标签页）
export async function sessionAlive(subdomainUrl) {
  try {
    const v = await evalOnTab(subdomainUrl,
      `const r = await fetch('${COS_API_BASE}/scene/list?pageNum=1&pageSize=1',{credentials:'include'});
       const j = await r.json();
       return JSON.stringify({code:j.code, companyId:j.data?.data?.[0]?.companyId});`,
      { timeoutMs: 20000 });
    const p = typeof v === 'string' ? JSON.parse(v) : v;
    return { ok: p?.code === 200, companyId: p?.companyId ?? null };
  } catch { return { ok: false, companyId: null }; }
}

// 前置：planet 运营后台（sh.planet.byai.com 主账号已登录）。
// ⚠ bot 编辑器等复杂页面的标签页可能 CDP eval 返回 undefined 或挂起；
// 因此取 token 一律开全新的 customer/manage 标签页（轻量页面，eval 稳定）。
const PLANET_TAB_URL = 'sh.planet.byai.com';

// 打开新的 planet 标签页并确认可求值；优先复用已可求值的 customer/manage 页面，避免标签页堆积。
async function freshPlanetEval(code, { timeoutMs = 30000 } = {}) {
  const tabs = await listTabs();
  const candidates = tabs.filter(t => t.type === 'page' && (t.url || '').includes('customer/manage'));
  // 1) 先试已存在的 customer/manage 标签页（轻量页，通常可求值）
  for (const t of candidates) {
    try {
      const v = await evalOnTab(t.id.slice(0, 8), code, { timeoutMs });
      if (v !== undefined) return v;
    } catch { /* 换下一个 */ }
  }
  // 2) 都不行才开新页（最多 2 次）
  for (let attempt = 1; attempt <= 2; attempt++) {
    const tab = await openTab('https://sh.planet.byai.com/byplanet/customer/manage', attempt === 1 ? 15000 : 20000);
    try {
      const v = await evalOnTab(tab.id.slice(0, 8), code, { timeoutMs });
      if (v !== undefined) return v;
      console.error(`[lib] planet 标签页 eval 返回 undefined（attempt ${attempt}），重开重试`);
    } catch (e) {
      console.error(`[lib] planet 标签页 eval 失败（attempt ${attempt}）: ${String(e.message).slice(0, 200)}`);
    }
  }
  throw new Error('planet 标签页无法求值（连续 undefined/超时）。请人工确认 sh.planet.byai.com 主账号已登录且浏览器未被冻结。');
}

// 切马甲到目标租户：tabTokenCode → 新标签页打开 COS loading 页 → 会话建立
// 返回 { ok:true, subdomain } 或抛错
export async function switchTenant(companyId, targetPath = '/voice-bot/scene-manage') {
  const tokenRes = await freshPlanetEval(
    `const r = await fetch('/bygw/api/planets/boss/free/login/tabTokenCode/get?companyId=${companyId}&locale=zh&tabLoginType=2',{credentials:'include'});
     return JSON.stringify(await r.json());`);
  const parsed = typeof tokenRes === 'string' ? JSON.parse(tokenRes) : tokenRes;
  if (parsed?.code !== 200) throw new Error('tabTokenCode 获取失败: ' + JSON.stringify(parsed).slice(0, 300) + '（若提示未登录，请人工登录 sh.planet.byai.com 主账号）');
  const token = parsed.data.tabTokenCode;
  const subdomain = parsed.data.companyLoginUrl; // 如 33023920.cos.byai.com

  // dataSecurity 报备（UI 点切马甲时的伴随调用，缺失可能导致后续安全拦截）
  try {
    await freshPlanetEval(
      `const r = await fetch('/bygw/apiUser/common/dataSecurity/add',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({targetCompanyId:${companyId},operateType:1,deviceUid:'0626c7685dadb670cd170f839cfac76e',deviceModel:navigator.userAgent})});
       return JSON.stringify(await r.json());`,
      { timeoutMs: 15000 });
  } catch {}

  // 在目标租户子域开新标签页完成登录（新标签页避开旧页面 CDP 挂起问题）
  const tab = await openTab(`https://${subdomain}/loading?tabTokenCode=${token}&lang=zh`, 15000);
  const alive = await sessionAlive(subdomain);
  if (!alive.ok) {
    throw new Error(`切马甲后业务接口仍不可用（${subdomain}）。注意：若页面显示 getUserInfo 500 错误页属于租户级已知故障，不影响业务 API；此处失败意味着会话本身未建立。`);
  }
  return { ok: true, subdomain, tabId: tab.id };
}

// 确保目标租户 COS 会话可用：
// 1) 复用活标签页——但必须校验其 companyId 与目标一致（scene/list 取当前租户 id）；
// 2) 不一致或无会话 → 切马甲。
export async function ensureCosSession(companyId, subdomainHint) {
  const tabs = await listTabs();
  const cosTabs = tabs.filter(t => t.type === 'page' && (t.url || '').includes('cos.byai.com') && !(t.url || '').includes('/login') && !(t.url || '').includes('/500?'));
  for (const t of cosTabs) {
    const alive = await sessionAlive(new URL(t.url).host);
    if (alive.ok) {
      if (alive.companyId === companyId) return { host: new URL(t.url).host, reused: true };
      console.error(`[lib] 跳过 ${new URL(t.url).host}：会话属于租户 ${alive.companyId}，目标是 ${companyId}`);
    }
  }
  const r = await switchTenant(companyId);
  return { host: r.subdomain, reused: false };
}
