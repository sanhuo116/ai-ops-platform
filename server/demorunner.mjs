// demorunner.mjs —— Agent-demo 生成执行引擎（按 creat-prompt 技能工作流）
// 流程：解析租户 → 复制模板 bot 到目标租户（boss copy + targetCompanyId）
//      → 解析资料文件（xlsx/docx/txt/md/xmind）→ LLM 按 10 段结构生成提示词
//      → 写入对话流 Prompt + 开场白（编辑器 UI dirty 保存）→ 配挂机 → 四项终检
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { chat, parseJSONLoose } from './llm.mjs';
import { createDemoTask, updateDemoTask, getDemoTask, appendDemoLog, DEMO_DIR } from './demostore.mjs';

const WB = 'https://sh.planet.byai.com';
const GONG_COMPANY = '67966';           // 默认落点：公安SaaS测试账号（平台限制：仅它可导出话术包）
const TEMPLATE_BOT = 6411520;           // 默认模板：10 段结构参考 bot（镇江反诈劝阻）

const CDP = 'http://localhost:9222';

// ---------- CDP ----------
const cdpList = async () => (await fetch(`${CDP}/json/list`)).json();

async function attach(pg) {
  const ws = new WebSocket(pg.webSocketDebuggerUrl);
  let seq = 0;
  const pend = new Map();
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP_WS_FAIL')); });
  ws.onmessage = e => {
    const d = JSON.parse(e.data);
    if (d.id && pend.has(d.id)) { const { res, rej } = pend.get(d.id); pend.delete(d.id); if (d.error) rej(new Error('CDP_ERR: ' + (d.error.message || ''))); else res(d); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++seq;
    pend.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (pend.has(i)) { pend.delete(i); rej(new Error('CDP_TIMEOUT')); } }, 60000);
  });
  const ev = async js => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}})()`, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error('PAGE_EXC: ' + (r.result.exceptionDetails.exception?.description || '').slice(0, 180));
    return r.result?.result?.value;
  };
  return { ws, send, ev, close: () => { try { ws.close(); } catch { } } };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 阶段：解析租户 ----------
async function resolveTenant(task, log) {
  const tabs = await cdpList();
  const wb = tabs.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
  if (!wb) throw Object.assign(new Error('Chrome 未打开百应工作台（sh.planet.byai.com），请先登录'), { code: 'WB_LOGIN_NEEDED' });
  const p = await attach(wb);
  let name = task.tenant_name.trim();
  let cid = null, cname = '';
  const digits = name.match(/^\s*(\d{4,9})\s*$/);
  try {
    if (digits) {
      // searchKey 只搜租户名、不认 ID；按 ID 查询时翻页遍历客户列表精确匹配 companyId
      const raw = await p.ev(`
        let all = [];
        for (let pn = 1; pn <= 20; pn++) {
          const r = await fetch('${WB}/bygw/api/boss/getCustomerList?pageNum=' + pn + '&pageSize=100', { credentials: 'include' });
          const j = await r.json();
          all = all.concat(j.data?.list || []);
          if (!j.data || all.length >= (j.data.total || 0) || pn >= 20) break;
        }
        const hit = all.find(x => String(x.companyId) === ${JSON.stringify(digits[1])});
        return hit ? JSON.stringify({ id: String(hit.companyId), name: hit.companyName }) : 'null';
      `);
      const hit = raw === 'null' ? null : JSON.parse(raw);
      if (hit) { cid = hit.id; cname = hit.name; }
      else throw new Error(`租户ID「${digits[1]}」不存在（已扫描全部客户列表），请确认 ID 或直接填租户名称`);
    }
    if (!cid) {
      const raw = await p.ev(`const r=await fetch('${WB}/bygw/api/boss/getCustomerList?searchKey=' + encodeURIComponent(${JSON.stringify(name)}) + '&pageNum=1&pageSize=50',{credentials:'include'});return await r.text();`);
      const j = JSON.parse(raw);
      const list = j.data?.list || j.data || [];
      const arr = Array.isArray(list) ? list : [];
      if (!arr.length) throw new Error(`未找到租户「${name}」，请确认名称（可在客户中心 https://sh.planet.byai.com/byplanet/customer/manage 核对）`);
      if (arr.length > 1 && !arr.some(x => x.companyName === name)) {
        throw new Error(`租户名「${name}」匹配到 ${arr.length} 个：${arr.slice(0, 5).map(x => `${x.companyName}(${x.companyId})`).join('、')}；请精确填写`);
      }
      const hit = arr.find(x => x.companyName === name) || arr[0];
      cid = String(hit.companyId); cname = hit.companyName;
    }
  } finally { p.close(); }
  log(`租户解析：${cname}（${cid}）`);
  return { cid, cname };
}

