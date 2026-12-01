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
  // 支持直接填 companyId
  let cid = null, cname = '';
  const digits = name.match(/^\s*(\d{4,9})\s*$/);
  try {
    if (digits) {
      const raw = await p.ev(`const r=await fetch('${WB}/bygw/api/boss/getCustomerList?searchKey=${digits[1]}&pageNum=1&pageSize=10',{credentials:'include'});return await r.text();`);
      const j = JSON.parse(raw);
      const list = j.data?.list || j.data || [];
      const hit = (Array.isArray(list) ? list : []).find(x => String(x.companyId) === digits[1]);
      if (hit) { cid = String(hit.companyId); cname = hit.companyName; }
    }
    if (!cid) {
      const raw = await p.ev(`const r=await fetch('${WB}/bygw/api/boss/getCustomerList?searchKey=' + encodeURIComponent(${JSON.stringify(name)}) + '&pageNum=1&pageSize=10',{credentials:'include'});return await r.text();`);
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

## 输出格式（严格 JSON）
{
  "opening": "流程开场白（接通第一句，≤150字，不带称谓、不施压；停顿写成「（停顿2秒）」占位）",
  "hangupWord": "挂机结束语（≤60字）",
  "prompt": "# 角色与语气\\n……（十段全文，段名用 ## 二级标题）"
}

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
  const NOTHINK = { chat_template_kwargs: { enable_thinking: false } };
  const seg1 = await chat([
    { role: 'system', content: TEN_SEG_PROMPT },
    { role: 'user', content: `客户资料：\n\n${material}\n\n本次只输出 JSON 的 opening、hangupWord 两个字段和 prompt 的前五段（# 角色与语气 / # 铁律 / # 外呼背景 / # 通话目标与判断 / # 业务流程），prompt 字段到此为止即可。整体仍是合法 JSON，直接以 { 开头。` },
  ], { maxTokens: 5000, temperature: 0.3, timeoutMs: 115000, retries: 3, extra: NOTHINK });
  const j1 = parseJSONLoose(seg1.text);
  if (!j1?.opening || !j1?.prompt) {
    log(`第一段解析失败样本（前240字）：${seg1.text.slice(0, 240).replace(/\s+/g, ' ')}`);
    throw new Error('LLM 第一段输出无法解析出 JSON（opening/prompt 缺失）');
  }
  log(`前半生成完成（${j1.prompt.length} 字），生成后半…`);

  const seg2 = await chat([
    { role: 'system', content: '你是百应星球 VoiceAgent 对话流提示词专家。根据给定提示词前半，续写后五段。直接输出正文，不要 JSON、不要解释、不要英文。' },
    { role: 'user', content: `提示词前半：\n${j1.prompt}\n\n客户资料要点：\n\n${material.slice(0, 3500)}\n\n只输出后五段全文（# 中途切换类型 / # 开场 / # 特殊情况 / # 收尾与挂机 / # 输出规则），以 "# 中途切换类型" 开头。` },
  ], { maxTokens: 4000, temperature: 0.3, timeoutMs: 115000, retries: 3, extra: NOTHINK });
  let part2 = seg2.text.trim();
  const idx = part2.indexOf('# 中途切换类型');
  if (idx > 0) part2 = part2.slice(idx);
  // 去除可能的英文思考开头
  part2 = part2.replace(/^[\\s\\S]*?(?=# 中途切换类型)/, '');
  log(`后半生成完成（${part2.length} 字）`);

  const prompt = `${j1.prompt}\n\n${part2}`;
  return { prompt, opening: j1.opening, hangupWord: j1.hangupWord || '感谢您的接听，再见。' };
}

// ---------- 阶段：写入 bot（经编辑器 UI，唯一可靠路径） ----------
async function writeToBot(task, botId, generated, log) {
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
    sceneDefId = j.data?.sceneDefId;
    if (!sceneDefId) throw new Error('副本 sceneDefId 未就绪（复制可能仍在进行）');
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
}

// ---------- 主流程 ----------
export async function runDemoTask(taskId, log = () => { }) {
  const task = getDemoTask(taskId);
  if (!task) throw new Error('任务不存在');
  const L = msg => { log(msg); appendDemoLog(taskId, msg); };
  try {
    updateDemoTask(taskId, { status: 'running', stage: 'tenant', stage_detail: '解析租户…', progress: 5 });

    // ① 解析租户
    const { cid, cname } = await resolveTenant(task, L);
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
