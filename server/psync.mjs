// psync.mjs —— 平台同步引擎：把巡检产出的正则优化写回复制的 bot（公安saas测试账号 67966）
//
// 写入链路（全部在 Chrome 调试页内执行）：
//   1) 工作台页 (sh.planet.byai.com) 取 tabTokenCode 免登码（companyId=67966）
//   2) 新开控制台页 → 落地建立会话 cookie（crm_pc_token_sock_puppet 免登身份）
//   3) 按优化行的 source/branch/question 定位 KB 或决策树节点
//   4) 读 info → 改字段 → POST update（带 x-bind-robot: 7_{botId}）
//   5) 回读 info 校验（相似问数 +1 / keyword 变化）才算成功
//
// 免登身份说明：控制台写接口对免登会话要求 x-bind-robot 头（读接口不强制）。
// 若 update 返回 500/401 且回读无变化，会话身份不足，报 GONG_LOGIN_NEEDED 由上层转「待同步」。

const GONG_COMPANY = '67966';
const WB = 'https://sh.planet.byai.com';

// ---------- CDP 基础 ----------
const CDP = 'http://localhost:9222';

async function cdpList() {
  return (await fetch(`${CDP}/json/list`)).json();
}

export async function attach(pg) {
  const ws = new WebSocket(pg.webSocketDebuggerUrl);
  let seq = 0;
  const pend = new Map();
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP_WS_FAIL')); });
  ws.onmessage = e => {
    const d = JSON.parse(e.data);
    if (d.id && pend.has(d.id)) { const { res, rej } = pend.get(d.id); pend.delete(d.id); if (d.error) rej(new Error('CDP_ERR: ' + (d.error.message || '').slice(0, 100))); else res(d); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++seq;
    pend.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (pend.has(i)) { pend.delete(i); rej(new Error('CDP_TIMEOUT')); } }, 30000);
  });
  const ev = async js => {
    const r = await send('Runtime.evaluate', {
      expression: `(async()=>{${js}})()`, returnByValue: true, awaitPromise: true,
    });
    if (r.result?.exceptionDetails) {
      throw new Error('PAGE_EXC: ' + (r.result.exceptionDetails.exception?.description || '').slice(0, 160));
    }
    return r.result?.result?.value;
  };
  return { ws, send, ev, close: () => { try { ws.close(); } catch { } } };
}

export async function chromeAvailable() {
  try { return !!(await cdpList()).find(t => t.type === 'page'); } catch { return false; }
}

export async function workbenchReady() {
  const tabs = await cdpList();
  const wb = tabs.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
  if (!wb) return false;
  const p = await attach(wb);
  try {
    const raw = await p.ev(`const r=await fetch('${WB}/bygw/api/planets/boss/free/login/tabTokenCode/get?companyId=${GONG_COMPANY}&locale=zh&tabLoginType=2',{credentials:'include'});return await r.text();`);
    return JSON.parse(raw).code === 200;
  } catch { return false; } finally { p.close(); }
}

