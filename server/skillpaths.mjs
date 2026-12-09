// skillpaths.mjs —— 技能包可移植路径解析
// 优先级：env 显式指定 > 仓库内置 skills/ > ~/.codex/skills > ~/.agents/skills
// 本机新版技能可通过 AIOPS_SKILLS_DIR 显式覆盖。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, '..');

export const REPO = REPO_ROOT;

// 报告/取数运行时优先使用项目独立环境，兼容旧 LaunchAgent 的 DSH_PYTHON。
export function pythonBin() {
  const local = path.join(REPO_ROOT, 'data', 'runtime', 'venv',
    process.platform === 'win32' ? 'Scripts' : 'bin',
    process.platform === 'win32' ? 'python.exe' : 'python');
  return process.env.AIOPS_PYTHON || (fs.existsSync(local) ? local : process.env.DSH_PYTHON || 'python3');
}

export function dlcSkillDir() {
  return skillDir('data-sanhuo') || skillDir('qushu-xunjian');
}

export function planetScript() {
  return process.env.VO_AGENT_SKILL_SCRIPTS
    ? path.join(process.env.VO_AGENT_SKILL_SCRIPTS, 'planet.py')
    : process.env.VO_AGENT_SKILL_DIR
      ? path.join(process.env.VO_AGENT_SKILL_DIR, 'scripts/planet.py')
      : skillFile('voiceagent-evidence-driven-optimizer', 'scripts/planet.py')
        || path.join(REPO_ROOT, 'skills/voiceagent-evidence-driven-optimizer/scripts/planet.py');
}

export function reviewSkillDir() {
  const legacy = path.join(REPO_ROOT, '..', '.agents/skills/zhijian-all');
  return process.env.ZHIJIAN_SKILL_DIR || skillDir('zhijian-all') || (fs.existsSync(legacy) ? legacy : null);
}

// 单个技能目录解析：返回存在的第一个候选
export function skillDir(name) {
  const cands = [
    process.env.AIOPS_SKILLS_DIR && path.join(process.env.AIOPS_SKILLS_DIR, name),
    path.join(REPO_ROOT, 'skills', name),
    path.join(process.env.HOME || '', '.codex/skills', name),
    path.join(process.env.HOME || '', '.agents/skills', name),
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  return null;
}

// 技能内文件解析（scripts/xxx.py 等）
export function skillFile(name, rel) {
  const d = skillDir(name);
  if (!d) return null;
  const f = path.join(d, rel);
  return fs.existsSync(f) ? f : null;
}

// 全量自检：返回 {name, dir, source, ok, files} 列表
export function skillsStatus(names) {
  return names.map(n => {
    const d = skillDir(n);
    const src = d ? (() => {
      if (d.startsWith(path.join(REPO_ROOT, 'skills'))) return 'repo';
      if (d.includes('.codex')) return 'home-codex';
      if (d.includes('.agents')) return 'home-agents';
      return 'env';
    })() : null;
    return { name: n, ok: !!d, dir: d || null, source: src };
  });
}
