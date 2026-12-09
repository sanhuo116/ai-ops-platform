// Shared CLI boundary: never interpret a polling deadline or malformed result as zero rows.
import { spawnSync } from 'node:child_process';
import { dlcSkillDir, pythonBin } from './skillpaths.mjs';

export function createDlcQuery({ skill = dlcSkillDir(), python = pythonBin(), run = spawnSync } = {}) {
  return (sql, tables) => {
    if (!skill) throw new Error('DLC 取数执行器缺失，请部署 skills/qushu-xunjian');
    const args = ['scripts/tencent_query.py', '--config', 'references/config.json',
      '--operation', 'submit', '--credentials-keychain', '--sql', sql];
    for (const table of tables) args.push('--authorized-table', table);
    const r = run(python, args, { cwd: skill, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 10 * 60 * 1000 });
    if (r.error || r.status !== 0) {
      const detail = (r.stderr || r.stdout || r.error?.message || `退出码 ${r.status}`).trim().slice(-1600);
      throw new Error(`DLC 取数失败：${detail}`);
    }
    let data;
    try { data = JSON.parse(r.stdout); } catch { throw new Error('DLC 返回非 JSON，无法确认取数结果'); }
    if (!data?.ok || data.status !== 'SUCCEEDED' || data.operation !== 'query_result' || !Array.isArray(data.rows)) {
      throw new Error(`DLC 查询未完成或结果无效（任务 ${data?.task_id || '未知'}，状态 ${data?.status || '未知'}）：${data?.warning || '请检查云端查询结果'}`);
    }
    if (data.truncated) throw new Error(`DLC 结果被截断（任务 ${data.task_id || '未知'}），请缩小取数范围后重试`);
    return data.rows;
  };
}

export const dlcQuery = createDlcQuery();
