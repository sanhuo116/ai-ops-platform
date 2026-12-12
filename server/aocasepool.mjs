import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { db } from './store.mjs';
import { getAoTask, createAoTask } from './aostore.mjs';
import { getZjTask } from './zjstore.mjs';
import { REPO } from './skillpaths.mjs';
import { digest } from './aocases.mjs';

export function rootTask(task) { return task.params?.collectionRoot || task.id; }
export function qualitySources(task) {
  const root = rootTask(task), version = Number(task.params?.collectionVersion || 0);
  return db.prepare('SELECT * FROM ao_case_sources WHERE root_task_id=? AND collection_version<=? ORDER BY collection_version,id')
    .all(root, version).map(r => ({ ...JSON.parse(r.evidence_json), id: r.id, consent: { actor: r.consent_actor, at: r.consent_at }, version: r.collection_version }));
}
export function caseCollection(task) {
  const root = rootTask(task);
  return { rootTaskId: root, version: Number(task.params?.collectionVersion || 0), sources: qualitySources(task),
    runs: db.prepare('SELECT version,task_id,created_at FROM ao_case_versions WHERE root_task_id=? ORDER BY version').all(root) };
}

export function admitQualityIssues(body, user, { dataDir = path.join(REPO, 'data') } = {}) {
  if (body.consent !== true) throw Error('请勾选问题并确认同意纳入持续测试集合');
  if (!user?.id) throw Error('请先登录后确认');
  const task = getAoTask(String(body.aoTaskId || ''));
  if (!task) throw Error('请选择要持续测试的Agent优化任务');
  // A clone receipt is produced by the server, never accepted from a form.
  const root = rootTask(task), rootRow = getAoTask(root);
  if (!rootRow || rootRow.bot_id !== task.bot_id) throw Error('优化任务来源不一致');
  const rootDir = path.join(dataDir, 'ao-tasks', root);
  let clone;
  try { clone = JSON.parse(fs.readFileSync(path.join(rootDir, 'clone.json'), 'utf8')); } catch {}
  if (!clone || String(clone.sourceBotId) !== String(task.bot_id) || String(clone.targetBotId) === String(task.bot_id)) throw Error('该任务尚未建立核验过的测试副本，请先完成副本创建');
  const zjId = String(body.sourceTaskId || '');
  if (!/^zj:[\w-]+$/.test(zjId)) throw Error('只能接收Agent质检模块的问题');
  const zj = getZjTask(zjId.slice(3));
  if (!zj || zj.status !== 'done') throw Error('来源质检任务不存在或尚未完成');
  if (String(zj.bot_id) !== String(task.bot_id)) throw Error('质检来源Bot与优化任务的历史来源Bot不一致');
  const keys = [...new Set(Array.isArray(body.issueKeys) ? body.issueKeys : [])];
  if (!keys.length || keys.length > 200) throw Error('请选择1至200条质检问题');
  const dir = path.join(dataDir, 'zj-tasks', zj.id);
  const inspect = JSON.parse(fs.readFileSync(path.join(dir, 'inspect.json'), 'utf8'));
  const calls = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s));
  const selected = keys.map(key => {
    let match;
    for (const report of inspect.reports || []) for (const finding of [...(report.redline_hits || []), ...(report.deductions || [])]) {
      if (`${finding.rule_id}|${report.call_id}|${finding.turn_idx || 0}` === key) match = { report, finding };
    }
    if (!match) throw Error('所选问题已变化或不属于该质检任务，请刷新后重新确认');
    const call = calls.find(c => String(c.id ?? c.call_id) === String(match.report.call_id));
    if (!call?.turns?.length) throw Error(`通话${match.report.call_id}缺少原始上下文，暂不能构建可靠复现用例`);
    return { key, evidence: { sourceTaskId: zjId, sourceBotId: task.bot_id, callId: match.report.call_id,
      finding: match.finding, call, approvedForTesting: true } };
  });
  db.exec('BEGIN IMMEDIATE');
  try {
    const missing = selected.filter(s => !db.prepare('SELECT id FROM ao_case_sources WHERE root_task_id=? AND source_task_id=? AND issue_key=?').get(root, zjId, s.key));
    const last = db.prepare('SELECT * FROM ao_case_versions WHERE root_task_id=? ORDER BY version DESC LIMIT 1').get(root);
    if (!missing.length) { db.exec('COMMIT'); return { created: 0, id: last?.task_id || task.id, duplicate: true }; }
    const version = (last?.version || 0) + 1, id = `aq${randomUUID().replaceAll('-', '')}`;
    const at = new Date().toISOString();
    for (const s of missing) db.prepare('INSERT INTO ao_case_sources VALUES (?,?,?,?,?,?,?,?,?)').run(
      `qc:${digest({ root, zjId, key: s.key }).slice(0, 24)}`, root, zjId, task.bot_id, version, s.key,
      JSON.stringify(s.evidence), String(user.id), at);
    // Full immutable parent bank + all admitted issues; a new task never edits an in-flight freeze.
    const parent = last?.task_id || task.id;
    createAoTask(id, { name: `${rootRow.name || 'Agent优化'} · 用例集v${version}`, botId: task.bot_id,
      tenantId: task.tenant_id, mode: task.mode, params: { ...rootRow.params, files: [], gdMaterials: [],
        collectionRoot: root, collectionVersion: version, bankParentTaskId: parent,
        rolling: true, autoOptimize: false } });
    db.prepare('INSERT INTO ao_case_versions VALUES (?,?,?,?)').run(root, version, id, at);
    db.exec('COMMIT'); return { created: missing.length, id, version };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
