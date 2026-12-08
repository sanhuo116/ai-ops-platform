// 新建全局正则分支（垒土分支）+ 提交审核 + 审核通过 + 导入场景
// 用法: node branch.mjs <companyId> <jsonFile> [sceneId=659]
// jsonFile 格式: [{"name":"临平街道","regex":"(?<!...)..."}, ...]
// 会话自动确保：复用活 COS 标签页，失效则自动切马甲。
import { evalOnTab, ensureCosSession } from './lib.mjs';
import fs from 'node:fs';

const args = process.argv.slice(2);
const companyId = Number(args[0]);
const jsonFile = args[1];
const sceneId = Number(args[2] || 659);
if (!companyId || !jsonFile) {
  console.error('用法: node branch.mjs <companyId> <jsonFile> [sceneId=659]');
  process.exit(1);
}
const items = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));

const sess = await ensureCosSession(companyId);
console.error(`[session] ${sess.host} ${sess.reused ? '(复用现有标签页会话)' : '(切马甲新建)'}`);

const result = await evalOnTab(sess.host, `
  const items = ${JSON.stringify(items)};
  const sceneId = ${sceneId};
  const out = { created: [], audited: [], imported: null, errors: [] };
  const post = (u, b) => fetch('/bygw/api/crm/botlab' + u, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  const get = (u) => fetch('/bygw/api/crm/botlab' + u, { credentials: 'include' }).then(r => r.json());

  for (const it of items) {
    // 0) 同名幂等检查：已存在同名分支（任意状态）则跳过创建，仅继续导入
    const ls = await get('/regex/side/list?pageNum=1&pageSize=10&searchKey=' + encodeURIComponent(it.name));
    const dup = (ls.data?.data || []).find(x => x.name === it.name);
    if (dup) { out.created.push({ name: it.name, id: dup.id, existed: true, status: dup.status }); continue; }

    // 1) 创建（keywordList 里直接放正则字符串；isAudit:false 不自动提审）
    const add = await post('/regex/side/add', { name: it.name, keywordList: [it.regex], isAudit: false });
    if (add.code !== 200) { out.errors.push({ name: it.name, step: 'add', resp: add }); continue; }
    const sideId = typeof add.data === 'number' ? add.data : (add.data?.id ?? add.data);
    out.created.push({ name: it.name, id: sideId });

    // 2) 提交上线审核申请（type:3 才生成审核单；type:1 只改状态不生成单据）
    const ap = await post('/regex/side/apply', { botSideIds: [sideId], type: 3, remark: (it.remark || '垒土街道分支上线申请') });

    // 3) 审核通过（载荷：botQuestionId=审核单id, botSideId=分支id, status:2=通过）
    const audit = await get('/regex/side/getSideAudit?botSideId=' + sideId);
    const auditId = audit.data?.id;
    if (auditId) {
      const au = await post('/regex/side/audit', { botQuestionId: auditId, botSideId: sideId, status: 2, remark: '审核通过' });
      out.audited.push({ id: sideId, applyCode: ap.code, auditId, auditCode: au.code });
    } else {
      out.audited.push({ id: sideId, applyCode: ap.code, auditId: null, note: 'getSideAudit 无单据' });
    }
  }

  // 4) 导入场景
  const ids = out.created.map(c => c.id).filter(Boolean);
  if (ids.length) {
    const im = await post('/regex/side/importToScene', { botSceneId: sceneId, botQuestionIds: ids, isCover: false });
    out.imported = { code: im.code, count: ids.length };
  }

  // 5) 回读校验
  out.verify = [];
  for (const c of out.created) {
    const g = await get('/regex/side/getSideBySideId?botSideId=' + c.id);
    const ref = await get('/regex/side/sceneReference?botSideId=' + c.id + '&pageNum=1&pageSize=5');
    out.verify.push({ id: c.id, name: g.data?.name, status: g.data?.status, kw: (g.data?.keywordList || []).map(k => k.keyword), scenes: (ref.data || []).map(x => x.name) });
  }
  return JSON.stringify(out);
`);

console.log(typeof result === 'string' ? JSON.stringify(JSON.parse(result), null, 1) : JSON.stringify(result, null, 1));
