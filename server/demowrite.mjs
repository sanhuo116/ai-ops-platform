import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { pythonBin, planetScript } from './skillpaths.mjs';
import { getDemoTask, updateDemoTask, appendDemoLog, DEMO_DIR } from './demostore.mjs';

async function writeToBot(task) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), ['-B', fileURLToPath(new URL('./demowriter.py', import.meta.url))], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    const timer = setTimeout(() => child.kill(), 180000);
    child.stdout.on('data', b => output += b);
    child.stderr.resume();
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.stdin.on('error', () => {});
    child.on('close', code => {
      clearTimeout(timer);
      let receipt; try { receipt = JSON.parse(output); } catch { }
      if (code !== 0 || receipt?.written !== true || receipt?.readbackVerified !== true) {
        reject(new Error(receipt?.error || '自动写入未通过回读核验，已保留生成内容和原Bot；请重试写入'));
      } else resolve(receipt);
    });
    child.stdin.end(JSON.stringify({ botId: task.bot_id, companyId: task.company_id, prompt: task.prompt_text,
      opening: task.opening_text, planetScript: planetScript(), backupDir: path.join(DEMO_DIR, task.id, 'write-backups') }));
  });
}

const active = new Map();
export function writeDemoTask(id, log = () => {}, { writer = writeToBot } = {}) {
  if (active.has(id)) return active.get(id);
  const promise = (async () => {
    const task = getDemoTask(id);
    if (!task?.bot_id || !task?.company_id || !task?.prompt_text || !task?.opening_text) throw new Error('任务尚未生成完整Bot、提示词和开场白');
    const L = message => { log(message); appendDemoLog(id, message); };
    updateDemoTask(id, { status: 'running', stage: 'write', stage_detail: '自动写入提示词与开场白…', progress: 70, error: '' });
    try {
      const result = await writer(task);
      if (result.written !== true || result.readbackVerified !== true || String(result.botId) !== String(task.bot_id)) throw new Error('自动写入回读未通过，任务未完成');
      updateDemoTask(id, { status: 'done', stage: 'done', stage_detail: `完成：bot ${task.bot_id} 已写入提示词及开场白（回读通过）`, progress: 100,
        scene_def_id: String(result.sceneDefId), result, error: '' });
      L(`自动写入及回读通过：bot ${task.bot_id}，流程 ${result.nodeId}；原配置已备份`);
      return { ok: true, botId: task.bot_id };
    } catch (error) {
      updateDemoTask(id, { status: 'failed', stage: 'write', stage_detail: '提示词已生成，自动写入未完成；可重试写入', progress: 70,
        error: String(error.message).slice(0, 400), result: { ...task.result, written: false, readbackVerified: false } });
      L(`自动写入未完成：${String(error.message).slice(0, 200)}；保留原Bot及生成内容，重试不会重新建Bot`);
      throw error;
    }
  })();
  active.set(id, promise);
  void promise.finally(() => active.delete(id)).catch(() => {});
  return promise;
}
