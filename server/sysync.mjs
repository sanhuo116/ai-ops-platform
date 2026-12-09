// sysync.mjs —— 私有化规则版话术优化 · 正则改动写回引擎（双模式）
//
// 模式 B（writeBundle）：用户上传话术包的任务 → 对任务目录 bundle/ 本地副本元素级改写
//   → 重打包「优化后话术包_时间戳.zip」供用户下载导入。
// 模式 A（syncToPlatform）：CDP botId 模式的任务 → 经已登录 planet 页签
//   GET 备份平台树 → 元素级替换/追加（keyword + answerKeywordDef 双字段同写）
//   → POST /bygw/decision/api/devDecision/updateTree → 回读元素级比对验证。
//
// 铁律（siyouhua-xunjianyouhua 技能规范）：
//  · 只写 fix_report.json 中 keep=true 且 kind!=='remove' 的条目（回归误翻转=0 已把关）
//  · 树方言：keyword 半角逗号分元素（写入元素不逗号；匹配按 split(',') 后整元素相等）
//  · keyword 与 answerKeywordDef 双字段同写（平台冗余存储，漏写会回读不一致）
//  · 写前备份、写后回读元素级比对；每步落 sync 日志
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const WB = 'https://sh.planet.byai.com';
const SY_DIR = () => path.join(process.cwd(), 'data', 'sy-tasks');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const asJson = v => { if (v == null || v === 'None') return null; if (typeof v === 'object') return v; try { const j = JSON.parse(v); return j && typeof j === 'object' ? j : null; } catch { return null; } };

// ---------- fix_report → 写回指令 ----------
// 每条 keep 项转成 {bot, node, path, branch, kind, oldPat, newPat, meta}
//  · modify：target（平台旧式·树方言）→ dialect（新式·树方言）……替换
//  · add / add-default：dialect（新式·树方言）……追加到 branch
// 铁律：树内写入一律用 dialect（树方言：{0<>N} 量词、字符类内无半角逗号），
//       pat 是标准正则（含半角逗号/普通量词），直接写树会被逗号分元素拆碎（教训#1）。
function buildOps(taskId) {
  const dir = path.join(SY_DIR(), taskId);
  const fixPath = path.join(dir, 'fix_report.json');
  if (!fs.existsSync(fixPath)) throw new Error('任务无 fix_report.json（任务未完成或无采纳改动）');
  const fixReport = JSON.parse(fs.readFileSync(fixPath, 'utf8'));
  const keeps = fixReport.filter(f => f.keep && f.kind !== 'remove');
  if (!keeps.length) throw new Error('没有已采纳（回归通过）的正则改动可写回');
  return keeps.map(k => ({
    bot: String(k.bot || ''),
    node: k.node || '',
    path: k.path || '(root)',
    branch: k.branch || '',
    kind: k.kind,                       // modify | add | add-default
    oldPat: k.kind === 'modify' ? String(k.target || '') : '',
    newPat: String(k.dialect || k.pat || ''),   // 树方言优先
    patStd: String(k.pat || ''),                // 标准式（前端展示用）
    weight: k.weight, sample: k.sample,
    clusterN: k.clusterN, negFix: k.negFix, negBreak: k.negBreak, gapGain: k.gapGain,
  }));
}

// 在 steps（flow_tree.bots[bot]）中按 node+path 找巡检单元
function findStep(steps, node, path) {
  return (steps || []).find(s => s.node === node && s.path === path)
    || (steps || []).find(s => s.node === node && (s.path || '(root)') === (path || '(root)'));
}

// ---------- 定位：stepRoot 定位 + branch child 归属 ----------
// 与 parseTree 完全一致：分支词在该 branch 归属的 children（answerIds 含 branch）上
function branchChildren(stepRoot, branch) {
  const kids = (stepRoot.childrenList || []).filter(c => (Array.isArray(c.answerIds) ? c.answerIds : []).includes(branch));
  return kids;
}