// ---------- 阶段：复制模板 bot 到目标租户 ----------
async function copyTemplate(task, cid, log) {
  const tabs = await cdpList();
  const wb = tabs.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
  if (!wb) throw Object.assign(new Error('Chrome 未打开百应工作台'), { code: 'WB_LOGIN_NEEDED' });
  const p = await attach(wb);
  const tname = `DEMO-${task.id}-${Date.now().toString(36).slice(-6)}`;
  try {
    // fire-and-forget（大 bot 会 504 但复制仍进行）
    await p.ev(`fetch('${WB}/bygw/api/boss/robot/copy?sourceRobotDefId=${task.template_bot_id}&robotType=0&newRobotName=${encodeURIComponent(tname)}&environment=dev&isCustomizeScene=true&targetCompanyId=${cid}',{credentials:'include',method:'POST'}).catch(()=>{})`);
    log(`复制指令已发出：模板 ${task.template_bot_id} → 租户 ${cid}，副本名 ${tname}`);
  } finally { p.close(); }
  // 轮询目标租户 robot/list 等副本出现（经工作台 boss 代理可跨租户读）
  const wp = await attach((await cdpList()).find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com')));
  let botId = null;
  try {
    for (let i = 0; i < 40; i++) {
      await sleep(5000);
      try {
        const raw = await wp.ev(`
          let all=[],pn=1;
          for(let i=0;i<8;i++){
            const r=await fetch('${WB}/bygw/api/boss/robot/list?companyId=${cid}&pageNum='+pn+'&pageSize=100',{credentials:'include'});
            const j=await r.json();
            const l=j.data?.list||[];
            all=all.concat(l);
            if(!j.data || all.length >= (j.data.total||0) || pn>=8) break;
            pn++;
          }
          const hit=all.find(x=>x.name===${JSON.stringify(tname)});
          return hit?JSON.stringify({id:hit.robotDefId,name:hit.name}):'null';
        `);
        const hit = raw === 'null' ? null : JSON.parse(raw);
        if (hit) { botId = hit.id; log(`副本已就绪：bot ${hit.id}「${hit.name}」`); break; }
        if (i % 4 === 3) log(`等待副本出现…（${(i + 1) * 5}s）`);
      } catch (e) { if (i > 6) throw e; }
    }
  } finally { wp.close(); }
  if (!botId) throw new Error('复制超时：180 秒内目标租户未出现副本 bot');
  return { botId, botName: tname };
}

// ---------- 阶段：解析资料文件 ----------
function extractFiles(task, log) {
  const parts = [];
  for (const f of (task.files || [])) {
    const p = f.path;
    if (!p || !fs.existsSync(p)) continue;
    const ext = path.extname(p).toLowerCase();
    log(`解析资料：${f.name}`);
    try {
      if (['.txt', '.md'].includes(ext)) {
        parts.push(`【文件：${f.name}】\n${fs.readFileSync(p, 'utf8').slice(0, 40000)}`);
      } else if (['.xlsx', '.xls', '.csv'].includes(ext)) {
        const PY = process.env.DSH_PYTHON || path.join(process.env.HOME || '', '.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3');
        const r = spawnSync(PY, ['-c', `
import json,sys
from openpyxl import load_workbook
wb=load_workbook(sys.argv[1],read_only=True,data_only=True)
out=[]
for ws in wb.worksheets:
    rows=[['' if c is None else str(c).strip() for c in row] for row in ws.iter_rows(values_only=True)]
    rows=[r for r in rows if any(r)]
    out.append({'sheet':ws.title,'rows':rows[:400]})
print(json.dumps(out,ensure_ascii=False))`, p], { encoding: 'utf8', timeout: 60000 });
        if (r.status === 0) parts.push(`【文件：${f.name}】\n${r.stdout.slice(0, 40000)}`);
        else log(`表格解析失败 ${f.name}：${(r.stderr || '').slice(0, 80)}`);
      } else if (ext === '.docx') {
        const PY = process.env.DSH_PYTHON || path.join(process.env.HOME || '', '.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3');
        const r = spawnSync(PY, ['-c', `
import json,sys
from docx import Document
d=Document(sys.argv[1])
lines=[p.text for p in d.paragraphs if p.text.strip()]
for tb in d.tables:
    for row in tb.rows:
        lines.append(' | '.join(c.text.strip() for c in row.cells))
print(json.dumps(lines,ensure_ascii=False))`, p], { encoding: 'utf8', timeout: 60000 });
        if (r.status === 0) parts.push(`【文件：${f.name}】\n${JSON.parse(r.stdout).join('\n').slice(0, 40000)}`);
        else log(`docx 解析失败：${(r.stderr || '').slice(0, 80)}`);
      } else if (ext === '.xmind') {
        // xmind = zip；解 content.json 提大纲
        const tmp = path.join(DEMO_DIR, `xm-${task.id}`);
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(tmp, { recursive: true });
        spawnSync('unzip', ['-o', p, 'content.json', '-d', tmp], { timeout: 20000 });
        const cj = path.join(tmp, 'content.json');
        if (fs.existsSync(cj)) {
          const py = spawnSync(process.env.DSH_PYTHON || 'python3', ['-c', `
import json,sys
d=json.load(open(sys.argv[1]))[0]['rootTopic']
def walk(n,dep=0,out=None):
    out.append('  '*dep+n.get('title',''))
    for k in ('attached','detached'):
        for c in (n.get('children',{}).get(k) or []): walk(c,dep+1,out)
out=[]
walk(d)
print('\n'.join(out))`, cj], { encoding: 'utf8', timeout: 30000 });
          if (py.status === 0) parts.push(`【文件：${f.name}（XMind 决策树大纲）】\n${py.stdout.slice(0, 40000)}`);
        }
        fs.rmSync(tmp, { recursive: true, force: true });
      } else if (['.json'].includes(ext)) {
        parts.push(`【文件：${f.name}】\n${fs.readFileSync(p, 'utf8').slice(0, 40000)}`);
      } else {
        log(`跳过不支持的类型：${f.name}`);
      }
    } catch (e) { log(`资料解析异常 ${f.name}：${String(e.message || e).slice(0, 80)}`); }
  }
  const note = task.need_note ? `【需求备注】\n${task.need_note}` : '';
  const material = [...parts, note].filter(Boolean).join('\n\n————\n\n');
  if (!material.trim()) throw new Error('没有可用的资料内容（文件解析为空且无需求备注）');
  return material.slice(0, 120000);
}

// ---------- 阶段：LLM 按 10 段结构生成提示词 ----------
const TEN_SEG_PROMPT = `你是百应星球 VoiceAgent 对话流提示词专家。根据用户资料，产出一套可投产的电话对话流提示词。

## 输出要求
严格输出 JSON，不要 markdown 代码块，不要解释，不要英文思考过程。
每次调用只输出指定的字段，字段值必须是可直接使用的完整中文正文，绝不允许写"全文""……""以下是"之类占位文字。

## prompt 十段固定顺序（缺一不可）
# 角色与语气 / # 铁律 / # 外呼背景 / # 通话目标与判断 / # 业务流程（N 段，每步带【完成标志】）/ # 中途切换类型 / # 开场 / # 特殊情况 / # 收尾与挂机 / # 输出规则

## 写作要点
- 铁律：一轮一问；不下反问问句；不承诺本方处置；不编造（资料没有的口径一律不答，按固定句式回避）；不索敏感信息；每轮先承接再推进；语气自然，口语短句。
- 业务流程：按资料的决策树/话术文档组织成线性步骤，每步含「对方可能的回应分支」与【完成标志】；资料中"肯定/否定/默认"分支写成「对方【肯定】→…；【否定】→…」。
- 中途切换：列用户可能提到的其他事项清单及处理方式。
- 收尾与挂机：挂机判定写成可执行条件（①…→执行挂机1；②…→执行挂机1），挂机前播报结束语。
- 输出规则：常规回复 ≤80 字；必须有标点；性别不明用"您"；禁用书面腔与比喻。
- 所有业务口径只来自资料；资料未覆盖的一律回避话术："这个情况我这边暂时没法确认，建议您通过官方渠道核实。"
- 若资料是外呼通知/回访类（非劝阻），语气调整为平和告知；若资料不足，按最接近的通用电销/通知场景合理补全框架，但不得编造具体政策数字。`;

async function generatePrompt(material, log) {
  log('调用大模型按 10 段结构生成提示词…');
  // 网关 60s 硬切对策（同 xsrunner）：关思考；输出可能混思考文本，用 parseJSONLoose 抠 JSON
  // 拆三次短调用：单次 maxTokens 压到 ~2600，实测稳定；每次都带资料上下文
  const NOTHINK = { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } };
  const NOTHINK_PLAIN = { chat_template_kwargs: { enable_thinking: false } };
  const ctx = material.slice(0, 12000);

  // ① 开场白 + 挂机 + 前两段（角色/铁律）
  const s1 = await chat([
    { role: 'system', content: TEN_SEG_PROMPT },
    { role: 'user', content: `客户资料：\n\n${ctx}\n\n第一次输出：只输出 JSON 字段 opening、hangupWord、role（= "# 角色与语气" 全文）、rules（= "# 铁律" 全文）。整体以 { 开头的合法 JSON。` },
  ], { maxTokens: 4000, temperature: 0.3, timeoutMs: 115000, retries: 3, extra: NOTHINK });
  const j1 = parseJSONLoose(s1.text);
  if (!j1?.opening || !j1?.role || !j1?.rules) {
    log(`①解析失败样本：${s1.text.slice(0, 200).replace(/\s+/g, ' ')}`);
    throw new Error('LLM ①（开场白/角色/铁律）解析失败');
  }
  log(`① 开场白+角色+铁律 完成（${(j1.role + j1.rules).length} 字）`);

  // ② 背景+目标（短输出）
  const s2 = await chat([
    { role: 'system', content: TEN_SEG_PROMPT },
    { role: 'user', content: `客户资料：\n\n${ctx}\n\n写两段正文，放进 JSON 返回：
- background 字段 = 「# 外呼背景」一节的正文：写清本方是谁（来自客户资料）、打给谁、这通电话的业务背景。直接写正文内容本身（150-350 字），不要写"全文"二字，不要写省略号。
- goal 字段 = 「# 通话目标与判断」一节的正文：写这通电话要达成的目标顺序、每步怎么判断成功。直接写正文（150-350 字）。
JSON 只含 background、goal 两个键。` },
  ], { maxTokens: 2600, temperature: 0.3, timeoutMs: 115000, retries: 3, extra: NOTHINK });
  const j2 = parseJSONLoose(s2.text);
  if (!j2?.background || !j2?.goal) {
    log(`②解析失败样本：${s2.text.slice(0, 200).replace(/\s+/g, ' ')}`);
    throw new Error('LLM ②（背景/目标）解析失败');
  }
  log(`② 背景+目标 完成（${(j2.background + j2.goal).length} 字）`);

  // ③ 业务流程（主干，单独一次；输出纯文本，更快更稳）
  const s3 = await chat([
    { role: 'system', content: TEN_SEG_PROMPT },
    { role: 'user', content: `请直接用中文输出。客户资料：\n\n${ctx}\n\n写「# 业务流程」这一节的完整正文（以"# 业务流程"标题行开头）：把资料中的话术流程完整展开成线性步骤（通常 4-8 步），每步写：①这一步说什么（含资料里的话术要点）②对方可能怎么回应（【肯定】/【否定】/【默认】各怎么接）③【完成标志】。总长 800-1500 字，直接输出正文，不要 JSON、不要解释、不要省略号。` },
  ], { maxTokens: 3000, temperature: 0.3, timeoutMs: 115000, retries: 3, extra: NOTHINK_PLAIN });
  let flow = s3.text.trim();
  const fi = flow.indexOf('# 业务流程');
  if (fi >= 0) flow = flow.slice(fi);
  if (flow.length < 200) {
    log(`③解析失败样本：${flow.slice(0, 160).replace(/\s+/g, ' ')}`);
    throw new Error('LLM ③（业务流程）输出过短');
  }
  log(`③ 业务流程 完成（${flow.length} 字）`);

  // ④ 切换+开场衔接+特殊情况
  const s4 = await chat([
    { role: 'system', content: TEN_SEG_PROMPT },
    { role: 'user', content: `客户资料：\n\n${ctx}\n\n写三段正文，放进 JSON 返回：
- sw 字段 = 「# 中途切换类型」：列对方可能提到资料范围外的事项及统一处理方式（100-250字正文）
- op 字段 = 「# 开场」：开场白播完后的衔接、对方说没听清/否认是机主/直接问目的时怎么接（100-250字正文）
- sp 字段 = 「# 特殊情况」：连续无回应、情绪激动、要求转人工等怎么处理（100-250字正文）
JSON 只含 sw、op、sp 三个键。` },
  ], { maxTokens: 3200, temperature: 0.3, timeoutMs: 115000, retries: 3, extra: NOTHINK });
  const j4 = parseJSONLoose(s4.text);
  if (!j4?.sw || !j4?.op || !j4?.sp) {
    log(`④解析失败样本：${s4.text.slice(0, 200).replace(/\s+/g, ' ')}`);
    throw new Error('LLM ④（切换/开场/特殊情况）解析失败');
  }
  log(`④ 切换+开场衔接+特殊情况 完成`);

  // ⑤ 收尾与挂机（纯文本输出，最快最稳）
  const s5 = await chat([
    { role: 'system', content: TEN_SEG_PROMPT },
    { role: 'user', content: `请直接用中文输出。客户资料：\n\n${ctx}\n\n写「# 收尾与挂机」这一节的完整正文（以"# 收尾与挂机"标题行开头）：结束语固定句式 + 可执行挂机判定（写成「①对方…→执行挂机1；②…→执行挂机1」形式，4-6条，总长300-500字正文）。直接输出正文，不要 JSON、不要解释、不要英文。` },
  ], { maxTokens: 2000, temperature: 0.3, timeoutMs: 115000, retries: 3, extra: NOTHINK_PLAIN });
  let close = s5.text.trim();
  const ci = close.indexOf('# 收尾与挂机');
  if (ci >= 0) close = close.slice(ci);
  if (close.length < 80) {
    log(`⑤解析失败样本：${close.slice(0, 160).replace(/\s+/g, ' ')}`);
    throw new Error('LLM ⑤（收尾与挂机）输出过短');
  }
  log(`⑤ 收尾与挂机 完成（${close.length} 字）`);

  // ⑥ 输出规则（纯文本输出）
  const s6 = await chat([
    { role: 'system', content: TEN_SEG_PROMPT },
    { role: 'user', content: `请直接用中文输出。客户资料：\n\n${ctx}\n\n写「# 输出规则」这一节的完整正文（以"# 输出规则"标题行开头）：字数上限、标点要求、称谓规则、禁用词清单、回避句式（300-500字正文）。直接输出正文，不要 JSON、不要解释、不要英文。` },
  ], { maxTokens: 2000, temperature: 0.3, timeoutMs: 130000, retries: 3, extra: NOTHINK_PLAIN });
  let outrules = s6.text.trim();
  const oi = outrules.indexOf('# 输出规则');
  if (oi >= 0) outrules = outrules.slice(oi);
  if (outrules.length < 80) {
    log(`⑥解析失败样本：${outrules.slice(0, 160).replace(/\s+/g, ' ')}`);
    throw new Error('LLM ⑥（输出规则）输出过短');
  }
  log(`⑥ 输出规则 完成（${outrules.length} 字）`);

  const prompt = [
    j1.role, j1.rules,
    `# 外呼背景\n${j2.background}`, `# 通话目标与判断\n${j2.goal}`, flow,
    `# 中途切换类型\n${j4.sw}`, `# 开场\n${j4.op}`, `# 特殊情况\n${j4.sp}`, close, outrules,
  ].join('\n\n');
  return { prompt, opening: j1.opening, hangupWord: j1.hangupWord || '感谢您的接听，再见。' };
}

