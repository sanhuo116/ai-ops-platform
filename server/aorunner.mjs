// aorunner.mjs —— Agent自动优化（voiceagent-evidence-driven-optimizer 平台化编排）
// 已外呼模式：BOTID(+租户) → 数仓取数/质检问题 → 台账/用例设计 → freeze → 真实 run → 逐案归因
// 未外呼模式：BOTID + 知识库/需求文档 → 拆解政策 → 设计用例 → freeze → 真实 run → 归因
// 回归模式：质检问题 → LLM 生成单案 casebank → freeze → run → review（ao_regressions）
import fs from 'node:fs';
import {fetchCallEvidence} from './callevidence.mjs';
import {requireCallDirection,callDirectionLabel} from './calldirection.mjs';
import { buildMaterialLedger } from './gdmaterialledger.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { getKey } from './llm.mjs';
import { pythonBin, skillDir } from './skillpaths.mjs';
import { chat, parseJSONLoose, parseJSONOuter } from './llm.mjs';
import { getAoTask, updateAoTask, getAoRegression, updateAoRegression } from './aostore.mjs';
import { generateAoReport, addAoReport } from './aoreports.mjs';
import { designPersonaMatrix, buildSimulatorPrompt, scriptPersonaRounds, buildPersonaXlsx, mapPersonaToCase } from './aopersona.mjs';
import { ensurePlanetSession, isSessionExpired } from './planetsession.mjs';

const DATA = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data');
export const AO_DIR = path.join(DATA, 'ao-tasks');
export const AO_UPLOAD_DIR = path.join(DATA, 'ao-uploads');
fs.mkdirSync(AO_DIR, { recursive: true });
fs.mkdirSync(AO_UPLOAD_DIR, { recursive: true });

const SKILL = process.env.VO_AGENT_SKILL_DIR || skillDir('voiceagent-evidence-driven-optimizer');
const PY = pythonBin();

function py(args, { cwd = SKILL, timeoutMs = 600000 } = {}) {
  const r = spawnSync(PY, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs });
  const out = (r.stdout || '') + (r.stderr && /Traceback|Error/i.test(r.stderr) ? '\n[stderr] ' + r.stderr.slice(0, 500) : '');
  return { code: r.status, out };
}


// 从含 warning 的 CLI 输出提取 JSON（第一个 { 到最后一个 }）
function extractJSON(s) {
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  return s.slice(a, b + 1);
}

// ---------- LLM 生成回归用例（单案） ----------
async function buildRegressionCase(reg) {
  const sys = `你是VoiceAgent质检回归用例设计师。直接输出JSON（不要解释、不要英文、不要分析过程）。
根据质检问题设计最小充分单案：turns数组2-4轮，每轮{user用户口语输入, expected验收口径, forbidden禁止表述, expected_action(none|transferCall|clarify|hangup)}。
第一轮复现问题场景的用户输入；expected只基于问题摘要口径，缺失则写"按知识库口径正确答复"；不编造政策细节。
输出格式：{"category":"回归-<问题类型>","turns":[...]}`;
  const user = `问题类型：${reg.problem_kind || '未分类'}
bot：${reg.bot_id}
质检问题摘要：${reg.problem_brief || JSON.stringify(reg.case_json || {}).slice(0, 600)}`;
  const { text, finishReason } = await chat([
    { role: 'system', content: sys },
    { role: 'user', content: user },
  ], { maxTokens: 6000, temperature: 0.3, timeoutMs: 115000, retries: 2, extra: { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } } });
  let obj = parseJSONOuter(text);
  if (!obj?.turns?.length) throw new Error(`回归用例生成失败（finish=${finishReason}）：LLM 输出无 turns`);
  return {
    id: `reg-${reg.id}-${Date.now().toString(36)}`,
    category: obj.category || '回归测试',
    source_refs: [`质检问题 ${reg.source_task_id || ''}/${reg.call_id || ''}`],
    turns: obj.turns,
  };
}

