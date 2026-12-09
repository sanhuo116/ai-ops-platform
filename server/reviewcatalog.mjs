// 统一巡检问题模型。机器可执行改动与展示文案分开；无可靠定位/改式时只展示原因。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { parseKb, parseBundle, auditKb, findDeadKb, buildOptimizations } from './stages/audit.mjs';
import { clusterProblems } from './syfix.mjs';

export const CATEGORIES = [
  ['kb-miss', '知识库-未命中'], ['kb-wrong', '知识库-命中错误'],
  ['branch-miss', '分支-未命中'], ['branch-wrong', '分支-命中错误'],
];
export const digest = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);
export const readJson = (p, fallback = null) => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback;
export function atomicJson(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value)); fs.renameSync(tmp, p);
}
const list = v => Array.isArray(v) ? v : Array.isArray(v?.data) ? v.data : (v?.data?.list || v?.data?.records || v?.list || []);
export function syBundle(dir) {
  const base = path.join(dir, 'bundle');
  const bundle = { flow: { nodes: [], trees: [] }, multi: { nodes: [], trees: [] }, knowledgeBase: [] };
  const warnings = [];
  let kbComplete = true, bots = 0;
  if (!fs.existsSync(base)) return { bundle, warnings: ['任务缺少话术包快照，知识库问题无法复核。'], kbComplete: false };
  for (const name of fs.readdirSync(base).filter(n => /^bot_\d+$/.test(n))) {
    bots++;
    const bot = name.slice(4), env = path.join(base, name, 'dev');
    const nodes = list(readJson(path.join(env, 'scene_node_list.json'), []));
    for (const node of nodes) {
      const raw = readJson(path.join(env, 'trees', `${node.sceneNodeId}.json`));
      if (raw?.data?.decisionNodeBO) {
        bundle.flow.nodes.push({ ...node, reviewBot: bot });
        bundle.flow.trees.push({ node: { ...node, reviewBot: bot }, tree: raw.data });
      }
    }
    const complete = readJson(path.join(env, 'knowledge_complete.json'));
    if (complete?.complete === true) bundle.knowledgeBase.push(...list(readJson(path.join(env, 'kb_list.json'), complete.entries)).map(k => ({ ...k, reviewBot: bot })));
    else {
      const raw = readJson(path.join(env, 'kb_list.json'));
      // 原生上传包自带完整 knowledge_base.json；旧在线导出的 CRM 分页列表不能冒充完整快照。
      const native = fs.existsSync(path.join(base, name, 'prod', 'kb_list.json'));
      if (native && raw != null) bundle.knowledgeBase.push(...list(raw).map(k => ({ ...k, reviewBot: bot })));
      else kbComplete = false;
    }
  }
  if (!bots) kbComplete = false;
  if (!kbComplete) warnings.push('历史任务缺少完整知识库快照，知识库分类数据未齐；重新巡检可补齐。');
  return { bundle, warnings, kbComplete };
}