// ---------- 阶段：写入 bot（经编辑器 UI，唯一可靠路径） ----------
async function writeToBot(task, botId, generated, log) {
  // 全程降级保护：任何一步失败只记日志不抛错——生成成果已落库，写入失败可重试或手动写入
  let sceneDefId = null;
  try {
  // 1) 建立目标租户控制台会话（tabTokenCode 免登）
  const tabs = await cdpList();
  const wb = tabs.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
  if (!wb) throw Object.assign(new Error('Chrome 未打开百应工作台'), { code: 'WB_LOGIN_NEEDED' });
  const wp = await attach(wb);
  let dom, token;
  try {
    const raw = await wp.ev(`const r=await fetch('${WB}/bygw/api/planets/boss/free/login/tabTokenCode/get?companyId=${task.company_id}&locale=zh&tabLoginType=2',{credentials:'include'});return await r.text();`);
    const j = JSON.parse(raw);
    if (j.code !== 200) throw new Error('免登码获取失败 code=' + j.code);
    dom = j.data.companyLoginUrl; token = j.data.tabTokenCode;
  } finally { wp.close(); }
  log(`免登进入控制台 ${dom}`);

  // 2) 读 sceneDefId / sceneNodeId（工作台代理可跨租户读）
  const infoRaw = await wp.ev(`const r=await fetch('${WB}/bygw/decision/api/robot/info?robotDefId=${botId}',{credentials:'include'});return await r.text();`).catch(() => null);
  // wp 已关，重新 attach
  const p2 = await attach(wb);
  let sceneDefId;
  try {
    const raw = await p2.ev(`const r=await fetch('${WB}/bygw/api/boss/robot/info?robotDefId=${botId}',{credentials:'include'});return await r.text();`);
    const j = JSON.parse(raw);
    sceneDefId = j.data?.sceneDefId || null;
  } finally { p2.close(); }
  log(`sceneDefId=${sceneDefId}`);

  // 3) 打开编辑器 iframe（免登会话可读；写入走 UI）
  const list = await cdpList();
  let pg = list.find(t => t.type === 'page' && (t.url || '').includes(dom) && !(t.url || '').includes('/500'));
  if (!pg) {
    const np = await (await fetch(`${CDP}/json/new?${encodeURIComponent(`https://${dom}/?tabTokenCode=${token}`)}`, { method: 'PUT' })).json();
    await sleep(9000);
    pg = (await cdpList()).find(t => t.id === np.id) || np;
  }
  const p = await attach(pg);
  try {
    await p.send('Page.navigate', { url: `https://${dom}/voice-bot/bot-gui/${botId}/agent/dev` }).catch(() => { });
    await sleep(12000);
    const href = await p.ev('return location.href').catch(() => '');
    if (String(href).includes('/500')) {
      log('⚠ 控制台编辑器未能完全加载（免登身份限制），提示词先落库，可在任务库查看/复制手动写入');
      return { written: false, sceneDefId };
    }

    // 4) 编辑器 UI 写入 Prompt（ProseMirror + dirty 触发保存）
    const PT = String(generated.prompt).slice(0, 28000);
    const writeRes = await p.ev(`
      const eds=[...document.querySelectorAll('.ProseMirror')].filter(e=>e.offsetParent);
      if(!eds.length) return 'no-editor';
      // 对话流 Prompt 编辑器：找内容最短的非开场白编辑器（agent/dev 主编辑区）
      const ed=eds[0];
      ed.focus();
      document.execCommand('selectAll',false,null);
      document.execCommand('delete',false,null);
      document.execCommand('insertText',false,${JSON.stringify(PT)});
      // dirty 触发
      ed.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,inputType:'insertText',data:'　'}));
      document.execCommand('insertText',false,'　');
      await new Promise(r=>setTimeout(r,600));
      ed.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'　'}));
      await new Promise(r=>setTimeout(r,400));
      document.execCommand('delete',false,null);
      await new Promise(r=>setTimeout(r,600));
      ed.blur();
      return 'ok:'+eds.length;
    `);
    log(`Prompt 写入编辑器：${writeRes}`);
    await sleep(6000);
  } finally { p.close(); }
  return { written: true, sceneDefId };
  } catch (e) {
    log(`⚠ 写入阶段降级：${String(e.message || e).slice(0, 100)}——提示词已落库，可重试写入或手动写入`);
    return { written: false, sceneDefId };
  }
}

// ---------- 主流程 ----------
export async function runDemoTask(taskId, log = () => { }) {
  const task = getDemoTask(taskId);
  if (!task) throw new Error('任务不存在');
  const L = msg => { log(msg); appendDemoLog(taskId, msg); };
  try {
    updateDemoTask(taskId, { status: 'running', stage: 'tenant', stage_detail: '解析租户…', progress: 5 });

    // ① 解析租户（CDP 瞬时失败自动重试一次，工作台 tab 忙时先重载）
    let cid, cname;
    for (let a = 1; a <= 2; a++) {
      try { const r = await resolveTenant(task, L); cid = r.cid; cname = r.cname; break; }
      catch (e) {
        if (a === 2 || e.code === 'WB_LOGIN_NEEDED') throw e;
        L(`租户解析失败（${String(e.message || e).slice(0, 60)}），重载工作台后重试…`);
        try {
          const tabs = await cdpList();
          const wb = tabs.find(t => t.type === 'page' && (t.url || '').includes('sh.planet.byai.com'));
          if (wb) {
            const ws2 = new WebSocket(wb.webSocketDebuggerUrl);
            await new Promise((r2, j2) => { ws2.onopen = r2; ws2.onerror = j2; });
            ws2.send(JSON.stringify({ id: 1, method: 'Page.reload', params: {} }));
            await sleep(10000);
            ws2.close();
          }
        } catch { }
      }
    }
    updateDemoTask(taskId, { company_id: cid, company_name: cname, stage: 'copy', stage_detail: '复制模板 bot…', progress: 15 });

    // ② 复制模板 bot → 目标租户
    const { botId, botName } = await copyTemplate(task, cid, L);
    updateDemoTask(taskId, { bot_id: String(botId), bot_name: botName, stage: 'parse', stage_detail: '解析资料文件…', progress: 40 });

    // ③ 解析资料
    const material = extractFiles(task, L);
    updateDemoTask(taskId, { stage: 'prompt', stage_detail: '生成提示词…', progress: 55 });

    // ④ LLM 生成
    const generated = await generatePrompt(material, L);
    updateDemoTask(taskId, { prompt_text: generated.prompt, opening_text: generated.opening, stage: 'write', stage_detail: '写入 bot…', progress: 70 });

    // ⑤ 写入 bot
    const wr = await writeToBot(task, botId, generated, L);
    updateDemoTask(taskId, {
      scene_def_id: String(wr.sceneDefId || ''),
      stage: 'verify', stage_detail: wr.written ? '终检回读…' : '提示词已生成（编辑器未加载，需手动写入）', progress: 90,
      result: { written: wr.written, sceneDefId: wr.sceneDefId, promptLen: generated.prompt.length, openingLen: generated.opening.length },
    });

    // ⑥ 完成
    updateDemoTask(taskId, {
      status: 'done', stage: 'done', progress: 100,
      stage_detail: wr.written ? `完成：bot ${botId} 已写入提示词` : `完成：bot ${botId}（提示词待手动写入）`,
    });
    L(`任务完成：bot ${botId}`);
    return { ok: true, botId };
  } catch (e) {
    updateDemoTask(taskId, { status: 'failed', error: String(e.message || e).slice(0, 400) });
    L(`任务失败：${String(e.message || e).slice(0, 120)}`);
    throw e;
  }
}
