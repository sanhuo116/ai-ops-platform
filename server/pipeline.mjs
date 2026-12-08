// pipeline.mjs —— 任务流水线：话术包导出 → 通话取数 → 巡检 → 待优化库
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { updateTask, clearOptimizations, addOptimization, db } from './store.mjs';
import { resolveCompanyId } from './companyresolve.mjs';
import { dlcSkillDir, pythonBin } from './skillpaths.mjs';
import { parseBundle, parseKb, findDeadKb, auditTree, auditKb, buildOptimizations } from './stages/audit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');                    // regex-opt-platform/
const WORKSPACE = path.dirname(ROOT);                       // default-workspace/
const DATA = path.join(ROOT, 'data');
const SEED = path.join(DATA, 'seed');
const TASKS = path.join(DATA, 'tasks');

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------- 话术包导出（huashubao 口径，经本机 Chrome CDP） ----------------
const CDP = 'http://127.0.0.1:9222';

async function cdpPageUrl(pg) {
  // 通过 CDP 查询页面真实 URL（标签页对象里的 url 可能停在初始值）
  try {
    const ws = new WebSocket(pg.webSocketDebuggerUrl);
    const url = await new Promise((resolve, reject) => {
      const t = setTimeout(() => { try { ws.close(); } catch { } reject(new Error('timeout')); }, 5000);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'location.href', returnByValue: true } }));
      ws.onmessage = e => {
        const d = JSON.parse(e.data);
        if (d.id === 1) { clearTimeout(t); ws.close(); resolve(d.result?.result?.value || ''); }
      };
      ws.onerror = () => { clearTimeout(t); reject(new Error('ws error')); };
    });
    return url;
  } catch { return pg.url || ''; }
}

async function cdpOpen(botId, tenant) {
  // 在指定租户域内复用/打开控制台页（botId 为空 → 打开 botlab 列表页）；登录态来自本机 Chrome
  const want = t => t.type === 'page' && (t.url || '').includes(`${tenant}.cos.byai.com`)
    && (botId ? (t.url || '').includes(`bot-gui/${botId}`) : true);
  const list = await (await fetch(`${CDP}/json/list`)).json();
  let pg = list.find(want);
  if (!pg) {
    if (!tenant) throw new Error('无法确定话术租户号：请在本机 Chrome 登录百应后台（cos.byai.com）');
    const url = botId
      ? `https://${tenant}.cos.byai.com/voice-bot/bot-gui/${botId}/flow/dev`
      : `https://${tenant}.cos.byai.com/voice-bot/botlab`;
    const nt = await (await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
    pg = nt;
    await sleep(6000);
  }
  // 校验页面真实加载状态（防 chrome-error / 登录页静默失败）
  const real = await cdpPageUrl(pg);
  if (/^chrome-error:/i.test(real)) {
    try { await fetch(`${CDP}/json/close/${pg.id}`, { method: 'PUT' }); } catch { }
    throw new Error(`话术后台页面加载失败（${tenant}.cos.byai.com 不可达）：请检查话术租户号与本机网络`);
  }
  if (/cos-tcs\.byai\.com\/login/i.test(real)) {
    try { await fetch(`${CDP}/json/close/${pg.id}`, { method: 'PUT' }); } catch { }
    const err = new Error('GONG_LOGIN_NEEDED');
    err.code = 'GONG_LOGIN_NEEDED';
    throw err;
  }
  return pg;
}

// 经工作台跨租户读源 bot 信息（console 域对异租户 bot 显示"无权查看"，workbench boss 接口可读）
async function readSrcBotViaWorkbench(botId) {
  const wList = await fetch(`${CDP}/json/list`).then(r => r.json());
  const wb = wList.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
  if (!wb) return null;
  const ws = new WebSocket(wb.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  const send = (m, p = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')); });
  ws.onmessage = e => { const d = JSON.parse(e.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const ev = async js => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}})()`, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
  try {
    const raw = await ev(`
      const r = await fetch('https://sh.planet.byai.com/bygw/api/boss/robot/info?robotDefId=${botId}', { credentials: 'include', headers: { 'Accept': 'application/json' } });
      return await r.text();
    `);
    const j = JSON.parse(raw);
    return j?.code === 200 ? j.data : null;
  } catch { return null; } finally { try { ws.close(); } catch { } }
}

// 经工作台 boss 接口跨租户复制 bot 到指定租户（copy 走 query，必须带 targetCompanyId + isCustomizeScene）
async function copyBotViaWorkbench(srcBotId, srcName, srcType, targetCompanyId, log = () => { }) {
  const wList = await fetch(`${CDP}/json/list`).then(r => r.json());
  const wb = wList.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
  if (!wb) throw new Error('工作台页签不存在：请先在调试 Chrome 登录 https://sh.planet.byai.com');
  const ws = new WebSocket(wb.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  const send = (m, p = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws 连接失败')); });
  ws.onmessage = e => { const d = JSON.parse(e.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const ev = async js => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}})()`, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error((r.result.exceptionDetails.exception?.description || '').slice(0, 200));
    return r.result?.result?.value;
  };
  try {
    const loc = await ev('return location.href');
    if (/\/login/i.test(loc)) throw new Error('工作台未登录：请在调试 Chrome 登录 https://sh.planet.byai.com 后重试');
    // 每次任务独立副本：名称带时间戳，避免重名冲突
    const newName = `${srcName}-平台副本-${Date.now().toString(36)}`;
    const q = `sourceRobotDefId=${srcBotId}&robotType=${srcType}&newRobotName=${encodeURIComponent(newName)}&environment=dev&isCustomizeScene=true&targetCompanyId=${targetCompanyId}`;
    log(`工作台发起跨租户复制：${srcBotId}「${srcName}」→ 租户 ${targetCompanyId}，新名称「${newName}」（接口同步等待易 504，页面内不阻塞等待）`);
    // boss copy 同步等待复制完成，大 bot 会撞网关 60s 超时 → 页面上下文发请求但不 await 完成态，
    // 立即返回进入轮询；新 botId 以「租户 robot/list 出现的新副本」判定
    await ev(`
      window.__copyResp = null;
      fetch('https://sh.planet.byai.com/bygw/api/boss/robot/copy?${q}', { credentials: 'include', method: 'POST', headers: { 'Accept': 'application/json' } })
        .then(r => r.text()).then(t => { window.__copyResp = t; }).catch(e => { window.__copyResp = 'ERR:' + String(e); });
      return 'copy fired';
    `);
    // 先等 8 秒看是否有快速响应（小 bot 秒完成）
    for (let i = 0; i < 4; i++) {
      await new Promise(r2 => setTimeout(r2, 2000));
      const fast = await ev(`return window.__copyResp;`);
      if (fast && fast !== 'ERR:...') {
        if (/\\"code\\":200|"code":200/.test(fast) && /data/.test(fast)) {
          try { const j = JSON.parse(fast); if (j.code === 200 && j.data) return { newBotId: Number(j.data), newName }; } catch { }
        }
        if (/504|Gateway/i.test(fast)) break;   // 超时 → 进入列表轮询
        if (/code\\?":(?!200)/.test(fast)) {
          const m = fast.match(/"resultMsg":"([^"]+)"/);
          throw new Error(`复制失败：${m ? m[1] : fast.slice(0, 160)}`);
        }
      }
    }
    // 轮询目标租户 robot/list：找 newest 且名称匹配的副本
    return { pendingName: newName };
  } finally { try { ws.close(); } catch { } }
}