// 仅解析平台已知生成格式；禁止把“移除/覆盖/人工复核”等说明当成正则写入。
export function proposalPatterns(row) {
  let text = String(row.new_regex || '').trim();
  if (row.action === 'remove') return [];
  text = text.replace(/^在相似问法中添加[:：]\s*/, '').replace(/^默认分支新增兜底正则[:：]\s*/, '');
  const quoted = text.match(/^收紧为「([^]+?)」/);
  if (quoted) text = quoted[1];
  const patterns = text.split(' ｜ ').map(s => s.replace(/（(?:回测|收窄后|节点语料|本组样本|按标准问法)[\s\S]*$/, '').trim());
  if (!patterns.length || patterns.some(p => !p || /^(移除|覆盖|为「|补充|将|建议)/.test(p))) return [];
  return patterns.every(p => {
    try { new RegExp(p.replace(/\{(\d+)<>(\d+)\}/g, '{$1,$2}')); return true; } catch { return false; }
  }) ? patterns : [];
}
export function dialect(pattern) {
  let out = '', inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      const next = pattern[++i];
      out += next === ',' ? '\\x2C' : '\\' + (next || '');
      continue;
    }
    if (ch === '[') inClass = true;
    if (ch === ']') inClass = false;
    if (ch === '{' && !inClass) {
      const quantifier = pattern.slice(i).match(/^\{(\d+),(\d+)\}/);
      if (quantifier) { out += `{${quantifier[1]}<>${quantifier[2]}}`; i += quantifier[0].length - 1; continue; }
    }
    out += ch === ',' ? '\\x2C' : ch;
  }
  return out;
}
function issue(row) {
  const item = { ...row };
  item.ops ||= [];
  item.id = digest([item.category, item.question, item.node, item.path, item.evidence, item.ops]);
  item.writable = item.ops.length > 0;
  item.blockedReason = item.writable ? '' : (item.blockedReason || '暂无可安全写入的优化方案，请先人工复核。');
  return item;
}
export function saasIssues(rows, bundle, task, previous = []) {
  const layers = parseBundle(bundle);
  const steps = [...layers.flow, ...layers.multi];
  const entries = bundle.knowledgeBase || [];
  const parsedEntries = parseKb(bundle);
  const issues = rows.filter(row => {
    if (!/知识库死条目/.test(row.problem_type || '')) return true;
    const current = parsedEntries.find(k => [k.standard,k.title].includes(row.question));
    return !current || (!current.similars.length && !current.keywords.length);
  }).map(row => {
    const kb = row.source === 'kb' || row.source === 'question';
    const miss = /未命中|死条目|框架外|^3-|^6-/.test(row.problem_type || '') || row.action === 'add';
    const category = `${kb ? 'kb' : 'branch'}-${miss ? 'miss' : 'wrong'}`;
    const patterns = proposalPatterns(row);
    let ops = [], blockedReason = '';
    if (kb) {
      const hits = entries.filter(k => (k.standardQuestion || k.title || '').trim() === String(row.question || '').trim());
      if (hits.length === 1 && /^\d+$/.test(String(hits[0].knowledgeBaseId)) && patterns.length) {
        const entry = hits[0];
        const old = String(row.old_regex || '').replace(/^命中正则：/, '');
        const oldParts = String(entry.keyword || '').split(',');
        ops = patterns.map((p, index) => ({ type: 'kb', bot: String(entry.reviewBot || task.export_bot_id || task.bot_id), kbId: String(entry.knowledgeBaseId), question: row.question,
          kind: index === 0 && row.action === 'modify' && oldParts.includes(old) ? 'modify' : 'add', oldPat: oldParts.includes(old) ? old : '', newPat: dialect(p) }));
      } else blockedReason = hits.length !== 1 ? '无法唯一定位已有知识点；需先补齐或确认知识点及回复内容。' : '';
    } else {
      const matches = steps.filter(s => s.node === row.node && s.edges.some(e => e.branch === row.branch));
      const unique = [...new Map(matches.map(s => [s.node + '|' + s.path, s])).values()];
      if (unique.length === 1 && patterns.length && row.action !== 'remove') {
        const step = unique[0];
        const trees = [...(bundle.flow?.trees || []), ...(bundle.multi?.trees || [])].filter(t => t.node?.sceneNodeName === step.node);
        const tree = trees.length === 1 ? trees[0] : null;
        const old = String(row.old_regex || '');
        ops = patterns.map((p, index) => ({ type: 'branch', bot: String(tree?.node?.reviewBot || task.export_bot_id || task.bot_id), node: step.node, nodeId: String(tree?.node?.sceneNodeId || ''), path: step.path, branch: row.branch,
          kind: index === 0 && row.action === 'modify' ? 'modify' : 'add', oldPat: index === 0 && row.action === 'modify' ? old : '', newPat: dialect(p) }));
        if (!tree) { ops = []; blockedReason = '多个流程存在同名节点，无法唯一定位，需人工核实。'; }
      } else if (unique.length !== 1) blockedReason = '无法唯一定位分支路径，需人工核实。';
    }
    // 不把含未转换逗号或无效表达式作为可执行项。
    if (ops.some(o => o.newPat.includes(','))) { ops = []; blockedReason = '优化式无法无损转换为话术包方言，请人工复核。'; }
    return issue({ seq: row.seq, category, source: kb ? '知识库' : '分支', question: row.question, node: row.node || '', branch: row.branch || '', oldRegex: row.old_regex || '', newRegex: row.new_regex || '', action: row.action, hits: row.hits || 0, evidence: row.evidence || '', problemType: row.problem_type, ops, blockedReason });
  });
  return [...previous, ...issues];
}

