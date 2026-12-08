// 场景发布 + 发布审核（底部审核按钮等价调用）+ 结果轮询
// 用法: node publish.mjs <companyId> [sceneId=659]
import { evalOnTab, ensureCosSession } from './lib.mjs';

const args = process.argv.slice(2);
const companyId = Number(args[0]);
const sceneId = Number(args[1] || 659);
if (!companyId) { console.error('用法: node publish.mjs <companyId> [sceneId=659]'); process.exit(1); }

const sess = await ensureCosSession(companyId);
console.error(`[session] ${sess.host} ${sess.reused ? '(复用现有标签页会话)' : '(切马甲新建)'}`);

const result = await evalOnTab(sess.host, `
  const S = ${sceneId};
  const out = { steps: [] };
  const post = (u, b) => fetch('/bygw/api/crm/botlab' + u, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  const get = (u) => fetch('/bygw/api/crm/botlab' + u, { credentials: 'include' }).then(r => r.json());
  const snap = async () => {
    const s = await get('/scene/get?botSceneId=' + S);
    const d = await get('/scene/deployResult?botSceneId=' + S);
    return { st: s.data?.status, dr: d.data?.status, dt: s.data?.deployTime, ver: s.data?.version };
  };

  out.before = await snap();

  // 已是已发布且无新任务：直接返回（用户可重发触发新一轮）
  if (out.before.st === 2 && out.before.dr === 2) {
    out.note = '场景已是已发布状态（st=2/dr=2）。如内容有新变更请重跑本脚本触发重新发布。';
    out.after = out.before;
  } else {
    // 1) 提交发布。405 = 发布锁占用（上一任务未结束），等待锁过期后自动重试，最多 3 次
    let deployed = false;
    for (let attempt = 1; attempt <= 3 && !deployed; attempt++) {
      const d = await post('/scene/deploy', { botSceneId: S });
      out.steps.push({ step: 'deploy#' + attempt, code: d.code, msg: d.resultMsg });
      if (d.code === 200) { deployed = true; break; }
      // 锁占用：轮询等它结束（st 离开 1/dr 离开 1），每 10s 一次，最多 6 分钟
      for (let i = 0; i < 36; i++) {
        await new Promise(r => setTimeout(r, 10000));
        const s = await snap();
        if (s.st !== 1 || s.dr !== 1) break;
      }
    }
    if (!deployed) { out.error = 'deploy 三次尝试均失败（锁长期占用）'; out.after = await snap(); }
    else {
      // 2) 等发布任务完成（dr 1→0/2；任务未完成时审核是空转，code 200 但无效果）
      for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 10000));
        const s = await snap();
        out.lastSnap = s;
        if (s.st === 1 && s.dr !== 1) break;   // 任务结束，进入待审核
        if (s.st === 3 || s.st === 4) break;   // 发布失败/审核失败，直接报告
        if (s.st === 2) break;                  // 已直接到已发布（无需人工审的链路）
      }
      out.afterDeploy = await snap();

      // 3) 发布审核（UI「审核通过」按钮等价载荷）
      if (out.afterDeploy.st === 1) {
        const rv = await post('/scene/auditScene', { botSceneId: S, status: 2 });
        out.review = { code: rv.code, msg: rv.resultMsg };
        for (let i = 0; i < 10; i++) {
          await new Promise(r => setTimeout(r, 5000));
          const s = await snap();
          if (s.st === 2) break;
        }
      }
      out.after = await snap();
    }
  }
  return JSON.stringify(out);
`, { timeoutMs: 900000 });

console.log(typeof result === 'string' ? JSON.stringify(JSON.parse(result), null, 1) : JSON.stringify(result, null, 1));