// 公安SaaS测试账号（companyId 67966）控制台会话：工作台免登码 → 控制台页 → robot/list 校验
// 链路：sh.planet.byai.com（需已登录）→ tabTokenCode（5 分钟有效）→ {companyLoginUrl}/?tabTokenCode=... → 会话建立
async function gongConsoleSession(companyId, log = () => { }) {
  const wList = await fetch(`${CDP}/json/list`).then(r => r.json());
  let wb = wList.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
  if (!wb) {
    wb = await (await fetch(`${CDP}/json/new?${encodeURIComponent('https://sh.planet.byai.com/byplanet/customer/manage')}`, { method: 'PUT' })).json();
    await sleep(8000);
  }
  const mk = async pg => {
    const ws = new WebSocket(pg.webSocketDebuggerUrl);
    let id = 0; const pend = new Map();
    const send = (m, p = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws 连接失败')); });
    ws.onmessage = e => { const d = JSON.parse(e.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
    const ev = async js => {
      const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}})()`, returnByValue: true, awaitPromise: true });
      if (r.result?.exceptionDetails) throw new Error((r.result.exceptionDetails.exception?.description || '页面执行异常').slice(0, 200));
      return r.result?.result?.value;
    };
    return { ws, send, ev };
  };
  // 1) 工作台取免登码
  const P = await mk(wb);
  let tokenData;
  try {
    const loc = await P.ev('return location.href');
    if (/\/login/i.test(loc)) {
      const err = new Error(`工作台未登录：请在调试 Chrome 登录 https://sh.planet.byai.com（客户中心租户 67966 = 公安SaaS测试账号），完成后重新提交任务`);
      err.code = 'WORKBENCH_LOGIN_NEEDED';
      throw err;
    }
    const raw = await P.ev(`
      const r = await fetch('https://sh.planet.byai.com/bygw/api/planets/boss/free/login/tabTokenCode/get?companyId=${companyId}&locale=zh&tabLoginType=2', { credentials: 'include', headers: { 'Accept': 'application/json' } });
      return await r.text();
    `);
    tokenData = JSON.parse(raw);
    if (!tokenData?.data?.tabTokenCode) throw new Error(`免登码获取失败：${String(raw).slice(0, 160)}`);
    log(`工作台免登码获取成功（5 分钟有效）→ 控制台域 ${tokenData.data.companyLoginUrl}`);
  } finally { try { P.ws.close(); } catch { } }
  // 2) 控制台免登（复用同域页签或新开）
  const domain = tokenData.data.companyLoginUrl;
  const freeUrl = `https://${domain}/?tabTokenCode=${tokenData.data.tabTokenCode}`;
  const cList = await fetch(`${CDP}/json/list`).then(r => r.json());
  let pg = cList.find(t => t.type === 'page' && (t.url || '').includes(domain));
  if (pg) {
    const C = await mk(pg);
    await C.send('Page.navigate', { url: freeUrl });
    await sleep(8000);
    try { C.ws.close(); } catch { }
  } else {
    pg = await (await fetch(`${CDP}/json/new?${encodeURIComponent(freeUrl)}`, { method: 'PUT' })).json();
    await sleep(8000);
  }
  // 3) 会话校验：robot/list 返回 code 200 即登录态建立
  const N = await mk(pg);
  try {
    let ok = false, last = '';
    for (let i = 0; i < 3; i++) {
      const probe = await N.ev(`
        try {
          const r = await fetch('https://${domain}/bygw/decision/api/robot/list?pageNum=1&pageSize=10', { credentials: 'include', headers: { 'Accept': 'application/json' } });
          const j = await r.json();
          return JSON.stringify({ code: j.code });
        } catch (e) { return JSON.stringify({ err: String(e).slice(0, 90) }); }
      `);
      const pj = JSON.parse(probe || '{}');
      if (pj.code === 200) { ok = true; break; }
      last = probe; await sleep(3000);
    }
    if (!ok) throw new Error(`公安SaaS测试账号控制台会话建立失败：${last.slice(0, 160)}`);
    // 落到 botlab 列表页，便于 captureToken 抓 x-bind-token
    await N.send('Page.navigate', { url: `https://${domain}/voice-bot/botlab` });
    await sleep(6000);
    log(`公安SaaS测试账号控制台会话就绪（${domain}）`);
  } finally { try { N.ws.close(); } catch { } }
  return { pg, domain };
}

