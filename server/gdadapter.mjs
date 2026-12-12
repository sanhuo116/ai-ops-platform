import { reportDirection } from '../src/xjReportSpec.js';
// 调用现有存储与执行器。任务ID确定化：断电后同一确认版本不会重复创建业务任务。
import {requireCallDirection} from './calldirection.mjs';
import fs from 'node:fs';import path from 'node:path';
import * as s from './store.mjs';import * as demo from './demostore.mjs';import * as xs from './xsstore.mjs';import * as ao from './aostore.mjs';import * as zj from './zjstore.mjs';import * as xj from './xjstore.mjs';
import {parseCallFile} from './callfile.mjs';import {fileIndexes,parseArray,extractMaterials} from './gdplan.mjs';
import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';import {pythonBin} from './skillpaths.mjs';
import {SCENES} from './xsrunner.mjs';import {probeBundle} from './gdbundle.mjs';
export function createGdAdapter({launch,templates,checkBot,checkRuleBot}){
 const data=path.resolve('data');
 const targetTenant=(p,order)=>{const id=String(p.tenantId||order.tenant_id||'').trim();if(!/^[1-9]\d*$/.test(id))throw Error('请在工单或操作清单填写租户ID，例如67966；不能使用租户名称匹配');return id;};
 const lookup={demo:demo.getDemoTask,kw:s.getKwBatch,xs:xs.getXsTask,xj:xj.getRequest,zj:zj.getZjTask,ao:ao.getAoTask,saas:s.getTask,private:s.getSyTask,lt:s.getLtTask};
 const urls={demo:'/demo/tasks',kw:'/kw/batch/tasks',xs:'/xs/tasks',xj:'/xj/reports',zj:'/zj/tasks',ao:'/ao/tasks',saas:'/tasks',private:'/sy/tasks',lt:'/lt'};
 const taskUrl=(module,id)=>module==='lt'?`/lt/${lookup.lt(id)?.kind==='branch'?'branch':'question'}`:urls[module]+(!['lt','xj'].includes(module)?`/${id}`:'');
 function readTask(t){const r=lookup[t.module]?.(t.id);if(!r)return null;const failed=(t.module==='ao'&&r.status==='done'&&r.result?.accepted===false)||['failed','error','blocked'].includes(r.status)||(t.module==='kw'&&r.failed>0&&r.done+r.failed>=r.total);return{status:failed?'failed':['done','success'].includes(r.status)?'done':'running',error:r.error||r.stage_detail||'',botId:r.result?.targetBotId||r.export_bot_id||r.bot_id||'',prompt:r.prompt_text||'',delivery:{id:t.id,module:t.module,url:t.url,botId:r.result?.targetBotId||r.export_bot_id||r.bot_id||'',sceneId:r.scene_id||'',result:r.result||null,report:r.report_name||'',progress:r.progress}};}

 async function materialInput(op,order){
  const attachments=fileIndexes(op.params.materialFiles,order.attachments).map(i=>order.attachments[i]);
  const parsed=await extractMaterials({attachments});const bad=parsed.filter(x=>x.error);if(bad.length)throw Error(bad.map(x=>`${x.name}：${x.error}`).join('；'));return parsed;
 }
 async function preflight(order,plan){
  const checked=new Set();
  for(const op of plan.operations.filter(x=>x.selected)){
   const p=op.params;
   if(['prompt','xj'].includes(op.kind))targetTenant(p,order);
   if(['ao','zj'].includes(op.kind)&&/^\d+$/.test(p.botId)&&!checked.has(`agent:${p.botId}`)){const g=await checkBot(p.botId);if(!g.ok)throw Error(g.message);checked.add(`agent:${p.botId}`);}
   if(['saas','private'].includes(op.kind)&&String(p.bundleFile??'')===''&&/^\d+$/.test(p.botId)&&checkRuleBot&&!checked.has(`rule:${p.botId}`)){const g=await checkRuleBot(p.botId);if(!g.ok)throw Error(g.message);checked.add(`rule:${p.botId}`);}
   if(op.kind==='zj'&&p.kbFile!==undefined&&String(p.kbFile)!==''){const parsed=await extractMaterials({attachments:[order.attachments[Number(p.kbFile)]]});if(parsed[0]?.error||!parsed[0]?.kb?.length)throw Error('质检知识库需提供可读取的标准问/答案表格');}
   if(['prompt','ao'].includes(op.kind)){
    const docs=await materialInput(op,order);const length=docs.reduce((n,d)=>n+d.text.length,0)+String(p.needNote||'').length;
    if(op.kind==='prompt'&&length>11000)throw Error('prompt制作资料超出现有生成器完整处理容量，请提供重点摘要或拆分工单（不会截断原件）');
   }
   for(const [key,exts] of [['callFile',op.kind==='private'?['.zip','.xlsx','.xls','.csv','.jsonl']:['.xlsx','.csv','.jsonl']],['bundleFile',['.zip']],['kbFile',['.xlsx','.xls','.csv']]]){
    if(p[key]!==undefined&&String(p[key])!==''){const file=order.attachments[Number(p[key])];if(!file||!fs.existsSync(file.path)||!exts.includes(path.extname(file.name).toLowerCase()))throw Error(`${op.id}：${key}文件格式不支持或文件不存在`);}
   }
   if(op.kind==='private'&&p.bundleFile!==undefined&&String(p.bundleFile)!==''){const probe=await probeBundle(order.attachments[Number(p.bundleFile)].path);if(p.botId&&!probe.bots.includes(String(p.botId)))throw Error('所填botID不在话术包内');if(probe.bots.length>1&&!p.botId)throw Error('多bot话术包需要指定目标botID');}
  }
 }
 async function dispatch({action,job,op,order}){
  if(action==='recover'){
   const refs=[];for(const [module,table] of Object.entries({demo:'demo_tasks',kw:'kw_batches',xs:'xs_tasks',xj:'xj_requests',zj:'zj_tasks',ao:'ao_tasks',saas:'tasks',private:'sy_tasks',lt:'lt_tasks'}))for(const row of s.db.prepare(`SELECT id FROM ${table} WHERE id=? OR id LIKE ?`).all(job.id,job.id+'_%'))refs.push({id:row.id,module,url:taskUrl(module,row.id)});return refs;
  }
  if(action==='interrupt'){
   const updates={demo:demo.updateDemoTask,xs:xs.updateXsTask,xj:xj.updateRequest,zj:zj.updateZjTask,ao:ao.updateAoTask,saas:s.updateTask,private:s.updateSyTask,lt:s.updateLtTask};
   for(const t of job.tasks||[]){if(t.module!=='kw'&&readTask(t)?.status==='running')updates[t.module](t.id,{status:'failed',error:'服务重启中断，请从工单核查并重试'});}return job.tasks;
  }
  if(action==='retry'){
   for(const t of job.tasks||[])if(readTask(t)?.status==='running')throw Error('关联任务仍运行，请等待其结束后重试');
   const before=new Set((await dispatch({action:'recover',job})).map(t=>t.id));
   const refs=await dispatch({action:'create',job,op,order});
   for(const t of refs)if(before.has(t.id)&&(job.status==='done'||readTask(t)?.status==='failed'))launch(t.module,t.id,true,job.status==='done');
   return refs;
  }
  const p=op.params||{},kind=op.kind,refs=[];const dir=path.join(data,'gd-tasks',job.id);fs.mkdirSync(dir,{recursive:true});
  const file=k=>order.attachments?.[Number(p[k])];const materials=fileIndexes(p.materialFiles,order.attachments).map(i=>order.attachments[i]);
  if(['ao','zj'].includes(kind)){const g=await checkBot(p.botId);if(!g.ok)throw Error(g.message);}
  const create=(module,id,fn)=>{if(!lookup[module](id)){s.db.exec('BEGIN IMMEDIATE');try{fn();s.db.exec('COMMIT');}catch(e){s.db.exec('ROLLBACK');throw e;}launch(module,id,false);}refs.push({id,module,url:taskUrl(module,id)});};
  const id=job.id;
  if(kind==='prompt'){const docs=await materialInput(op,order);const normalized=docs.map(d=>`【文件：${d.name}】\n${d.text}`).join('\n\n');const fp=path.join(dir,'normalized-materials.md');fs.writeFileSync(fp,normalized);create('demo',id,()=>demo.createDemoTask(id,{tenantName:targetTenant(p,order),needNote:`工单${order.id}\n${p.needNote}`,files:normalized?[{name:'工单整理资料.md',path:fp}]:[],templateBotId:p.templateBotId||'6411520'}));}
  if(kind==='kw'){
   const all=[...new Set(String(p.questions).split(/\n+/).map(x=>x.trim()).filter(Boolean))];
   for(let offset=0;offset<all.length;offset+=200){const qs=all.slice(offset,offset+200),bid=`${id}_${offset/200}`;create('kw',bid,()=>{s.createKwBatch(bid,{name:`工单${order.id}-${offset/200+1}`,filename:'工单标准问',total:qs.length});qs.forEach((question,i)=>s.createKwTask(`${bid}_${i}`,{mode:'batch',batchId:bid,seq:i+1,question}));});}
  }
  if(kind==='xs'){
   const kb=parseArray(p.kb),perKb=+p.perKb,size=Math.min(500,Math.floor(4000/perKb)),scene=SCENES.find(x=>x.key===p.scene);if(!scene)throw Error('场景不支持，请重新确认业务场景');
   for(let off=0;off<kb.length;off+=size){const items=kb.slice(off,off+size),tid=`${id}_${off/size}`;const d=path.join(data,'xs-tasks',tid);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'kb.json'),JSON.stringify(items));create('xs',tid,()=>xs.createXsTask(tid,{name:`工单${order.id}`,tenantId:p.tenantId,botId:p.botId,scene:p.scene,sceneLabel:scene.label,perKb,kbCount:items.length,needTotal:items.length*perKb,params:{kb:items,source:`gd:${order.id}`}}));}
  }
  if(kind==='xj'){
   const direction=reportDirection(p.templateId,p.table);
   const def=templates[p.templateId];if(!def?.ready)throw Error('报告模板执行器不可用');
   const files=fileIndexes(p.reportFiles,order.attachments).map(i=>order.attachments[i]).map(a=>({name:a.name,size:a.size,abs:a.path}));
   create('xj',id,()=>xj.createRequest(id,{tenant:targetTenant(p,order),scenario:order.media||'',templateId:p.templateId,template:def.name||p.templateId,skill:def.skill,taskName:`工单${order.id}`,periodStart:p.periodStart,periodEnd:p.periodEnd,period:'',remarks:p.remarks||order.requirements||'',files:JSON.stringify(files),tenantId:targetTenant(p,order),callDirection:direction,botId:p.botId||null,metricsJson:p.metricsJson||null}));
  }
  if(kind==='zj'){
   let kbPath='';
   if(p.kbFile!==undefined&&String(p.kbFile)!==''){
    kbPath=path.join(dir,'knowledge.xlsx');
    await new Promise((resolve,reject)=>{const child=spawn(pythonBin(),[fileURLToPath(new URL('./gdmaterials.py',import.meta.url)),'--kb-xlsx',kbPath],{stdio:['pipe','pipe','pipe']});let err='';child.stdout.resume();child.stderr.on('data',b=>err+=b);const timer=setTimeout(()=>child.kill(),30000);child.on('error',reject);child.on('close',code=>{clearTimeout(timer);code?reject(Error('知识库标准化失败：'+err.slice(-300))):resolve();});child.stdin.end(JSON.stringify([{...file('kbFile'),index:0}]));});
   }
   const params={prompt:p.prompt||'',kbBase64:kbPath?fs.readFileSync(kbPath).toString('base64'):'',companyId:p.tenantId||'',days:+p.days,periodStart:p.periodStart||'',periodEnd:p.periodEnd||'',table:p.callSource==='fetch'?requireCallDirection(p.table):p.table,callSource:p.callSource,customRules:parseArray(p.customRules),source:`gd:${order.id}`};
   if(p.callSource==='upload'){params.uploadFile=file('callFile').path;params.uploadName=file('callFile').name;}
   create('zj',id,()=>{zj.createZjTask(id,p.botId,params,order.submitter);fs.mkdirSync(path.join(data,'zj-tasks',id),{recursive:true});});
  }
  if(kind==='ao'){
   const awaitedMaterials=await materialInput(op,order);
   const pending=path.join(data,'ao-uploads',id);fs.mkdirSync(pending,{recursive:true});const files=materials.map((a,i)=>{const stored=`${id}_${i}${path.extname(a.path)}`;fs.copyFileSync(a.path,path.join(pending,stored));return{stored,name:a.name};});
   create('ao',id,()=>ao.createAoTask(id,{name:`工单${order.id}`,mode:p.mode,botId:p.botId,tenantId:p.tenantId||'',params:{autoOptimize:true,maxRounds:1,files,requirementBrief:p.requirementBrief,qcProblems:p.qcProblems||[],sourceTaskIds:p.sourceTaskIds||[],gdMaterials:awaitedMaterials,days:+p.days||7,periodStart:p.periodStart||'',periodEnd:p.periodEnd||'',table:p.mode==='called'?requireCallDirection(p.table):p.table,mode:p.mode,source:`gd:${order.id}`} }));
  }
  if(kind==='saas'){
   const params={days:+p.days||30,periodStart:p.periodStart||'',periodEnd:p.periodEnd||'',useSeed:false,table:p.callSource==='fetch'?requireCallDirection(p.table):p.table,companyId:p.tenantId||'',minDuration:+p.minDuration||0,callSource:p.callSource,source:`gd:${order.id}`};
   if(p.callSource==='upload'){const dest=path.join(data,'tasks',id);fs.mkdirSync(dest,{recursive:true});const parsed=await parseCallFile(file('callFile').path);if(!parsed.length)throw Error('通话文件中没有有效通话');fs.writeFileSync(path.join(dest,'calls.jsonl'),parsed.map(c=>JSON.stringify(c)).join('\n'));params.uploadName=file('callFile').name;}
   create('saas',id,()=>s.createTask(id,p.botId,'',params.companyId,params));
  }
  if(kind==='private'){
   const calls=file('callFile'),upId=`u${id}`;const uploads=path.join(data,'uploads');fs.mkdirSync(uploads,{recursive:true});fs.copyFileSync(calls.path,path.join(uploads,upId+path.extname(calls.path)));
   const params={call_source:'upload',uploadId:upId,uploadName:calls.name,source:`gd:${order.id}`};let botId=p.botId;
   if(p.bundleFile!==undefined&&String(p.bundleFile)!==''){const a=file('bundleFile');const probe=await probeBundle(a.path);if(probe.bots.length>1&&!botId)throw Error('话术包含多个bot，请指定目标botID');if(botId&&!probe.bots.includes(String(botId)))throw Error('botID不在所选话术包内');botId=botId||probe.bots[0];params.referenceBundle=a.path;params.bundleSource='upload';params.bundleName=a.name;}
   const dest=path.join(data,'sy-tasks',id);fs.mkdirSync(dest,{recursive:true});fs.copyFileSync(calls.path,path.join(dest,'raw_upload'+path.extname(calls.path)));create('private',id,()=>s.createSyTask(id,botId,params));
  }
  if(kind==='lt')create('lt',id,()=>s.createLtTask(id,{kind:p.kind,name:p.name,sceneId:+p.sceneId,question:p.question||'',regex:p.regex||'',remark:`工单${order.id}\n${p.remark||''}`}));
  if(!refs.length)throw Error('没有创建自动化任务');return refs;
 }
 return {dispatch,readTask,preflight};
}