// ---------- 会话 ----------
export async function gongSession(log = () => { }) {
  const tabs = await cdpList();
  let wb = tabs.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
  if (!wb) throw Object.assign(new Error('Chrome 未打开百应工作台（sh.planet.byai.com），请先登录工作台'), { code: 'GONG_LOGIN_NEEDED' });
  const wp = await attach(wb);
  let dom, token;
  try {
    const raw = await wp.ev(`const r=await fetch('${WB}/bygw/api/planets/boss/free/login/tabTokenCode/get?companyId=${GONG_COMPANY}&locale=zh&tabLoginType=2',{credentials:'include'});return await r.text();`);
    const j = JSON.parse(raw);
    if (j.code !== 200) throw new Error('工作台免登码获取失败 code=' + j.code);
    dom = j.data.companyLoginUrl; token = j.data.tabTokenCode;
  } finally { wp.close(); }
  log(`免登码 OK → ${dom}`);

  // 复用已建立的会话页，否则新开
  const list = await cdpList();
  let pg = list.find(t => t.type === 'page' && (t.url || '').includes(dom) && !(t.url || '').includes('/500'));
  if (pg) {
    const p = await attach(pg);
    const ok = await p.ev(`return document.cookie.includes('crm_pc_token')`).catch(() => false);
    if (ok) { p.close(); return { dom, page: pg }; }
    p.close();
  }
  const np = await (await fetch(`${CDP}/json/new?${encodeURIComponent(`https://${dom}/?tabTokenCode=${token}`)}`, { method: 'PUT' })).json();
  await new Promise(r => setTimeout(r, 9000));
  pg = (await cdpList()).find(t => t.id === np.id) || np;
  return { dom, page: pg };
}

// 在控制台会话里打开编辑器 iframe 抓 crm_pc_bind_token（真实登录会话才能加载编辑器）
// 返回 token 或 null（免登/登录失效 → 编辑器打不开）
export async function captureBindToken(page, dom, botId, log = () => { }) {
  const p = await attach(page);
  let token = null;
  try {
    await p.send('Network.enable').catch(() => { });
    await p.send('Page.enable').catch(() => { });
    // 监听请求头
    const ws = p.ws;
    const onMsg = e => {
      try {
        const d = JSON.parse(e.data);
        if (d.method === 'Network.requestWillBeSent') {
          const h = d.params.request.headers || {};
          const t = h['x-bind-token'] || h['X-Bind-Token'];
          if (t && String(t).startsWith('crm_pc_bind_token_')) token = String(t);
        }
      } catch { }
    };
    ws.addEventListener('message', onMsg);
    await p.send('Page.navigate', { url: `https://${dom}/voice-bot/bot-gui/${botId}/flow/dev` }).catch(() => { });
    for (let i = 0; i < 20 && !token; i++) await new Promise(r => setTimeout(r, 700));
    ws.removeEventListener('message', onMsg);
    // 回到 botlab 页，避免编辑器占用页签
    await p.send('Page.navigate', { url: `https://${dom}/voice-bot/botlab` }).catch(() => { });
    await new Promise(r => setTimeout(r, 2500));
  } finally { p.close(); }
  if (token) log(`编辑器 bind token 已捕获`);
  else log('编辑器未能加载（免登会话无编辑权限），写入将受限');
  return token;
}

// ---------- 优化行 → 目标定位 ----------
// KB 行（source=kb）：question 即 standardQuestion，在副本 KB 里找 standardQuestion 精确匹配的条目
// 分支行（source=branch/question 库引用）：按 node 名称找树节点 → 暂仅支持 KB 类；分支正则经外部正则库 side/keyword 编辑
async function kbIndex(p, base, botId) {
  const raw = await p.ev(`
    const r=await fetch('${base}/decision/api/knowledgeBase/list?categoryIds=1%2C2%2C3&environment=dev&promptType=0&robotDefId=${botId}',{credentials:'include'});
    const j=await r.json();
    if(j.code!==200) throw new Error('KB_LIST_FAIL code='+j.code);
    return JSON.stringify((j.data||[]).map(x=>({id:x.knowledgeBaseId,sq:x.standardQuestion,kt:x.knowledgeType,simN:(x.similarQuestionList||[]).length,kw:x.keyword||''})));
  `);
  const arr = JSON.parse(raw);
  const m = new Map();
  for (const x of arr) m.set(String(x.sq).trim(), x);
  return m;
}

function parseOptAction(newRegex) {
  // new_regex 形如「在相似问法中添加：<regex>（按标准问法…生成，参考正则，人工复核采纳）」或「将关键词从 A 改为 B」
  const addSim = String(newRegex || '').match(/在相似问法中添加[:：]\s*(.+?)（?按标准问法/);
  if (addSim) return { kind: 'addSimilar', regex: addSim[1].trim() };
  const kwChg = String(newRegex || '').match(/将关键词.*?改为[:：]?\s*(.+)$/);
  if (kwChg) return { kind: 'keyword', value: kwChg[1].trim() };
  return null;
}

// ---------- 写入原语（页面上下文内执行） ----------
async function kbUpdate(p, base, botId, kbId, mutate, bindToken = '') {
  // mutate(infoObj) → 返回修改后的字段集合
  const tokenHeader = bindToken ? `,'x-bind-token':'${bindToken}'` : '';
  const infoRaw = await p.ev(`
    const r=await fetch('${base}/decision/api/knowledgeBase/info?environment=dev&knowledgeBaseId=${kbId}&robotDefId=${botId}',{credentials:'include',headers:{'x-bind-robot':'7_${botId}'${tokenHeader}}});
    return await r.text();
  `);
  const ij = JSON.parse(infoRaw);
  if (ij.code !== 200 || !ij.data) throw new Error('KB_INFO_FAIL code=' + ij.code);
  const body = mutate({ ...ij.data });
  const payload = {
    ...body,
    environment: 'dev',
  };
  // 剔除只读字段
  for (const k of ['gmtModified', 'extendFieldObj', 'isExistScene', 'abTestConfig', 'multiLanguageSmsTemplates', 'sceneNodeName']) delete payload[k];
  const respRaw = await p.ev(`
    const r=await fetch('${base}/decision/api/knowledgeBase/update',{credentials:'include',method:'POST',
      headers:{'Accept':'application/json','Content-Type':'application/json','x-bind-robot':'7_${botId}'${tokenHeader}},
      body:${JSON.stringify(JSON.stringify(payload))}});
    return await r.text();
  `);
  const rj = JSON.parse(respRaw);
  // 回读校验
  const vRaw = await p.ev(`
    const r=await fetch('${base}/decision/api/knowledgeBase/info?environment=dev&knowledgeBaseId=${kbId}&robotDefId=${botId}',{credentials:'include',headers:{'x-bind-robot':'7_${botId}'${tokenHeader}}});
    return await r.text();
  `);
  const vj = JSON.parse(vRaw);
  return { code: rj.code, msg: rj.resultMsg || '', verify: vj.data || null };
}

// ---------- 单任务同步 ----------
// 返回 { synced, failed, skipped, details[] }
export async function syncTaskOptimizations(taskId, task, optimizations, log = () => { }) {
  const res = { synced: 0, failed: 0, skipped: 0, details: [] };
  const { dom, page } = await gongSession(log);
  const p = await attach(page);
  const base = `https://${dom}/bygw`;
  try {
    const exportBotId = String(task.export_bot_id || '');
    if (!exportBotId) throw Object.assign(new Error('任务没有复制 bot（export_bot_id 为空），无法同步'), { code: 'NO_COPY_BOT' });
    log(`目标副本 bot ${exportBotId} @ ${dom}`);

    // 抓编辑器 bind token（真实登录会话才有）
    const bindToken = await captureBindToken(page, dom, exportBotId, log);

    const kbMap = await kbIndex(p, base, exportBotId);
    log(`副本知识库 ${kbMap.size} 条`);

    for (const opt of optimizations) {
      const label = `#${opt.seq} ${String(opt.question).slice(0, 18)}`;
      try {
        const parsed = parseOptAction(opt.new_regex);
        const hit = kbMap.get(String(opt.question).trim());
        if (opt.source === 'kb' && parsed?.kind === 'addSimilar' && hit) {
          const info = await p.ev(`
            const r=await fetch('${base}/decision/api/knowledgeBase/info?environment=dev&knowledgeBaseId=${hit.id}&robotDefId=${exportBotId}',{credentials:'include'});
            return await r.text();
          `);
          const d = JSON.parse(info).data;
          const sim = d.similarQuestionList || [];
          if (sim.some(s => s === parsed.regex)) { res.skipped++; res.details.push({ seq: opt.seq, status: 'skipped', msg: '已存在相同相似问' }); log(`${label} 跳过（已存在）`); continue; }
          const r = await kbUpdate(p, base, exportBotId, hit.id, info2 => ({
            ...info2,
            similarQuestionList: [...sim, parsed.regex],
          }), bindToken);
          if (r.code === 200 && (r.verify?.similarQuestionList || []).length === sim.length + 1) {
            res.synced++; res.details.push({ seq: opt.seq, status: 'synced', kbId: hit.id, regex: parsed.regex });
            log(`${label} ✓ 已写入相似问正则`);
          } else {
            res.failed++; res.details.push({ seq: opt.seq, status: 'failed', code: r.code, msg: r.msg || '回读校验未通过', loginNeeded: true });
            log(`${label} ✗ 写入失败 code=${r.code} ${r.msg}`);
          }
        } else {
          res.skipped++; res.details.push({ seq: opt.seq, status: 'skipped', msg: '当前版本仅支持 KB 相似问类优化' });
          log(`${label} - 跳过（非 KB 相似问类）`);
        }
      } catch (e) {
        res.failed++;
        const loginNeeded = e.code === 'GONG_LOGIN_NEEDED' || /LOGIN|SESSION/.test(e.message);
        res.details.push({ seq: opt.seq, status: 'failed', msg: String(e.message || e).slice(0, 120), loginNeeded });
        log(`${label} ✗ ${String(e.message || e).slice(0, 60)}`);
      }
    }
  } finally {
    p.close();
  }
  return res;
}

// ---------- 手动触发同步（API 层用） ----------
export async function syncTaskFromStore(taskId, log = () => { }) {
  const { getTask, getOptimizations, updateTask, clearSyncResults, addSyncResult } = await import('./store.mjs');
  const task = getTask(taskId);
  if (!task) throw new Error('任务不存在');
  if (!task.export_bot_id) throw Object.assign(new Error('任务没有复制 bot，无法同步'), { code: 'NO_COPY_BOT' });
  const opts = getOptimizations(taskId, { limit: 1000 });
  if (!opts.length) throw new Error('该任务没有待优化条目');
  updateTask(taskId, { sync_status: 'pending', sync_detail: '同步中…' });
  try {
    const r = await syncTaskOptimizations(taskId, task, opts, log);
    clearSyncResults(taskId);
    for (const d of r.details) addSyncResult(taskId, d);
    const failedLogin = r.details.some(d => d.loginNeeded);
    updateTask(taskId, {
      sync_status: r.failed ? (failedLogin ? 'pending' : 'failed') : 'synced',
      sync_detail: `成功 ${r.synced} / 失败 ${r.failed} / 跳过 ${r.skipped}` + (failedLogin ? '；需正常登录控制台后重试' : ''),
    });
    return r;
  } catch (e) {
    const loginNeeded = e.code === 'GONG_LOGIN_NEEDED' || /LOGIN/.test(e.message || '');
    updateTask(taskId, {
      sync_status: loginNeeded ? 'pending' : 'failed',
      sync_detail: String(e.message || e).slice(0, 200) + (loginNeeded ? '；请先在 Chrome 登录工作台' : ''),
    });
    throw e;
  }
}