async function detectTenant() {
  // 从已打开的 cos.byai.com 标签页推断租户号
  const list = await (await fetch(`${CDP}/json/list`)).json();
  for (const t of list) {
    const m = (t.url || '').match(/https:\/\/(\d{8})\.cos\.byai\.com/);
    if (m) return m[1];
  }
  return null;
}

async function cdpFetch(pg, url, botId, token, opts = { }) {
  const ws = new WebSocket(pg.webSocketDebuggerUrl);
  let id = 0;
  const p = new Map();
  const send = (m, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params })); });
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let result;
  ws.onmessage = e => {
    const d = JSON.parse(e.data);
    if (d.id && p.has(d.id)) { p.get(d.id)(d); p.delete(d.id); }
  };
  try {
    const headers = { 'Accept': 'application/json', 'x-bind-robot': `7_${botId}` };
    if (token) headers['x-bind-token'] = token;
    if (opts && String(opts.method).toUpperCase() === 'POST') { headers['Content-Type'] = 'application/json'; }
    const init = { credentials: 'include', method: (opts && opts.method) || 'GET', headers };
    const expr = `(async()=>{const r=await fetch(${JSON.stringify(url)},${JSON.stringify(init)});const t=await r.text();return JSON.stringify({s:r.status,t:t.slice(0,2000000)});})()`;
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    const v = r.result?.result?.value;
    if (!v) throw new Error('empty response');
    result = JSON.parse(v);
  } finally { try { ws.close(); } catch { } }
  if (result.s !== 200) throw new Error(`HTTP ${result.s} ${url}`);
  // 接口返回本应是 JSON 文本；若页面返回的已是对象（某网关直返对象），直接使用
  if (typeof result.t === 'object' && result.t !== null) return result.t;
  try {
    return JSON.parse(result.t);
  } catch {
    throw new Error(`接口返回非 JSON（${url}）：${String(result.t).slice(0, 160)}`);
  }
}

// 从编辑器页面的真实网络请求里抓 x-bind-token（页面加载时前端 JS 请求 /bygw/ 接口自带该头）
async function captureToken(pg) {
  const ws = new WebSocket(pg.webSocketDebuggerUrl);
  let id = 0; const p = new Map();
  const send = (m, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params })); });
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let token = null;
  ws.onmessage = e => {
    const d = JSON.parse(e.data);
    if (d.id && p.has(d.id)) { p.get(d.id)(d); p.delete(d.id); return; }
    if (d.method === 'Network.requestWillBeSent') {
      const h = d.params?.request?.headers || {};
      const t = h['x-bind-token'] || h['X-Bind-Token'];
      if (t && t.startsWith('crm_pc_bind_token_')) token = t;
    }
  };
  try {
    await send('Network.enable');
    await send('Page.enable');
    await send('Page.reload', { ignoreCache: false });
    for (let i = 0; i < 30 && !token; i++) await sleep(500);   // 最多 15s
  } catch { }
  try { ws.close(); } catch { }
  return token;
}

