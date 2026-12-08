// 新建全局正则问题 + 写正则 + 提交审核 + 审核通过 + 导入场景
// 用法: node question.mjs <companyId> "<standardQuestion>" <regex1> [regex2 ...] [sceneId]
import { evalOnTab, ensureCosSession } from './lib.mjs';

const args = process.argv.slice(2);
const companyId = args[0];
let rest = args.slice(1);
let sceneId = 659;
// 末尾纯数字视为场景 id（正则里通常不含裸数字）
if (rest.length > 1 && /^\d+$/.test(rest[rest.length - 1])) { sceneId = Number(rest.pop()); }
const [question, ...regexes] = rest;

if (!companyId || !question || !regexes.length) {
  console.error('用法: node question.mjs <companyId> "<standardQuestion>" <regex...> [sceneId] [subdomain提示]');
  process.exit(1);
}

// 自动确保会话：复用活标签页或自动切马甲
const sess = await ensureCosSession(Number(companyId));
console.error(`[session] ${sess.host} ${sess.reused ? '(复用)' : '(切马甲新建)'}`);

const result = await evalOnTab(sess.host, `
  const question = ${JSON.stringify(question)};
  const regexes = ${JSON.stringify(regexes)};
  const sceneId = ${sceneId};
  const out = {};
  const post = (u, b) => fetch('/bygw/api/crm/botlab' + u, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  const get = (u) => fetch('/bygw/api/crm/botlab' + u, { credentials: 'include' }).then(r => r.json());

  // 0) 重名检查（同名问题复用 id，避免重复建）
  const ls = await get('/regex/question/list?pageNum=1&pageSize=10&searchKeyword=' + encodeURIComponent(question));
  const existing = (ls.data?.data || []).find(x => x.standardQuestion === question);
  const alreadyDone = existing && existing.status === 2 && (existing.relationSceneNum > 0);
  out.alreadyDone = alreadyDone ? existing.id : null;

  if (alreadyDone) {
    out.qid = existing.id; // 幂等：已审核通过且已关联场景，跳过全部写操作
  } else if (existing) {
    // 已存在但未完成：补齐正则 → 提审 → 通过
    out.qid = existing.id;
    const ed = await post('/regex/question/edit', { botQuestionId: existing.id, standardQuestion: question, keywordList: regexes });
    out.edit = ed.code;
  } else {
    const add = await post('/regex/question/add', { standardQuestion: question, keywordList: regexes });
    if (add.code !== 200) { out.addError = add; }
    out.qid = add.data; // add 直接返回新 id
  }

  if (out.qid && !out.alreadyDone) {
    // 1) 提交上线审核（type:3 生成审核单）
    const ap = await post('/regex/question/apply', { botQuestionIds: [out.qid], type: 3, remark: '垒土测试问题上线申请' });
    out.applyCode = ap.code;

    // 2) 审核通过（⚠ 与分支不同：botQuestionId 传问题 id 本身，传审核单 id 会报 Source must not be null）
    const au = await post('/regex/question/audit', { botQuestionId: out.qid, status: 2, remark: '审核通过' });
    out.auditCode = au.code;

    // 3) 导入场景（导入会同步到场景内）
    const im = await post('/regex/question/importToScene', { botSceneId: sceneId, botQuestionIds: [out.qid], isCover: false });
    out.importCode = im.code;

    // 4) 回读校验
    const g = await get('/regex/question/getQuestionByQuestionId?botQuestionId=' + out.qid);
    out.verify = { id: g.data?.id, name: g.data?.standardQuestion, status: g.data?.status, kwNum: g.data?.keywordNum, scenes: g.data?.botSceneNames, kw: (g.data?.keywordList || []).map(k => k.keyword || k) };
  }
  return JSON.stringify(out);
`);

console.log(typeof result === 'string' ? JSON.stringify(JSON.parse(result), null, 1) : JSON.stringify(result, null, 1));
