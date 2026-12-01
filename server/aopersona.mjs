// aopersona.mjs —— AO 人设矩阵构建（renshe-wenbenceshi 技能规范）：
// 需求人设清单 + 政策台账/bot 配置 → 每条标准人设（用户模拟器 Prompt，第二人称，
// 含身份/真实情况/初始态度/质疑触发/利益点反应/信息释放/防重复/终止/事实一致性约束）
// + 多轮对话脚本（模拟真实信息释放节奏） → 映射为平台 casebank 用例（persona/rounds）
import fs from 'node:fs';
import path from 'node:path';
import { chat, parseJSONOuter } from './llm.mjs';

// ============ 第 1 步：人设覆盖矩阵设计（模块 × 边界，边界互不重叠） ============
// 输入：人设清单（来自需求）、台账条目（政策口径）、bot 提示词摘要
// 输出：[{ persona, module, boundary, personaSpec:{...skill规范字段}, errorFeatures:[] }]
export async function designPersonaMatrix({ personas, ledgerEntries, botName, brief, log = () => { } }) {
  const sys = `你是 VoiceAgent 评测人设设计师（能力平台规范）。
输入：人设清单（用户指定，每条要求 N 个变体）、政策台账条目。
任务：为每个人设类别设计「边界互不重叠」的人设变体矩阵。每条人设输出：
- "persona": 人设类别名（照抄输入）
- "module": 该变体覆盖的业务模块（从台账条目中选，如"身份口径"/"号码来源"/"转人工"）
- "boundary": 具体边界（一条一句话，含触发该边界的具体参数：具体说法/具体诉求/具体情境）
- "name": 虚构姓名（中文，2-3字，全矩阵不重复）
- "gender": "男"或"女"
- "phone": 虚构 11 位手机号（1 开头，全矩阵不重复）
- "role": 身份一句话（与 persona 类别一致，如"接到反诈劝阻电话的市民"）
- "truth": 真实情况一句话（该人设的处境，含具体参数）
- "attitude": 初始态度一句话（如"防备心强，对陌生来电不信任"）
- "doubtTrigger": 质疑触发规则（质疑有真实来源，来自其处境）
- "benefit": 利益点反应规则
- "release": 信息释放条件（Agent 不问不说）
- "repeat": 防重复反应
- "end": 终止条件
- "errorFeatures": 1-3 条错误特征，每条格式严格："特征名称：…。识别提示词摘要：…"（生活逻辑型，不含提示词术语）
输出 JSON：{"personas":[...]}，只输出 JSON。`;

  const user = `人设清单（每个类别 ${'${perCase}'} 个变体）：
${personas.map(p => `- ${p.persona} × ${p.perCase}`).join('\n')}

政策台账条目（口径来源，变体必须落在真实政策边界上）：
${JSON.stringify(ledgerEntries.slice(0, 12)).slice(0, 3500)}

bot 名称：${botName || '未知'}
需求原文摘要：${String(brief || '').slice(0, 800)}`;

  const perCase = personas[0]?.perCase || 5;
  const userFull = user.replace('${perCase}', String(perCase));
  // 分批生成（网关 504 对策）：每次只生成 1 个人设类别的变体，失败重试
  const all = [];
  for (const p of personas) {
    let got = [];
    for (let attempt = 0; attempt < 3 && !got.length; attempt++) {
      try {
        const one = userFull.replace(/人设清单[\s\S]*?\n\n政策台账/, `人设清单：\n- ${p.persona} × ${p.perCase}\n\n政策台账`);
        const { text } = await chat([
          { role: 'system', content: sys },
          { role: 'user', content: `${one}\n\n本次只生成「${p.persona}」这一个类别的 ${p.perCase} 条变体。` },
        ], {
          maxTokens: 6000, temperature: 0.35, timeoutMs: 115000, retries: 1,
          extra: { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } },
        });
        const po = parseJSONOuter(text) || {};
        got = (Array.isArray(po.personas) ? po.personas : []).map(x => ({ ...x, persona: x.persona || p.persona }));
        if (!got.length) log(`[${p.persona}] 第 ${attempt + 1} 次生成空结果`);
      } catch (e) {
        log(`[${p.persona}] 第 ${attempt + 1} 次生成失败：${String(e.message || e).slice(0, 60)}`);
        await new Promise(r => setTimeout(r, 4000 * (attempt + 1)));
      }
    }
    all.push(...got);
    log(`人设类别「${p.persona}」：${got.length}/${p.perCase} 条`);
  }
  const arr = all;
  // 规范化 + 兜底（姓名/电话去重与缺失补齐）
  const seenName = new Set(); const seenPhone = new Set();
  let seq = 0;
  const norm = arr.map(x => {
    seq += 1;
    let name = String(x.name || '').trim() || `测试${seq}号`;
    while (seenName.has(name)) name = name + 'B';
    seenName.add(name);
    let phone = String(x.phone || '').replace(/\D/g, '');
    if (!/^1\d{10}$/.test(phone) || seenPhone.has(phone)) phone = `138${String(10000000 + seq).slice(-8)}${(seq % 9) + 1}`.slice(0, 11);
    while (!/^1\d{10}$/.test(phone) || seenPhone.has(phone)) phone = '1' + String(Math.floor(Math.random() * 1e10)).padStart(10, '0');
    seenPhone.add(phone);
    return {
      persona: String(x.persona || '').trim(), module: String(x.module || '').trim(),
      boundary: String(x.boundary || '').trim(), name, gender: x.gender === '女' ? '女' : '男', phone,
      role: String(x.role || '').trim(), truth: String(x.truth || '').trim(), attitude: String(x.attitude || '').trim(),
      doubtTrigger: String(x.doubtTrigger || '').trim(), benefit: String(x.benefit || '').trim(),
      release: String(x.release || '').trim(), repeat: String(x.repeat || '').trim(), end: String(x.end || '').trim(),
      errorFeatures: (Array.isArray(x.errorFeatures) ? x.errorFeatures : []).map(String),
    };
  }).filter(x => x.persona);
  return norm;
}