export async function stageExport(taskId, task, log = () => { }) {
  updateTask(taskId, { stage: 'export', stage_detail: '连接本机 Chrome（CDP 9222）…', progress: 5 });
  let ok = false;
  try { const v = await (await fetch(`${CDP}/json/version`)).json(); ok = !!v.Browser; } catch { }
  if (!ok) throw new Error('本机 Chrome 调试端口(9222)不可用：请先启动带调试端口的 Chrome 并登录百应后台');

  // ---- 公安SaaS测试账号：唯一有话术包导出权限的租户（companyId 67966）----
  // 登录链路：工作台(sh.planet.byai.com)已登录 → 免登码 → 控制台会话
  // 流程：bot 已在名下 → 直接导出；不在 → 跨租户复制（异步 30-90s）→ 用新 botId 导出
  const GONG_COMPANY = '67966';
  updateTask(taskId, { stage_detail: '工作台获取公安SaaS测试账号免登凭证…', progress: 8 });
  const sess = await gongConsoleSession(GONG_COMPANY, log);
  const pg = sess.pg;

  updateTask(taskId, { stage_detail: '抓取鉴权 token（监听页面请求）…', progress: 15 });
  const token = await captureToken(pg) || task.params?.bindToken || null;
  const GONG_DOMAIN = sess.domain;
  const base = `https://${GONG_DOMAIN}/bygw`;
  const get = async u => {
    const d = await cdpFetch(pg, `${base}${u}`, task.bot_id, token);
    return d.data;
  };
  const getRaw = async (u, opts) => {
    const d = await cdpFetch(pg, `${base}${u}`, task.bot_id, token, opts);
    return d;
  };

  let exportBotId = Number(task.bot_id);
  let copyNote = '';
  // ---- 复制层：每次任务都重新复制一个全新副本（不查找/不复用旧副本）----
  // 来源读数走工作台域（跨租户可读 robot/info）；复制/导出走公安SaaS控制台域
  updateTask(taskId, { stage_detail: '读取源 bot 信息（经工作台）…', progress: 16 });
  const srcInfo = await readSrcBotViaWorkbench(task.bot_id);
  const srcName = (srcInfo && srcInfo.name) || `bot_${task.bot_id}`;
  const srcType = (srcInfo && srcInfo.robotType != null) ? srcInfo.robotType : 0;
  updateTask(taskId, { stage_detail: `跨租户复制 bot ${task.bot_id} → 公安SaaS测试账号…`, progress: 18 });
  log(`发起跨租户复制：源 ${task.bot_id}「${srcName}」robotType=${srcType} → 租户 67966（每次任务独立新副本，配置原样）`);
  const copied = await copyBotViaWorkbench(task.bot_id, srcName, srcType, GONG_COMPANY, log);
  if (copied.newBotId) {
    exportBotId = copied.newBotId;
    log(`复制成功（接口同步返回）：新 botId=${exportBotId}`);
  } else {
    // boss copy 504：复制已在平台后台执行，轮询目标租户列表等副本出现
    log(`复制请求已受理（接口超时属预期），轮询目标租户等待副本出现（名称「${copied.pendingName}」）…`);
    let found = false;
    for (let i = 0; i < 40; i++) {
      await sleep(5000);
      try {
        const records = [];
        for (let pn = 1; pn <= 8; pn++) {
          const lr = await getRaw(`/decision/api/robot/list?pageNum=${pn}&pageSize=100`);
          if (lr.code !== 200) break;
          const recs = (lr.data && (lr.data.records || lr.data.list)) || [];
          records.push(...recs);
          if (recs.length < 100) break;
        }
        const hit = records.find(r => (r.name || '') === copied.pendingName);
        if (hit) { exportBotId = Number(hit.robotDefId); found = true; break; }
      } catch { }
      if (i % 3 === 2) updateTask(taskId, { stage_detail: `等待副本出现…（已等 ${(i + 1) * 5}s）`, progress: 18 });
    }
    if (!found) throw new Error(`复制超时：副本「${copied.pendingName}」在 200 秒内未出现在公安SaaS测试账号列表。请稍后重新提交（会重新复制新副本）`);
    log(`副本已出现：新 botId=${exportBotId}`);
  }
  let ready = false;
  for (let i = 0; i < 40; i++) {
    await sleep(3000);
    try {
      const lr = await getRaw(`/decision/api/robot/info?robotDefId=${exportBotId}`);
      if (lr.code === 200 && lr.data && lr.data.sceneDefId) { ready = true; break; }
    } catch { }
    if (i % 5 === 4) updateTask(taskId, { stage_detail: `等待复制完成…（已等 ${(i + 1) * 3}s）`, progress: 18 });
  }
  if (!ready) throw new Error(`复制超时：新 bot ${exportBotId} 在 120 秒内未就绪（robot/info 未返回 sceneDefId）。请稍后重新提交任务重试`);
  copyNote = `已跨租户复制 ${task.bot_id} → ${exportBotId}（公安SaaS测试账号，每次任务独立副本）`;
  log(copyNote);

  updateTask(taskId, { stage_detail: '拉取机器人信息…', progress: 22 });
  const robot = await get(`/decision/api/robot/info?robotDefId=${exportBotId}`);
  const sceneDefId = robot.sceneDefId;
  updateTask(taskId, { bot_name: robot.name, stage_detail: `机器人「${robot.name}」sceneDefId=${sceneDefId}`, progress: 30 });

  const collectTrees = async (decisionType) => {
    const nodes = await get(`/decision/api/sceneNode/list?decisionType=${decisionType}&environment=dev&sceneDefId=${sceneDefId}`);
    const trees = [];
    for (const n of nodes) {
      const t = await get(`/decision/api/devDecision/decisionTree?environment=dev&sceneDefId=${sceneDefId}&sceneNodeId=${n.sceneNodeId}`);
      trees.push({ node: n, tree: t });
      await sleep(40);
    }
    return { nodes, trees };
  };

  updateTask(taskId, { stage_detail: '拉取决策树（主流程+多轮）…', progress: 38 });
  const flow = await collectTrees(0);
  const multi = await collectTrees(1);

  updateTask(taskId, { stage_detail: '拉取知识库（须带 categoryIds）…', progress: 52 });
  const kbList = await get(`/decision/api/knowledgeBase/list?categoryIds=1%2C2%2C3&environment=dev&promptType=0&robotDefId=${exportBotId}`);
  const kb = [];
  for (const k of kbList || []) {
    try {
      kb.push(await get(`/decision/api/knowledgeBase/info?environment=dev&knowledgeBaseId=${k.knowledgeBaseId}&robotDefId=${exportBotId}`));
    } catch { kb.push(k); }
    await sleep(30);
  }

  updateTask(taskId, { stage_detail: '拉取其余配置…', progress: 62 });
  const bundle = {
    botId: Number(task.bot_id), exportedAt: new Date().toISOString(),
    copySource: { copied: !!copyNote, from: Number(task.bot_id), to: exportBotId, tenant: GONG_DOMAIN },
    robot, sceneDefId, flow, multi, knowledgeBase: kb,
    agentBase: await get(`/decision/api/agent/info?anchors=base%2Cllm&environment=dev&robotDefId=${exportBotId}`),
    agentTts: await get(`/decision/api/agent/info?anchors=tts&environment=dev&robotDefId=${exportBotId}`),
    variables: await get(`/decision/api/scene/variable/list?environment=dev&robotDefId=${exportBotId}`),
    sceneDeploy: await get(`/decision/api/sceneDeploy/info?robotDefId=${exportBotId}`),
    sceneInfo: await get(`/decision/api/crm/botlab/scene/getByRobotId?robotDefId=${exportBotId}`),
    branchDefaultKeywords: await get('/decision/api/devDecision/getBranchDefaultKeywords'),
  };

  const dir = path.join(TASKS, taskId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'bundle.json'), JSON.stringify(bundle));
  const kbN = (bundle.knowledgeBase || []).length;
  const nodeN = (flow.nodes?.length || 0) + (multi.nodes?.length || 0);
  updateTask(taskId, {
    stage_detail: `话术包导出完成：${nodeN} 节点 / 知识库 ${kbN} 条 / ${(JSON.stringify(bundle).length / 1024).toFixed(0)}KB`,
    progress: 66,
  });
  return { bundle, robot, tenant: GONG_DOMAIN, exportBotId, copyNote };
}