// 对单个分支 child 应用一条 op（元素级），返回 {kw, akd, error}
function applyOpToChild(child, op) {
  const out = { kw: 0, akd: 0, error: '', near: '', nearHit: false };
  const parts = String(child.keyword || '').split(',').filter(Boolean);
  if (op.kind === 'modify') {
    const i = parts.indexOf(op.oldPat);
    if (i >= 0) { parts[i] = op.newPat; child.keyword = parts.join(','); out.kw = 1; }
    else {
      // 精确未命中 → 前缀近似定位（平台侧被人工扩展守卫的情况）：取首 24 字符做锚
      const anchor = op.oldPat.slice(0, 24);
      const j = parts.findIndex(x => x.startsWith(anchor) && x !== op.newPat);
      if (j >= 0) {
        out.near = parts[j];
        parts[j] = op.newPat;
        child.keyword = parts.join(',');
        out.kw = 1;
        out.nearHit = true;
      }
    }
  } else {
    // add / add-default：追加（已存在则不动，幂等）
    if (!parts.includes(op.newPat)) { parts.push(op.newPat); child.keyword = parts.join(','); out.kw = 1; }
  }
  // 元素级自检：写入的元素必须能被 split(',') 原样取回（否则说明含未转义半角逗号，教训#1）
  if (out.kw > 0) {
    const back = String(child.keyword).split(',');
    if (!back.includes(op.newPat)) {
      out.kw = 0;
      out.error = 'newPat 含半角逗号，写入后被树方言逗号拆分（需用 dialect 字段）';
      return out;
    }
  }
  // answerKeywordDef：{分支名: [正则]}——同分支词池（可能为字符串形态的 JSON）
  if (out.kw > 0 && op.branch) {
    let akd = asJson(child.answerKeywordDef);
    if (!akd && typeof child.answerKeywordDef === 'string') { try { akd = JSON.parse(child.answerKeywordDef); } catch { } }
    if (akd && Array.isArray(akd[op.branch])) {
      const arr = akd[op.branch];
      if (op.kind === 'modify') {
        const i = arr.indexOf(op.oldPat);
        if (i >= 0) { arr[i] = op.newPat; out.akd = 1; }
      } else if (!arr.includes(op.newPat)) { arr.push(op.newPat); out.akd = 1; }
      child.answerKeywordDef = typeof child.answerKeywordDef === 'string' ? JSON.stringify(akd) : akd;
    }
  }
  return out;
}

