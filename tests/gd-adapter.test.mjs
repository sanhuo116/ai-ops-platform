import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {pythonBin} from '../server/skillpaths.mjs';
const root=path.resolve(new URL('..',import.meta.url).pathname);
test('九类自动化真实建任务、完整材料转交、超量拆批、确定ID不重复；不执行真实业务',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-gd-adapter-'));
 try{fs.cpSync(path.join(root,'server'),path.join(dir,'server'),{recursive:true});fs.mkdirSync(path.join(dir,'src'));fs.copyFileSync(path.join(root,'src/dateRange.js'),path.join(dir,'src/dateRange.js'));fs.copyFileSync(path.join(root,'src/xjReportSpec.js'),path.join(dir,'src/xjReportSpec.js'));fs.copyFileSync(path.join(root,'src/gdOperationSpec.js'),path.join(dir,'src/gdOperationSpec.js'));fs.copyFileSync(path.join(root,'src/gdGuidance.js'),path.join(dir,'src/gdGuidance.js'));fs.symlinkSync(path.join(root,'skills'),path.join(dir,'skills'),'dir');
 const fixture=spawnSync(pythonBin(),['-B','-c',`import sys\nfrom pathlib import Path\nsys.path.insert(0,${JSON.stringify(path.join(root,'tests/fixtures'))})\nfrom call_upload_inputs import write_inputs\nwrite_inputs(Path.cwd(),[{'id':'excel1','day':'2026-11-01','turns':[{'role':'AI','text':'您好'},{'role':'ME','text':'如何办理'}]}])`],{cwd:dir,encoding:'utf8'});assert.equal(fixture.status,0,fixture.stderr);
 const source=`
 import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
 import {createGdAdapter} from './server/gdadapter.mjs';import * as s from './server/store.mjs';import {getDemoTask} from './server/demostore.mjs';import {getAoTask} from './server/aostore.mjs';import {getZjTask} from './server/zjstore.mjs';import {getRequest} from './server/xjstore.mjs';import {getXsTask} from './server/xsstore.mjs';
 const launches=[];const a=createGdAdapter({launch:(...args)=>launches.push(args),checkBot:async()=>({ok:true}),templates:{'saas-general':{ready:true,name:'语音',skill:'saas-xunjian-tongyong'},'text-project':{ready:true,name:'文本',skill:'chatbot-xjbg'}}});
 fs.writeFileSync('material.md','实际需求资料');fs.writeFileSync('calls.jsonl',JSON.stringify({id:'c1',turns:[{role:'AI',text:'你好'},{role:'ME',text:'如何办理'}]}));
 const order={id:'gd_fixture',submitter:'提交人',requirements:'要求',attachments:[{name:'material.md',path:path.resolve('material.md')},{name:'calls.jsonl',path:path.resolve('calls.jsonl')}]};
 const run=(kind,params,key=kind)=>a.dispatch({action:'create',job:{id:'gj_'+key},op:{kind,params},order});
 let refs=await run('kw',{questions:Array.from({length:450},(_,i)=>'问题'+i).join('\\n')});assert.equal(refs.length,3);assert.equal(refs.reduce((n,r)=>n+s.getKwBatch(r.id).total,0),450);assert.equal(s.listKwTasks({batchId:refs[0].id,limit:500}).length,200);
 let before=launches.length;await run('kw',{questions:Array.from({length:450},(_,i)=>'问题'+i).join('\\n')});assert.equal(launches.length,before);
 refs=await run('xs',{tenantId:'123',botId:'456',scene:'other',perKb:10,kb:Array.from({length:805},(_,i)=>({title:'问'+i,answer:'答'+i}))});assert.equal(refs.length,3);assert.equal(refs.reduce((n,r)=>n+getXsTask(r.id).kb_count,0),805);
 await run('prompt',{tenantId:'123',needNote:'需求',materialFiles:'0'});assert.equal(getDemoTask('gj_prompt').tenant_name,'123');assert.match(fs.readFileSync(getDemoTask('gj_prompt').files[0].path,'utf8'),/实际需求资料/);
 await run('ao',{botId:'456',mode:'draft',requirementBrief:'改进',materialFiles:'0'});assert.equal(getAoTask('gj_ao').params.gdMaterials[0].text,'实际需求资料');const af=getAoTask('gj_ao').params.files[0];assert.equal(fs.readFileSync(path.join('data/ao-uploads/gj_ao',af.stored),'utf8'),'实际需求资料');
 await run('zj',{botId:'456',tenantId:'123',prompt:'质检依据',callSource:'upload',callFile:1});assert.equal(JSON.parse(getZjTask('gj_zj').params).uploadFile,order.attachments[1].path);
 await run('saas',{botId:'456',callSource:'upload',callFile:1});assert.equal(s.getTask('gj_saas').params.callSource,'upload');assert.equal(fs.readFileSync('data/tasks/gj_saas/calls.jsonl','utf8').split('\\n').filter(Boolean).length,1);
 await run('private',{botId:'456',callFile:1});assert.equal(JSON.parse(s.getSyTask('gj_private').params).uploadName,'calls.jsonl');assert.ok(fs.existsSync('data/sy-tasks/gj_private/raw_upload.jsonl'));
 await run('lt',{kind:'branch',name:'测试',sceneId:659,question:'如何办理'});assert.equal(s.getLtTask('gj_lt').scene_id,659);
 await run('xj',{tenantId:'123',templateId:'text-project',periodStart:'2026-11-01',periodEnd:'2026-11-30',metricsJson:'{}',reportFiles:'0'});assert.equal(getRequest('gj_xj').tenant_id,'123');assert.equal(getRequest('gj_xj').tenant,'123');assert.equal(JSON.parse(getRequest('gj_xj').files)[0].abs,order.attachments[0].path);
 await run('xj',{tenantId:'123',botId:'456',table:'inbound',templateId:'saas-general',periodStart:'2026-11-01',periodEnd:'2026-12-01'},'inbound_report');assert.equal(getRequest('gj_inbound_report').call_direction,'inbound');assert.equal(getRequest('gj_inbound_report').bot_id,'456');
 await run('ao',{botId:'456',tenantId:'123',mode:'called',table:'inbound',days:3,requirementBrief:'优化'},'inbound_agent');assert.equal(getAoTask('gj_inbound_agent').params.table,'inbound');assert.equal(getAoTask('gj_inbound_agent').params.days,3);
 for(const kind of ['zj','saas','ao']){
  const p={botId:'456',tenantId:'123',table:'inbound',callSource:'fetch',mode:'called',prompt:'依据',requirementBrief:'目标',periodStart:'2024-02-29',periodEnd:'2024-03-01'};
  await run(kind,p,'calendar_'+kind);const record=kind==='zj'?getZjTask('gj_calendar_'+kind):kind==='ao'?getAoTask('gj_calendar_'+kind):s.getTask('gj_calendar_'+kind);const params=typeof record.params==='string'?JSON.parse(record.params):record.params;assert.equal(params.periodStart,p.periodStart);assert.equal(params.periodEnd,p.periodEnd);
 }
 await assert.rejects(()=>run('xj',{tenantId:'123',templateId:'saas-general'},'unknown_direction'),/通话方向/);assert.equal(getRequest('gj_unknown_direction'),null);
 order.attachments.push({name:'calls-shared.xlsx',path:path.resolve('calls-shared.xlsx')});
 await run('saas',{botId:'456',callSource:'upload',callFile:2},'saas_excel');const normalized=JSON.parse(fs.readFileSync('data/tasks/gj_saas_excel/calls.jsonl','utf8'));assert.equal(normalized.id,'excel1');assert.equal(normalized.turns[0].role,'AI');assert.equal(normalized.day,'2026-11-01');
 await run('ao',{botId:'456',mode:'draft',requirementBrief:'改进',materialFiles:'2'},'ao_excel');assert.match(getAoTask('gj_ao_excel').params.gdMaterials[0].text,/如何办理/);
 assert.ok(launches.every(x=>x[2]===false));s.db.close();
 `;
 const r=spawnSync(process.execPath,['--input-type=module','-e',source],{cwd:dir,encoding:'utf8',timeout:15000,env:{...process.env,AIOPS_BROWSER_WORKER:'0',DSH_PYTHON:path.join(root,'data/runtime/venv/bin/python')}});assert.equal(r.status,0,r.stderr+r.stdout);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
