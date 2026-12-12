// aoreports.mjs —— AO 任务优化报告：平台自动生成 DOCX + 手工上传/下载/删除
// 存储：data/ao-tasks/<id>/reports/<rid>.docx（或原样扩展名），清单内嵌 review-v0.json 同级的 reports.json
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pythonBin } from './skillpaths.mjs';

import { AO_DIR } from './aorunner.mjs';

const PY = pythonBin();
const reportsDir = id => path.join(AO_DIR, id, 'reports');
const listFile = id => path.join(reportsDir(id), 'reports.json');

function readList(id) {
  try { return JSON.parse(fs.readFileSync(listFile(id), 'utf8')); } catch { return []; }
}
function writeList(id, rows) {
  fs.mkdirSync(reportsDir(id), { recursive: true });
  fs.writeFileSync(listFile(id), JSON.stringify(rows, null, 1));
}

export function listAoReports(taskId) {
  return readList(taskId);
}

// 手工上传：file 已落盘到 reportsDir，生成清单项（rid 用文件名去重）
export function addAoReport(taskId, { storedName, origName, size, source = 'manual', note = '' }) {
  const rows = readList(taskId);
  const existing=rows.find(r=>r.file===storedName);
  if(existing){Object.assign(existing,{name:origName,size,source,note,uploaded_at:new Date().toISOString()});writeList(taskId,rows);return existing;}
  const rid = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  rows.push({ id: rid, file: storedName, name: origName, size, source, note, uploaded_at: new Date().toISOString() });
  writeList(taskId, rows);
  return rows[rows.length - 1];
}

export function getAoReport(taskId, rid) {
  return readList(taskId).find(r => r.id === rid) || null;
}

export function deleteAoReport(taskId, rid) {
  const rows = readList(taskId);
  const r = rows.find(x => x.id === rid);
  if (!r) return false;
  try { fs.unlinkSync(path.join(reportsDir(taskId), r.file)); } catch { }
  writeList(taskId, rows.filter(x => x.id !== rid));
  return true;
}