// ---------- 模式 B：话术包写回 + 重打包 ----------
export function writeBundle(taskId, log = () => { }) {
  const dir = path.join(SY_DIR(), taskId);
  const bundleDir = path.join(dir, 'bundle');
  if (!fs.existsSync(bundleDir)) throw new Error('任务无本地话术包目录 bundle/');
  const ops = buildOps(taskId);

  // flow_tree 的 step 索引（node+path → 顶层 sceneNode 名）
  let flowTree = null;
  try { flowTree = JSON.parse(fs.readFileSync(path.join(dir, 'flow_tree.json'), 'utf8')); } catch { }
  const stepsByBot = {};
  for (const [bid, steps] of Object.entries(flowTree?.bots || {})) stepsByBot[bid] = steps;

  const nlCache = new Map();  // bot → env → {name→sceneNodeId}
  const nodeList = (bot, env) => {
    const key = bot + '|' + env;
    if (!nlCache.has(key)) {
      try {
        const nl = JSON.parse(fs.readFileSync(path.join(bundleDir, `bot_${bot}`, env, 'scene_node_list.json'), 'utf8'));
        nlCache.set(key, new Map((nl.data || []).map(n => [n.sceneNodeName, n.sceneNodeId])));
      } catch { nlCache.set(key, new Map()); }
    }
    return nlCache.get(key);
  };

  const results = [];
  // 按 bot+node+path 分组，每组的顶层树文件只解析一次
  const groups = new Map();
  for (const op of ops) {
    const key = `${op.bot}::${op.node}::${op.path}`;
    if (!groups.has(key)) groups.set(key, { bot: op.bot, node: op.node, path: op.path, ops: [] });
    groups.get(key).ops.push(op);
  }

  for (const g of groups.values()) {
    const steps = stepsByBot[g.bot] || [];
    const step = findStep(steps, g.node, g.path);
    // 顶层 sceneNode：step 存在时用其归属节点名；找不到则用 g.node
    const topName = step ? step.node : g.node;
    let doneAny = false;
    for (const env of ['dev', 'prod']) {
      const nodeId = nodeList(g.bot, env).get(topName);
      if (!nodeId) continue;
      const fp = path.join(bundleDir, `bot_${g.bot}`, env, 'trees', `${nodeId}.json`);
      if (!fs.existsSync(fp)) continue;
      let j;
      try { j = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { continue; }
      const root = j?.data?.decisionNodeBO;
      if (!root) continue;
      // 在树内按 path 找 stepRoot：parseTree 的 pathArr 由 [answerIds[0]||name] 逐层构成，
      // 但顶层 step 的 path 恒为 '(root)'；非顶层 step 需递归匹配（名字组合不可靠时回退 node 名匹配）
      let stepRoot = root;
      if (g.path && g.path !== '(root)') {
        const want = g.path.split('/').filter(Boolean);
        const dfs = (n, trail) => {
          if (trail.join('/') === want.join('/')) return n;
          for (const c of n.childrenList || []) {
            const label = (Array.isArray(c.answerIds) && c.answerIds[0]) || c.name || '';
            const r = dfs(c, [...trail, label]);
            if (r) return r;
          }
          return null;
        };
        stepRoot = dfs(root, ['(root)']) || root;
      }
      // 找各分支归属 children 并应用
      let kwTouched = 0;
      for (const op of g.ops) {
        // branch 归属 children：可能跨多层（stepRoot 的 childrenList 中 answerIds 含 branch）
        let kids = branchChildren(stepRoot, op.branch);
        // 兜底：branch 名恰为子节点名
        if (!kids.length) {
          const byName = (stepRoot.childrenList || []).filter(c => c.name === op.branch);
          if (byName.length) kids = byName;
        }
        if (!kids.length) { results.push({ ...op, env, ok: false, status: 'branch_not_found', msg: `树上未找到分支「${op.branch}」` }); continue; }
        let kwN = 0, akdN = 0, errMsg = '', nearInfo = '', presentN = 0;
        for (const kid of kids) {
          // 写前探测：目标正则是否已在子树 keyword 元素里（幂等重跑识别）
          const _parts = String(kid.keyword || '').split(',').filter(Boolean);
          if (op.newPat && _parts.includes(op.newPat)) presentN++;
          const r = applyOpToChild(kid, op);
          kwN += r.kw || 0; akdN += r.akd || 0;
          if (r.error) errMsg = r.error;
          if (r.nearHit) nearInfo = `（平台侧该式已被人工修改，按前缀近似匹配替换；原式：${r.near.slice(0, 50)}…）`;
        }
        kwTouched += kwN;
        results.push({
          ...op, env,
          ok: kwN > 0,
          kw: kwN, akd: akdN,
          status: kwN > 0 ? 'applied' : (errMsg ? 'invalid_pattern' : (presentN > 0 ? 'already_applied' : 'not_found')),
          msg: errMsg || (kwN > 0
            ? `${op.kind === 'modify' ? '替换' : '追加'} keyword ${kwN} 处${akdN ? ` + answerKeywordDef ${akdN} 处` : '（该 child 无按分支分组的 akd，仅 keyword）'}${nearInfo}`
            : (presentN > 0 ? '目标正则已在树上（此前写回已生效，幂等跳过）' : '树上未找到目标正则（可能已人工修改）')),
        });
        doneAny = doneAny || kwN > 0;
      }
      if (kwTouched > 0) fs.writeFileSync(fp, JSON.stringify(j, null, 1));
    }
    if (!doneAny) log(`⚠ ${g.bot}/${g.node}：两个环境都未命中（检查分支名）`);
  }

  // 重打包（保留 manifest/lib_kw/bot_*/global_sides）
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{6}).*/, '$1_$2');
  const outZip = path.join(dir, `优化后话术包_${stamp}.zip`);
  try { fs.unlinkSync(outZip); } catch { }
  execSync(`cd ${JSON.stringify(bundleDir)} && zip -r -q ${JSON.stringify(outZip)} manifest.json lib_kw.json bot_*/ global_sides/ -x "__MACOSX/*" "*.DS_Store"`, { timeout: 5 * 60 * 1000 });
  const zipName = path.basename(outZip);
  log(`优化后话术包已打包：${zipName}（${(fs.statSync(outZip).size / 1024).toFixed(0)} KB）`);
  return { results, zip: zipName, zipPath: outZip };
}

// ---------- 模式 A：CDP 平台写回 ----------
const cdpList = async () => (await fetch('http://localhost:9222/json/list')).json();

