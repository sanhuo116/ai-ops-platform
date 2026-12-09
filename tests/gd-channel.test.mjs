import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
test('工单固定使用可用机器人应用；邮箱经union_id转换，未知人不误投；只凭回执判成功',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-gd-channel-'));
 try{fs.mkdirSync(path.join(dir,'server'));fs.mkdirSync(path.join(dir,'bin'));for(const f of ['gdchannel.mjs','gdnotify.mjs'])fs.copyFileSync(new URL('../server/'+f,import.meta.url),path.join(dir,'server',f));
 fs.writeFileSync(path.join(dir,'bin/lark-cli'),`#!${process.execPath}
const fs=require('fs'),a=process.argv.slice(2),app=a[a.indexOf('--profile')+1];fs.appendFileSync('calls.jsonl',JSON.stringify(a)+'\\n');
let data={};
if(a.includes('+search-user')){if(app!=='cli_a941fd0dc7795bb3')process.exit(2);data={users:[{open_id:'ou_source',enterprise_email:'member@example.com'}]};}
else if(a.includes('GET')){data={user:app==='cli_a941fd0dc7795bb3'?{union_id:'on_bridge'}:{open_id:'ou_correct_app',name:'成员'}};}
else if(a.includes('+messages-send')){if(app!=='cli_aaea1b9ba8619be0'||a[a.indexOf('--as')+1]!=='bot')process.exit(3);data={message_id:'om_sent'};}
console.log(JSON.stringify({ok:true,identity:'bot',data}));
`,{mode:0o755});
 const script=`import assert from 'node:assert/strict';import fs from 'node:fs';import {resolveWorkflowReceiver,resolveWorkflowIdentity,sendWorkflowText,GD_NOTIFICATION_APP} from './server/gdchannel.mjs';
assert.equal(GD_NOTIFICATION_APP,'cli_aaea1b9ba8619be0');assert.equal(resolveWorkflowReceiver('吉米').openId,'ou_d341d90a81086332ece8be47b00bc3a1');assert.equal(resolveWorkflowReceiver('陌生人').openId,null);assert.equal(await resolveWorkflowIdentity({name:'未知'}),null);
assert.equal(await resolveWorkflowIdentity({name:'成员',email:'member@example.com'}),'ou_correct_app');
const r=await sendWorkflowText('ou_correct_app','工单验收通知','gd-fixture-key');assert.equal(r.ok,true);assert.equal(r.messageId,'om_sent');assert.equal(r.appId,GD_NOTIFICATION_APP);
const calls=fs.readFileSync('calls.jsonl','utf8').trim().split('\\n').map(JSON.parse);assert.equal(calls.length,4);assert.ok(calls[2].some(x=>x.endsWith('/on_bridge')));assert.equal(calls[3][calls[3].indexOf('--user-id')+1],'ou_correct_app');`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:dir,env:{...process.env,PATH:path.join(dir,'bin')+path.delimiter+process.env.PATH},encoding:'utf8',timeout:10000});assert.equal(r.status,0,r.stderr+r.stdout);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