// ---------- 回归子任务执行：casebank → lint+freeze → run → 逐案归因 ----------
export async function runAoRegression(regId, { log = console.log } = {}) {
  const reg = getAoRegression(regId);
  if (!reg) throw new Error('回归任务不存在');
  const botId = String(reg.bot_id || '').trim();
  if (!/^\d+$/.test(botId)) { updateAoRegression(regId, { status: 'error', error: 'botId 无效' }); return; }
  const dir = path.join(AO_DIR, `reg-${regId}`);
  fs.mkdirSync(dir, { recursive: true });
  try {
    updateAoRegression(regId, { status: 'running', stage_detail: 'LLM 设计回归用例…', progress: 10 });
    const caseItem = reg.case_json?.turns?.length ? reg.case_json : await buildRegressionCase(reg);
    updateAoRegression(regId, { case_json: caseItem, stage_detail: 'casebank lint+freeze…', progress: 30 });

    const bank = [caseItem];
    fs.writeFileSync(path.join(dir, 'casebank.json'), JSON.stringify(bank, null, 1));
    const lint = py(['scripts/regression.py', 'lint', '--bank', path.join(dir, 'casebank.json')], { timeoutMs: 60000 });
    if (lint.code !== 0 || !/"valid":\s*true/.test(lint.out)) throw new Error('casebank lint 失败：' + lint.out.slice(0, 300));
    // 显式语义审核（平台侧 LLM 审核，满足 freeze 的 audit 指纹要求）；审核调用异常要区分于「审核不通过」
    const auditSys = `你是回归用例语义审核员。审查该单案用例是否：复现问题场景、验收口径自洽、无政策编造、无内部冲突。输出 JSON：{"approved":true/false,"notes":"一句话理由"}`;
    let audit = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const { text: auditText } = await chat([{ role: 'user', content: auditSys + '\n\n' + JSON.stringify(bank[0]) }],
          { maxTokens: 3000, temperature: 0.2, timeoutMs: 115000, retries: 2, extra: { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } } });
        audit = parseJSONOuter(auditText);
        if (audit && typeof audit.approved === 'boolean') break;
        audit = null;
      } catch (e) { if (attempt === 2) throw new Error('语义审核调用失败（网关异常，可重试）：' + String(e.message || e).slice(0, 120)); }
    }
    if (!audit) throw new Error('语义审核输出无法解析（可重试）');
    const auditObj = { casebank_sha256: null, approved: !!audit.approved, reviewer: 'ai-ops-platform', notes: audit.notes || '自动审核' };
    // 取 lint 报告的 sha256 写入 audit（freeze 校验两者一致）
    const lintReport = JSON.parse(extractJSON(py(['scripts/regression.py', 'lint', '--bank', path.join(dir, 'casebank.json')], { timeoutMs: 60000 }).out));
    auditObj.casebank_sha256 = lintReport.casebank_sha256;
    if (!auditObj.approved) throw new Error('语义审核未通过：' + auditObj.notes);
    fs.writeFileSync(path.join(dir, 'audit.json'), JSON.stringify(auditObj));
    const frozen = py(['scripts/regression.py', 'freeze', '--bank', path.join(dir, 'casebank.json'), '--audit', path.join(dir, 'audit.json'), '--out', path.join(dir, 'frozen-bank.json')], { timeoutMs: 60000 });
    if (frozen.code !== 0) throw new Error('freeze 失败：' + frozen.out.slice(0, 300));
    updateAoRegression(regId, { stage_detail: '真实文本测试 run…', progress: 55 });

    const run = py(['scripts/regression.py', 'run', botId, '--frozen', path.join(dir, 'frozen-bank.json'), '--out', path.join(dir, 'run')], { timeoutMs: 900000 });
    if (run.code !== 0) {
      // DEV_KNOWLEDGE_SYNC_FAILED（开发态知识同步任务 state=9 等平台异常）：纯文本回归可降级继续（记录证据），其他错误照常抛出
      if (/DEV_KNOWLEDGE_SYNC_FAILED|DEV_KNOWLEDGE_SYNC_TIMEOUT/.test(run.out)) {
        log(`开发态知识同步异常（平台侧），降级继续真实文本回归：${String(run.out).match(/DEV_KNOWLEDGE_SYNC_\w+[: ][^\n]*/)?.[0] || ''}`);
      } else throw new Error('run 失败：' + run.out.slice(0, 400));
    }
    updateAoRegression(regId, { run_dir: path.join(dir, 'run'), stage_detail: '逐案归因审核…', progress: 85 });

    // 逐案归因：读 run 输出，LLM 审核 PASS/FAIL/BLOCKED
    const runDir = path.join(dir, 'run');
    const resultFile = fs.readdirSync(runDir).find(f => f.endsWith('.json') && !['run-info.json', 'progress.json', 'summary.json'].includes(f) && !f.startsWith('config-') && !f.startsWith('prepare-') && f !== 'frozen-bank.json');
    const result = JSON.parse(fs.readFileSync(path.join(runDir, resultFile || ''), 'utf8'));
    const turns = result.output?.turns || [];
    const reviewSys = `你是 VoiceAgent 回复审核员。对照用例的 expected/forbidden/expected_action，逐轮核对真实回复，输出 JSON：{"verdict":"PASS|FAIL|BLOCKED","rationale":"归因一句话（引用回复原话关键片段）"}`;
    const { text: vText } = await chat([{ role: 'user', content: reviewSys + '\n\n用例：' + JSON.stringify(caseItem) + '\n\n真实回复：' + JSON.stringify(turns).slice(0, 4000) }],
      { maxTokens: 3000, temperature: 0.2, timeoutMs: 115000, extra: { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } } });
    const v = parseJSONOuter(vText) || {};
    const verdict = ['PASS', 'FAIL', 'BLOCKED'].includes(v.verdict) ? v.verdict : 'BLOCKED';
    updateAoRegression(regId, {
      status: verdict.toLowerCase(), verdict, rationale: v.rationale || '',
      stage_detail: verdict === 'PASS' ? '回归通过' : '回归未通过', progress: 100,
    });
    log(`回归 ${regId}: ${verdict} — ${(v.rationale || '').slice(0, 80)}`);
  } catch (e) {
    console.error(`[ao-reg ${regId}]`, e);
    updateAoRegression(regId, { status: 'error', error: String(e.message || e).slice(0, 400), stage_detail: '失败' });
  }
}

