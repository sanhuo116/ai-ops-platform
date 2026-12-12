import { normalizePeriod } from '../src/dateRange.js';
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {validateGdSelectors,requiresGdDirection} from '../src/gdOrderInput.js';
import {GD_OPERATIONS} from './gdplan.mjs';
import {GD_INPUT_FIELDS,repeatTemplate,repeatAttachments,saveOrderAttachments} from './gdrepeat.mjs';
export function registerGdWorkflowRoutes(route,workflow,{ok,parseMultipartAll,createOrder,getOrder,listOrders,updateOrder,uploadDir}){
 const wrap=fn=>async(...args)=>{try{return ok(await fn(...args));}catch(e){return{__json:true,code:e.status||400,data:{error:e.message}};}};
 const w=id=>{const o=workflow.get(id);if(!o?.workflow)throw Error('该工单尚无需求确认流程');return o;};
 route('GET',/^\/api\/gd\/operations$/,()=>ok(GD_OPERATIONS));
 route('GET',/^\/api\/gd\/analytics$/,wrap((_m,_b,q)=>workflow.analytics(Object.fromEntries(q))));
 route('GET',/^\/api\/gd\/orders\/([\w-]+)\/deliverables$/,wrap(m=>workflow.deliverables(m[1])));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/manual-delivery$/,wrap((m,b,_q,req)=>workflow.manual(m[1],req.user,'legacy',b)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/jobs\/([\w-]+)\/takeover$/,wrap((m,b,_q,req)=>workflow.takeover(m[1],req.user,m[2],b.reason)));
 route('GET',/^\/api\/gd\/orders\/([\w-]+)\/jobs\/([\w-]+)\/delivery-files$/,wrap(m=>workflow.deliveryFiles(m[1],m[2])));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/jobs\/([\w-]+)\/delivery-files$/,wrap(async(m,_b,_q,req,headers)=>{
  workflow.deliveryContext(m[1],req.user,m[2]);
  const boundary=(headers['content-type']||'').match(/boundary=([^;]+)/);if(!boundary)throw Error('请选择交付文件');
  const parsed=await parseMultipartAll(req,boundary[1]);if(!parsed.files.length||parsed.files.length>20||parsed.files.some(f=>f.content.length>50*1024*1024))throw Error('每项最多20个交付文件，单文件不超过50MB');
  const dir=path.join(uploadDir,m[1],'deliveries',m[2]);fs.mkdirSync(dir,{recursive:true});const files=[];
  try{for(const f of parsed.files){const id=randomUUID(),name=path.basename(f.name).replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').slice(0,120)||'交付文件',dest=path.join(dir,id);fs.writeFileSync(dest,f.content,{mode:0o600});files.push({id,name,path:dest,size:f.content.length});}return workflow.registerDeliveryFiles(m[1],req.user,m[2],files);}catch(e){for(const f of files)fs.rmSync(f.path,{force:true});throw e;}
 }));
 route('GET',/^\/api\/gd\/orders\/([\w-]+)\/delivery-files\/([\w-]+)$/, (m,_b,_q,_req,_h,res)=>{
  const f=workflow.deliveryFile(m[1],m[2]);if(!f||!fs.existsSync(f.path))return {__json:true,code:404,data:{error:'交付文件不存在'}};
  res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,'X-Content-Type-Options':'nosniff'});fs.createReadStream(f.path).pipe(res);
 });
 route('GET',/^\/api\/gd\/orders\/([\w-]+)\/repeat-template$/,wrap(m=>repeatTemplate(getOrder(m[1]),uploadDir)));
 route('POST',/^\/api\/gd\/orders$/,wrap(async(m,body,q,req,headers)=>{
  const bm=(headers['content-type']||'').match(/boundary=([^;]+)/);let fields=body||{},files=[];
  if(bm){const p=await parseMultipartAll(req,bm[1]);fields=p.fields;files=p.files;}
  if(!['话术制作','话术巡检','话术优化'].includes(fields.type))throw Error('请选择工单类型');
  if(fields.type==='话术制作'||fields.media==='语音'){
   if(!['saas','私有化'].includes(fields.version))throw Error('请选择版本（saas 或私有化）');
   if(!['agent','规则版'].includes(fields.engine))throw Error('请选择引擎（agent 或规则版）');
  }
  if(!req.user?.id)throw Error('登录身份不完整，请重新登录');
  validateGdSelectors(fields);
  if(fields.period)fields.period=normalizePeriod(fields.period);
  const inherited=repeatAttachments(fields,getOrder,uploadDir);
  if(!String(fields.requirements||'').trim()&&!files.length&&!inherited.files.length)throw Error('请描述需求或提供需求材料');
  if(files.length+inherited.files.length>20||files.some(f=>f.content.length>200*1024*1024))throw Error('最多20个附件，单文件不超过200MB');
  const id=`gd${Date.now().toString(36)}${randomUUID().slice(0,6)}`,dir=path.join(uploadDir,id);
  const attachments=saveOrderAttachments(dir,inherited.files,files);
  const order={attachments,submitter:req.user.name,status:'analyzing',source_order_id:inherited.sourceOrderId,tenant_name:''};
  for(const k of GD_INPUT_FIELDS)order[k]=String(fields[k]||'').trim();
  if(!requiresGdDirection(order.type))order.call_direction='';
  try{createOrder(id,order);const o=await workflow.init(id,req.user);return{id,order:o};}
  catch(e){if(!getOrder(id))fs.rmSync(dir,{recursive:true,force:true});throw e;}
 }));
 route('GET',/^\/api\/gd\/orders$/,wrap((_m,_b,q)=>listOrders({limit:q.get('limit')||500}).map(o=>{const d=workflow.deliverables(o.id);return{...workflow.get(o.id),deliverySummary:{total:d.total,directUrl:d.directUrl,completedJobs:d.completedJobs}};})));
 route('GET',/^\/api\/gd\/orders\/([\w-]+)$/,wrap(m=>workflow.get(m[1])||(()=>{throw Error('工单不存在');})()));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/plan-preview$/,wrap((m,b,_q,req)=>workflow.preview(m[1],req.user,b)));
 route('PUT',/^\/api\/gd\/orders\/([\w-]+)\/plan$/,wrap((m,b,_q,req)=>workflow.save(m[1],req.user,b)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/analyze$/,wrap((m,b,_q,req)=>workflow.reanalyze(m[1],req.user,b.revision)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/confirm$/,wrap(async(m,b,_q,req)=>{const o=await workflow.confirm(m[1],req.user,b.revision);void workflow.tick();return o;}));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/receiver-review$/,wrap((m,b,_q,req)=>{const o=workflow.review(m[1],req.user,b);void workflow.tick();return o;}));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/acceptance$/,wrap((m,b,_q,req)=>{const o=workflow.accept(m[1],req.user,b);void workflow.tick();return o;}));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/reopen$/,wrap((m,_b,_q,req)=>workflow.reopen(m[1],req.user)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/resubmit$/,wrap((m,b,_q,req)=>workflow.resubmit(m[1],req.user,b.detail)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/notification-identity\/resolve$/,wrap((m,_b,_q,req)=>workflow.refreshNotificationIdentity(m[1],req.user)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/notification-identity$/,wrap((m,b,_q,req)=>workflow.bind(m[1],req.user,b.openId)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/notifications-retry$/,wrap((m,_b,_q,req)=>workflow.retryNotifications(m[1],req.user)));
 route('POST',/^\/api\/gd\/orders\/([\w-]+)\/jobs\/([\w-]+)\/(deliver|retry)$/,wrap(async(m,b,_q,req)=>{const o=m[3]==='deliver'?workflow.manual(m[1],req.user,m[2],b):await workflow.retry(m[1],req.user,m[2]);void workflow.tick();return o;}));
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
