// envcheck.mjs —— 环境自检与迁移资源导出（新机器部署自助拉齐）
// 能力：
//  ① GET  /api/env/check        环境自检：技能包/种子库/数据库/DLC凭据/星球登录态 一览
//  ② GET  /api/env/export       打包导出：仓库内置技能 + 种子库 → zip（供另一台机器解压即用）
//  ③ POST /api/env/seed-import  种子库导入数据库（幂等，已存在则 skip）
//  ④ POST /api/env/seed-export  从当前数据库反向导出种子库（把本机最新正则库固化成 json）
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { skillDir, pythonBin, reviewSkillDir, REPO } from './skillpaths.mjs';
import { getLlmStatus } from './llm.mjs';
import { checkPlanetSession, checkCdp, moduleReadiness } from './runtimehealth.mjs';
import { capabilityConfig } from './capabilitymcp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const REQUIRED_SKILLS = [
  { name: 'inbound-inspection-report', role: '呼入全量语义巡检（含余杭），Word与PDF', need: ['scripts/extract.py','scripts/upload.py','scripts/review.mjs','scripts/refine.mjs','scripts/finalize.mjs','scripts/report.py'] },
  { name: 'qushu-xunjian', role: '巡检取数（腾讯云 DLC 呼入／外呼明细导出）', need: ['scripts/fetch_outbound.py', 'scripts/tencent_query.py'] },
  { name: 'saas-xunjian-tongyong', role: '语音呼入／外呼通用巡检报告（含余杭社保）', need: ['scripts/generate_report.py'] },
  { name: 'hangzhoushebao-report', role: '杭州社保数据分析报告', need: ['scripts/generate_hangzhoushebao_report.py'] },
  { name: 'chatbot-xjbg', role: '文本项目巡检报告', need: ['scripts/generate_text_project_report.py'] },
  { name: 'leitu-branch-question', role: '垒土分支/问题库/发布', need: ['scripts/branch.mjs', 'scripts/question.mjs'] },
  { name: 'zhengze-shengcheng', role: '正则自动生成引擎', need: ['scripts/gen-engine.mjs'] },
  { name: 'voiceagent-evidence-driven-optimizer', role: '星球会话与 Agent 回归执行器', need: ['scripts/planet.py', 'scripts/regression.py'] },
  { name: 'persona-test-corpus', role: 'MCP人设到测试语料', need: ['SKILL.md'] },
];
export const EXTRA_SKILLS = [
  { name: 'zhijian-all', role: 'Agent 质检规则引擎', need: ['scripts/zhijian/core.py', 'scripts/zhijian/transcript.py', 'scripts/zhijian/facts.py', 'scripts/zhijian/grounding.py'] },
];

// 单个技能完整性：目录存在 + 关键脚本齐全
export function checkSkills(definitions = REQUIRED_SKILLS) {
  return definitions.map(sk => {
    const dir = sk.name === 'zhijian-all' ? reviewSkillDir() : skillDir(sk.name);
    const missing = dir ? sk.need.filter(f => !fs.existsSync(path.join(dir, f))) : sk.need;
    return {
      name: sk.name, role: sk.role, ok: !!dir && missing.length === 0,
      dir: dir ? dir.replace(os.homedir(), '~') : null,
      source: dir ? (dir.startsWith(REPO) ? 'repo' : 'home') : null,
      missingFiles: missing,
    };
  });
}