export async function kbReviewRows(dir, bundle, layers, bot = '') {
  const raw = parseKb(bundle);
  const dead = findDeadKb(raw);
  const all = { inFrame: [], outFrame: [], stat: {} };
  const callsPath = path.join(dir, 'calls.jsonl');
  if (fs.existsSync(callsPath)) {
    const lines = readline.createInterface({ input: fs.createReadStream(callsPath), crlfDelay: Infinity });
    let chunk = [];
    const flush = () => { const r = auditKb(layers, raw, chunk); all.inFrame.push(...r.inFrame); all.outFrame.push(...r.outFrame); for (const [k,v] of Object.entries(r.stat)) all.stat[k] = (all.stat[k] || 0) + v; chunk = []; };
    for await (const line of lines) { if (line.trim()) chunk.push(JSON.parse(line)); if (chunk.length >= 1000) { flush(); await new Promise(r => setImmediate(r)); } }
    if (chunk.length) flush();
  }
  const generated = buildOptimizations({ problems: [], gaps: [], layers, libKw: {}, kbRaw: raw, kbAudit: all, deadKb: dead });
  // 低频问题也保留在清单，不因候选式生成阈值而丢失。
  const covered = new Set(generated.rows.map(r => r.question));
  for (const r of all.inFrame) if (!covered.has(r.kb)) { covered.add(r.kb); generated.rows.push({ source:'kb',question:r.kb,node:r.node,problem_type:'知识库命中错误',old_regex:r.pat,evidence:`${r.text}；期望 ${r.kbTarget}，实际 ${r.actual}；通话 ${r.id}`,action:'review' }); }
  const outSeen = new Set();
  for (const r of all.outFrame) if (!outSeen.has(r.text)) { outSeen.add(r.text); generated.rows.push({ source:'kb',question:r.text,node:r.node,problem_type:'框架外意图未命中',evidence:`通话 ${r.id}；实际回复 ${r.aiReply}`,action:'review' }); }
  return generated.rows;
}