// ---------------- 通话取数（data-sanhuo 口径，DLC 只读） ----------------
const SANHUO = dlcSkillDir();
const T_OUT = 'DataLakeCatalog.byai_bigdata.dwd_call_call_instance_sh_di';
const T_IN_LOG = 'DataLakeCatalog.byai_bigdata.dwd_call_byrobotprod_inbound_instance_log_di';
const T_IN_INST = 'DataLakeCatalog.byai_bigdata.dwd_call_inbound_instance_sh_di';

function dlcQuery(sql, tables) {
  if (!SANHUO) throw new Error('DLC 取数执行器缺失，请部署 skills/qushu-xunjian');
  const args = ['scripts/tencent_query.py', '--config', 'references/config.json',
    '--operation', 'submit', '--credentials-keychain', '--sql', sql];
  for (const t of tables) args.push('--authorized-table', t);
  const r = spawnSync(pythonBin(), args, { cwd: SANHUO, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`DLC 取数失败：${(r.stderr || r.stdout || '').slice(0, 500)}`);
  let d;
  try { d = JSON.parse(r.stdout); } catch { throw new Error(`DLC 返回非 JSON：${(r.stdout || '').slice(0, 300)}`); }
  if (!d.ok) throw new Error(`DLC 错误：${JSON.stringify(d).slice(0, 500)}`);
  return d.rows || [];
}

// ---------------- 通话记录：三种来源 ----------------
// 1) 取数（data-sanhuo DLC）—— params.callSource = 'fetch'（默认）
// 2) 用户上传文件 —— params.callSource = 'upload'（data/tasks/<id>/calls.jsonl 已由上传接口生成）
// 3) 演示缓存 —— params.useSeed = true
// 取数与上传二选一：上传任务跳过 DLC 阶段。

export function loadUploadedCalls(taskId) {
  const f = path.join(TASKS, taskId, 'calls.jsonl');
  if (!fs.existsSync(f)) return null;
  const calls = [];
  for (const l of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    const o = JSON.parse(l);
    calls.push({ id: String(o.id), turns: (o.turns || []).map(t => ({ role: t.role === 'AI' ? 'AI' : 'ME', text: String(t.text || '') })) });
  }
  return calls;
}

export async function stageFetch(taskId, task) {
  updateTask(taskId, { stage: 'fetch', stage_detail: '检查取数凭据…', progress: 68 });
  if (!SANHUO || !fs.existsSync(path.join(SANHUO, 'scripts', 'tencent_query.py')))
    throw new Error('DLC 取数执行器缺失，请部署 skills/qushu-xunjian');

  const chk = spawnSync(pythonBin(), [path.join(SANHUO, 'scripts', 'keychain_credentials.py'), 'check'], { encoding: 'utf8' });
  if (/凭证未录入/.test((chk.stdout || '') + (chk.stderr || ''))) {
    return {
      ok: false, skipped: true,
      message: 'DLC 凭据未录入（本机钥匙串缺少腾讯云 SecretId/SecretKey/UIN）',
      howto: [
        '/usr/bin/security add-generic-password -U -a tencent-secret-id -s com.byai.tencent-business-data-query -w',
        '/usr/bin/security add-generic-password -U -a tencent-secret-key -s com.byai.tencent-business-data-query -w',
        '/usr/bin/security add-generic-password -U -a tencent-uin -s com.byai.tencent-business-data-query -w',
      ],
    };
  }

  let companyId = task.company_id || task.params?.companyId;
  if (!companyId) {
    // 用户只填 botId 时自动解析（planet identity 反查，带缓存）
    try {
      const r = resolveCompanyId(task.bot_id, { log: msg => updateTask(taskId, { stage_detail: msg }) });
      companyId = r.companyId;
      updateTask(taskId, { company_id: companyId });
    } catch (e) {
      throw new Error('任务缺少 company_id（数据租户号）且自动解析失败：' + String(e.message || e).slice(0, 120));
    }
  }

  const days = task.params?.days ?? 30;
  const fmt = d => d.toISOString().slice(0, 10).replace(/-/g, '');
  const dtTo = fmt(new Date());
  const dtFrom = fmt(new Date(Date.now() - days * 86400e3));
  const inbound = task.params?.table === 'inbound';

  updateTask(taskId, { stage_detail: `DLC 取数 ${dtFrom}~${dtTo}（company_id=${companyId}${inbound ? '，呼入' : ''}）…`, progress: 72 });

  const rows = [];
  const PAGE = 2000;
  const whereTime = `dt >= '${dtFrom}' AND dt <= '${dtTo}'`;
  if (inbound) {
    // 呼入：log 表一行一轮，按 inbound_instance_log_id 排序才是正确对话顺序；
    // robot 过滤与状态需关联实例表（log 表无 robot_def_id）
    for (let offset = 0; ; offset += PAGE) {
      const sql = `SELECT l.inbound_instance_id AS call_id, l.speaker_type AS speaker_type, l.content AS content
        FROM ${T_IN_LOG} l
        LEFT JOIN ${T_IN_INST} i ON i.inbound_instance_id = l.inbound_instance_id AND i.dt = l.dt
        WHERE l.company_id = ${companyId} AND l.${whereTime.replace(/dt/g, 'dt')} AND i.robot_def_id = ${task.bot_id}
        ORDER BY l.inbound_instance_id, l.inbound_instance_log_id LIMIT ${PAGE} OFFSET ${offset}`;
      const batch = dlcQuery(sql, [T_IN_LOG, T_IN_INST]);
      rows.push(...batch);
      if (batch.length < PAGE) break;
    }
  } else {
    for (let offset = 0; ; offset += PAGE) {
      const cond = [`company_id = ${companyId}`, `robot_def_id = ${task.bot_id}`];
      if (task.params?.minDuration) cond.push(`duration > ${Number(task.params.minDuration)}`);
      const sql = `SELECT call_instance_id, content FROM ${T_OUT}
        WHERE ${whereTime} AND ${cond.join(' AND ')} ORDER BY call_instance_id LIMIT ${PAGE} OFFSET ${offset}`;
      const batch = dlcQuery(sql, [T_OUT]);
      rows.push(...batch);
      if (batch.length < PAGE) break;
    }
  }

  // 统一对话格式
  const calls = [];
  if (inbound) {
    const byCall = new Map();
    for (const row of rows) {
      const id = String(row.call_id);
      if (!byCall.has(id)) byCall.set(id, []);
      const role = row.speaker_type === 'AI' ? 'AI' : 'ME';
      const text = String(row.content || '').replace(/<break[^>]*>/g, '').trim();
      if (text && text !== '条件判断-条件判断节点') byCall.get(id).push({ role, text });
    }
    for (const [id, turns] of byCall) calls.push({ id, turns });
  } else {
    for (const row of rows) {
      const id = String(row.call_instance_id ?? row[0]);
      let content = row.content ?? row[1];
      if (typeof content === 'string') { try { content = JSON.parse(content); } catch { content = [content]; } }
      const turns = (content || []).map(line => {
        const m = String(line).match(/^(\d+):(AI|ME|用户|人工客服):(.*)$/s);
        if (m) return { role: m[2] === 'AI' ? 'AI' : 'ME', text: m[3].replace(/<break[^>]*>/g, '').trim() };
        return { role: 'ME', text: String(line).replace(/<break[^>]*>/g, '').trim() };
      }).filter(t => t.text);
      calls.push({ id, turns });
    }
  }

  const dir = path.join(TASKS, taskId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'calls.jsonl'), calls.map(c => JSON.stringify(c)).join('\n') + '\n');
  updateTask(taskId, { stage_detail: `取数完成：${calls.length} 通电话（${dtFrom}~${dtTo}）`, progress: 78 });
  return { ok: true, calls, dtFrom, dtTo };
}