// 种子库状态（文件 + DB 行数）
export async function checkSeed() {
  const { db } = await import('./store.mjs');
  const files = [
    path.join(__dirname, '..', 'data', 'seed', 'regexlib.json'),
    path.join(REPO, 'seed', 'regexlib.json'),
  ].map(f => ({ path: f.replace(os.homedir(), '~'), exists: fs.existsSync(f), size: fs.existsSync(f) ? fs.statSync(f).size : 0 }));
  const dbCount = {
    libs: db.prepare('SELECT COUNT(*) c FROM regexlib').get().c,
    kws: db.prepare('SELECT COUNT(*) c FROM regex_kw').get().c,
  };
  let fileCount = null;
  const anyFile = files.find(f => f.exists);
  if (anyFile) {
    try {
      const j = JSON.parse(fs.readFileSync(anyFile.path.replace('~', os.homedir()), 'utf8'));
      fileCount = { branches: (j.branches || []).length, questions: (j.questions || []).length };
    } catch { }
  }
  return { files, dbCount, fileCount, ok: dbCount.libs > 0 || !!fileCount };
}

// DLC 凭据（只查是否存在，不读取明文）
export function checkDlcCredentials() {
  const py = pythonBin();
  const script = skillDir('qushu-xunjian') && path.join(skillDir('qushu-xunjian'), 'scripts', 'keychain_credentials.py');
  if (!script) return { ok: false, detail: 'keychain_credentials.py 缺失' };
  const probe = `
import sys, json
sys.path.insert(0, ${JSON.stringify(path.dirname(script))})
try:
    import keychain_credentials as kc
    sid, key, uin = None, None, None
    try: sid, key = kc.load_credentials()
    except Exception: pass
    try: uin = kc.load_uin()
    except Exception: pass
    print(json.dumps({"ok": bool(sid and key and uin), "has_secret_id": bool(sid), "has_secret_key": bool(key), "has_uin": bool(uin)}))
except Exception as e:
    print(json.dumps({"ok": False, "detail": str(e)[:100]}))
`;
  const r = spawnSync(py, ['-c', probe], { encoding: 'utf8', timeout: 30000 });
  const line = (r.stdout || '').split('\n').map(s => s.trim()).filter(l => l.startsWith('{')).pop();
  try { return JSON.parse(line); } catch { return { ok: false, detail: '凭据探测失败' }; }
}

export function checkPython() {
  const modules = ['PIL', 'docx', 'openpyxl', 'requests', 'websockets', 'xlrd', 'pypdf', 'pandas'];
  const probe = `
import importlib, json
missing = []
for name in ${JSON.stringify(modules)}:
    try: importlib.import_module(name)
    except ImportError: missing.append(name)
print(json.dumps({"ok": not missing, "missingModules": missing}))
`;
  const r = spawnSync(pythonBin(), ['-B', '-c', probe], { encoding: 'utf8', timeout: 30000 });
  try { return { ...JSON.parse(r.stdout), executable: pythonBin() }; }
  catch { return { ok: false, executable: pythonBin(), detail: 'Python 环境不可用或依赖检查失败' }; }
}

// 星球 API 会话独立于 CDP；检查不触发登录/自愈。
export async function checkPlanet() {
  return checkPlanetSession();
}

