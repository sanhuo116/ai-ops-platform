import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { repeatTemplate, repeatAttachments, saveOrderAttachments } from '../server/gdrepeat.mjs';
import { authorize, BASE } from '../server/auth.mjs';
import { createGdWorkflow } from '../server/gdworkflow.mjs';
import { registerGdWorkflowRoutes } from '../server/gdroutes.mjs';
import { parseMultipartAll } from '../server/multipart.mjs';

test('复制模板只包含可编辑输入，清理过期日期；缺失和越界附件明确标记且不能复制', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-repeat-files-'));
  const uploads = path.join(root, 'uploads'); fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(uploads, 'ok'), '材料'); fs.writeFileSync(path.join(root, 'outside'), '不可复制');
  fs.symlinkSync(path.join(root, 'outside'), path.join(uploads, 'link'));
  const order = { id: 'old', type: '话术巡检', call_direction:'inbound', tenant_name:'旧租户名', remarks: '保留备注', due_date: '2026-12-01', submitter: '旧用户', notification: { messageId: 'old' }, auto_task: { taskId: 'old' }, workflow: { jobs: ['old'] }, attachments: [
    { name: '资料.txt', path: path.join(uploads, 'ok'), size: 6 },
    { name: '丢失.txt', path: path.join(uploads, 'missing'), size: 1 },
    { name: '越界.txt', path: path.join(uploads, 'link'), size: 1 },
  ] };
  try {
    const t = repeatTemplate(order, uploads, '2026-12-12');
    assert.equal(t.fields.due_date, ''); assert.equal(t.expiredDueDate, '2026-12-01'); assert.equal(t.fields.remarks, '保留备注'); assert.equal(t.fields.call_direction,'inbound'); assert.equal(t.fields.tenant_name,undefined);
    assert.equal(t.fields.submitter, undefined); assert.equal(t.workflow, undefined); assert.equal(t.auto_task, undefined);
    assert.deepEqual(t.attachments.map(a => a.available), [true, false, false]); assert.doesNotMatch(JSON.stringify(t), new RegExp(root));
    const fields = { source_order_id: 'old', source_attachment_indices: '[0]', source_attachment_version: t.attachmentVersion };
    const copied = repeatAttachments(fields, () => order, uploads);
    const saved = saveOrderAttachments(path.join(uploads, 'new'), copied.files, [{ name: '新资料.txt', content: Buffer.from('新增') }]);
    assert.equal(saved.length, 2); assert.equal(fs.readFileSync(saved[0].path, 'utf8'), '材料'); assert.notEqual(saved[0].path, order.attachments[0].path);
    fs.writeFileSync(saved[0].path, '新单修改'); assert.equal(fs.readFileSync(order.attachments[0].path, 'utf8'), '材料');
    assert.equal(fs.statSync(saved[0].path).mode & 0o777, 0o600);
    for (const value of ['[1]', '[2]', '[-1]', '[0,0]', '[null]', '["0"]', '{}', 'invalid']) assert.throws(() => repeatAttachments({ ...fields, source_attachment_indices: value }, () => order, uploads));
    assert.throws(() => repeatAttachments({ ...fields, source_attachment_version: 'stale' }, () => order, uploads), /附件已变更/);
    assert.throws(() => repeatTemplate(null, uploads), /原工单不存在/);
    order.due_date = '2026-12-12'; assert.equal(repeatTemplate(order, uploads, '2026-12-12').fields.due_date, '2026-12-12');
    assert.throws(() => saveOrderAttachments(path.join(uploads, 'failed'), [{ file: '/missing', name: '丢失' }], []));
    assert.equal(fs.existsSync(path.join(uploads, 'failed')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('HTTP所有状态含历史工单可复制；真实附件独立保存、当前用户重新确认下发且原单不变', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-repeat-http-')), db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE gd_orders(id TEXT PRIMARY KEY,status TEXT)');
  fs.writeFileSync(path.join(dir, 'source.txt'), '原需求'); fs.writeFileSync(path.join(dir, 'remove.txt'), '不再需要');
  const old = { id: 'old', type: '话术制作', media: '文本', version: 'saas', engine: '规则版', receiver: '吉米', tenant_id: '67966', tenant_name: '测试租户', bot_id: '123', period: '2026-12-01~2026-12-03', due_date: '2099-12-31', title: '原工单', requirements: '原需求', remarks: '原备注', submitter: '原提交人', status: 'done', status_detail: '旧完成说明', auto_task: { module: 'demo', taskId: 'old-demo' }, notification: { messageId: 'old-message' }, attachments: [
    { name: '原资料.txt', path: path.join(dir, 'source.txt'), size: 9 }, { name: '移除.txt', path: path.join(dir, 'remove.txt'), size: 12 },
  ] };
  const orders = new Map([['old', structuredClone(old)]]), routes = [], dispatched = [], analyzed = [];
  db.prepare('INSERT INTO gd_orders VALUES(?,?)').run('old', 'done');
  const getOrder = id => structuredClone(orders.get(id));
  const updateOrder = (id, patch) => { orders.set(id, { ...orders.get(id), ...patch }); db.prepare('UPDATE gd_orders SET status=? WHERE id=?').run(orders.get(id).status, id); return getOrder(id); };
  const w = createGdWorkflow({ db, getOrder, updateOrder, analyze: async o => { analyzed.push(o); return { summary: '新需求制作关键词', operations: [{ id: 'op1', kind: 'kw', selected: true, params: { questions: '新问题' }, dependsOn: [] }] }; }, dispatch: async ({ job }) => { dispatched.push(job); return [{ id: job.id, module: 'kw' }]; }, readTask: () => ({ status: 'running' }), send: async () => ({ ok: true, messageId: 'fixture' }), resolveIdentity: async () => 'ou_newowner' });
  registerGdWorkflowRoutes((method, re, fn) => routes.push({ method, re, fn }), w, { ok: (data, code = 200) => ({ __json: true, code, data }), parseMultipartAll, createOrder: (id, o) => { orders.set(id, { ...o, id }); db.prepare('INSERT INTO gd_orders VALUES(?,?)').run(id, o.status); }, getOrder, listOrders: () => [...orders.values()], updateOrder, uploadDir: dir });
  const people = { current: { id: 'new-owner', name: '新提交人' }, previous: { id: 'old-owner', name: '原提交人' } };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local'); if (await authorize(req, res, url, async k => people[k] || null) !== true) return;
      const p = url.pathname.slice(BASE.length), route = routes.find(r => r.method === req.method && r.re.test(p));
      if (!route) { res.writeHead(404); return res.end(); }
      let body = {};
      if (!(req.headers['content-type'] || '').includes('multipart/form-data')) { let text = ''; for await (const b of req) text += b; if (text) body = JSON.parse(text); }
      const r = await route.fn(p.match(route.re), body, url.searchParams, req, req.headers, res); res.writeHead(r.code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r.data));
    } catch (e) { res.writeHead(500); res.end(e.message); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (p, cookie, body) => fetch(origin + BASE + p, { method: body ? 'POST' : 'GET', headers: { ...(cookie ? { cookie } : {}), ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const login = async key => { const a = await request('/auth/start'), c = a.headers.getSetCookie()[0].split(';')[0], next = new URL(a.headers.get('location'), origin).searchParams.get('next'), r = await fetch(origin + '/ga' + next, { headers: { cookie: c + '; govaide_session=' + key }, redirect: 'manual' }); return r.headers.getSetCookie().at(-1).split(';')[0]; };
  try {
    assert.equal((await request('/api/gd/orders/old/repeat-template')).status, 401);
    assert.equal((await request('/api/gd/orders', null, { type: '话术巡检', requirements: '测试' })).status, 401);
    const current = await login('current'), previous = await login('previous');
    assert.equal((await request('/api/gd/orders/missing/repeat-template', current)).status, 404);
    for (const status of ['submitted','received','overdue','rejected','cancelled','analyzing','needs_info','awaiting_scope','processing','awaiting_receiver','awaiting_acceptance','rework','done']) {
      orders.get('old').status = status;
      assert.equal((await request('/api/gd/orders/old/repeat-template', current)).status, 200, status);
    }
    orders.set('old', structuredClone(old));
    const t = await (await request('/api/gd/orders/old/repeat-template', current)).json();
    assert.equal(orders.size, 1); assert.equal(analyzed.length, 0); assert.equal(dispatched.length, 0);
    const fields = { ...t.fields, title: '修改后的新工单', requirements: '新需求', remarks: '新备注', bot_id: '456', source_order_id: 'old', source_attachment_indices: '[0]', source_attachment_version: t.attachmentVersion, submitter: '伪造旧用户', status: 'done', auto_task: old.auto_task, workflow: { confirmed_revision: 1 } };
    const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === 'string' ? v : JSON.stringify(v)); fd.append('files', new Blob(['新材料']), '新增.txt');
    const response = await request('/api/gd/orders', current, fd); assert.equal(response.status, 200);
    const { id } = await response.json(); await new Promise(r => setImmediate(r)); let fresh = w.get(id);
    assert.notEqual(id, 'old'); assert.equal(fresh.source_order_id, 'old'); assert.equal(fresh.submitter, '新提交人'); assert.equal(fresh.workflow.submitter_id, 'account:new-owner'); assert.equal(fresh.workflow.confirmed_revision, null); assert.deepEqual(fresh.workflow.jobs, []);
    assert.equal(fresh.auto_task, undefined); assert.equal(fresh.notification, undefined); assert.equal(fresh.title, '修改后的新工单'); assert.equal(fresh.requirements, '新需求'); assert.equal(fresh.remarks, '新备注'); assert.equal(fresh.bot_id, '456');
    assert.deepEqual(fresh.attachments.map(a => a.name), ['原资料.txt', '新增.txt']); assert.equal(fs.readFileSync(fresh.attachments[0].path, 'utf8'), '原需求'); assert.equal(fs.readFileSync(fresh.attachments[1].path, 'utf8'), '新材料');
    assert.notEqual(fresh.attachments[0].path, old.attachments[0].path); assert.deepEqual(getOrder('old'), old); assert.equal(analyzed.at(-1).bot_id, '456'); assert.equal(dispatched.length, 0); assert.equal(fresh.status, 'awaiting_scope');
    assert.equal((await request(`/api/gd/orders/${id}/confirm`, previous, { revision: 1 })).status, 403);
    assert.equal((await request(`/api/gd/orders/${id}/confirm`, current, { revision: 1 })).status, 200); await w.tick(); assert.equal(dispatched.length, 1); assert.equal(w.get(id).status, 'processing'); assert.deepEqual(getOrder('old'), old);
    const before = orders.size;
    assert.equal((await request('/api/gd/orders', current, { ...fields, source_attachment_indices: '[999]' })).status, 400);
    assert.equal((await request('/api/gd/orders', current, { ...fields, source_attachment_version: 'stale' })).status, 409);
    fs.rmSync(old.attachments[0].path);
    const missing = await request('/api/gd/orders', current, fields); assert.equal(missing.status, 409); assert.match((await missing.json()).error, /原资料.txt.*重新上传/); assert.equal(orders.size, before);
  } finally { await new Promise(r => server.close(r)); db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});


test('旧工单库迁移后保留原单，新单复制来源在重启后仍可追溯', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-repeat-store-'));
  try {
    fs.mkdirSync(path.join(dir, 'server'));
    fs.copyFileSync(new URL('../server/store.mjs', import.meta.url), path.join(dir, 'server/store.mjs'));
    const scripts = [
      `import {createGdOrder,db} from './server/store.mjs';
       createGdOrder('old',{type:'话术巡检',receiver:'吉米',submitter:'原用户',title:'原单',status:'done',attachments:[]});
       db.exec('ALTER TABLE gd_orders DROP COLUMN source_order_id'); db.exec('ALTER TABLE gd_orders DROP COLUMN call_direction'); db.close();`,
      `import assert from 'node:assert/strict';import {createGdOrder,getGdOrder,db} from './server/store.mjs';
       assert.equal(getGdOrder('old').title,'原单'); assert.equal(getGdOrder('old').status,'done');
       assert.equal(getGdOrder('old').source_order_id,null);
       createGdOrder('new',{type:'话术巡检',receiver:'吉米',submitter:'新用户',title:'新单',status:'analyzing',source_order_id:'old',call_direction:'inbound',attachments:[]});
       db.close();`,
      `import assert from 'node:assert/strict';import {getGdOrder,db} from './server/store.mjs';
       assert.equal(getGdOrder('new').source_order_id,'old');assert.equal(getGdOrder('new').call_direction,'inbound');assert.equal(getGdOrder('new').submitter,'新用户');
       assert.equal(getGdOrder('old').status,'done');db.close();`,
    ];
    for (const script of scripts) {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, encoding: 'utf8', timeout: 10000 });
      assert.equal(result.status, 0, result.stderr + result.stdout);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
