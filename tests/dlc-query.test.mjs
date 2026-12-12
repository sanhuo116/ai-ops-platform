import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createDlcQuery } from '../server/dlcquery.mjs';
import { normalizeZjNotification } from '../server/zjresult.mjs';
import { ensureZjResultGroup, resolveSubmitterOpenId } from '../server/zjnotify.mjs';
import { NOTIFICATION_APP_ID, resolveReceiverOpenId } from '../server/gdnotify.mjs';

test('DLC CLI 边界保留云端原因，拒绝未完成、截断和无效结果', () => {
  const result = { ok: true, status: 'SUCCEEDED', operation: 'query_result', rows: [] };
  let response = { status: 0, stdout: JSON.stringify(result) };
  const query = createDlcQuery({ skill: '/fixture', python: 'fixture-python', run: (py, args, opts) => {
    assert.equal(py, 'fixture-python');assert.ok(args.includes('--authorized-table'));assert.ok(opts.timeout > 0);return response;
  } });
  assert.deepEqual(query('SELECT 1', ['fixed-table']), []);
  for (const invalid of [{ ...result, status: 'RUNNING', task_id: 'pending' }, { ...result, rows: null }, { ...result, truncated: true }]) {
    response = { status: 0, stdout: JSON.stringify(invalid) };
    assert.throws(() => query('SELECT 1', ['fixed-table']), /未完成|无效|截断/);
  }
  response = { status: 1, stderr: 'DLC 重试 1/3\n云端原因：AMBIGUOUS_REFERENCE dt' };
  assert.throws(() => query('SELECT 1', ['fixed-table']), /AMBIGUOUS_REFERENCE/);
  response = { status: null, error: new Error('ETIMEDOUT') };
  assert.throws(() => query('SELECT 1', ['fixed-table']), /ETIMEDOUT/);
});

test('通知空值、失败缺字段和建群原因均保留为独立失败状态', () => {
  assert.equal(normalizeZjNotification(undefined).ok, false);
  assert.ok(normalizeZjNotification(null).error);
  const r = normalizeZjNotification({ ok: false, reason: 'group-create-failed', detail: '群权限不足', groupName: 'fixture' });
  assert.equal(r.error, '群权限不足');assert.deepEqual(r.fails, []);assert.equal(r.sent, 0);
  assert.equal(normalizeZjNotification({ ok: true, fails: ['2026-12-08'] }).ok, false);
});

test('质检建群与工单复用已核实的当前应用身份，收件人去重（模拟 CLI，不建群）', async () => {
  const owner = resolveReceiverOpenId('三火').openId;
  assert.equal(resolveSubmitterOpenId('三火'), owner);
  assert.equal(resolveSubmitterOpenId('sanhuo@byai.com'), owner);
  const chatId = 'oc_' + '1'.repeat(32);
  const result = await ensureZjResultGroup({ taskName: 'synthetic', botLabel: '测试助手', submitter: '三火' }, {
    logEvent: () => {}, run: args => {
      if (args.includes('+chat-search')) return { ok: true, out: '{"ok":true,"data":{"chats":[]}}' };
      assert.ok(args.includes('+chat-create'));
      assert.equal(args[args.indexOf('--users') + 1], owner);
      assert.equal(args[args.indexOf('--bots') + 1], NOTIFICATION_APP_ID);
      return { ok: true, out: JSON.stringify({ ok: true, data: { chat_id: chatId } }) };
    },
  });
  assert.equal(result.chatId, chatId);
});

test('规则优化与质检按日历区间生成呼入/外呼SQL，日期优先天数且含首尾', () => {
  const root = path.resolve(new URL('..', import.meta.url).pathname);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-dlc-sql-'));
  try {
    fs.cpSync(path.join(root, 'server'), path.join(dir, 'server'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src'));
    fs.copyFileSync(path.join(root, 'src/dateRange.js'), path.join(dir, 'src/dateRange.js'));
    fs.mkdirSync(path.join(dir, 'fake-skill/scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'fake-skill/scripts/tencent_query.py'), '');
    fs.writeFileSync(path.join(dir, 'fake-skill/scripts/keychain_credentials.py'), 'console.log("fixture")');
    fs.writeFileSync(path.join(dir, 'server/skillpaths.mjs'), `export const dlcSkillDir=()=>${JSON.stringify(path.join(dir,'fake-skill'))};export const pythonBin=()=>${JSON.stringify(process.execPath)};export const reviewSkillDir=()=>null;`);
    fs.writeFileSync(path.join(dir, 'server/dlcquery.mjs'), `import assert from 'node:assert/strict';import fs from 'node:fs';export function dlcQuery(sql){assert.match(sql,/>= '20240229'/);assert.match(sql,/<= '20240301'/);fs.appendFileSync('sql.log',sql+'\\n');if(sql.includes('inbound_instance_log')){assert.match(sql,/l\\.dt >= '[0-9]+' AND l\\.dt <= '[0-9]+'/);assert.doesNotMatch(sql,/AND dt\\b/);return [{call_id:'a',speaker_type:'AI',content:'您好',start_time:'2024-02-29 09:00:00'}]}assert.match(sql,/dwd_call_call_instance_sh_di/);return [{call_instance_id:'a',content:['1:AI:您好'],start_time:'2024-03-01 09:00:00'}]}`);
    fs.writeFileSync(path.join(dir, 'server/companyresolve.mjs'), 'export function resolveCompanyId(){throw Error("测试禁止真实解析租户")}');
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
import assert from 'node:assert/strict';import fs from 'node:fs';import {stageFetch} from './server/pipeline.mjs';import {stageFetch as fetchZj} from './server/zjpipeline.mjs';import {createZjTask,getZjTask} from './server/zjstore.mjs';import {db} from './server/store.mjs';
for(const table of ['inbound','outbound']){
 const params={table,companyId:'2',periodStart:'2024-02-29',periodEnd:'2024-03-01',days:999};
 fs.mkdirSync('data/tasks/'+table,{recursive:true});const r=await stageFetch(table,{bot_id:'1',company_id:'2',params});assert.equal(r.calls.length,1);assert.equal(r.calls[0].turns.length,1);
 const id='qc-'+table;createZjTask(id,'1',params);fs.mkdirSync('data/zj-tasks/'+id,{recursive:true});assert.equal(await fetchZj(id,{...getZjTask(id),params}),1);assert.match(fs.readFileSync('data/zj-tasks/'+id+'/calls.jsonl','utf8'),/2024-0[23]-/);
}
assert.equal((fs.readFileSync('sql.log','utf8').match(/SELECT/g)||[]).length,4);db.close();
`], { cwd: dir, encoding: 'utf8', timeout: 10000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