export function checkPdfConverter() {
  const candidates = [process.env.AIOPS_SOFFICE, path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override/soffice'), (spawnSync('which', ['soffice'], {encoding:'utf8'}).stdout||'').trim()].filter(Boolean);
  const executable = candidates.find(p => {try {fs.accessSync(p, fs.constants.X_OK); return true;}catch{return false;}});
  return {ok:!!executable, executable:executable||null, detail:executable?'Word/PDF转换器可用':'请安装LibreOffice无头转换器并设置AIOPS_SOFFICE'};
}

// 全量自检
export async function envCheck() {
  const skills = checkSkills();
  const extraSkills = checkSkills(EXTRA_SKILLS);
  const [seed, planet, cdp] = await Promise.all([checkSeed(), checkPlanet(), checkCdp()]);
  const dlc = checkDlcCredentials();
  const python = checkPython();
  const llm = getLlmStatus();
  const pdf = checkPdfConverter();
  const skillsOk = skills.every(s => s.ok);
  const coreReady = skillsOk && seed.ok && python.ok;
  const reviewEngine = { ok: extraSkills.every(s => s.ok) };
  const mcpConfig=capabilityConfig();
  const personaMcp={configured:!!(mcpConfig.url&&mcpConfig.token),detail:'仅检查服务端配置；调用时核验连接与工具，不返回凭据'};
  return {
    checkedAt: new Date().toISOString(),
    skills,
    extraSkills,
    seed,
    dlc,
    planet,
    python,
    llm,
    cdp,
    pdf,
    personaMcp,
    modules: moduleReadiness({ skillsOk, python, dlc, llm, planet, cdp, reviewEngine, pdf }),
    db: { platform: fs.existsSync(path.join(__dirname, '..', 'data', 'platform.db')) },
    summary: {
      skillsOk: skills.filter(s => s.ok).length, skillsTotal: skills.length,
      seedOk: seed.ok, dlcOk: dlc.ok, planetOk: planet.ok, pythonOk: python.ok,
      llmOk: llm.ok, cdpOk: cdp.ok, coreReady,
      reviewEngineOk: reviewEngine.ok, pdfOk: pdf.ok,
      ready: coreReady && reviewEngine.ok && dlc.ok && llm.ok && planet.ok && cdp.ok && pdf.ok,
    },
  };
}

// 打包导出：skills/ + seed/ → zip（跨机器迁移用）
export function exportResources(outZip) {
  const src = REPO;
  const items = [];
  if (fs.existsSync(path.join(src, 'skills'))) items.push('skills');
  if (fs.existsSync(path.join(src, 'seed'))) items.push('seed');
  if (!items.length) throw new Error('无可导出资源（skills/ 与 seed/ 均不存在）');
  const out = outZip || path.join(os.tmpdir(), `aiops-resources-${Date.now()}.zip`);
  // 用 python zipfile 保证中文文件名跨平台
  const py = pythonBin();
  const code = `
import zipfile, os, sys
root, out = sys.argv[1], sys.argv[2]
items = sys.argv[3:]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for it in items:
        base = os.path.join(root, it)
        for dp, dns, fns in os.walk(base):
            dns[:] = [d for d in dns if d not in ('__pycache__', 'node_modules', '.git')]
            for fn in fns:
                if fn.endswith(('.pyc', '.DS_Store')): continue
                fp = os.path.join(dp, fn)
                z.write(fp, os.path.relpath(fp, root))
print(out)
`;
  const r = spawnSync(py, ['-c', code, src, out, ...items], { encoding: 'utf8', timeout: 180000 });
  if (r.status !== 0) throw new Error(`打包失败：${(r.stderr || '').slice(0, 200)}`);
  return { path: out, size: fs.statSync(out).size, items };
}

// 种子库导入（幂等）
export async function importSeed() {
  const { loadSeedLib, db } = await import('./store.mjs');
  const before = db.prepare('SELECT COUNT(*) c FROM regexlib').get().c;
  const res = loadSeedLib();
  const after = db.prepare('SELECT COUNT(*) c FROM regexlib').get().c;
  return { ...res, before, after, added: after - before };
}

// 从 DB 反向导出种子（固化当前最新正则库）
export async function exportSeed(outFile) {
  const { db } = await import('./store.mjs');
  const out = outFile || path.join(REPO, 'seed', 'regexlib.json');
  const grab = kind => db.prepare('SELECT * FROM regexlib WHERE kind=? ORDER BY id').all(kind).map(r => ({
    id: r.id, kind: r.kind, name: r.name, label: r.label,
    scenes: (() => { try { return JSON.parse(r.scenes || '[]'); } catch { return []; } })(),
    status: r.status, kwCount: r.kw_count, gmtModified: r.gmt_modified,
    kwList: db.prepare('SELECT kw_id AS id, text FROM regex_kw WHERE lib_id=? AND kind=? ORDER BY kw_id').all(r.id, kind),
  }));
  const data = { branches: grab('branch'), questions: grab('question') };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(data));
  return { path: out, branches: data.branches.length, questions: data.questions.length, size: fs.statSync(out).size };
}