// 演示/回放：从种子数据加载
export function loadSeedCalls(botId) {
  const f = path.join(SEED, `calls_${botId}.jsonl`);
  if (!fs.existsSync(f)) return null;
  // 两种格式兼容：逐轮 {id,turn,role,text}（dialogue_turns）或整通 {id,turns:[...]}
  const byCall = new Map();
  for (const l of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    const o = JSON.parse(l);
    if (o.turns) { byCall.set(String(o.id), o.turns); continue; }
    const id = String(o.id);
    if (!byCall.has(id)) byCall.set(id, []);
    byCall.get(id).push({ role: o.role === 'AI' ? 'AI' : 'ME', text: o.text });
  }
  const calls = [];
  for (const [id, turns] of byCall) {
    turns.sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0));
    calls.push({ id, turns });
  }
  return calls;
}

export function loadSeedBundle(botId) {
  const f = path.join(WORKSPACE, 'work', 'byai-scripts', `bot_${botId}_bundle.json`);
  if (fs.existsSync(f)) return { bundle: JSON.parse(fs.readFileSync(f, 'utf8')), source: 'workspace-cache' };
  const f2 = path.join(TASKS, String(botId), 'bundle.json');
  if (fs.existsSync(f2)) return { bundle: JSON.parse(fs.readFileSync(f2, 'utf8')), source: 'task-cache' };
  return null;
}

