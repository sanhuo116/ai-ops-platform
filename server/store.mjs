// store.mjs —— SQLite 存储：任务、正则库、问题库、待优化库
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(path.join(DATA, 'tasks'), { recursive: true });

export const db = new DatabaseSync(path.join(DATA, 'platform.db'));
db.exec('PRAGMA journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS regexlib (
  id INTEGER NOT NULL,
  kind TEXT NOT NULL,            -- branch | question
  name TEXT NOT NULL,
  label TEXT,
  scenes TEXT,
  status INTEGER,
  kw_count INTEGER,
  gmt_modified TEXT,
  updated_at TEXT,
  PRIMARY KEY (id, kind)
);
CREATE TABLE IF NOT EXISTS regex_kw (
  kw_id INTEGER NOT NULL,
  lib_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (kw_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_kw_lib ON regex_kw(lib_id);
CREATE INDEX IF NOT EXISTS idx_kw_kind ON regex_kw(kind);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  bot_name TEXT,
  company_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',   -- queued|running|done|failed
  stage TEXT NOT NULL DEFAULT 'pending',   -- pending|export|fetch|audit|optimize|done
  stage_detail TEXT,
  progress INTEGER DEFAULT 0,
  params TEXT,
  error TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS optimizations (
  task_id TEXT NOT NULL,
  seq INTEGER,
  source TEXT,                 -- branch|question
  question TEXT,               -- 问题问句
  branch TEXT,                 -- 所属分支/问题集
  old_regex TEXT,              -- 原正则
  new_regex TEXT,              -- 优化后正则
  action TEXT,                 -- add|remove|modify|keep
  evidence TEXT,               -- 证据（错误问句/通话样本）
  hits INTEGER,                -- 涉及句次
  node TEXT,
  problem_type TEXT,
  PRIMARY KEY (task_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_opt_task ON optimizations(task_id);

CREATE TABLE IF NOT EXISTS kw_tasks (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'single',       -- single | batch
  batch_id TEXT,                              -- batch 模式所属批次
  seq INTEGER,                                -- batch 内序号
  question TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',      -- queued|running|done|failed
  result TEXT,                                -- JSON: intent/general/negatives/regex/verified/...
  error TEXT,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_kw_task_batch ON kw_tasks(batch_id);

CREATE TABLE IF NOT EXISTS kw_batches (
  id TEXT PRIMARY KEY,
  name TEXT,
  filename TEXT,
  total INTEGER DEFAULT 0,
  done INTEGER DEFAULT 0,
  failed INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',     -- running|done|failed
  created_at TEXT,
  updated_at TEXT
);
`);

// —— 任务库扩展：复制 bot 与平台同步状态（幂等迁移）——
for (const col of ['export_bot_id TEXT', 'export_bot_name TEXT', 'sync_status TEXT', 'sync_detail TEXT']) {
  try { db.exec(`ALTER TABLE tasks ADD COLUMN ${col}`); } catch { /* 已存在 */ }
}

// —— 每条优化的平台同步结果 ——
db.exec(`
CREATE TABLE IF NOT EXISTS sync_results (
  task_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  status TEXT NOT NULL,          -- synced|failed|skipped
  msg TEXT,
  kb_id TEXT,
  regex TEXT,
  updated_at TEXT,
  PRIMARY KEY (task_id, seq)
);
`);

export function clearSyncResults(taskId) {
  db.prepare('DELETE FROM sync_results WHERE task_id=?').run(taskId);
}

export function addSyncResult(taskId, row) {
  db.prepare(`INSERT OR REPLACE INTO sync_results (task_id,seq,status,msg,kb_id,regex,updated_at)
              VALUES (?,?,?,?,?,?,?)`)
    .run(taskId, row.seq, row.status, row.msg || '', row.kb_id ? String(row.kb_id) : '', row.regex || '', now());
}

export function getSyncResults(taskId) {
  return db.prepare('SELECT * FROM sync_results WHERE task_id=? ORDER BY seq').all(taskId);
}

export function now() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

// ---------- 正则库 ----------
export function loadSeedLib() {
  const tx = db;
  const cntBr = tx.prepare("SELECT COUNT(*) c FROM regexlib WHERE kind='branch'").get().c;
  if (cntBr > 0) return { branches: cntBr, skipped: true };
  // 种子库候选：data/seed（本机私有，可含最新数据）> 仓库 seed/（随 git 分发，去敏版）
  const candidates = [
    path.join(DATA, 'seed', 'regexlib.json'),
    path.join(__dirname, '..', 'seed', 'regexlib.json'),
  ];
  const seedFile = candidates.find(f => fs.existsSync(f));
  if (!seedFile) return { missing: true };
  const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  const insLib = tx.prepare(
    'INSERT INTO regexlib (id,kind,name,label,scenes,status,kw_count,gmt_modified,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
  const insKw = tx.prepare('INSERT INTO regex_kw (kw_id,lib_id,kind,text) VALUES (?,?,?,?)');
  let kwId = 1_000_000;
  for (const kind of ['branch', 'question']) {
    for (const r of seed[kind === 'branch' ? 'branches' : 'questions']) {
      insLib.run(r.id, kind, r.name, r.label, JSON.stringify(r.scenes || []), r.status, r.kwCount, r.gmtModified, now());
      for (const k of r.kwList) insKw.run(k.id ?? ++kwId, r.id, kind, k.text);
    }
  }
  return { branches: seed.branches.length, questions: seed.questions.length };
}

export function getLib(kind, { q = '', limit = 500, offset = 0 } = {}) {
  if (q) {
    const like = `%${q}%`;
    return db.prepare(
      `SELECT l.*, (SELECT COUNT(*) FROM regex_kw k WHERE k.lib_id=l.id AND k.kind=l.kind) kw_n
       FROM regexlib l WHERE l.kind=? AND (l.name LIKE ? OR l.label LIKE ?)
       ORDER BY l.kw_count DESC LIMIT ? OFFSET ?`).all(kind, like, like, limit, offset);
  }
  return db.prepare(
    `SELECT l.*, (SELECT COUNT(*) FROM regex_kw k WHERE k.lib_id=l.id AND k.kind=l.kind) kw_n
     FROM regexlib l WHERE l.kind=? ORDER BY l.kw_count DESC LIMIT ? OFFSET ?`).all(kind, limit, offset);
}

export function getLibKeywords(libId, kind) {
  return db.prepare('SELECT kw_id id, text FROM regex_kw WHERE lib_id=? AND kind=? ORDER BY kw_id').all(libId, kind);
}

export function libKeywordByKind(kind, name) {
  // 按名称取一个库组的全部正则（巡检用，等价于 branch_lib_kw[name].keywords）
  const row = db.prepare('SELECT id FROM regexlib WHERE kind=? AND name=?').get(kind, name);
  if (!row) return [];
  return db.prepare('SELECT text FROM regex_kw WHERE lib_id=?').all(row.id).map(x => x.text);
}

// ---------- 任务 ----------
export function createTask(id, botId, botName, companyId, params) {
  db.prepare(`INSERT INTO tasks (id,bot_id,bot_name,company_id,status,stage,progress,params,created_at,updated_at)
              VALUES (?,?,?,?,'queued','pending',0,?,?,?)`)
    .run(id, String(botId), botName || '', companyId ? String(companyId) : '', JSON.stringify(params || {}), now(), now());
}

export function updateTask(id, fields) {
  const cur = getTask(id);
  if (!cur) return;
  const merged = { ...cur, ...fields, updated_at: now() };
  db.prepare(`UPDATE tasks SET status=?,stage=?,stage_detail=?,progress=?,bot_name=?,error=?,updated_at=?,
              export_bot_id=?,export_bot_name=?,sync_status=?,sync_detail=?
              WHERE id=?`)
    .run(merged.status, merged.stage, merged.stage_detail ?? '', merged.progress ?? 0,
         merged.bot_name ?? '', merged.error ?? '', merged.updated_at,
         merged.export_bot_id ?? null, merged.export_bot_name ?? null, merged.sync_status ?? null, merged.sync_detail ?? null, id);
}

export function getTask(id) {
  const r = db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  if (r && r.params) r.params = JSON.parse(r.params);
  return r;
}

export function listTasks() {
  return db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all()
    .map(t => ({ ...t, params: t.params ? JSON.parse(t.params) : {} }));
}

// ---------- 待优化库 ----------
export function clearOptimizations(taskId) {
  db.prepare('DELETE FROM optimizations WHERE task_id=?').run(taskId);
}

export function addOptimization(taskId, row) {
  db.prepare(`INSERT OR REPLACE INTO optimizations
    (task_id,seq,source,question,branch,old_regex,new_regex,action,evidence,hits,node,problem_type)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(taskId, row.seq, row.source, row.question, row.branch, row.old_regex, row.new_regex,
         row.action, row.evidence, row.hits ?? 0, row.node ?? '', row.problem_type ?? '');
}

export function getOptimizations(taskId, { q = '', source = '', limit = 200, offset = 0 } = {}) {
  let sql = 'SELECT * FROM optimizations WHERE task_id=?';
  const args = [taskId];
  if (source) { sql += ' AND source=?'; args.push(source); }
  if (q) { sql += ' AND (question LIKE ? OR old_regex LIKE ? OR new_regex LIKE ? OR evidence LIKE ?)';
    args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' ORDER BY seq LIMIT ? OFFSET ?';
  args.push(limit, offset);
  return db.prepare(sql).all(...args);
}

export function countOptimizations(taskId) {
  return db.prepare('SELECT COUNT(*) c FROM optimizations WHERE task_id=?').get(taskId).c;
}

// ---------- 关键词任务（单句 + 批量） ----------
export function createKwTask(id, { mode = 'single', batchId = null, seq = null, question }) {
  db.prepare(`INSERT INTO kw_tasks (id,mode,batch_id,seq,question,status,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?)`)
    .run(id, mode, batchId ?? null, seq ?? null, String(question), 'queued', now(), now());
}

export function updateKwTask(id, fields) {
  const cur = getKwTask(id);
  if (!cur) return null;
  const merged = { ...cur, ...fields, updated_at: now() };
  const resStr = merged.result == null ? ''
    : (typeof merged.result === 'string' ? merged.result : JSON.stringify(merged.result));
  db.prepare('UPDATE kw_tasks SET status=?,result=?,error=?,updated_at=? WHERE id=?')
    .run(merged.status, resStr, merged.error ?? '', merged.updated_at, id);
  return merged;
}

export function getKwTask(id) {
  const r = db.prepare('SELECT * FROM kw_tasks WHERE id=?').get(id);
  if (r && r.result) { try { r.result = JSON.parse(r.result); } catch { } }
  return r;
}

export function listKwTasks({ mode = '', batchId = '', q = '', limit = 200, offset = 0 } = {}) {
  let sql = 'SELECT * FROM kw_tasks';
  const where = [], args = [];
  if (mode) { where.push('mode=?'); args.push(mode); }
  if (batchId) { where.push('batch_id=?'); args.push(batchId); }
  if (q) { where.push('question LIKE ?'); args.push(`%${q}%`); }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  args.push(limit, offset);
  return db.prepare(sql).all(...args).map(r => ({ ...r, result: r.result ? JSON.parse(r.result) : null }));
}

export function countKwTasks({ mode = '', status = '' } = {}) {
  let sql = 'SELECT status, COUNT(*) c FROM kw_tasks';
  const where = [], args = [];
  if (mode) { where.push('mode=?'); args.push(mode); }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' GROUP BY status';
  return db.prepare(sql).all(...args);
}

export function deleteKwTask(id) {
  db.prepare('DELETE FROM kw_tasks WHERE id=?').run(id);
}

// ---------- 批次 ----------
export function createKwBatch(id, { name = '', filename = '', total = 0 }) {
  db.prepare(`INSERT INTO kw_batches (id,name,filename,total,done,failed,status,created_at,updated_at)
              VALUES (?,?,?,?,0,0,'running',?,?)`)
    .run(id, name, filename, total, now(), now());
}

export function updateKwBatch(id, fields) {
  const cur = getKwBatch(id);
  if (!cur) return;
  const merged = { ...cur, ...fields, updated_at: now() };
  db.prepare('UPDATE kw_batches SET name=?,filename=?,total=?,done=?,failed=?,status=?,updated_at=? WHERE id=?')
    .run(merged.name ?? '', merged.filename ?? '', merged.total ?? 0, merged.done ?? 0, merged.failed ?? 0,
         merged.status ?? 'running', merged.updated_at, id);
}

export function getKwBatch(id) {
  return db.prepare('SELECT * FROM kw_batches WHERE id=?').get(id);
}

export function listKwBatches({ limit = 100, offset = 0 } = {}) {
  return db.prepare('SELECT * FROM kw_batches ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
}

// ============ 私有化规则版话术优化任务（sy_tasks） ============
db.exec(`CREATE TABLE IF NOT EXISTS sy_tasks (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  bot_name TEXT DEFAULT '',
  scene_name TEXT DEFAULT '',
  status TEXT DEFAULT 'queued',
  stage TEXT DEFAULT 'pending',
  stage_detail TEXT DEFAULT '',
  progress INTEGER DEFAULT 0,
  call_count INTEGER DEFAULT 0,
  call_source TEXT DEFAULT 'upload',
  params TEXT DEFAULT '{}',
  result TEXT,
  error TEXT,
  created_at TEXT,
  updated_at TEXT
)`);

export function createSyTask(id, botId, params) {
  db.prepare(`INSERT INTO sy_tasks (id,bot_id,status,stage,stage_detail,progress,call_source,params,created_at,updated_at)
              VALUES (?,?, 'queued','pending','排队中',0,?,?,?,?)`)
    .run(id, String(botId), params.call_source || 'upload', JSON.stringify(params || {}), now(), now());
}

export function updateSyTask(id, fields) {
  const cur = getSyTask(id);
  if (!cur) return;
  const merged = { ...cur, ...fields, updated_at: now() };
  db.prepare(`UPDATE sy_tasks SET bot_name=?,scene_name=?,status=?,stage=?,stage_detail=?,progress=?,call_count=?,params=?,result=?,error=?,updated_at=?
              WHERE id=?`)
    .run(merged.bot_name ?? '', merged.scene_name ?? '', merged.status, merged.stage, merged.stage_detail ?? '',
      merged.progress ?? 0, merged.call_count ?? 0, merged.params ?? '{}', merged.result ?? null, merged.error ?? '', merged.updated_at, id);
}

export function getSyTask(id) {
  return db.prepare('SELECT * FROM sy_tasks WHERE id=?').get(id);
}

export function listSyTasks({ limit = 100, offset = 0 } = {}) {
  return db.prepare('SELECT * FROM sy_tasks ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
}

// —— 垒土创建（分支/知识库）任务 ——
db.exec(`
CREATE TABLE IF NOT EXISTS lt_tasks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                        -- branch | question
  name TEXT NOT NULL,                        -- 分支名称 / 知识库标准问题名
  scene_id INTEGER NOT NULL DEFAULT 659,     -- 绑定的垒土场景 id
  question TEXT,                             -- 可选：用于自动生成正则的用户问句
  regex TEXT,                                -- 可选：用户直接提供的正则
  remark TEXT,
  status TEXT NOT NULL DEFAULT 'queued',     -- queued|running|done|failed
  result TEXT,                               -- JSON: created/audited/imported/regex...
  error TEXT,
  created_at TEXT,
  updated_at TEXT
);
`);

export function createLtTask(id, { kind, name, sceneId, question, regex, remark }) {
  db.prepare(`INSERT INTO lt_tasks (id,kind,name,scene_id,question,regex,remark,status,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, kind, name, sceneId, question ?? null, regex ?? null, remark ?? null, 'queued', now(), now());
}

export function updateLtTask(id, fields) {
  const cur = getLtTask(id);
  if (!cur) return;
  const merged = { ...cur, ...fields, updated_at: now() };
  // result 可能是对象：统一序列化（better-sqlite3 只接受原始类型）
  const result = merged.result == null ? null
    : (typeof merged.result === 'string' ? merged.result : JSON.stringify(merged.result));
  db.prepare('UPDATE lt_tasks SET status=?,result=?,error=?,updated_at=? WHERE id=?')
    .run(String(merged.status || 'queued'), result, String(merged.error ?? ''), merged.updated_at, id);
}

export function getLtTask(id) {
  const r = db.prepare('SELECT * FROM lt_tasks WHERE id=?').get(id);
  if (r && r.result) { try { r.result = JSON.parse(r.result); } catch { } }
  return r;
}

export function listLtTasks({ kind = null, limit = 200, offset = 0 } = {}) {
  const rows = kind
    ? db.prepare('SELECT * FROM lt_tasks WHERE kind=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(kind, limit, offset)
    : db.prepare('SELECT * FROM lt_tasks ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
  for (const r of rows) {
    if (r.result) { try { r.result = JSON.parse(r.result); } catch { } }
  }
  return rows;
}

// ============ 工单中心（gd_orders） ============
db.exec(`CREATE TABLE IF NOT EXISTS gd_orders (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,             -- 话术制作 | 话术巡检 | 话术优化
  media TEXT,                     -- 文本 | 语音（话术制作可为空）
  version TEXT,                   -- saas | 私有化（话术制作可为空）
  engine TEXT,                    -- agent | 规则版（话术制作可为空）
  receiver TEXT NOT NULL,         -- 指定接收人：三火 | 吉米
  requirements TEXT,              -- 要点和交付要求
  attachments TEXT,               -- 附件（JSON 数组：[{name,path,size}]）
  tenant_id TEXT,                 -- 租户id（话术制作-私有化 默认公安saas）
  bot_id TEXT,                    -- botid（话术巡检/优化必填）
  period TEXT,                    -- 周期（巡检/优化必填）
  due_date TEXT,                  -- 期望交付日期
  auto_task TEXT,                 -- 关联自动化任务（JSON：{module, taskId}）
  status TEXT NOT NULL DEFAULT 'submitted',   -- submitted | received | processing | done | rejected
  status_detail TEXT,             -- 状态说明（如自动任务进度/驳回原因）
  submitter TEXT,                 -- 提交人（登录账号）
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_gd_orders_status ON gd_orders(status);
`);
if (!db.prepare('PRAGMA table_info(gd_orders)').all().some(c => c.name === 'notification')) {
  db.exec('ALTER TABLE gd_orders ADD COLUMN notification TEXT');
}

for (const col of ['title', 'tenant_name', 'remarks', 'source_order_id', 'call_direction']) {
  if (!db.prepare('PRAGMA table_info(gd_orders)').all().some(c => c.name === col)) db.exec(`ALTER TABLE gd_orders ADD COLUMN ${col} TEXT`);
}

export function createGdOrder(id, fields) {
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const ser = v => (v === undefined || v === null) ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
  db.prepare(`INSERT INTO gd_orders (id,type,media,version,engine,receiver,requirements,attachments,tenant_id,bot_id,period,due_date,auto_task,status,status_detail,submitter,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, ser(fields.type), ser(fields.media), ser(fields.version), ser(fields.engine), ser(fields.receiver),
      ser(fields.requirements), ser(fields.attachments ?? '[]'), ser(fields.tenant_id), ser(fields.bot_id),
      ser(fields.period), ser(fields.due_date), ser(fields.auto_task), fields.status || 'submitted',
      ser(fields.status_detail), ser(fields.submitter), now, now);
  return updateGdOrder(id, {title: fields.title || '', tenant_name: fields.tenant_name || '', remarks: fields.remarks || '', source_order_id: fields.source_order_id || '', call_direction: fields.call_direction || ''});
}

export function updateGdOrder(id, patch) {
  const allowed = ['call_direction','source_order_id','title','tenant_name','remarks','type','media','version','engine','receiver','requirements','attachments','tenant_id','bot_id','period','due_date','auto_task','status','status_detail','notification'];
  const sets = [], vals = [];
  for (const k of allowed) {
    if (patch[k] !== undefined) { sets.push(`${k}=?`); vals.push(typeof patch[k] === 'object' ? JSON.stringify(patch[k]) : patch[k]); }
  }
  sets.push('updated_at=?');
  vals.push(new Date().toISOString().slice(0, 19).replace('T', ' '));
  vals.push(id);
  db.prepare(`UPDATE gd_orders SET ${sets.join(',')} WHERE id=?`).run(...vals);
  return getGdOrder(id);
}

export function getGdOrder(id) {
  const r = db.prepare('SELECT * FROM gd_orders WHERE id=?').get(id);
  if (r) { r.attachments = JSON.parse(r.attachments || '[]'); try { r.auto_task = JSON.parse(r.auto_task || 'null'); } catch { r.auto_task = null; } r.notification = JSON.parse(r.notification || 'null'); }
  return r;
}

export function listGdOrders({ status, type, limit = 200 } = {}) {
  let sql = 'SELECT * FROM gd_orders';
  const conds = [], vals = [];
  if (status) { conds.push('status=?'); vals.push(status); }
  if (type) { conds.push('type=?'); vals.push(type); }
  if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
  sql += ' ORDER BY created_at DESC LIMIT ?';
  vals.push(Math.min(500, Number(limit) || 200));
  const rows = db.prepare(sql).all(...vals);
  for (const r of rows) { r.attachments = JSON.parse(r.attachments || '[]'); try { r.auto_task = JSON.parse(r.auto_task || 'null'); } catch { r.auto_task = null; } r.notification = JSON.parse(r.notification || 'null'); }
  return rows;
}
