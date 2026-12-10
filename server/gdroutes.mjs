import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {GD_OPERATIONS} from './gdplan.mjs';
export function registerGdWorkflowRoutes(route,workflow,{ok,parseMultipartAll,createOrder,getOrder,listOrders,updateOrder,uploadDir}){
 const wrap=fn=>async(...args)=>{try{return ok(await fn(...args));}catch(e){return{__json:true,code:e.status||400,data:{error:e.message}};}};
 const w=id=>{const o=workflow.get(id);if(!o?.workflow)throw Error('该工单尚无需求确认流程');return o;};
 route('GET',/^\/api\/gd\/operations$/,()=>ok(GD_OPERATIONS));
 route('POST',/^\/api\/gd\/orders$/,wrap(async(m,body,q,req,headers)=>{
  const bm=(headers['content-type']||'').match(/boundary=([^;]+)/);let fields=body||{},files=[];
  if(bm){const p=await parseMultipartAll(req,bm[1]);fields=p.fields;files=p.files;}
  if(!['话术制作','话术巡检','话术优化'].includes(fields.type))throw Error('请选择工单类型');
  if(fields.type==='话术制作'||fields.media==='语音'){
   if(!['saas','私有化'].includes(fields.version))throw Error('请选择版本（saas 或私有化）');
   if(!['agent','规则版'].includes(fields.engine))throw Error('请选择引擎（agent 或规则版）');
  }
  if(!String(fields.requirements||'').trim()&&!files.length)throw Error('请描述需求或提供需求材料');
  if(!req.user?.id)throw Error('登录身份不完整，请重新登录');
  if(files.length>20||files.some(f=>f.content.length>200*1024*1024))throw Error('最多20个附件，单文件不超过200MB');
  const id=`gd${Date.now().toString(36)}${randomUUID().slice(0,6)}`,dir=path.join(uploadDir,id);fs.mkdirSync(dir,{recursive:true});
  const attachments=files.map((f,i)=>{const name=path.basename(f.name).replace(/[\\/:*?"<>|]/g,'_').slice(0,120);const dest=path.join(dir,`${i}_${name}`);fs.writeFileSync(dest,f.content);return{name,path:dest,size:f.content.length};});
  const order={attachments,submitter:req.user.name,status:'analyzing'};
  for(const k of ['type','media','version','engine','receiver','requirements','tenant_id','tenant_name','bot_id','period','due_date','title','remarks'])order[k]=String(fields[k]||'').trim();
  createOrder(id,order);const o=await workflow.init(id,req.user);return{id,order:o};
 }));
 route('GET',/^\/api\/gd\/orders$/,wrap((_m,_b,q)=>listOrders({limit:q.get('limit')||500}).map(o=>workflow.get(o.id))));
 route('GET',/^\/api\/gd\/orders\/([\w-]+)$/,wrap(m=>workflow.get(m[1])||(()=>{throw Error('工单不存在');})()));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/plan-preview$/,wrap((m,b,_q,req)=>workflow.preview(m[1],req.user,b)));
 route('PUT',/^\/api\/gd\/orders\/([\w-]+)\/plan$/,wrap((m,b,_q,req)=>workflow.save(m[1],req.user,b)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/analyze$/,wrap((m,b,_q,req)=>workflow.reanalyze(m[1],req.user,b.revision)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/confirm$/,wrap(async(m,b,_q,req)=>{const o=await workflow.confirm(m[1],req.user,b.revision);void workflow.tick();return o;}));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/receiver-review$/,wrap((m,b,_q,req)=>{const o=workflow.review(m[1],req.user,b);void workflow.tick();return o;}));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/acceptance$/,wrap((m,b,_q,req)=>{const o=workflow.accept(m[1],req.user,b);void workflow.tick();return o;}));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/reopen$/,wrap((m,_b,_q,req)=>workflow.reopen(m[1],req.user)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/resubmit$/,wrap((m,b,_q,req)=>workflow.resubmit(m[1],req.user,b.detail)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/notification-identity$/,wrap((m,b,_q,req)=>workflow.bind(m[1],req.user,b.openId)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/notifications-retry$/,wrap((m,_b,_q,req)=>workflow.retryNotifications(m[1],req.user)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/jobs\/([\w-]+)\/(deliver|retry)$/,wrap((m,b,_q,req)=>m[3]==='deliver'?workflow.manual(m[1],req.user,m[2],b.detail):workflow.retry(m[1],req.user,m[2])));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/attachments$/,wrap(async(m,_b,_q,req,headers)=>{
  const o=w(m[1]);if(!req.user?.id||o.workflow.submitter_id!==`account:${req.user.id}`)throw Error('仅提交人可补充材料');if(!['needs_info','awaiting_scope'].includes(o.status))throw Error('当前状态不可变更材料');
  const bm=(headers['content-type']||'').match(/boundary=([^;]+)/);if(!bm)throw Error('请选择附件');const p=await parseMultipartAll(req,bm[1]);if(!p.files.length)throw Error('请选择附件');
  const dir=path.join(uploadDir,o.id);fs.mkdirSync(dir,{recursive:true});if(o.attachments.length+p.files.length>20)throw Error('附件总数最多20个');
  const additions=p.files.map(f=>{if(f.content.length>200*1024*1024)throw Error('单文件不得超过200MB');const name=path.basename(f.name).replace(/[\\/:*?"<>|]/g,'_').slice(0,120),dest=path.join(dir,`${randomUUID()}_${name}`);fs.writeFileSync(dest,f.content);return{name,path:dest,size:f.content.length};});
  // 保存前再次检查确认状态，避免上传解析期间与确认请求竞争。
  const latest=w(o.id);if(!['needs_info','awaiting_scope'].includes(latest.status)||latest.workflow.revision!==o.workflow.revision)throw Error('方案状态已变化，请刷新');
  updateOrder(o.id,{attachments:[...o.attachments,...additions]});return workflow.reanalyze(o.id,req.user,o.workflow.revision);
 }));
}