// 平台自动生成标准 DOCX 优化报告（python-docx）：任务信息 + 台账 + 测试集 + 跑测结果 + 逐案归因
export function generateAoReport(taskId, task) {
  const dir = path.join(AO_DIR, taskId);
  const rd = reportsDir(taskId);
  fs.mkdirSync(rd, { recursive: true });
  const load = (p, dflt) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return dflt; } };
  const review = load(path.join(dir, 'review-latest.json'), load(path.join(dir, 'review-v0.json'), {}));
  const ledger = load(path.join(AO_DIR, task.params?.collectionRoot || taskId, 'evidence', 'policy-ledger.json'), { entries: [] });
  const bank = load(path.join(dir, 'casebank.json'), []);
  const stat = review.stat || {};
  const results = review.results || [];
  const stageDetail = task.stage_detail || '';
  const botLabel = task.bot_name ? `${task.bot_name}（bot ${task.bot_id}）` : `bot ${task.bot_id}`;

  const script = `
import json, sys
from docx import Document
from docx.shared import Pt, RGBColor, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH

info, review, ledger, bank = json.loads(sys.argv[1]), json.loads(sys.argv[2]), json.loads(sys.argv[3]), json.loads(sys.argv[4])
OUT = sys.argv[5]

doc = Document()
style = doc.styles['Normal']
style.font.name = 'PingFang SC'
style.font.size = Pt(10.5)
style.element.rPr.rFonts.set(__import__('docx.oxml.ns', fromlist=['qn']).qn('w:eastAsia'), 'PingFang SC')

h = doc.add_heading('Agent 自动优化报告', level=0)
doc.add_paragraph(info['botLabel']).bold = True
meta = doc.add_table(rows=0, cols=2)
meta.style = 'Light Grid Accent 1'
for k, v in [('任务ID', info['taskId']), ('任务名', info['name']), ('模式', '已外呼' if info['mode']=='called' else '未外呼（draft）'),
             ('状态', info['status']), ('完成时间', info['finishedAt']), ('测试集', f"{info['cases']} 案")]:
    row = meta.add_row().cells
    row[0].text, row[1].text = k, str(v)

doc.add_heading('一、优化结果总览', level=1)
doc.add_paragraph(info['note'])
doc.add_paragraph('来源 Bot：'+str(info['sourceBotId'])+'；测试副本：'+str(info['targetBotId'])+'；用例集合版本：'+str(info['collectionVersion']))
for r0 in review.get('rounds',[]):
    doc.add_paragraph('v'+str(r0['round'])+' 全量结果：'+json.dumps(r0['stat'],ensure_ascii=False))
p = doc.add_paragraph()
r = p.add_run(f"通过 {review.get('stat',{}).get('pass',0)} / 不通过 {review.get('stat',{}).get('fail',0)} / 阻塞 {review.get('stat',{}).get('blocked',0)}（共 {review.get('stat',{}).get('cases',0)} 案）")
r.bold = True; r.font.size = Pt(13)
doc.add_paragraph('口径：基于政策台账与质检问题设计文本回归用例，对开发态 bot 真实跑测后逐案归因；PASS=符合台账口径，FAIL=违反口径（附原话证据），BLOCKED=传输/审核异常。')

doc.add_heading('二、政策台账（优化依据）', level=1)
for i, e in enumerate(ledger.get('entries', []), 1):
    doc.add_paragraph(f"{i}. {e.get('subject','')}", style='List Number')
    for c in (e.get('conditions') or []):
        doc.add_paragraph(f'条件：{c}', style='List Bullet 2')
    if e.get('conclusion'): doc.add_paragraph(f"结论：{e['conclusion']}", style='List Bullet 2')
    for x in (e.get('exceptions') or []):
        doc.add_paragraph(f'例外：{x}', style='List Bullet 2')
    if e.get('source'): doc.add_paragraph(f"依据：{e['source']}", style='List Bullet 2')

doc.add_heading('三、测试用例与逐案归因', level=1)
for r0 in review.get('results', []):
    turns = r0.get('turns') or []
    p = doc.add_paragraph()
    rr = p.add_run(f"{r0.get('caseId','')}（{r0.get('category','')}）— {r0.get('verdict','')}")
    rr.bold = True
    if str(r0.get('verdict','')) == 'FAIL': rr.font.color.rgb = RGBColor(0xC0, 0x39, 0x2B)
    elif str(r0.get('verdict','')) == 'PASS': rr.font.color.rgb = RGBColor(0x1E, 0x8E, 0x3E)
    for i, t in enumerate(turns, 1):
        doc.add_paragraph(f"第{i}轮 用户：{t.get('user','')}", style='List Bullet 2')
        if t.get('expected'): doc.add_paragraph(f"预期：{t['expected']}", style='List Bullet 2')
        if t.get('forbidden'): doc.add_paragraph(f"禁止：{t['forbidden']}", style='List Bullet 2')
    if r0.get('rationale'): doc.add_paragraph(f"归因：{r0['rationale']}", style='List Bullet 2')
    doc.add_paragraph()

doc.add_heading('四、后续动作', level=1)
doc.add_paragraph('1. FAIL 案项：对照归因修正开发态提示词/知识条目，修复后在本任务发起「质检回归测试」复测；', style='List Bullet 2')
doc.add_paragraph('2. BLOCKED 案项：多为网关/传输异常，可在网关稳定后重新跑测；', style='List Bullet 2')
doc.add_paragraph('3. 原 Bot 只读；已授权修复仅写入独立副本开发态，每次修改后完整回归。正式发布及 ASR/TTS/SIP 现场验收另行进行。', style='List Bullet 2')

doc.save(OUT)
print('OK')
`;
  const payload = JSON.stringify({
    taskId, name: task.name || taskId, mode: task.mode, status: task.status === 'done' ? '已完成' : task.status,
    finishedAt: new Date().toISOString().slice(0, 16).replace('T', ' '), cases: bank.length, botLabel,
    sourceBotId:task.bot_id,targetBotId:task.result?.targetBotId||'未生成',collectionVersion:task.params?.collectionVersion||0,
    note:task.result?.note||'历史基线报告，不能据此确认已完成优化。',
  });
  const safeName=String(task.name||taskId).replace(/[\\/\x00-\x1f:*?"<>|]/g,'_').slice(0,80);
  const fname = `优化报告_${safeName}_${new Date().toISOString().slice(0, 10)}.docx`;
  const out = path.join(rd, fname);
  const r = spawnSync(PY, ['-c', script, payload, JSON.stringify(review), JSON.stringify(ledger), JSON.stringify(bank), out],
    { encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || !fs.existsSync(out)) {
    throw new Error('报告生成失败：' + ((r.stderr || r.stdout || '').slice(-300)));
  }
  return addAoReport(taskId, { storedName: path.basename(out), origName: fname, size: fs.statSync(out).size, source: 'auto', note: `自动生成于任务完成时 · ${stat.pass || 0}PASS/${stat.fail || 0}FAIL/${stat.blocked || 0}BLOCKED` });
}