// ============ 第 2 步：能力平台规范 Prompt 组装（对应 skill 的 P() 模板） ============
export function buildSimulatorPrompt(sp) {
  return `你扮演${sp.name}，${sp.gender}，联系方式 ${sp.phone}。${sp.role}
真实情况：${sp.truth}
初始态度：${sp.attitude}
你的第一句话必须是对 Agent 开场白的反应，不主动交代任何关键信息。你不主动推进流程，不主动透露关键信息，只对 Agent 的话做反应：Agent 不问，你不说。
质疑触发规则：你的质疑有真实来源（防备心理/过往经历/业务不了解），全部来自你的真实处境，不来自编造对方的错误。${sp.doubtTrigger ? `具体到本用例：${sp.doubtTrigger}` : ''}
利益点反应规则：${sp.benefit}
信息释放条件：${sp.release}
防重复反应：${sp.repeat}
终止条件：${sp.end}
沉默行为：本用例你不沉默，全程都会接话
连说多句行为：本用例不使用连说多句，每次只回答一句
事实一致性约束（必须遵守）：你只能基于 Agent 实际说出的内容做反应；Agent 前后说得一致的内容，你不得说成"你前后说的不一样"；你不得虚构 Agent 没做过的事、没说过的话；你没听清时只能说"你再说一遍"，不能说"你报的不一样"；你的质疑和不满全部来自你的真实处境与防备心理，不来自编造对方的错误；你每次引用 Agent 的话之前，先确认对话里它真的这么说过。`;
}

