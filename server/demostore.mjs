// demostore.mjs —— Agent-demo 生成：任务存储
// 一条任务 = 租户名称 + 资料文件 + 需求备注 → 复制模板 bot 到目标租户 → 按 creat-prompt 写提示词 → 产出 botId
import { db, now } from './store.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEMO_DIR = path.join(__dirname, '..', 'data', 'demo-tasks');
export const DEMO_UPLOAD_DIR = path.join(__dirname, '..', 'data', 'demo-uploads');
fs.mkdirSync(DEMO_DIR, { recursive: true });
fs.mkdirSync(DEMO_UPLOAD_DIR, { recursive: true });

db.exec(`
CREATE TABLE IF NOT EXISTS demo_tasks (
  id TEXT PRIMARY KEY,
  tenant_name TEXT NOT NULL,          -- 用户填写的租户名称（可含 companyId）
  company_id TEXT,                    -- 解析出的租户 companyId
  company_name TEXT,
  need_note TEXT,                     -- 需求备注
  files TEXT,                         -- JSON: [{name,path,size}]
  template_bot_id TEXT,               -- 模板 bot（复制来源）
  bot_id TEXT,                        -- 创建出的 botId ← 任务库展示核心字段
  bot_name TEXT,
  scene_def_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',   -- queued|running|done|failed
  stage TEXT NOT NULL DEFAULT 'pending',   -- pending|tenant|copy|parse|prompt|write|verify|done
  stage_detail TEXT DEFAULT '',
  progress INTEGER DEFAULT 0,
  prompt_text TEXT,                   -- 生成的提示词全文
  opening_text TEXT,                  -- 开场白
  result TEXT,                        -- JSON: 终检结果
  error TEXT,
  log TEXT,                           -- JSON: 日志行数组
  created_at TEXT,
  updated_at TEXT
);
`);

function parseRow(r) {
  if (!r) return r;
  for (const k of ['files', 'result', 'log']) {
    if (typeof r[k] === 'string' && r[k]) { try { r[k] = JSON.parse(r[k]); } catch { r[k] = null; } }
  }
  return r;
}

export function createDemoTask(id, { tenantName, needNote, files, templateBotId }) {
  db.prepare(`INSERT INTO demo_tasks (id,tenant_name,need_note,files,template_bot_id,status,stage,stage_detail,progress,log,created_at,updated_at)
              VALUES (?,?,?,?,?, 'queued','pending','排队中',0,'[]',?,?)`)
    .run(id, tenantName, needNote || '', JSON.stringify(files || []), templateBotId || '', now(), now());
}

export function updateDemoTask(id, fields) {
  const cur = getDemoTask(id);
  if (!cur) return;
  const m = { ...cur, ...fields };
  db.prepare(`UPDATE demo_tasks SET company_id=?,company_name=?,bot_id=?,bot_name=?,scene_def_id=?,
              status=?,stage=?,stage_detail=?,progress=?,prompt_text=?,opening_text=?,result=?,error=?,log=?,updated_at=?
              WHERE id=?`)
    .run(m.company_id ?? null, m.company_name ?? null, m.bot_id ?? null, m.bot_name ?? null, m.scene_def_id ?? null,
      m.status, m.stage, m.stage_detail ?? '', m.progress ?? 0,
      m.prompt_text ?? null, m.opening_text ?? null,
      m.result ? (typeof m.result === 'string' ? m.result : JSON.stringify(m.result)) : null,
      m.error ?? '', m.log ? (typeof m.log === 'string' ? m.log : JSON.stringify(m.log)) : '[]', now(), id);
}

export function getDemoTask(id) {
  return parseRow(db.prepare('SELECT * FROM demo_tasks WHERE id=?').get(id));
}

export function listDemoTasks({ limit = 100, offset = 0 } = {}) {
  return db.prepare('SELECT * FROM demo_tasks ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset).map(parseRow);
}

export function appendDemoLog(id, line) {
  const t = getDemoTask(id);
  if (!t) return;
  const arr = Array.isArray(t.log) ? t.log : [];
  arr.push(`${new Date().toTimeString().slice(0, 8)} ${line}`);
  updateDemoTask(id, { log: arr.slice(-300) });
}
