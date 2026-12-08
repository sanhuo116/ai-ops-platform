// 一键端到端：确保会话（切马甲）→ 新建分支/问题 → 审核 → 导入 → 场景发布审核
// 用法:
//   node all.mjs <companyId> [--scene 659] [--question "名称" --regex "<正则>"] [--branch-json file]
// 示例:
//   node all.mjs 67966 --scene 659 --question "测试用的一会删" --regex "(?<!没)(测试|测)..."
//   node all.mjs 67966 --scene 659 --branch-json ./streets.json
import { ensureCosSession, closeTab, cleanupSkillTabs } from './lib.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const companyId = Number(args[0]);
const get = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const sceneId = Number(get('--scene', 659));
const question = get('--question');
const regex = get('--regex');
const branchJson = get('--branch-json');

if (!companyId) { console.error('用法: node all.mjs <companyId> [--scene 659] [--question "名" --regex "正则"] [--branch-json file]'); process.exit(1); }

console.log('[1/4] 确保目标租户会话（必要时切马甲）…');
const sess = await ensureCosSession(companyId);
console.log(`  会话就绪: ${sess.host} ${sess.reused ? '(复用现有标签页会话)' : '(切马甲新建)'}`);

const run = (script, argv) => execFileSync('node', [path.join(__dirname, script), ...argv], { encoding: 'utf8', timeout: 1200000 });

if (branchJson) {
  console.log('[2/4] 新建分支 + 审核 + 导入…');
  console.log(run('branch.mjs', [companyId, branchJson, String(sceneId)]));
}
if (question && regex) {
  console.log('[3/4] 新建正则问题 + 审核 + 导入…');
  console.log(run('question.mjs', [companyId, question, regex, String(sceneId)]));
}
console.log('[4/4] 场景发布 + 发布审核…');
console.log(run('publish.mjs', [companyId, String(sceneId)]));
const cleaned = await cleanupSkillTabs();
if (cleaned) console.log(`清理 ${cleaned} 个 skill 产生的标签页（/loading、/500）`);
console.log('完成。');
