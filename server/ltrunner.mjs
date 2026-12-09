// ltrunner.mjs —— 垒土创建执行器（AI生产 › 垒土创建）
// 两种任务：branch（创建垒土分支）/ question（创建垒土知识库=正则问题库条目）
// 全流程走 leitu-branch-question 技能脚本（CDP + 切马甲自动会话）：
//   分支：branch.mjs <companyId> <jsonFile> [sceneId]   （name + regex）
//   知识库：question.mjs <companyId> "<standardQuestion>" <regex...> [sceneId]
// 正则来源：未提供问句时用 zhengze-shengcheng 的 generateOne 自动生成（15 泛化 + 10 规避，验证全过才用）
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
const HOME = process.env.HOME || '';
import { skillDir as _skillDir } from './skillpaths.mjs';
const ZW_ENGINE = _skillDir('zhengze-shengcheng') && path.join(_skillDir('zhengze-shengcheng'), 'scripts/gen-engine.mjs');
export const LT_SKILL = _skillDir('leitu-branch-question');
export const ZW_SKILL = _skillDir('zhengze-shengcheng');
const SCRIPTS = path.join(LT_SKILL, 'scripts');
export const LT_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'lt-tasks');

export const COMPANY_ID = 67966;        // 公安 saas 测试账号
export const DEFAULT_SCENE = 659;        // 政务垒土测试

const state = { running: false };
export function ltRunnerBusy() { return state.running; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

function ensureDir(id) {
  const d = path.join(LT_DIR, id);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function run(cmd, args, { cwd = SCRIPTS, timeoutMs = 600000, log = () => { } } = {}) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env } });
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { } }, timeoutMs);
    child.stdout.on('data', d => { out += d; log(String(d).trimEnd()); });
    child.stderr.on('data', d => { err += d; log(String(d).trimEnd()); });
    child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? -1, out, err }); });
  });
}

// 从技能脚本输出里提取 JSON（脚本会打印 [session]/[branch] 等日志 + 最终 JSON）
function extractJson(s) {
  const t = String(s || '');
  const i = t.indexOf('{');
  if (i < 0) return null;
  for (let j = t.length; j > i; j--) {
    if (t[j - 1] !== '}') continue;
    try { return JSON.parse(t.slice(i, j)); } catch { }
  }
  return null;
}

// 生成正则：优先用调用方给的正则，否则用问句走 zhengze-shengcheng
async function resolveRegex({ regex, question, log }) {
  if (regex && String(regex).trim()) return { regex: String(regex).trim(), source: 'user' };
  const q = String(question || '').trim();
  if (!q) throw new Error('缺少正则与问句：请填写「正则」或「用户问句」以便自动生成');
  log(`未提供正则，调用 zhengze-shengcheng 生成：${q}`);
  const { generateOne } = await import(ZW_ENGINE);
  const r = await generateOne(q, { log });
  if (!r?.regex) throw new Error('正则生成失败：未产出正则');
  if (r.verified && !r.verified.ok) {
    const miss = (r.verified.general || []).filter(x => !x.hit).length;
    const fh = (r.verified.negatives || []).filter(x => x.hit).length;
    throw new Error(`自动生成的正则未通过验证（泛化未中 ${miss} / 规避误中 ${fh}），请手工提供正则`);
  }
  log(`正则生成完成（来源 ${r.source || 'llm'}，泛化 ${r.general?.length || 0} / 规避 ${r.negatives?.length || 0}）`);
  return { regex: r.regex, source: 'llm', gen: { general: r.general, negatives: r.negatives, intent: r.intent } };
}

// 单任务执行：kind = branch | question
export async function runLtTask(task, { log = () => { } } = {}) {
  const id = task.id;
  const dir = ensureDir(id);
  const kind = task.kind;
  const sceneId = Number(task.sceneId || task.scene_id || DEFAULT_SCENE);
  const name = String(task.name || '').trim();
  if (!name) throw new Error('名称不能为空');

  log(`开始：${kind === 'branch' ? '创建垒土分支' : '创建垒土知识库'}「${name}」→ 场景 ${sceneId}`);
  const { regex, source, gen } = await resolveRegex({ regex: task.regex, question: task.question, log });
  const artifact = { kind, name, sceneId, regex, regexSource: source, gen: gen || null };
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(artifact, null, 1));
  log(`正则：${regex.slice(0, 120)}${regex.length > 120 ? '…' : ''}`);

  let result;
  if (kind === 'branch') {
    const jsonFile = path.join(dir, 'branch.json');
    fs.writeFileSync(jsonFile, JSON.stringify([{ name, regex, remark: task.remark || '垒土街道分支上线申请' }], null, 1));
    const r = await run('node', ['branch.mjs', String(COMPANY_ID), jsonFile, String(sceneId)], { log, timeoutMs: 900000 });
    result = { ...(extractJson(r.out) || {}), exitCode: r.code, stderrTail: (r.err || '').slice(-800) };
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 1));
    if (r.code !== 0) throw new Error(`分支脚本失败（exit ${r.code}）：${(r.err || r.out || '').slice(-400)}`);
  } else {
    const r = await run('node', ['question.mjs', String(COMPANY_ID), name, regex, String(sceneId)], { log, timeoutMs: 900000 });
    result = { ...(extractJson(r.out) || {}), exitCode: r.code, stderrTail: (r.err || '').slice(-800) };
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 1));
    if (r.code !== 0) throw new Error(`知识库脚本失败（exit ${r.code}）：${(r.err || r.out || '').slice(-400)}`);
  }
  log(`执行结果：${JSON.stringify(result).slice(0, 300)}`);
  return result;
}

// 队列串行（同一时刻只跑一个：CDP 分机会话/发布锁都是独占资源）
export async function enqueueLt(getTask, updateTask, id) {
  state.running = true;
  try {
    updateTask(id, { status: 'running', error: '' });
    let attempt = 0;
    while (true) {
      attempt += 1;
      const task = getTask(id);
      if (!task) return;
      try {
        const result = await runLtTask(task, { log: m => console.log(`[lt ${id}] ${m}`) });
        updateTask(id, { status: 'done', error: '', result });
        console.log(`[lt ${id}] 完成（第 ${attempt} 次）`);
        return;
      } catch (e) {
        const msg = String(e.message || e).slice(0, 500);
        console.error(`[lt ${id}] 第 ${attempt} 次失败：${msg}`);
        if (attempt >= 3) {
          updateTask(id, { status: 'failed', error: msg, result: { attempts: attempt } });
          return;
        }
        updateTask(id, { status: 'running', error: `第 ${attempt} 次失败，自动重试中：${msg}` });
        await sleep(Math.min(5000 + attempt * 5000, 20000));
      }
    }
  } finally {
    state.running = false;
  }
}