async function attach(pg) {
  const ws = new WebSocket(pg.webSocketDebuggerUrl);
  let seq = 0;
  const pend = new Map();
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP_WS_FAIL')); });
  ws.onmessage = e => {
    const d = JSON.parse(e.data);
    if (d.id && pend.has(d.id)) { const { res, rej } = pend.get(d.id); pend.delete(d.id); d.error ? rej(new Error('CDP_ERR: ' + (d.error.message || ''))) : res(d); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++seq; pend.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (pend.has(i)) { pend.delete(i); rej(new Error('CDP_TIMEOUT')); } }, 60000);
  });
  const ev = async js => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}})()`, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error('PAGE_EXC: ' + (r.result.exceptionDetails.exception?.description || '').slice(0, 200));
    return r.result?.result?.value;
  };
  return { ws, send, ev, close: () => { try { ws.close(); } catch { } } };
}

const good = j => j && (j.code === 200 || j.code === 0);

export async function syncToPlatform(taskId, log = () => { }, { dryRun = false } = {}) {
  const dir = path.join(SY_DIR(), taskId);
  const ops = buildOps(taskId);
  const bakDir = path.join(dir, 'sync-backup');
  fs.mkdirSync(bakDir, { recursive: true });

  // step 索引
  let flowTree = null;
  try { flowTree = JSON.parse(fs.readFileSync(path.join(dir, 'flow_tree.json'), 'utf8')); } catch { }
  const steps = (flowTree?.bots || {})[ops[0]?.bot] || [];

  const list = await cdpList();
  const tab = list.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
  if (!tab) throw new Error('Chrome 未打开百应工作台（sh.planet.byai.com），无法在线写回；请先在本机 Chrome 登录');
  const p = await attach(tab);
  const results = [];
  try {
    // 部署信息
    const botId = ops[0].bot;
    const raw0 = await p.ev(`const r=await fetch('${WB}/bygw/decision/api/sceneDeploy/info?robotDefId=${botId}',{credentials:'include'});return await r.text();`);
    const dep = JSON.parse(raw0);
    if (!good(dep)) throw new Error('sceneDeploy/info 失败：' + JSON.stringify(dep).slice(0, 150));
    const SD = dep.data?.sceneDefId, SR = dep.data?.sceneRecordId || null;
    log(`部署信息：sceneDefId=${SD} sceneRecordId=${SR || '无'}`);

    // 节点清单（dev）
    const nlRaw = await p.ev(`const r=await fetch('${WB}/bygw/decision/api/sceneNode/list?decisionType=0&environment=dev&sceneDefId=${SD}',{credentials:'include'});return await r.text();`);
    const nl = JSON.parse(nlRaw);
    if (!good(nl)) throw new Error('sceneNode/list 失败');
    const nodeMap = new Map((nl.data || []).map(n => [n.sceneNodeName, n.sceneNodeId]));

    // 按 顶层node+path 分组
    const groups = new Map();
    for (const op of ops) {
      const step = findStep(steps, op.node, op.path);
      const topName = step ? step.node : op.node;
      const key = topName;
      if (!groups.has(key)) groups.set(key, { topName, ops: [] });
      groups.get(key).ops.push(op);
    }

    for (const g of groups.values()) {
      const nodeId = nodeMap.get(g.topName);
      if (!nodeId) { for (const op of g.ops) results.push({ ...op, ok: false, status: 'node_not_found', msg: `平台无节点「${g.topName}」` }); continue; }
      const treeUrl = `/bygw/decision/api/devDecision/decisionTree?environment=dev&sceneDefId=${SD}&sceneNodeId=${nodeId}${SR ? `&sceneRecordId=${SR}` : ''}`;
      const raw = await p.ev(`const r=await fetch('${WB}${treeUrl}',{credentials:'include'});return await r.text();`);
      let j;
      try { j = JSON.parse(raw); } catch { for (const op of g.ops) results.push({ ...op, ok: false, status: 'read_fail', msg: '读树失败（非 JSON）' }); continue; }
      if (!good(j)) { for (const op of g.ops) results.push({ ...op, ok: false, status: 'read_fail', msg: '读树失败：' + JSON.stringify(j).slice(0, 100) }); continue; }
      const root = j.data?.decisionNodeBO;
      if (!root) { for (const op of g.ops) results.push({ ...op, ok: false, status: 'read_fail', msg: '树为空' }); continue; }
      // 备份（一次）
      const bakFile = path.join(bakDir, `${botId}_${nodeId}_dev.json`);
      if (!fs.existsSync(bakFile)) fs.writeFileSync(bakFile, raw);

      // 平台树上 step 定位（与本地一致）
      let stepRoot = root;
      const step = findStep(steps, g.ops[0].node, g.ops[0].path);
      if (step && step.path && step.path !== '(root)') {
        const want = step.path.split('/').filter(Boolean);
        const dfs = (n, trail) => {
          if (trail.join('/') === want.join('/')) return n;
          for (const c of n.childrenList || []) {
            const label = (Array.isArray(c.answerIds) && c.answerIds[0]) || c.name || '';
            const r = dfs(c, [...trail, label]);
            if (r) return r;
          }
          return null;
        };
        stepRoot = dfs(root, ['(root)']) || root;
      }

      let touched = 0;
      const opStatus = [];
      for (const op of g.ops) {
        let kids = branchChildren(stepRoot, op.branch);
        if (!kids.length) {
          const byName = (stepRoot.childrenList || []).filter(c => c.name === op.branch);
          if (byName.length) kids = byName;
        }
        if (!kids.length) { opStatus.push({ op, n: 0, kw: 0, akd: 0, msg: `树上未找到分支「${op.branch}」` }); continue; }
        let kwN = 0, akdN = 0, errMsg = '', nearInfo = '', presentN = 0;
        for (const kid of kids) {
          // 写前探测：目标正则是否已在子树 keyword 元素里（幂等重跑识别）
          const _parts = String(kid.keyword || '').split(',').filter(Boolean);
          if (op.newPat && _parts.includes(op.newPat)) presentN++;
          const r = applyOpToChild(kid, op);
          kwN += r.kw || 0; akdN += r.akd || 0;
          if (r.error) errMsg = r.error;
          if (r.nearHit) nearInfo = `（平台侧该式已被人工修改，按前缀近似匹配替换）`;
        }
        opStatus.push({
          op, n: kwN, kw: kwN, akd: akdN,
          msg: errMsg || (kwN > 0
            ? `${op.kind === 'modify' ? '替换' : '追加'} keyword ${kwN} 处${akdN ? ` + akd ${akdN} 处` : ''}${nearInfo}`
            : '树上未找到目标正则（可能已人工修改）'),
        });
        touched += kwN;
      }

      if (touched > 0) {
        if (dryRun) {
          // 预检模式：只定位与计数，不调用 updateTree
          for (const o of opStatus) {
            results.push({ ...o.op, ok: o.kw > 0, kw: o.kw, akd: o.akd, status: o.kw > 0 ? 'dryrun_ok' : 'not_found', msg: o.msg + '（预检：未实际写入）' });
          }
          log(`[预检] 节点「${g.topName}」(${nodeId})：定位 ${touched} 处可写（未写入）`);
          await sleep(200);
          continue;
        }
        const payload = { decisionNodeVO: root, sceneDefId: SD, sceneNodeId: nodeId, unrelationDecisionList: [], hasProhibitedWords: 0 };
        const body = JSON.stringify(payload);
        const resRaw = await p.ev(`
          const r = await fetch('${WB}/bygw/decision/api/devDecision/updateTree', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: ${JSON.stringify(body)}
          });
          return r.status + ' :: ' + (await r.text()).slice(0, 300);
        `);
        const [st, ...rest] = String(resRaw).split(' :: ');
        const okW = st === '200' && good((() => { try { return JSON.parse(rest.join(' :: ')); } catch { return null; } })());
        // 回读元素级比对
        let verified = false;
        if (okW) {
          await sleep(1200);
          const raw2 = await p.ev(`const r=await fetch('${WB}${treeUrl}',{credentials:'include'});return await r.text();`);
          try {
            const j2 = JSON.parse(raw2);
            if (good(j2)) {
              const s2 = JSON.stringify(j2.data?.decisionNodeBO || {});
              verified = g.ops.every(op => {
                if (op.kind === 'modify') return s2.includes(JSON.stringify(op.newPat).slice(1, -1)) && !s2.includes(JSON.stringify(op.oldPat).slice(1, -1));
                return s2.includes(JSON.stringify(op.newPat).slice(1, -1));
              });
            }
          } catch { }
        }
        for (const o of opStatus) {
          results.push({
            ...o.op, ok: o.n > 0 && okW && verified,
            status: o.n === 0 ? 'not_found' : (okW ? (verified ? 'written' : 'written_unverified') : 'write_failed'),
            msg: o.n === 0 ? o.msg : (okW ? (verified ? '已写入并回读验证' : '接口返回成功，回读未确认（建议人工核对）') : `updateTree 失败：${String(resRaw).slice(0, 120)}`),
          });
        }
        log(`节点「${g.topName}」(${nodeId})：${touched} 处 → ${okW ? (verified ? '✓ 已验证' : '⚠ 待确认') : '✗ 失败'}（备份：${path.basename(bakFile)}）`);
      } else {
        for (const o of opStatus) results.push({ ...o.op, ok: false, status: 'not_found', msg: o.msg });
        log(`节点「${g.topName}」(${nodeId})：无可写改动`);
      }
      await sleep(400);
    }
    return { results, backupDir: bakDir };
  } finally { p.close(); }
}

// 汇总（两模式共用）：结果 → 摘要
export function summarize(results) {
  const okN = results.filter(r => r.ok).length;
  return { total: results.length, ok: okN, fail: results.length - okN };
}
