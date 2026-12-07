// companyresolve.mjs —— 数据租户号（companyId）自动解析
// 背景：DLC 取数 SQL 需要 company_id 过滤分区，但用户只填 botId 即可——
//       companyId 可从星球 identity 接口（planet.py）按 bot 反查得到，无需人工填写。
// 优先级：任务参数显式提供 > 会话缓存（data/company-cache.json）> planet identity 实时解析
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const DATA = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data');
const CACHE = path.join(DATA, 'company-cache.json');

const PY = process.env.DSH_PYTHON || 'python3';
const REPO_ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const PLANET_PY = (() => {
  const cands = [
    process.env.VO_AGENT_SKILL_DIR && path.join(process.env.VO_AGENT_SKILL_DIR, 'scripts/planet.py'),
    path.join(REPO_ROOT, '..', '.agents/skills/voiceagent-evidence-driven-optimizer/scripts/planet.py'),
    path.join(REPO_ROOT, 'skills/voiceagent-evidence-driven-optimizer/scripts/planet.py'),
    path.join(process.env.HOME || '', '.agents/skills/voiceagent-evidence-driven-optimizer/scripts/planet.py'),
  ].filter(Boolean);
  return cands.find(p => fs.existsSync(p)) || cands[1];
})();

function loadCache() {
  try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { return {}; }
}
function saveCache(d) {
  try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(CACHE, JSON.stringify(d, null, 1)); } catch { }
}

// planet identity 反查 companyId（成功后缓存，bot 配置不常变）
export function resolveCompanyId(botId, { log = () => { } } = {}) {
  const cache = loadCache();
  const key = String(botId);
  if (cache[key]) return { companyId: cache[key], source: 'cache' };
  if (!fs.existsSync(PLANET_PY)) throw new Error('planet.py 不可用，无法自动解析 companyId');
  const r = spawnSync(PY, [PLANET_PY, 'export', String(botId), '--environment', 'dev', '--out', '/tmp/planet-resolve-' + Date.now()], {
    encoding: 'utf8', timeout: 300000, maxBuffer: 32 * 1024 * 1024,
  });
  // export 输出 JSON 里含 robot.companyId；直接解析 stdout
  const out = (r.stdout || '') + (r.stderr || '');
  let companyId = null;
  try {
    const j = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
    companyId = j?.robot?.companyId ?? j?.companyId ?? null;
  } catch { }
  if (!companyId) {
    // 退化：用 planet.py 内部函数（避免解析 stdout 依赖）
    const r2 = spawnSync(PY, ['-c', `
import sys, json
sys.path.insert(0, ${JSON.stringify(path.dirname(PLANET_PY))})
import planet
p = planet.Planet()
print(json.dumps({"companyId": p.identity(${Number(botId)})["companyId"]}))
`], { encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
    try {
      const o2 = (r2.stdout || '');
      const j2 = JSON.parse(o2.slice(o2.indexOf('{'), o2.lastIndexOf('}') + 1));
      companyId = j2.companyId;
    } catch { }
  }
  if (!companyId) throw new Error('无法自动解析 companyId（planet 会话可能失效）——请手工填写数据租户 company_id');
  cache[key] = String(companyId);
  saveCache(cache);
  log(`companyId 自动解析：bot ${botId} → ${companyId}（已缓存）`);
  return { companyId: String(companyId), source: 'planet' };
}