export async function makeCatalog(scope, dir, task, rows = []) {
  const warnings = [];
  if (scope === 'saas') {
    const bundle = readJson(path.join(dir, 'bundle.json'), {});
    const issues = saasIssues(rows, bundle, task);
    if (issues.length < rows.length) warnings.push(`已排除 ${rows.length - issues.length} 条历史死条目误判：快照中已有相似问法或正则；历史报告统计保持原记录。`);
    const audit = readJson(path.join(dir, 'audit-data.json'));
    if (audit) {
      const covered = new Set(rows.map(r => `${r.node}|${/^(1-|弱)/.test(r.problem_type) ? 'branch-wrong' : 'branch-miss'}`));
      const raw = [...(audit.problems || []), ...(audit.gaps || [])];
      const grouped = new Map();
      for (const p of raw) {
        const category = /^1|命中.*错/.test(p.kind || '') ? 'branch-wrong' : 'branch-miss';
        if (covered.has(`${p.node}|${category}`)) continue;
        const key = digest([p.node,p.kind,p.expected,p.actual]);
        if (!grouped.has(key)) grouped.set(key, {...p, category,hits:0,texts:new Set()});
        const g=grouped.get(key);g.hits++;if(g.texts.size<8)g.texts.add(p.text);
      }
      for(const g of grouped.values())issues.push(issue({category:g.category,source:'分支',question:[...g.texts].join('\n'),node:g.node,evidence:`${g.detail || ''}；期望 ${g.expected || '待确认'}，实际 ${g.actual || g.next || '未知'}`,hits:g.hits,oldRegex:'',newRegex:'',ops:[]}));
      const known = new Set(rows.filter(r=>r.source==='kb').map(r=>r.question));
      for(const r of audit.kbAudit?.inFrame || []) if(!known.has(r.kb)){known.add(r.kb);issues.push(issue({category:'kb-wrong',source:'知识库',question:r.kb,node:r.node,evidence:`${r.text}；期望 ${r.kbTarget}，实际 ${r.actual}；通话 ${r.id}`,oldRegex:r.pat,newRegex:'',ops:[]}));}
      for(const r of audit.kbAudit?.outFrame || []) if(!known.has(r.text)){known.add(r.text);issues.push(issue({category:'kb-miss',source:'知识库',question:r.text,node:r.node,evidence:`通话 ${r.id}；实际回复 ${r.aiReply}`,oldRegex:'',newRegex:'',ops:[]}));}
    } else warnings.push('历史任务仅保留待优化条目，完整逐句问题需重跑巡检补齐。');
    return { issues, warnings };
  }
  const problems = readJson(path.join(dir, 'full_problems.json'), []), gaps = readJson(path.join(dir, 'full_gaps.json'), []);
  const fix = readJson(path.join(dir, 'fix_report.json'), []);
  const clusters = clusterProblems(problems, gaps);
  const issues = clusters.map(c => {
    const fixes = fix.filter(f => String(f.bot) === String(c.bot) && f.node === c.node && (f.path || '(root)') === (c.path || '(root)') && f.clusterKind === c.kind);
    const kept = fixes.filter(f => f.keep && f.kind !== 'remove');
    const ops = kept.map(f => ({ type:'branch',bot:String(f.bot),node:f.node,path:f.path || '(root)',branch:f.branch,kind:f.kind==='modify'?'modify':'add',oldPat:f.kind==='modify'?String(f.target || ''):'',newPat:String(f.dialect || dialect(f.pat || '')) }));
    return issue({category:c.kind === '分支命中错误'?'branch-wrong':'branch-miss',source:'分支',question:[...c.texts.keys()].slice(0,8).join('\n'),node:c.node,path:c.path,branch:kept[0]?.branch || '',oldRegex:(c.hitRes || []).slice(0,3).join('\n'),newRegex:kept.map(f=>f.dialect || f.pat).join('\n'),hits:c.n,evidence:`${c.detail || ''}；期望 ${c.expected || '待确认'}，实际 ${c.actual || '未知'}；通话 ${[...c.ids].slice(0,8).join('、')}`,ops,
      blockedReason: fixes.length?'候选改式未通过回归，或只有移除建议，需人工复核。':'暂无回归通过的优化建议。'});
  });
  const loaded = syBundle(dir); warnings.push(...loaded.warnings);
  if (loaded.bundle.knowledgeBase.length) {
    // 多 bot 按所属快照和通话模板筛选，禁止同名知识点跨 bot 写入。
    const bots = [...new Set(loaded.bundle.knowledgeBase.map(k=>k.reviewBot))];
    if (bots.length === 1) {
      const kbRows = await kbReviewRows(dir,loaded.bundle,parseBundle(loaded.bundle));
      issues.push(...saasIssues(kbRows,loaded.bundle,{...task,bot_id:bots[0]}));
    } else warnings.push('多 bot 的知识库通话归属尚不能唯一确定，请分别提交单 bot 巡检。');
  }
  return { issues, warnings };
}
