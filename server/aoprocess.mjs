import { spawn } from 'node:child_process';
import path from 'node:path';
import { pythonBin, skillDir } from './skillpaths.mjs';

export const AO_SKILL = process.env.VO_AGENT_SKILL_DIR || skillDir('voiceagent-evidence-driven-optimizer');
export function aoPython(args, { timeoutMs = 3600000, log = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), args, { cwd: AO_SKILL, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', b => { out += b; if (out.length > 32e6) child.kill(); });
    child.stderr.on('data', b => { err = (err + b).slice(-12000); });
    const timer = setTimeout(() => { child.kill('SIGTERM'); }, timeoutMs);
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('close', code => { clearTimeout(timer); code === 0 ? resolve(out) : reject(Error(`优化执行器失败：${(err || out || `exit ${code}`).slice(-1800)}`)); });
  });
}
export function jsonOutput(raw) {
  for (let i = raw.indexOf('{'); i >= 0; i = raw.indexOf('{', i + 1)) {
    try { return JSON.parse(raw.slice(i).trim()); } catch {}
  }
  throw Error('优化执行器未返回有效 JSON');
}
