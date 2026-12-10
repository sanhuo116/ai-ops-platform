import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const root = path.resolve(new URL('..', import.meta.url).pathname);

test('API写入的备份、幂等、目标租户、重名流程、并发编辑及回读失败均验证', () => {
  const r = spawnSync(path.join(root, 'data/runtime/venv/bin/python'), ['-B', 'tests/test_demo_writer.py'], { cwd: root, encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('历史已生成任务仅补写现有Bot；重复点击合并；未核验成功不能标完成', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-demo-write-'));
  try {
    fs.cpSync(path.join(root, 'server'), path.join(dir, 'server'), { recursive: true });
    fs.symlinkSync(path.join(root, 'skills'), path.join(dir, 'skills'), 'dir');
    const script = `
import assert from 'node:assert/strict';
import {createDemoTask,updateDemoTask,getDemoTask} from './server/demostore.mjs';
import {runDemoTask} from './server/demorunner.mjs';
import {writeDemoTask} from './server/demowrite.mjs';
import {db} from './server/store.mjs';
globalThis.fetch=()=>{throw Error('不能访问浏览器、复制模板或重新调用LLM')};
createDemoTask('recovery',{tenantName:'测试',needNote:'需要'});
updateDemoTask('recovery',{company_id:'67966',bot_id:'6634220',prompt_text:'已生成内容',opening_text:'开场白',status:'done',result:{written:false}});
let writes=0;
const receipt={written:true,readbackVerified:true,botId:'6634220',sceneDefId:10,nodeId:20};
const writer=async task=>{writes++;assert.equal(task.prompt_text,'已生成内容');await new Promise(r=>setTimeout(r,10));return receipt;};
await Promise.all([runDemoTask('recovery',()=>{},{writer}),runDemoTask('recovery',()=>{},{writer})]);
assert.equal(writes,1);assert.equal(getDemoTask('recovery').status,'done');assert.equal(getDemoTask('recovery').result.readbackVerified,true);
for(const result of [{...receipt,readbackVerified:false},{...receipt,botId:'999'}]){
 await assert.rejects(writeDemoTask('recovery',()=>{},{writer:async()=>result}));
 const t=getDemoTask('recovery');assert.equal(t.status,'failed');assert.equal(t.result.written,false);assert.equal(t.bot_id,'6634220');assert.equal(t.prompt_text,'已生成内容');
}
db.close();`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
