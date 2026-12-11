import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
test('通知身份跨应用失败继续转换；邮箱严格匹配、独立兜底、权限诊断及只凭消息回执判成功',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-gd-channel-'));
 try{fs.mkdirSync(path.join(dir,'server'));fs.mkdirSync(path.join(dir,'bin'));for(const f of ['gdchannel.mjs','gdnotify.mjs'])fs.copyFileSync(new URL('../server/'+f,import.meta.url),path.join(dir,'server',f));
 fs.writeFileSync(path.join(dir,'bin/lark-cli'),`#!${process.execPath}
const fs=require('fs'),a=process.argv.slice(2),app=a[a.indexOf('--profile')+1],mode=process.env.IDENTITY_FIXTURE_MODE;fs.appendFileSync('calls.jsonl',JSON.stringify({mode,args:a})+'\\n');
const source='cli_a941fd0dc7795bb3',target='cli_aaea1b9ba8619be0';
function fail(code,type='api'){console.error(JSON.stringify({ok:false,error:{code,type,message:'fixture error'}}));process.exit(1)}
let data={};
if(a.includes('+messages-send')){if(app!==target||a[a.indexOf('--as')+1]!=='bot')process.exit(3);data={message_id:'om_sent'};}
else if(a.includes('+search-user')){
 if(app!==source)process.exit(2);const q=a[a.indexOf('--query')+1];
 data={users:mode==='email'&&q==='成员'?[{open_id:'ou_source',enterprise_email:'member@example.com'},{open_id:'ou_other',enterprise_email:'other@example.com'}]:mode==='ambiguous'?[{open_id:'ou_one',email:'member@example.com'},{open_id:'ou_two',email:'member@example.com'}]:[],has_more:false};
}else if(a.includes('POST')){
 if(mode==='permission')fail(99991679,'authorization');
 data={user_list:mode==='direct'?[{user_id:'ou_correctapp',email:'member@example.com'}]:mode==='ambiguous'?[{user_id:'ou_one',email:'member@example.com'},{user_id:'ou_two',email:'member@example.com'}]:[{email:'member@example.com'}]};
}else if(a.includes('GET')){
 const id=a.find(x=>x.startsWith('/open-apis/')).split('/').pop();
 if(id==='ou_badmanual')data={user:{open_id:id,name:'成员',email:'somebody@example.com'}};
 else if(id==='ou_login'&&app===target)fail(99992361);
 else if(id==='ou_login'&&mode==='email')fail(99992361);
 else if(app===source)data={user:{open_id:id,union_id:'on_bridge',enterprise_email:'member@example.com'}};
 else data={user:{open_id:'ou_correctapp',union_id:'on_bridge',name:'成员'}};
}
console.log(JSON.stringify({ok:true,identity:'bot',data}));
`,{mode:0o755});
 const script=`import assert from 'node:assert/strict';import fs from 'node:fs';import {resolveWorkflowReceiver,resolveWorkflowIdentity,resolveWorkflowIdentityDetailed,resolveWorkflowIdentityOrThrow,verifyWorkflowIdentity,sendWorkflowText,GD_NOTIFICATION_APP} from './server/gdchannel.mjs';
assert.equal(GD_NOTIFICATION_APP,'cli_aaea1b9ba8619be0');assert.equal(resolveWorkflowReceiver('吉米').openId,'ou_d341d90a81086332ece8be47b00bc3a1');assert.equal(await resolveWorkflowIdentity({name:'未知'}),null);
const user={id:'account',name:'成员',email:'member@example.com',notificationOpenId:'ou_login'};
process.env.IDENTITY_FIXTURE_MODE='cross';let r=await resolveWorkflowIdentityDetailed(user);assert.equal(r.openId,'ou_correctapp');assert.equal(r.method,'source_id_union');assert.equal(r.attempts[0].code,99992361);
process.env.IDENTITY_FIXTURE_MODE='email';r=await resolveWorkflowIdentityDetailed(user);assert.equal(r.openId,'ou_correctapp');assert.equal(r.method,'email_union');
process.env.IDENTITY_FIXTURE_MODE='direct';r=await resolveWorkflowIdentityDetailed({...user,notificationOpenId:''});assert.equal(r.openId,'ou_correctapp');assert.equal(r.method,'notification_email');
process.env.IDENTITY_FIXTURE_MODE='ambiguous';r=await resolveWorkflowIdentityDetailed({...user,notificationOpenId:''});assert.equal(r.openId,null);assert.match(r.error.message,/管理员/);
process.env.IDENTITY_FIXTURE_MODE='permission';await assert.rejects(resolveWorkflowIdentityOrThrow({...user,notificationOpenId:''}),e=>e.identityCode==='identity_permission'&&e.feishuCode===99991679);
assert.equal(await resolveWorkflowIdentity({id:'other-account',name:'三火',email:'other@example.com'}),null);
assert.equal(await verifyWorkflowIdentity(user,'ou_badmanual'),false);
const sent=await sendWorkflowText('ou_correctapp','工单通知','gd-fixture-key');assert.equal(sent.ok,true);assert.equal(sent.messageId,'om_sent');assert.equal(sent.appId,GD_NOTIFICATION_APP);
const calls=fs.readFileSync('calls.jsonl','utf8').trim().split('\\n').map(JSON.parse);assert.ok(calls.some(c=>c.mode==='cross'&&c.args.some(x=>x.endsWith('/on_bridge'))));assert.ok(calls.some(c=>c.mode==='email'&&c.args.includes('成员')));assert.equal(calls.filter(c=>c.args.includes('+messages-send')).length,1);`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:dir,env:{...process.env,PATH:path.join(dir,'bin')+path.delimiter+process.env.PATH},encoding:'utf8',timeout:20000});assert.equal(r.status,0,r.stderr+r.stdout);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