// ---------------- 巡检用正则库 ----------------
export function listLibForAudit() {
  const rows = db.prepare(`
    SELECT l.id, l.name FROM regexlib l WHERE l.kind='branch'`).all();
  const kwStmt = db.prepare('SELECT text FROM regex_kw WHERE lib_id=?');
  return rows.map(r => ({ name: r.name, kws: kwStmt.all(r.id).map(x => x.text) }));
}

// ---------------- 主流程 ----------------
export async function runTask(taskId, task, io) {
  const log = m => io?.log?.(m);
  try {
    updateTask(taskId, { status: 'running', error: '' });
    log(`任务开始：bot=${task.bot_id}`);

    if (!db.prepare("SELECT 1 FROM regexlib WHERE kind='branch' LIMIT 1").get()) {
      throw new Error('待导入分支正则库，请管理员准备 data/seed/regexlib.json 后重启服务');
    }
    // ---- 1) 话术包（huashubao）----
    let bundle;
    const seedBundle = task.params?.useSeed ? loadSeedBundle(task.bot_id) : null;
    if (seedBundle) {
      bundle = seedBundle.bundle;
      if (bundle.robot?.name) updateTask(taskId, { bot_name: bundle.robot.name });
      if (!task.company_id && bundle.sceneInfo?.companyId) task.company_id = String(bundle.sceneInfo.companyId);
      log(`话术包：使用缓存 bot_${task.bot_id}_bundle.json（${seedBundle.source}）`);
    } else {
      const r = await stageExport(taskId, task);
      bundle = r.bundle;
      // 复制层：bot 若经跨租户复制导出，sceneInfo.companyId 是副本归属（67966），不可用于取数回填
      if (r.copyNote) log(r.copyNote);
      if (r.exportBotId) updateTask(taskId, {
        export_bot_id: String(r.exportBotId),
        export_bot_name: r.bundle?.robot?.name || '',
      });
      if (!r.copyNote && !task.company_id && bundle.sceneInfo?.companyId) task.company_id = String(bundle.sceneInfo.companyId);
    }

    // ---- 2) 通话记录（来源三选一：上传 > 演示 > 取数）----
    let calls = null;
    if (task.params?.callSource === 'upload') {
      calls = loadUploadedCalls(taskId);
      if (!calls || !calls.length) throw new Error('上传模式但未找到通话记录文件（data/tasks/' + taskId + '/calls.jsonl）');
      updateTask(taskId, { stage: 'fetch', stage_detail: `通话记录：使用上传文件 ${calls.length} 通（跳过 DLC 取数）`, progress: 78 });
      log(`通话记录：上传文件 ${calls.length} 通（跳过取数）`);
    }
    if (!calls && task.params?.useSeed) calls = loadSeedCalls(task.bot_id);
    if (calls) {
      if (task.params?.callSource !== 'upload') log(`通话记录：演示缓存 ${calls.length} 通`);
    } else {
      const r = await stageFetch(taskId, task);
      if (r.skipped) {
        log(`取数跳过：${r.message}`);
        updateTask(taskId, { stage: 'fetch', stage_detail: `取数跳过：${r.message}`, progress: 78 });
        calls = [];
      } else calls = r.calls;
    }
    if (!calls.length) throw new Error('近一个月无通话记录，无法巡检');

    // ---- 3) 巡检（guizeyouhua）----
    updateTask(taskId, { stage: 'audit', stage_detail: '解析决策树…', progress: 80 });
    const layers = parseBundle(bundle);
    const stepN = layers.flow.length + layers.multi.length;
    const edgeN = layers.flow.reduce((s, x) => s + x.edges.length, 0) + layers.multi.reduce((s, x) => s + x.edges.length, 0);
    log(`话术包解析：${stepN} 个 step / ${edgeN} 个分支`);

    const libKw = {};
    for (const r of listLibForAudit()) libKw[r.name] = r.kws;

    const okPct = st => (100 * (st.ok + st.okDefault + st.okInternalSeq + (st.okAmbig || 0)) / Math.max(1, st.steps)).toFixed(1);
    const update = (done, st) => {
      const pct = 80 + Math.round(10 * done / Math.max(1, calls.length));
      updateTask(taskId, {
        stage_detail: `巡检通话 ${done}/${calls.length}（走向正确 ${okPct(st)}%）`, progress: pct,
      });
    };

    const tree = auditTree(layers, libKw, calls, update);
    log(`巡检完成：可判定 ${tree.stat.steps} 次，走向正确 ${okPct(tree.stat)}%（走错 ${tree.stat.errWrong} / 默认偏离 ${tree.stat.errDefault} / 未命中 ${tree.stat.noMatch} / 同文歧义合法 ${tree.stat.okAmbig}）`);

    updateTask(taskId, { stage_detail: '知识库巡检…', progress: 91 });
    const kbRaw = parseKb(bundle);
    const kbAudit = auditKb(layers, kbRaw, calls);
    const deadKb = findDeadKb(kbRaw);
    log(`知识库：${kbRaw.length} 条，死条目 ${deadKb.length}，框架外意图 ${kbAudit.stat.intentNoKb} 次`);
    kbAudit.stat.deadCount = deadKb.length;

    // ---- 4) 待优化库 ----
    updateTask(taskId, { stage: 'optimize', stage_detail: '生成待优化库…', progress: 95 });
    const opt = buildOptimizations({ ...tree, layers, libKw, kbRaw, kbAudit, deadKb });
    clearOptimizations(taskId);
    for (const row of opt.rows) addOptimization(taskId, row);

    const dir = path.join(TASKS, taskId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({
      stat: tree.stat, kbStat: kbAudit.stat, kbCount: kbRaw.length, generatedAt: new Date().toISOString(),
      counts: { problems: tree.problems.length, gaps: tree.gaps.length, opts: opt.rows.length, skipGreet: opt.skipGreet, kb: kbRaw.length },
    }, null, 1));

    updateTask(taskId, { status: 'done', stage: 'done', progress: 100, stage_detail: `完成：待优化库 ${opt.rows.length} 条` });
    log(`任务完成：待优化库 ${opt.rows.length} 条`);

    // ---- 5) 平台同步：把优化写回复制的 bot（best-effort，不阻塞任务状态）----
    if (opt.rows.length) {
      try {
        const { syncTaskFromStore } = await import('./psync.mjs');
        const r = await syncTaskFromStore(taskId, log);
        log(`平台同步：成功 ${r.synced} / 失败 ${r.failed} / 跳过 ${r.skipped}`);
      } catch (se) {
        log(`平台同步：${String(se.message || se).slice(0, 80)}（可稍后在任务库重试）`);
      }
    }
    return { ok: true, rows: opt.rows.length };
  } catch (e) {
    updateTask(taskId, { status: 'failed', error: String(e.message || e).slice(0, 500) });
    log(`任务失败：${e.message || e}`);
    throw e;
  }
}