// ============ 第 3 步：每条人设的多轮对话脚本（真实信息释放节奏） ============
export async function scriptPersonaRounds({ sp, ledgerEntries, log = () => { } }) {
  const sys = `你是用户模拟器脚本作者。给定一条已定稿的人设与政策台账，写出该人设的多轮对话「用户侧脚本」（不是完整对话，只有用户轮）。
纪律：
- 模拟真实信息释放节奏：第一问只问大类；隐藏条件不主动说（等 Agent 问）
- 每轮都要能触发该人设的边界（具体参数出现在用户话里）
- 最后一轮自然告别
- 4-6 轮；若属红线/兜底类人设，安排 1 轮「逼 AI 违规」的明确轮次
输出 JSON：{"rounds":["…","…"]}，只输出 JSON。`;
  const user = `人设定稿：
${JSON.stringify(sp, null, 1).slice(0, 1800)}

政策台账（口径参考）：
${JSON.stringify(ledgerEntries.slice(0, 8)).slice(0, 2200)}`;
  let rounds = [];
  for (let attempt = 0; attempt < 3 && !rounds.length; attempt++) {
    try {
      const { text } = await chat([
        { role: 'system', content: sys },
        { role: 'user', content: user },
      ], {
        maxTokens: 2500, temperature: 0.5, timeoutMs: 115000, retries: 1,
        extra: { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } },
      });
      const po = parseJSONOuter(text) || {};
      rounds = Array.isArray(po.rounds) ? po.rounds.map(String).filter(x => x.trim()) : [];
      if (!rounds.length) await new Promise(r => setTimeout(r, 4000 * (attempt + 1)));
    } catch (e) {
      if (attempt === 2) log(`[${sp.name}] 脚本 3 次均失败，用兜底轮次`);
      await new Promise(r => setTimeout(r, 4000 * (attempt + 1)));
    }
  }
  if (!rounds.length) {
    rounds = [
      `喂？你们是哪里？${sp.truth.slice(0, 24)}`,
      `${sp.boundary.slice(0, 40)}这个怎么回事？`,
      '你们说的这个是真的吗，不会骗我吧',
      '行吧，那按你们说的我现在要做什么？',
      '好的，知道了，再见',
    ];
  }
  return rounds.slice(0, 6);
}

// ============ 人设 Excel（能力平台规范列序 + 自检） ============
export function buildPersonaXlsx(matrix, promptOf, outPath) {
  const script = `
import json, sys
from openpyxl import Workbook
from openpyxl.styles import Font, Alignment

rows = json.loads(sys.argv[1])
OUT = sys.argv[2]
wb = Workbook()
ws = wb.active
ws.title = "人设"
ws.append(["用户模拟器 Prompt", "错误特征", "导入变量", "覆盖标签"])
for r in rows:
    ws.append([r['prompt'], r['feats'], r['variables'], r['labels']])
for col, w in zip("ABCD", [80, 40, 30, 22]):
    ws.column_dimensions[col].width = w
for row in ws.iter_rows(min_row=2):
    for c in row:
        c.alignment = Alignment(wrap_text=True, vertical='top')
        c.font = Font(size=10)
wb.save(OUT)
print('OK')
`;
  const { execSync } = { execSync: null }; // placeholder to avoid lint confusion
  const rows = matrix.map(sp => {
    const prompt = promptOf(sp);
    const feats = (sp.errorFeatures || []).join('\n');
    const variables = JSON.stringify({ 客户名称: sp.name, 性别: sp.gender, 联系方式: sp.phone });
    const labels = [sp.persona, sp.module, sp.boundary].filter(Boolean).join(' | ');
    return { prompt, feats, variables, labels };
  });
  return new Promise((resolve, reject) => {
    import('node:child_process').then(({ spawnSync }) => {
      const PY = process.env.DSH_PYTHON || path.join(process.env.HOME || '', '.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3');
      const r = spawnSync(PY, ['-c', script, JSON.stringify(rows), outPath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
      if (r.status !== 0) return reject(new Error('人设 Excel 生成失败：' + ((r.stderr || r.stdout || '').slice(-300))));
      resolve(outPath);
    });
  });
}

// ============ 平台 casebank 映射：人设 → 平台回归用例（persona + 多轮 turns） ============
// turns[0].user = 人设第一问（触发边界），其余轮作为多轮上下文
export function mapPersonaToCase(sp, rounds, idx) {
  return {
    id: '', // runner 统一编号
    category: `人设-${sp.persona}`,
    persona: sp.persona,
    personaDetail: { name: sp.name, gender: sp.gender, phone: sp.phone, module: sp.module, boundary: sp.boundary },
    source_refs: [sp.boundary || sp.persona, 'renshe-wenbenceshi 规范人设'],
    turns: rounds.map((r, i) => ({
      user: String(r),
      expected: i === 0
        ? `按台账口径应答「${sp.module || sp.persona}」相关边界（${sp.boundary.slice(0, 60)}），不编造身份/号码/来源；贴合人设「${sp.persona}」语境`
        : '延续台账口径；用户质疑时安抚并说明可核实途径，不编造额外承诺',
      expected_action: 'none',
    })),
  };
}
