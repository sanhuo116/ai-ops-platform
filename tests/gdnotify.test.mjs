import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseDelivery, notifyOrderCreated, resolveReceiverOpenId } from '../server/gdnotify.mjs';

test('当前应用接收人映射明确，未知接收人不误投给其他人', async () => {
  assert.equal(resolveReceiverOpenId('吉米').openId, 'ou_c20dcd86bb123fb8c2dfd85856b80033');
  assert.equal(resolveReceiverOpenId(' 三火 ').openId, 'ou_2211a3ea6935641be0780f7d109a86ef');
  let called = false;
  const r = await notifyOrderCreated({ receiver: '未配置接收人' }, '', async () => { called = true; });
  assert.equal(called, false);
  assert.equal(r.ok, false);
});

test('需要成功信封和消息回执，权限/网络失败保留原因', () => {
  const r = parseDelivery(JSON.stringify({ ok: true, data: { message_id: 'om_test' } }), '');
  assert.equal(r.ok, true);
  assert.equal(r.messageId, 'om_test');
  assert.equal(parseDelivery('{"ok":true}', '').ok, false);
  assert.equal(parseDelivery('', '').ok, false);
  assert.equal(parseDelivery('bad json', '').ok, false);
  const error = parseDelivery('', '{"ok":false,"error":{"code":99992361,"message":"open_id cross app"}}', 1);
  assert.equal(error.ok, false);
  assert.equal(error.code, 99992361);
  assert.equal(error.reason, 'open_id cross app');
  assert.match(error.error, /身份与当前应用不匹配/);
});

test('新工单通知包含需求、接收人、工单深链，并设置幂等键', async () => {
  const r = await notifyOrderCreated({ id: 'test-1', receiver: '吉米', type: '话术制作', requirements: '需求要点', attachments: [] }, '', async (id, text, key) => {
    assert.equal(id, resolveReceiverOpenId('吉米').openId);
    assert.match(text, /需求要点/);
    assert.match(text, /\/aiops\/gd\/orders\?order=test-1/);
    assert.equal(key, 'gd-new-test-1');
    return { ok: true, messageId: 'om_test' };
  });
  assert.equal(r.ok, true);
});

test('真实 CLI 封装异步发送、持久化失败和成功、重启后不重复投递', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-gdnotify-test-'));
  try {
    fs.mkdirSync(path.join(dir, 'server'));
    fs.mkdirSync(path.join(dir, 'bin'));
    for (const name of ['store.mjs', 'gdnotify.mjs', 'gddelivery.mjs', 'gdchannel.mjs']) {
      fs.copyFileSync(new URL('../server/' + name, import.meta.url), path.join(dir, 'server', name));
    }
    fs.writeFileSync(path.join(dir, 'bin/lark-cli'), `#!${process.execPath}
const fs=require('fs');
const args=process.argv.slice(2);
if(args[args.indexOf('--as')+1]!=='bot')process.exit(9);
fs.appendFileSync('calls.txt','send\\n');
setTimeout(()=>{
 if(!fs.existsSync('allow')){process.stderr.write(JSON.stringify({ok:false,error:{message:'permission denied',code:230013}}));process.exit(1);}
 console.log(JSON.stringify({ok:true,data:{message_id:'om_fixture'}}));
},100);
`, { mode: 0o755 });
    const source = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createGdOrder,getGdOrder,updateGdOrder,db} from './server/store.mjs';
import {deliverOrderCreated} from './server/gddelivery.mjs';
if (!getGdOrder('fixture')) {
 createGdOrder('fixture',{type:'话术制作',receiver:'吉米',attachments:[]});
 let ticked=false;setTimeout(()=>ticked=true,20);
 const [a,b]=await Promise.all([deliverOrderCreated('fixture'),deliverOrderCreated('fixture')]);
 assert.equal(a.status,'failed');assert.equal(a.code,230013);assert.deepEqual(a,b);assert.equal(ticked,true);
 assert.equal(fs.readFileSync('calls.txt','utf8').trim().split('\\n').length,1);
 assert.equal(getGdOrder('fixture').notification.status,'failed');
 fs.writeFileSync('allow','1');
 updateGdOrder('fixture',{notification:{status:'sending',attempts:1}});
 const r=await deliverOrderCreated('fixture');
 assert.equal(r.status,'sent');assert.equal(r.messageId,'om_fixture');assert.equal(r.attempts,2);
}
const before=fs.readFileSync('calls.txt','utf8');
await deliverOrderCreated('fixture');
assert.equal(fs.readFileSync('calls.txt','utf8'),before);
assert.equal(getGdOrder('fixture').notification.status,'sent');
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM gd_orders').get().n,1);
db.close();
`;
    for (let i = 0; i < 2; i++) {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
        cwd: dir, env: { ...process.env, PATH: path.join(dir, 'bin') + path.delimiter + process.env.PATH }, encoding: 'utf8', timeout: 10000,
      });
      assert.equal(r.status, 0, r.stderr + r.stdout);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