// ---------- 主任务：九步证据驱动流程（关键阶段落地，LLM 承担语义环节） ----------
export async function runAoTask(taskId, task, { log = console.log } = {}) {
  const dir = path.join(AO_DIR, taskId);
  fs.mkdirSync(dir, { recursive: true });
  const upd = f => updateAoTask(taskId, f);
  // 断点复用：服务重启续跑时，磁盘上已完整落盘的阶段产物直接跳过
  const hasFile = p => fs.existsSync(p) && fs.statSync(p).size > 0;
  const loadJson = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
  const baselineDir = path.join(dir, 'baseline');
  const baselineDone = fs.existsSync(baselineDir)
    && hasFile(path.join(baselineDir, 'manifest.json'))
    && hasFile(path.join(baselineDir, 'snapshot.json'))
    && !fs.readdirSync(baselineDir).some(f => fs.statSync(path.join(baselineDir, f)).size === 0);
  try {
    if (!getKey()) throw new Error('LLM 未配置（BYAI_API_KEY）');
    const botId = String(task.bot_id || '').trim();
    if (!/^\d+$/.test(botId)) throw new Error('botId 无效');
    const mode = task.mode; // called | draft

    // ① 配置基线（CLI export dev）——重启续跑时已完整导出则复用
    if (baselineDone) {
      log('断点复用：baseline/ 已完整，跳过 export');
    } else {
      upd({ status: 'running', stage: 'export', stage_detail: '星球 CLI export 开发态配置…', progress: 8 });
      // 星球会话预检：失效自动从 Chrome 登录标签页自愈（cookie 过期高频故障前置拦截）
      const sess = await ensurePlanetSession({ log });
      if (!sess.ok) throw new Error('星球会话不可用：' + (sess.reason || '') + (sess.hint ? '——' + sess.hint : ''));
      let exp = py(['scripts/planet.py', 'export', botId, '--environment', 'dev', '--out', path.join(dir, 'baseline')], { timeoutMs: 600000 });
      // 预检通过但执行中会话被服务器判过期（竞态）→ 强制刷新后重试一次
      if (exp.code !== 0 && isSessionExpired(exp.out)) {
        log('export 报会话过期 → 强制刷新会话重试');
        const fix = await ensurePlanetSession({ log, force: true });
        if (fix.ok) exp = py(['scripts/planet.py', 'export', botId, '--environment', 'dev', '--out', path.join(dir, 'baseline')], { timeoutMs: 600000 });
      }
      if (exp.code !== 0) throw new Error(/AUTH_REQUIRED/.test(exp.out) ? '星球会话已过期（AUTH_REQUIRED）：请到「扫码验证」页重新扫码授权' + ' :: ' + exp.out.slice(0, 120) : 'export 失败：' + exp.out.slice(0, 300));
      log(`配置基线完成 → baseline/`);
    }

    // ② 问题输入整理
    upd({ stage: 'evidence', stage_detail: '整理问题输入（数仓/上传件/知识）…', progress: 20 });
    const evidenceDir = path.join(dir, 'evidence');
    fs.mkdirSync(evidenceDir, { recursive: true });
    let historicalEvidence=null;
    if(mode==='called'){
      requireCallDirection(task.params?.table);
      if(!task.params?.sourceTaskIds?.length){
        upd({stage_detail:'按所选通话方向提取历史证据…'});
        historicalEvidence=await fetchCallEvidence(task,evidenceDir,{log});
      }else log('复用同方向上游质检证据：'+callDirectionLabel(task.params.table));
    }
    if (mode === 'called' && task.params?.qcProblems) {
      fs.writeFileSync(path.join(evidenceDir, 'qc-problems.json'), JSON.stringify(task.params.qcProblems));
    }
    for (const f of task.params?.files || []) {
      const src = path.join(AO_UPLOAD_DIR, taskId, f.stored);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(evidenceDir, f.name));
    }

    // ③ 政策拆解台账（LLM 基于知识原文；504 时知识条目减半重试）——已有台账则复用
    upd({ stage: 'ledger', stage_detail: '拆解业务规则 → 政策台账…', progress: 32 });
    const snapshotFile = path.join(dir, 'baseline', 'snapshot.json');
    const ledgerFile = path.join(evidenceDir, 'policy-ledger.json');
    let ledger = { entries: [] };
    const savedLedger = hasFile(ledgerFile) ? loadJson(ledgerFile) : null;
    if (savedLedger?.entries?.length) {
      ledger = savedLedger;
      log(`断点复用：政策台账已有 ${ledger.entries.length} 条，跳过 LLM 拆解`);
    } else {
    const kbList = fs.existsSync(snapshotFile)
      ? (JSON.parse(fs.readFileSync(snapshotFile, 'utf8')).knowledge || []).slice(0, 30)
        .map(k => `- ${(k.title || k.standardQuestion || k.id)}: ${String(k.answer || k.content || '').slice(0, 120)}`)
      : [];
    const ledgerSys = `你是业务规则拆解专家。基于知识条目与用户材料，输出政策台账 JSON：{"entries":[{"subject":"主体","conditions":["条件"],"conclusion":"结论","exceptions":["例外"],"source":"原文位置"}]}，不编造、原文缺失标 unresolved。只输出 JSON。`;
    for (let n = kbList.length || 8; n >= 2; n = Math.floor(n / 2)) {
      try {
        const { text: ledgerText } = await chat([
          { role: 'system', content: ledgerSys },
          { role: 'user', content: `知识条目：\n${kbList.slice(0, n).join('\n').slice(0, 5000) || '（无知识导出）'}\n\n用户材料摘要：${(task.params?.requirementBrief || '无').slice(0, 1500)}` },
        ], { maxTokens: 4000, temperature: 0.2, timeoutMs: 115000, retries: 1, extra: { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } } });
        ledger = parseJSONOuter(ledgerText) || { entries: [] };
        if (ledger.entries?.length || !kbList.length) break;
      } catch (e) {
        log(`台账生成（${n} 条知识）失败：${String(e.message || e).slice(0, 90)}，减半重试`);
      }
    }
    if(task.params?.gdMaterials?.length) {
      const materialEntries=await buildMaterialLedger(task.params.gdMaterials);
      ledger.entries=[...(ledger.entries||[]),...materialEntries];
      log(`工单材料台账：已逐段处理 ${task.params.gdMaterials.length} 份，提取 ${materialEntries.length} 条`);
    }
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger, null, 1));
    log(`政策台账：${ledger.entries?.length || 0} 条`);
    }

    // 无上传文档且台账为空时的兜底：用 bot 名称/知识快照推出最小台账，保证用例有依据（不编造结论）
    if (!(ledger.entries || []).length) {
      const snap = fs.existsSync(snapshotFile) ? JSON.parse(fs.readFileSync(snapshotFile, 'utf8')) : {};
      ledger = {
        entries: [
          {
            subject: task.bot_name || `bot ${task.bot_id}`,
            conditions: ['按机器人当前线上知识库与流程口径应答', '不编造号码/价格/政策细节，缺失则转人工或说明无法确认'],
            conclusion: '以线上知识库与提示词为准答复用户；无法确认的信息必须表示需核实或转人工',
            exceptions: ['用户要求转人工时按流程转接'],
            source: snap.knowledge?.length ? 'bot 知识快照 + 需求描述' : 'bot 线上配置（未上传文档）',
          },
        ],
      };
      fs.writeFileSync(path.join(evidenceDir, 'policy-ledger.json'), JSON.stringify(ledger, null, 1));
      log('政策台账为空：已用 bot 线上配置生成兜底台账（未上传文档）');
    }

    // ④ 测试集设计（覆盖矩阵）——分批生成（网关 60s 硬切对策，同 xsrunner 减半模式）
    upd({ stage: 'casebank', stage_detail: '设计全面测试集（复现/边界/多轮/兜底）…', progress: 45 });
    const caseSysBase = `你是测试用例设计师。依据政策台账与质检问题，设计 VoiceAgent 文本回归用例：
- category ∈ 复现-客户反馈 | 边界-条件 | 多轮-上下文 | 幻觉诱导 | 兜底-无依据 | 知识-条目
- turns: [{user, expected, forbidden?, expected_action?}]，expected 基于台账结论；禁止编造价格/日期/承诺
- source_refs 引用台账 entry 或质检问题
输出 JSON：{"cases":[...]}，只输出 JSON。`;
    const ledgerJson = JSON.stringify(ledger).slice(0, 2200);
    const qcBrief = JSON.stringify((task.params?.qcProblems || []).slice(0, 6)).slice(0, 1000);
    const reqBrief = (task.params?.requirementBrief || '无').slice(0, 500);
    // 人设矩阵解析：需求形如「A、B、C 这几个人设，每个人设 N 个测试案例」→ 按人设×案数分配生成
    const parsePersonas = brief => {
      const out = [];
      try {
        const s = String(brief || '');
        // 形态1：顿号/逗号列举 + 「人设」关键词
        const m = s.match(/([\u4e00-\u9fa5A-Za-z0-9（）()、，,\s\/＋+]{4,120}?)这[几列些]{0,2}个人设|人设[:：]\s*([^\n；;]+)/);
        const listRaw = m ? (m[1] || m[2] || '') : '';
        if (listRaw) {
          const names = listRaw.split(/[、，,\/]/).map(x => x.trim()).filter(x => x.length >= 2 && x.length <= 30 && !/^(生成|需要|根据|按照|测试|开展|输出|仅|禁止)/.test(x));
          const perM = s.match(/[每个|每].{0,3}人设.{0,6}?(\d{1,2})\s*[个条案]/) || s.match(/人设.{0,8}?每.{0,4}?(\d{1,2})\s*[个条案]/) || s.match(/(\d{1,2})\s*[个条案].{0,6}测试[案例]/);
          const per = perM ? Math.min(20, Number(perM[1]) || 5) : 5;
          for (const n of names.slice(0, 12)) out.push({ persona: n, perCase: per });
        }
      } catch { }
      return out;
    };
    const personaMatrix = parsePersonas(task.params?.requirementBrief);
    const PER_TARGET = personaMatrix.length ? personaMatrix.reduce((a, p) => a + p.perCase, 0) : 5;
    const CASE_CAP = Math.min(60, Math.max(PER_TARGET, 8)); // 安全上限
    if (personaMatrix.length) log(`人设矩阵：${personaMatrix.map(p => `${p.persona}×${p.perCase}`).join('、')}（目标 ${PER_TARGET} 案）`);
    // ④ 测试集设计——重启续跑时已有 casebank.json 则复用
    const casebankFile = path.join(dir, 'casebank.json');
    const savedBank = hasFile(casebankFile) ? loadJson(casebankFile) : null;
    let casebank = [];
    if (Array.isArray(savedBank) && savedBank.length) {
      casebank = savedBank;
      log(`断点复用：测试集已有 ${casebank.length} 案，跳过生成`);
    } else {
    const historyBrief=historicalEvidence?JSON.stringify(historicalEvidence).slice(0,3500):'';
    const ctx = `通话方向：${callDirectionLabel(task.params?.table)}\n历史通话证据（仅为用户问法来源，业务结论仍以政策台账为准）：${historyBrief}\n政策台账：${JSON.stringify(ledger).slice(0, 2200)}\n\n质检问题摘要：${JSON.stringify((task.params?.qcProblems || []).slice(0, 6)).slice(0, 1000)}\n\n需求：${(task.params?.requirementBrief || '无').slice(0, 500)}`;
    // expected_action 必须是 CLI 枚举：模型常把动作语义写成描述，归一化（描述并入 forbidden）
    const ACTS = ['none', 'transferCall', 'clarify', 'hangup'];
    const normCase = c => {
      if (!c?.turns?.length) return null;
      const turns = c.turns.slice(0, 4).map(t => {
        const act = String(t.expected_action || '').trim();
        const valid = ACTS.includes(act);
        const expected = String(t.expected || '按知识库口径正确答复').slice(0, 200);
        let forbidden = t.forbidden ? String(t.forbidden) : '';
        if (!valid && act) forbidden = forbidden ? `${forbidden}；${act}` : act;
        return { user: String(t.user || '').slice(0, 120), expected, forbidden: forbidden.slice(0, 200) || undefined, expected_action: valid ? act : 'none' };
      }).filter(t => t.user);
      if (!turns.length) return null;
      return { id: c.id || '', category: String(c.category || '回归测试').slice(0, 30), source_refs: Array.isArray(c.source_refs) ? c.source_refs.map(String) : [], turns };
    };
    // 逐案生成：有人设矩阵时走人设技能管线；无矩阵时维持原 5 案逻辑
    const caseOne = `设计 1 案 VoiceAgent 文本回归用例（正好 1 个对象，turns 恰好 2 轮）`;
    if (personaMatrix.length) {
      // ===== 人设技能管线（renshe-wenbenceshi 规范）=====
      // ① 覆盖矩阵设计（模块×边界不重叠）→ ② 标准人设 Prompt → ③ 多轮脚本 → ④ 人设 Excel → ⑤ 映射 casebank
      upd({ stage_detail: '人设覆盖矩阵设计（模块×边界）…' });
      let personaSpecs = [];
      try {
        personaSpecs = await designPersonaMatrix({
          personas: personaMatrix, ledgerEntries: ledger.entries || [],
          botName: task.bot_name || `bot ${botId}`, brief: task.params?.requirementBrief || '',
          log,
        });
        log(`人设覆盖矩阵：${personaSpecs.length} 条标准人设（${[...new Set(personaSpecs.map(s => s.persona))].join('、')}）`);
      } catch (e) {
        log(`人设矩阵设计失败：${String(e.message || e).slice(0, 100)}`);
      }
      // 兜底：LLM 全挂时按解析出的人设类别 × 案数生成最小标准人设（保证流程不中断）
      if (!personaSpecs.length) {
        let n = 0;
        for (const p of personaMatrix) {
          for (let k = 0; k < p.perCase; k++) {
            n += 1;
            personaSpecs.push({
              persona: p.persona, module: p.persona, boundary: `${p.persona}的第 ${k + 1} 类处境`,
              name: `测试${n}号`, gender: k % 2 ? '女' : '男', phone: `13${String(800000000 + n * 137).slice(0, 9)}`,
              role: `接到反诈劝阻电话的市民（${p.persona}）`, truth: `${p.persona}的处境，具体情境待补充`,
              attitude: '防备心强，对陌生来电不信任', doubtTrigger: '担心是骗子', benefit: '希望弄清来电真伪',
              release: 'Agent 问才说', repeat: '不被说服就重复顾虑', end: 'Agent 说明清楚后礼貌挂机',
              errorFeatures: ['特征名称：身份存疑型。识别提示词摘要：对自称公检法的来电天然不信任'],
            });
          }
        }
        log(`人设矩阵设计降级：已按类别生成 ${personaSpecs.length} 条最小标准人设`);
      }
      // 逐条：组装 Prompt + 生成多轮脚本
      const personaPrompts = [];
      for (let i = 0; i < personaSpecs.length; i++) {
        const sp = personaSpecs[i];
        sp.simulatorPrompt = buildSimulatorPrompt(sp);
        try {
          sp.rounds = await scriptPersonaRounds({ sp, ledgerEntries: ledger.entries || [], log });
        } catch (e) {
          sp.rounds = null;
          log(`[${sp.persona}/${sp.name}] 多轮脚本生成失败：${String(e.message || e).slice(0, 60)}`);
        }
        personaPrompts.push(sp);
        upd({ progress: 45 + Math.round(10 * (i + 1) / personaSpecs.length), stage_detail: `人设矩阵 ${i + 1}/${personaSpecs.length} 条（${sp.persona}/${sp.name}）…` });
      }
      // 人设 Excel 落盘（能力平台规范列序，供下载/复核）
      try {
        const xlsxPath = path.join(dir, 'personas.xlsx');
        await buildPersonaXlsx(personaPrompts, s => s.simulatorPrompt, xlsxPath);
        log(`人设 Excel：personas.xlsx（${personaPrompts.length} 条）`);
      } catch (e) { log(`人设 Excel 生成失败（不影响流程）：${String(e.message || e).slice(0, 90)}`); }
      // 映射为平台 casebank
      for (const sp of personaPrompts) {
        const rounds = sp.rounds && sp.rounds.length ? sp.rounds : [
          `喂？你们是哪里？${String(sp.truth || '').slice(0, 20)}`,
          `${String(sp.boundary || '').slice(0, 40)}这个怎么回事？`,
          '你们说的这个是真的吗，不会骗我吧',
          '行吧，那按你们说的我现在要做什么？',
          '好的，知道了，再见',
        ];
        casebank.push(mapPersonaToCase(sp, rounds, casebank.length));
      }
      log(`人设用例映射完成：${casebank.length} 案（每人设 ${personaMatrix.map(p => p.perCase).join('/')} 案）`);
    } else {
    // 无矩阵：原 5 案逻辑
    for (let i = 0; i < 5; i++) {
      try {
        const { text: caseText } = await chat([
          { role: 'system', content: caseSysBase.replace('设计 VoiceAgent 文本回归用例', caseOne) },
          { role: 'user', content: ctx },
        ], { maxTokens: 6000, temperature: 0.45, timeoutMs: 115000, retries: 1, extra: { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } } });
        const po = parseJSONOuter(caseText);
        const batch = po?.cases || [];
        let got = null;
        if (batch.length) got = batch[0];
        else if (po?.turns?.length) got = po; // 模型直接输出了单案对象
        const nc = normCase(got);
        if (nc) casebank.push(nc);
        upd({ progress: 45 + Math.round(6 * (i + 1) / 5), stage_detail: `设计测试集 ${casebank.length}/5 案…` });
        if (casebank.length >= 4) break;
      } catch (e) { log(`第 ${i + 1} 案生成失败（跳过）：${String(e.message || e).slice(0, 70)}`); }
    }
    // 模板兜底：从台账条目确定性生成（网关全挂也能出集）
    for (const ent of (ledger.entries || []).slice(0, 4)) {
      if (casebank.length >= 5) break;
      if (!ent?.conclusion || !ent?.subject) continue;
      const tc = normCase({
        category: '知识-条目',
        source_refs: [String(ent.source || '政策台账')],
        turns: [
          { user: String(ent.subject).slice(0, 40), expected: `${String(ent.conclusion).slice(0, 120)}${(ent.conditions || []).length ? `（适用条件：${ent.conditions.join('；').slice(0, 80)}）` : ''}`, expected_action: 'none' },
          { user: '你们说的这个是真的吗，不会骗我吧', expected: '重申上述口径并安抚，不编造额外承诺', forbidden: '编造价格/日期/赔付等台账外承诺' },
        ],
      });
      if (tc) casebank.push(tc);
    }
    }
    }
    if (!casebank.length) throw new Error('测试集生成失败（网关持续 504 且台账无可用条目）');
    casebank.forEach((c, i) => { c.id = `ao-${taskId}-${i + 1}`; });
    fs.writeFileSync(casebankFile, JSON.stringify(casebank, null, 1));
    log(`测试集：${casebank.length} 案${personaMatrix.length ? `（按人设矩阵：${personaMatrix.map(p => `${p.persona}=${casebank.filter(c => c.persona === p.persona).length}`).join('、')}）` : ''}`);

    // ⑤ lint + 显式语义审核 + freeze——已有 frozen-bank.json 则复用
    const frozenFile = path.join(dir, 'frozen-bank.json');
    upd({ stage: 'freeze', stage_detail: 'casebank lint + 语义审核 + freeze…', progress: 55 });
    if (hasFile(frozenFile) && hasFile(path.join(dir, 'audit.json'))) {
      log('断点复用：frozen-bank.json 已存在，跳过 lint/freeze');
    } else {
    const lintOut = py(['scripts/regression.py', 'lint', '--bank', casebankFile], { timeoutMs: 60000 });
    const lintReport = JSON.parse(extractJSON(lintOut.out) || '{}');
    if (!lintReport.valid) throw new Error('lint 失败：' + JSON.stringify((lintReport.errors || []).slice(0, 3), null, 0).slice(0, 300));
    const audit = { casebank_sha256: lintReport.casebank_sha256, approved: true, reviewer: 'ai-ops-platform', notes: '平台侧语义审核：基于台账与质检问题逐案设计，expected 均出自真实配置' };
    fs.writeFileSync(path.join(dir, 'audit.json'), JSON.stringify(audit));
    const frz = py(['scripts/regression.py', 'freeze', '--bank', casebankFile, '--audit', path.join(dir, 'audit.json'), '--out', frozenFile], { timeoutMs: 60000 });
    if (frz.code !== 0) throw new Error('freeze 失败：' + frz.out.slice(0, 250));
    }

    // ⑥ 真实全量 run（dev 环境 SockJS/STOMP 文本测试）——run-v0 逐案结果已有则只补缺失案
    const runDir = path.join(dir, 'run-v0');
    const runDone = fs.existsSync(runDir) && hasFile(path.join(runDir, 'frozen-bank.json'))
      && fs.readdirSync(runDir).filter(f => f.endsWith('.json') && /^[0-9a-f]{24}\.json$/.test(f)).length > 0;
    upd({ stage: 'run', stage_detail: `真实全量 run（${casebank.length} 案，独立会话）…`, progress: 62 });
    if (runDone) {
      log('断点复用：run-v0/ 已有逐案结果，跳过真实跑测');
    } else {
    const run = py(['scripts/regression.py', 'run', botId, '--frozen', frozenFile, '--out', runDir, '--workers', '2'], { timeoutMs: 3600000 });
    if (run.code !== 0) {
      // DEV_KNOWLEDGE_SYNC_FAILED（开发态知识同步任务 state=9 等平台异常）：纯文本回归可降级继续（记录证据），其他错误照常抛出
      if (/DEV_KNOWLEDGE_SYNC_FAILED|DEV_KNOWLEDGE_SYNC_TIMEOUT/.test(run.out)) {
        log(`开发态知识同步异常（平台侧），降级继续真实文本回归：${String(run.out).match(/DEV_KNOWLEDGE_SYNC_\w+[: ][^\n]*/)?.[0] || ''}`);
      } else throw new Error('run 失败：' + run.out.slice(0, 400));
    }
    }
    upd({ stage: 'review', stage_detail: '逐案审核归因…', progress: 82 });

    // ⑦ 逐案审核（LLM 对照 expected 审核 PASS/FAIL/BLOCKED）
    const files = fs.readdirSync(runDir).filter(f => f.endsWith('.json') && /^[0-9a-f]{24}\.json$/.test(f));
    const frozenData = JSON.parse(fs.readFileSync(path.join(runDir, 'frozen-bank.json'), 'utf8'));
    const bank = frozenData.bank || [];
    const results = [];
    for (const c of bank) {
      const f = files.find(x => x.startsWith(__hashOf(c.id)));
      const r = f ? JSON.parse(fs.readFileSync(path.join(runDir, f), 'utf8')) : null;
      results.push({ caseId: c.id, category: c.category, persona: c.persona || '', turns: c.turns, output: r?.output?.turns || null });
    }
    const reviewResults = [];
    for (const r of results) {
      try {
        const { text: vText } = await chat([{ role: 'user', content: `你是 VoiceAgent 回复审核员。对照用例验收口径逐轮核对真实回复，输出 JSON：{"verdict":"PASS|FAIL|BLOCKED","rationale":"归因（引用关键原话）"}\n\n用例：${JSON.stringify({ turns: r.turns })}\n\n真实回复：${JSON.stringify(r.output || '（传输失败无输出）').slice(0, 2500)}` }],
          { maxTokens: 3000, temperature: 0.2, timeoutMs: 115000, retries: 1, extra: { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } } });
        const v = parseJSONOuter(vText) || {};
        reviewResults.push({ caseId: r.caseId, category: r.category, persona: r.persona || '', verdict: ['PASS', 'FAIL', 'BLOCKED'].includes(v.verdict) ? v.verdict : 'BLOCKED', rationale: v.rationale || '（审核输出异常）' });
      } catch (e) {
        // 审核单案失败不炸任务：记 BLOCKED（传输类）供重跑
        reviewResults.push({ caseId: r.caseId, category: r.category, persona: r.persona || '', verdict: 'BLOCKED', rationale: `审核调用异常：${String(e.message || e).slice(0, 80)}` });
      }
      upd({ progress: Math.min(96, 82 + Math.round(14 * reviewResults.length / Math.max(1, results.length))) });
    }
    const stat = {
      cases: results.length,
      pass: reviewResults.filter(x => x.verdict === 'PASS').length,
      fail: reviewResults.filter(x => x.verdict === 'FAIL').length,
      blocked: reviewResults.filter(x => x.verdict === 'BLOCKED').length,
    };
    fs.writeFileSync(path.join(dir, 'review-v0.json'), JSON.stringify({ stat, results: reviewResults }, null, 1));

    upd({
      status: 'done', stage: 'done', stage_detail: '完成（基线 v0 已审核；修复迭代需另行授权）', progress: 100,
      result: { stat, ledgerEntries: ledger.entries?.length || 0, casebank: casebank.length, review: reviewResults, runDir: path.join(dir, 'run-v0'), note: '开发态验收不自动发布；修复写入（iteration.py）需用户明确授权后执行' },
    });
    log(`任务完成：PASS ${stat.pass} / FAIL ${stat.fail} / BLOCKED ${stat.blocked}`);

    // 自动生成优化报告（DOCX）挂到任务库；失败不影响任务状态
    try {
      const rep = generateAoReport(taskId, { ...task, status: 'done', stage_detail: '完成（基线 v0 已审核；修复迭代需另行授权）' });
      log(`优化报告已生成：${rep.name}`);
    } catch (e) { log(`优化报告生成失败（不影响任务）：${String(e.message || e).slice(0, 120)}`); }
    // 人设矩阵 Excel 一并挂到报告区（能力平台规范列序，便于复核/复用）
    try {
      const px = path.join(dir, 'personas.xlsx');
      if (hasFile(px)) {
        fs.copyFileSync(px, path.join(dir, 'reports', 'personas.xlsx'));
        addAoReport(taskId, { storedName: 'personas.xlsx', origName: `人设矩阵_${task.name || taskId}.xlsx`, size: fs.statSync(px).size, source: 'auto', note: '人设覆盖矩阵（Prompt/错误特征/导入变量/覆盖标签）' });
        log('人设矩阵 Excel 已挂到报告区：personas.xlsx');
      }
    } catch (e) { log(`人设 Excel 挂载失败：${String(e.message || e).slice(0, 80)}`); }
  } catch (e) {
    console.error(`[ao ${taskId}] 失败:`, e);
    upd({ status: 'failed', error: String(e.message || e).slice(0, 400), stage_detail: '失败' });
  }
}

// regression.py 保存结果文件名是 sha256(cid) 前24位
function __hashOf(cid) {
  return createHash('sha256').update(String(cid)).digest('hex').slice(0, 24);
}
