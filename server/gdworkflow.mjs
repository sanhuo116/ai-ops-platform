import { normalizePeriod } from '../src/dateRange.js';
import { validateGdSelectors } from '../src/gdOrderInput.js';
import { validateManualDelivery } from '../src/gdOperationSpec.js';
import { orderDeliverables, buildGdAnalytics, inferLegacyKind } from './gdartifacts.mjs';
import { gapSummary } from '../src/gdGuidance.js';
import { inheritPlan } from '../src/gdOperationSpec.js';
import { createHash } from 'node:crypto';
import { GD_OPERATIONS, validatePlan, normalizeParams, extractMaterials } from './gdplan.mjs';
import { resolveReceiverOpenId } from './gdnotify.mjs';
import { GD_NOTIFICATION_APP } from './gdchannel.mjs';
const json=v=>JSON.stringify(v), now=()=>new Date().toISOString();
const fail=(msg,code=400)=>{throw Object.assign(Error(msg),{status:code});};
const identity=u=>u?.id?`account:${u.id}`:null;
export function createGdWorkflow({db,getOrder,updateOrder,analyze,dispatch,readTask,send,resolveIdentity,resolveReceiver=resolveReceiverOpenId,preflight=async()=>{},verifyIdentity=async()=>false,notificationAppId=GD_NOTIFICATION_APP}){
 db.exec(`CREATE TABLE IF NOT EXISTS gd_workflows(order_id TEXT PRIMARY KEY,submitter_id TEXT NOT NULL,submitter_identity TEXT NOT NULL,submitter_open_id TEXT,plan TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,confirmed_revision INTEGER,receiver_review TEXT,acceptance TEXT,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS gd_jobs(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,revision INTEGER NOT NULL,op_id TEXT NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,tasks TEXT NOT NULL DEFAULT '[]',error TEXT,delivery TEXT,updated_at TEXT NOT NULL,UNIQUE(order_id,revision,op_id));
 CREATE TABLE IF NOT EXISTS gd_outbox(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,event TEXT NOT NULL,target TEXT NOT NULL,recipient TEXT,text TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL DEFAULT 0,result TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);`);
 for(const [col,type] of [['execution_mode','TEXT'],['completed_at','TEXT']])if(!db.prepare('PRAGMA table_info(gd_jobs)').all().some(c=>c.name===col))db.exec(`ALTER TABLE gd_jobs ADD COLUMN ${col} ${type}`);
 db.exec(`CREATE TABLE IF NOT EXISTS gd_legacy_deliveries(order_id TEXT PRIMARY KEY,kind TEXT NOT NULL,delivery TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS gd_delivery_files(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,job_id TEXT NOT NULL,name TEXT NOT NULL,path TEXT NOT NULL,size INTEGER NOT NULL,actor TEXT NOT NULL,created_at TEXT NOT NULL);`);
 db.exec(`CREATE TABLE IF NOT EXISTS gd_notification_identities(account_id TEXT NOT NULL,app_id TEXT NOT NULL,fingerprint TEXT NOT NULL,open_id TEXT NOT NULL,verified_at TEXT NOT NULL,PRIMARY KEY(account_id,app_id));`);
 const identityFingerprint=user=>createHash('sha256').update(json([user.id,String(user.email||'').trim().toLowerCase(),user.unionId||'',user.notificationOpenId||''])).digest('hex');
 const identityFlights=new Map();
 function saveIdentity(user,openId){
  const account=identity(user),fingerprint=identityFingerprint(user);
  db.prepare('INSERT INTO gd_notification_identities(account_id,app_id,fingerprint,open_id,verified_at) VALUES(?,?,?,?,?) ON CONFLICT(account_id,app_id) DO UPDATE SET fingerprint=excluded.fingerprint,open_id=excluded.open_id,verified_at=excluded.verified_at').run(account,notificationAppId,fingerprint,openId,now());
  db.prepare('UPDATE gd_workflows SET submitter_open_id=? WHERE submitter_id=?').run(openId,account);
  db.prepare("UPDATE gd_outbox SET recipient=?,status='pending',next_at=0 WHERE order_id IN (SELECT order_id FROM gd_workflows WHERE submitter_id=?) AND target='submitter' AND status IN ('pending','failed')").run(openId,account);
 }
 async function resolveSubmitter(o,user,force=false){
  if(user){owner(o,user);db.prepare('UPDATE gd_workflows SET submitter_identity=? WHERE order_id=?').run(json(user),o.id);}
  const current=user||JSON.parse(o.workflow.submitter_identity),account=identity(current),fingerprint=identityFingerprint(current);
  const cached=db.prepare('SELECT * FROM gd_notification_identities WHERE account_id=? AND app_id=?').get(account,notificationAppId);
  if(!force&&cached?.fingerprint===fingerprint){db.prepare('UPDATE gd_workflows SET submitter_open_id=? WHERE order_id=?').run(cached.open_id,o.id);return cached.open_id;}
  const key=account+':'+fingerprint;
  if(!identityFlights.has(key)){
   const pending=(async()=>{const openId=await resolveIdentity(current);if(!/^ou_[a-zA-Z0-9]+$/.test(openId||''))throw Object.assign(Error('暂未匹配到你的飞书通知账号。请重新登录后重试；仍失败时请管理员核对账号绑定，无需重新提交工单。'),{identityCode:'identity_not_found'});return openId;})();
   identityFlights.set(key,pending);void pending.finally(()=>identityFlights.delete(key)).catch(()=>{});
  }
  const openId=await identityFlights.get(key);
  if(identityFingerprint(JSON.parse(get(o.id).workflow.submitter_identity))!==fingerprint)fail('登录身份信息已更新，请刷新后重试',409);
  saveIdentity(current,openId);return openId;
 }
 let jobsWorking=false,notificationsWorking=false;const analyzing=new Set();
 const get=id=>{const order=getOrder(id);if(!order)return null;const row=db.prepare('SELECT * FROM gd_workflows WHERE order_id=?').get(id);if(!row)return {...order,delivery_updated_at:db.prepare('SELECT updated_at FROM gd_legacy_deliveries WHERE order_id=?').get(id)?.updated_at||null};return {...order,workflow:{...row,plan:JSON.parse(row.plan),receiver_review:JSON.parse(row.receiver_review||'null'),acceptance:JSON.parse(row.acceptance||'null'),jobs:db.prepare('SELECT * FROM gd_jobs WHERE order_id=? AND revision=? ORDER BY rowid').all(id,row.revision).map(j=>({...j,tasks:JSON.parse(j.tasks),delivery:JSON.parse(j.delivery||'null')})),historyJobs:db.prepare('SELECT * FROM gd_jobs WHERE order_id=? AND revision!=? ORDER BY rowid').all(id,row.revision).map(j=>({...j,tasks:JSON.parse(j.tasks),delivery:JSON.parse(j.delivery||'null')})),notifications:db.prepare('SELECT * FROM gd_outbox WHERE order_id=? ORDER BY rowid DESC').all(id).map(n=>({...n,result:JSON.parse(n.result||'null')}))}};};
 const owner=(o,u)=>{if(!identity(u)||o.workflow.submitter_id!==identity(u))fail('仅工单提交人可以执行此操作',403);};
 const receiver=(o,u)=>{if(!u?.name||o.receiver!==u.name)fail('仅指定工单接收人可以执行此操作',403);};
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
 const queue=(o,event,target,head,suffix='')=>{
   const id=`gd-${createHash('sha256').update(`${o.id}:${event}:${suffix}:${get(o.id)?.workflow?.revision||1}`).digest('hex').slice(0,38)}`;
   const w=db.prepare('SELECT * FROM gd_workflows WHERE order_id=?').get(o.id);
   const recipient=target==='receiver'?resolveReceiver(o.receiver).openId:w?.submitter_open_id;
   const selected=JSON.parse(w?.plan||'{}').operations?.filter(x=>x.selected).map(x=>GD_OPERATIONS[x.kind]?.label).join('、')||'待分析确认';
   const text=`${head}\n工单：${o.title||o.id}（${o.id}）\n提交人：${o.submitter}\n接收人：${o.receiver}\n操作范围：${selected}\n期望交付：${o.due_date||'待补充'}\n${String(o.status_detail||'').slice(0,600)}\n查看并处理：http://spagent.indata.cc:5173/aiops/gd/orders?order=${encodeURIComponent(o.id)}`;
   db.prepare('INSERT OR IGNORE INTO gd_outbox(id,order_id,event,target,recipient,text,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id,o.id,event,target,recipient||null,text,now(),now());
 };
 const phase=(id,status,detail)=>updateOrder(id,{status,status_detail:detail});
 function resolveOperation(o,op){const resolved=structuredClone(op);for(const [k,v] of Object.entries(resolved.params)){const m=typeof v==='string'&&v.match(/^@([\w-]+)\.botId$/);if(m){const upstream=o.workflow.jobs.find(x=>x.op_id===m[1]);const t=upstream?.tasks?.[0];const state=upstream?.execution_mode==='manual'?{botId:upstream.delivery?.botId}:t&&readTask(t);if(!state?.botId)throw Error('上游任务未提供botID');resolved.params[k]=state.botId;}}if(op.kind==='ao'){
  const evidence=(op.dependsOn||[]).map(id=>o.workflow.jobs.find(j=>j.op_id===id)).filter(j=>j?.kind==='zj');
  resolved.params.qcProblems=[];resolved.params.sourceTaskIds=[];
  for(const j of evidence){const sourceOp=o.workflow.plan.operations.find(x=>x.id===j.op_id);if(!resolved.params.table||sourceOp?.params?.table!==resolved.params.table)throw Error('上游质检与Agent优化的通话方向不一致或未确认，请将呼入、外呼分别配置后确认');if(j.execution_mode==='manual'){resolved.params.requirementBrief=(resolved.params.requirementBrief||'')+'\n人工质检交付：'+(j.delivery?.detail||'')+(j.delivery?.artifactUrl?'\n报告：'+j.delivery.artifactUrl:'');resolved.params.sourceTaskIds.push(`gd-manual:${j.id}`);continue;}for(const t of j.tasks){let r=readTask(t)?.delivery?.result;if(typeof r==='string'){try{r=JSON.parse(r);}catch{r=null;}}resolved.params.qcProblems.push(...(r?.issues?.issues||[]));resolved.params.sourceTaskIds.push(`zj:${t.id}`);}}
 }return resolved;}
 async function init(id,user){const o=getOrder(id);if(!identity(user))fail('登录身份不完整，请重新登录后提交',403);
  db.prepare('INSERT INTO gd_workflows(order_id,submitter_id,submitter_identity,plan,updated_at) VALUES(?,?,?,?,?)').run(id,identity(user),json(user),json({summary:'正在理解需求与附件…',operations:[],materials:[],gaps:[]}),now());
  phase(id,'analyzing','已保存需求，分析后请提交人确认操作范围');queue(get(id),'created','submitter','🧾 工单已创建，需求分析中');void runAnalyze(id);void tick();return get(id);
 }
 async function runAnalyze(id){if(analyzing.has(id))return;analyzing.add(id);const before=get(id),revision=before.workflow.revision;
  try{const plan=inheritPlan(await analyze(before),before);const cur=get(id);if(cur.workflow.revision!==revision||cur.status!=='analyzing')return;
   const gaps=validatePlan(cur,plan);plan.gaps=gaps;
   db.prepare('UPDATE gd_workflows SET plan=?,updated_at=? WHERE order_id=? AND revision=?').run(json(plan),now(),id,revision);
   phase(id,gaps.length?'needs_info':'awaiting_scope',gaps.length?'请提交人补齐信息并确认操作范围':'请提交人核对并确认执行方案');queue(get(id),'scope_ready','submitter',gaps.length?'📋 工单方案已生成，请补齐材料并确认':'📋 工单方案待你确认',String(revision));
  }catch(e){const cur=get(id);if(cur.workflow.revision!==revision||cur.status!=='analyzing')return;const plan={summary:'需求分析未完成，请重新分析生成操作清单',operations:[],materials:[],gaps:['请重新分析需求，由系统生成建议操作'],analysisError:String(e.message).slice(0,600)};
   db.prepare('UPDATE gd_workflows SET plan=?,updated_at=? WHERE order_id=?').run(json(plan),now(),id);phase(id,'needs_info','需求分析失败，请查看原因并重试');queue(get(id),'analysis_failed','submitter','⚠️ 工单需求分析需要处理',String(revision));
  }finally{analyzing.delete(id);const current=get(id);if(current?.status==='analyzing'&&current.workflow.revision!==revision)void runAnalyze(id);}
 }
 function editable(o){if(!['analyzing','needs_info','awaiting_scope'].includes(o.status))fail('方案已下发，不能修改已确认的输入；请新建工单处理范围变更',409);}
 function prepare(id,user,body){const o=get(id);if(!o?.workflow)fail('该历史工单不支持需求方案');owner(o,user);editable(o);if(+body.revision!==o.workflow.revision)fail('方案已更新，请刷新后重试',409);
  const raw=body.plan;if(!raw||!Array.isArray(raw.operations)||raw.operations.length>100)fail('操作方案格式无效（最多100项）');const unique=new Set();
  const operations=raw.operations.map(x=>{if(!/^[\w-]{1,50}$/.test(x.id||'')||unique.has(x.id)||!GD_OPERATIONS[x.kind])fail('操作编号重复或类型无效');unique.add(x.id);return{id:x.id,kind:x.kind,selected:x.selected===true,reason:String(x.reason||'').slice(0,3000),dependsOn:Array.isArray(x.dependsOn)?x.dependsOn.map(String):[],params:normalizeParams(x.kind,x.params)};});
  let plan={...o.workflow.plan,summary:String(raw.summary||''),operations,analysisError:''};
  const patch={};for(const k of ['tenant_id','call_direction','bot_id','period','due_date','requirements','remarks','receiver','version','engine','media','title'])if(body.order?.[k]!==undefined)patch[k]=String(body.order[k]).trim();
  if(patch.period!==undefined&&patch.period!==o.period)patch.period=normalizePeriod(patch.period);
  if(['tenant_id','bot_id','call_direction'].some(k=>Object.hasOwn(patch,k)))validateGdSelectors({...o,...patch});
  if(patch.receiver&&!resolveReceiver(patch.receiver).openId)fail('接收人需选择已配置飞书身份的三火或吉米');
  plan=inheritPlan(plan,{...o,...patch},o);
  plan.gaps=validatePlan({...o,...patch},plan);
  return {o,patch,plan};
 }
 function preview(id,user,body){const {o,plan}=prepare(id,user,body);return{revision:o.workflow.revision,plan};}
 function save(id,user,body){
  const {patch,plan}=prepare(id,user,body);
  tx(()=>{updateOrder(id,patch);db.prepare('UPDATE gd_workflows SET plan=?,revision=revision+1,updated_at=? WHERE order_id=?').run(json(plan),now(),id);phase(id,plan.gaps.length?'needs_info':'awaiting_scope',plan.gaps.length?'请按待补充说明完善信息，已有内容无需重复填写':'方案已保存，等待提交人确认下发');});return get(id);
 }
 function reanalyze(id,user,revision){const o=get(id);owner(o,user);editable(o);if(+revision!==o.workflow.revision)fail('方案已更新',409);db.prepare('UPDATE gd_workflows SET revision=revision+1 WHERE order_id=?').run(id);phase(id,'analyzing','正在重新理解需求与材料');void runAnalyze(id);return get(id);}
 async function confirm(id,user,revision){let o=get(id);if(!o?.workflow)fail('历史工单没有待确认方案');owner(o,user);
  if(o.workflow.confirmed_revision===+revision)return get(id);editable(o);if(+revision!==o.workflow.revision)fail('方案已更新，请重新核对',409);
  const gaps=validatePlan(o,o.workflow.plan);if(gaps.length)fail(gapSummary({...o.workflow.plan,gaps},o));
  await preflight(o,o.workflow.plan);
  const target=resolveReceiver(o.receiver).openId;if(!target)fail('接收人飞书身份未配置');
  const sid=await resolveSubmitter(o,user);
  // 等待身份解析期间，其他请求可能修改方案，事务中再次校验版本和状态。
  return tx(()=>{o=get(id);if(o.workflow.confirmed_revision===+revision)return o;editable(o);if(o.workflow.revision!==+revision)fail('方案已更新，请重新确认',409);
   db.prepare('UPDATE gd_workflows SET submitter_open_id=?,confirmed_revision=?,updated_at=? WHERE order_id=?').run(sid,revision,now(),id);
   for(const op of o.workflow.plan.operations.filter(x=>x.selected)){const key=`gj${createHash('sha256').update(`${id}:${revision}:${op.id}`).digest('hex').slice(0,28)}`;db.prepare('INSERT OR IGNORE INTO gd_jobs(id,order_id,revision,op_id,kind,status,updated_at) VALUES(?,?,?,?,?,?,?)').run(key,id,revision,op.id,op.kind,GD_OPERATIONS[op.kind].manual?'manual':'waiting',now());}
   phase(id,'processing','提交人已确认范围，工单正式下发，自动化任务进入队列');queue(get(id),'assigned','receiver','📥 新工单已确认，正式下发');return get(id);
  });
 }
 function review(id,user,body){const o=get(id);if(!o?.workflow)fail('历史工单请使用原状态操作');receiver(o,user);
  if(o.status!=='awaiting_receiver')fail('仅全部任务完成后可进行接收人确认',409);if(typeof body.approved!=='boolean')fail('请选择通过或退回');if(!body.approved&&!String(body.detail||'').trim())fail('退回请填写原因');
  tx(()=>{db.prepare('UPDATE gd_workflows SET receiver_review=?,updated_at=? WHERE order_id=?').run(json({approved:body.approved,detail:String(body.detail||''),actor:identity(user),at:now()}),now(),id);
   phase(id,body.approved?'awaiting_acceptance':'rework',body.approved?'接收人已确认通过，等待提交人验收':`接收人退回：${body.detail}`);if(body.approved)queue(get(id),'acceptance','submitter','📦 接收人已确认交付，请验收',now());else queue(get(id),'rework','receiver','🔧 工单需要返工',now());});return get(id);
 }
 function accept(id,user,body){const o=get(id);owner(o,user);if(o.status!=='awaiting_acceptance')fail('接收人确认通过后才能验收',409);if(typeof body.approved!=='boolean')fail('请选择验收通过或退回');if(!body.approved&&!String(body.detail||'').trim())fail('退回请填写原因');
  tx(()=>{db.prepare('UPDATE gd_workflows SET acceptance=?,updated_at=? WHERE order_id=?').run(json({approved:body.approved,detail:String(body.detail||''),actor:identity(user),at:now()}),now(),id);phase(id,body.approved?'done':'rework',body.approved?'提交人验收通过，工单完成':`提交人验收退回：${body.detail}`);queue(get(id),body.approved?'accepted':'rework','receiver',body.approved?'✅ 提交人验收通过，工单完成':'🔧 提交人验收退回，请处理',now());if(body.approved)queue(get(id),'closed','submitter','✅ 工单验收完成',now());});return get(id);
 }
 function deliveryContext(id,user,jobId){const o=get(id);if(!o)fail('工单不存在',404);receiver(o,user);
  if(!o.workflow){if(jobId!=='legacy'||['cancelled','rejected'].includes(o.status))fail('当前工单不可登记交付');return{o,j:{id:'legacy',kind:inferLegacyKind(o)}};}
  const j=o.workflow.jobs.find(x=>x.id===jobId);if(!j||!['processing','task_failed','rework'].includes(o.status)||!['manual','failed'].includes(j.status)||(j.kind!=='flow'&&j.execution_mode!=='manual'))fail('请先将该操作转为人工处理，再提交交付物');return{o,j};
 }
 function manual(id,user,jobId,raw){const{o,j}=deliveryContext(id,user,jobId);const data=typeof raw==='string'?{detail:raw}:raw||{};
  const files=db.prepare('SELECT * FROM gd_delivery_files WHERE order_id=? AND job_id=?').all(id,jobId),kind=!o.workflow?(data.kind||j.kind):j.kind;
  if(o.workflow){const op=o.workflow.plan.operations.find(x=>x.id===j.op_id);if(op?.dependsOn?.some(dep=>o.workflow.jobs.find(x=>x.op_id===dep)?.status!=='done'))fail('请等待依赖操作完成后再提交交付');}
  const delivery={...validateManualDelivery(kind,data,files),mode:'manual',actor:identity(user),at:now()};
  if(!o.workflow)db.prepare('INSERT INTO gd_legacy_deliveries(order_id,kind,delivery,updated_at) VALUES(?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET kind=excluded.kind,delivery=excluded.delivery,updated_at=excluded.updated_at').run(id,kind,json(delivery),now());
  else db.prepare("UPDATE gd_jobs SET status='done',execution_mode='manual',completed_at=?,delivery=?,error='',updated_at=? WHERE id=?").run(now(),json(delivery),now(),jobId);
  return get(id);
 }
 function takeover(id,user,jobId,reason){const o=get(id);if(!o?.workflow)fail('历史工单可直接登记人工交付');receiver(o,user);const j=o.workflow.jobs.find(x=>x.id===jobId);
  if(!j||!['waiting','failed'].includes(j.status)||!['processing','task_failed','rework'].includes(o.status))fail('仅待执行或失败的操作可转人工处理；执行中的任务请先等待结束',409);
  if(j.tasks.some(t=>readTask(t)?.status==='running'))fail('关联自动化任务仍在执行，不能转人工',409);
  if(!String(reason||'').trim())fail('请说明转人工原因，例如：自动取数失败，由运营人工生成报告');
  db.prepare("UPDATE gd_jobs SET status='manual',execution_mode='manual',delivery=?,updated_at=? WHERE id=?").run(json({mode:'manual',takeoverReason:String(reason).slice(0,3000),previousDelivery:j.delivery}),now(),jobId);phase(id,'processing','该操作已由接收人接手，等待提交人工交付物');return get(id);
 }
 function registerDeliveryFiles(id,user,jobId,files){deliveryContext(id,user,jobId);const existing=db.prepare('SELECT count(*) n FROM gd_delivery_files WHERE order_id=? AND job_id=?').get(id,jobId).n;if(existing+files.length>20)fail('每项操作最多20个交付文件');
  tx(()=>{for(const f of files)db.prepare('INSERT INTO gd_delivery_files(id,order_id,job_id,name,path,size,actor,created_at) VALUES(?,?,?,?,?,?,?,?)').run(f.id,id,jobId,f.name,f.path,f.size,identity(user),now());});return {...deliverables(id),uploadedFiles:deliveryFiles(id,jobId).files};
 }
 function deliveryFiles(id,jobId){if(!get(id))fail('工单不存在',404);return{files:db.prepare('SELECT id,name,size FROM gd_delivery_files WHERE order_id=? AND job_id=?').all(id,jobId).map(f=>({...f,url:`/api/gd/orders/${id}/delivery-files/${f.id}`}))};}
 function deliveryFile(id,fileId){return db.prepare('SELECT * FROM gd_delivery_files WHERE order_id=? AND id=?').get(id,fileId);}
 function deliverables(id){const o=get(id);if(!o)fail('工单不存在',404);return orderDeliverables(o,{readTask,files:db.prepare('SELECT * FROM gd_delivery_files WHERE order_id=?').all(id),legacy:db.prepare('SELECT * FROM gd_legacy_deliveries WHERE order_id=?').get(id)});}
 function analytics(filters){const orders=db.prepare('SELECT id FROM gd_orders').all().map(x=>get(x.id)).filter(Boolean),legacy=new Map(db.prepare('SELECT * FROM gd_legacy_deliveries').all().map(d=>[d.order_id,d])),automatic=new Map();for(const o of orders)if(!o.workflow&&!legacy.has(o.id)&&o.auto_task?.taskId&&readTask({id:o.auto_task.taskId,module:o.auto_task.module})?.status==='done')automatic.set(o.id,inferLegacyKind(o));return buildGdAnalytics(orders,filters,legacy,automatic);}

 async function retry(id,user,jobId){const o=get(id);receiver(o,user);if(!['task_failed','rework','processing'].includes(o.status))fail('当前工单不能重试任务',409);const j=o.workflow.jobs.find(x=>x.id===jobId);if(!j||!['failed','done'].includes(j.status))fail('任务不支持重试');
  if(j.kind==='flow'||j.execution_mode==='manual'){db.prepare("UPDATE gd_jobs SET status='manual',updated_at=? WHERE id=?").run(now(),jobId);}else{const tasks=await dispatch({action:'retry',job:j,op:resolveOperation(o,o.workflow.plan.operations.find(x=>x.id===j.op_id)),order:o});db.prepare("UPDATE gd_jobs SET status='running',tasks=?,error='',updated_at=? WHERE id=?").run(json(tasks||j.tasks),now(),jobId);}
  phase(id,'processing','接收人发起返工或重试，完成后重新确认');return get(id);
 }
 function resubmit(id,user,detail){const o=get(id);receiver(o,user);if(o.status!=='rework')fail('当前工单不是返工状态',409);if(o.workflow.jobs.some(j=>j.status!=='done'))fail('仍有未完成操作');if(!String(detail||'').trim())fail('请说明返工处理结果');phase(id,'awaiting_receiver',`返工处理完成：${detail}`);queue(get(id),'receiver_review','receiver','📦 返工交付待确认',now());return get(id);}
 async function bind(id,user,openId){const o=get(id);owner(o,user);if(!/^ou_[a-zA-Z0-9]+$/.test(openId||''))fail('请填写通知应用中本人的有效ID');if(!await verifyIdentity(user,openId))fail('该通知身份无法与当前登录账号核对，请使用自动识别或联系管理员；不能绑定其他人的身份');db.prepare('UPDATE gd_workflows SET submitter_identity=? WHERE order_id=?').run(json(user),id);saveIdentity(user,openId);void tick();return get(id);}
 async function refreshNotificationIdentity(id,user){const o=get(id);owner(o,user);await resolveSubmitter(o,user,true);void tick();return get(id);}
 function reopen(id,user){
  const o=get(id);owner(o,user);const missingDirection=o.workflow?.plan.operations.some(op=>op.selected&&['xj','zj','saas','ao'].includes(op.kind)&&!op.params?.table);if(!['rework','task_failed'].includes(o.status)&&!(o.status==='processing'&&missingDirection))fail('仅返工、失败或历史通话方向待确认的工单可调整方案',409);
  if(o.workflow.jobs.some(j=>['dispatching','running'].includes(j.status)||j.tasks.some(t=>readTask(t)?.status==='running')))fail('仍有任务执行中，请结束后再调整范围',409);
  const plan=structuredClone(o.workflow.plan),completed=new Set(o.workflow.jobs.filter(j=>j.status==='done').map(j=>j.op_id));
  for(const op of plan.operations){if(String(op.params.botId||'').startsWith('@')){try{op.params.botId=resolveOperation(o,op).params.botId;}catch{}}op.selected=op.selected&&!completed.has(op.id);op.dependsOn=(op.dependsOn||[]).filter(d=>!completed.has(d));}
  plan.gaps=validatePlan(o,plan);
  tx(()=>{db.prepare('UPDATE gd_workflows SET plan=?,revision=revision+1,confirmed_revision=NULL,receiver_review=NULL,acceptance=NULL,updated_at=? WHERE order_id=?').run(json(plan),now(),id);phase(id,'needs_info','范围调整中，原交付物保留；请提交人重新确认后下发');queue(get(id),'scope_reopened','receiver','📋 工单退回重新确认范围，原交付物已保留');});return get(id);
 }
 async function retryNotifications(id,user){const o=get(id);if(!o.workflow)fail('历史工单请使用原补发入口');if(o.workflow.submitter_id!==identity(user))receiver(o,user);else await resolveSubmitter(o,user,true);db.prepare("UPDATE gd_outbox SET status='pending',next_at=0 WHERE order_id=? AND status='failed'").run(id);void tick();return get(id);}
 async function processJobs(){const rows=db.prepare("SELECT * FROM gd_jobs WHERE status IN ('waiting','dispatching','running') ORDER BY rowid").all();
  for(const j of rows){const o=get(j.order_id);if(!['processing','task_failed'].includes(o?.status)||j.revision!==o.workflow.revision)continue;const op=o.workflow.plan.operations.find(x=>x.id===j.op_id);try{
   if(j.status==='running'){const tasks=JSON.parse(j.tasks);const states=tasks.map(t=>readTask(t));if(states.some(x=>!x))throw Error('关联任务不存在，请联系接收人核查');if(states.some(x=>x.status==='failed'))throw Error(states.filter(x=>x.status==='failed').map(x=>x.error||'自动化任务失败').join('；'));if(states.length&&states.every(x=>x.status==='done'))db.prepare("UPDATE gd_jobs SET status='done',execution_mode='automatic',completed_at=COALESCE(completed_at,?),delivery=?,updated_at=? WHERE id=?").run(now(),json(states.map(x=>x.delivery||null)),now(),j.id);continue;}
   const deps=(op.dependsOn||[]).map(id=>o.workflow.jobs.find(x=>x.op_id===id));if(deps.some(x=>x?.status!=='done'))continue;
   const resolved=resolveOperation(o,op);
   db.prepare("UPDATE gd_jobs SET status='dispatching',updated_at=? WHERE id=?").run(now(),j.id);
   const tasks=await dispatch({action:'create',job:j,op:resolved,order:o});
   db.prepare("UPDATE gd_jobs SET status='running',tasks=?,error='',updated_at=? WHERE id=?").run(json(tasks),now(),j.id);
  }catch(e){db.prepare("UPDATE gd_jobs SET status='failed',error=?,updated_at=? WHERE id=?").run(String(e.message).slice(0,2000),now(),j.id);}}
  for(const row of db.prepare("SELECT order_id FROM gd_workflows WHERE confirmed_revision IS NOT NULL").all()){const o=get(row.order_id);if(!['processing','task_failed'].includes(o?.status))continue;const jobs=o.workflow.jobs;if(jobs.some(j=>j.status==='failed')){if(o.status!=='task_failed'){phase(o.id,'task_failed','部分任务失败，请接收人查看并重试');queue(get(o.id),'task_failed','receiver','⚠️ 工单自动化任务失败',now());}}else if(jobs.length&&jobs.every(j=>j.status==='done')){phase(o.id,'awaiting_receiver','全部操作已完成，先由接收人检查交付');queue(get(o.id),'receiver_review','receiver','📦 自动化及人工操作已完成，请先确认交付',now());}}
 }
 async function processNotifications(){const rows=db.prepare("SELECT * FROM gd_outbox WHERE status IN ('pending','failed','sending') AND next_at<=? ORDER BY rowid LIMIT 4").all(Date.now());
  for(const n of rows){const current=get(n.order_id);if(['scope_ready','analysis_failed'].includes(n.event)&&current?.workflow?.confirmed_revision){db.prepare("UPDATE gd_outbox SET status='superseded',updated_at=? WHERE id=?").run(now(),n.id);continue;}let recipient=n.recipient,result;
   db.prepare("UPDATE gd_outbox SET status='sending',attempts=attempts+1,updated_at=? WHERE id=?").run(now(),n.id);
   try{
    if(n.target==='submitter')recipient=await resolveSubmitter(current);
    result=recipient?await send(recipient,n.text,n.id):{ok:false,error:'通知接收人尚未配置，请联系管理员检查账号映射'};
   }catch(e){result={ok:false,error:String(e.message),identityCode:e.identityCode||null,code:e.feishuCode||null,identityAttempts:e.identityAttempts||[]};}
   const delay=[5000,15000,60000,300000,1800000][Math.min(n.attempts,4)];
   if(!result.ok&&[99992361,99992362].includes(Number(result.code))&&n.target==='submitter'){
    db.prepare('DELETE FROM gd_notification_identities WHERE account_id=? AND app_id=?').run(current.workflow.submitter_id,notificationAppId);
    db.prepare('UPDATE gd_workflows SET submitter_open_id=NULL WHERE submitter_id=?').run(current.workflow.submitter_id);recipient=null;
   }
   db.prepare('UPDATE gd_outbox SET status=?,recipient=?,result=?,next_at=?,updated_at=? WHERE id=?').run(result.ok?'sent':'failed',recipient||null,json(result),result.ok?0:Date.now()+delay,now(),n.id);
  }
 }
 async function tick(){const jobs=async()=>{if(jobsWorking)return;jobsWorking=true;try{await processJobs();}catch(e){console.error('[gd jobs]',e.message);}finally{jobsWorking=false;}};const notifications=async()=>{if(notificationsWorking)return;notificationsWorking=true;try{await processNotifications();}catch(e){console.error('[gd notify]',e.message);}finally{notificationsWorking=false;}};await Promise.all([jobs(),notifications()]);}
 async function recover(){
  for(const row of db.prepare("SELECT * FROM gd_jobs WHERE status IN ('dispatching','running')").all()){
   const o=get(row.order_id),op=o?.workflow.plan.operations.find(x=>x.id===row.op_id);if(!op||row.revision!==o.workflow.revision)continue;
   const tasks=row.status==='dispatching'?await dispatch({action:'recover',job:row,op,order:o}):JSON.parse(row.tasks);
   if(!tasks.length){db.prepare("UPDATE gd_jobs SET status='waiting',tasks='[]',updated_at=? WHERE id=?").run(now(),row.id);continue;}
   if(tasks.every(t=>t.module==='kw')){
    const all=row.status==='dispatching'?await dispatch({action:'create',job:row,op,order:o}):tasks;
    db.prepare("UPDATE gd_jobs SET status='running',tasks=?,updated_at=? WHERE id=?").run(json(all),now(),row.id);continue;
   }
   await dispatch({action:'interrupt',job:{...row,tasks},op,order:o});
   const states=tasks.map(t=>readTask(t));const complete=states.every(s=>s?.status==='done');
   db.prepare('UPDATE gd_jobs SET status=?,tasks=?,error=?,updated_at=? WHERE id=?').run(complete?'done':'failed',json(tasks),complete?'':'服务重启中断，已保留关联任务与产物；请接收人核查后重试',now(),row.id);
  }
 }
 async function refreshMaterialInfo(id){
  const before=get(id);if(!before||before.workflow.confirmed_revision)return;
  try{
   const materials=await extractMaterials(before);const cur=get(id);
   if(cur.workflow.revision!==before.workflow.revision||cur.workflow.confirmed_revision||!['needs_info','awaiting_scope'].includes(cur.status))return;
   const plan={...cur.workflow.plan,materials:materials.map(({text,kb,...rest})=>({...rest,textLength:text?.length||0,kbCount:kb?.length||0}))};
   plan.gaps=validatePlan(cur,plan);
   if(json(plan)!==json(cur.workflow.plan))tx(()=>{
    db.prepare('UPDATE gd_workflows SET plan=?,revision=revision+1,updated_at=? WHERE order_id=?').run(json(plan),now(),id);
    phase(id,plan.gaps.length?'needs_info':'awaiting_scope',plan.gaps.length?'已更新材料识别，请按说明补充剩余信息':'材料已自动关联，请确认执行范围后下发');
   });
  }catch(e){console.error('[gd material refresh]',id,e.message);}
 }
 function start(){
  // 为既有未确认工单补齐映射，增加版本以保证提交人看到补齐后的范围再确认。
  for(const row of db.prepare("SELECT w.order_id FROM gd_workflows w JOIN gd_orders o ON o.id=w.order_id WHERE w.confirmed_revision IS NULL AND o.status IN ('needs_info','awaiting_scope')").all()){
   const o=get(row.order_id),plan=inheritPlan(o.workflow.plan,o);plan.gaps=validatePlan(o,plan);
   // 兼容旧版曾静默丢弃操作的工单，仅重新分析未确认且无有效操作的方案，不自动下发。
   if(!plan.operations.length&&!plan.analysisError){
    db.prepare('UPDATE gd_workflows SET revision=revision+1,updated_at=? WHERE order_id=?').run(now(),o.id);
    phase(o.id,'analyzing','旧方案缺少有效操作，正在重新分析；完成后仍需提交人确认');continue;
   }
   if(json(plan)!==json(o.workflow.plan))tx(()=>{
    db.prepare('UPDATE gd_workflows SET plan=?,revision=revision+1,updated_at=? WHERE order_id=?').run(json(plan),now(),o.id);
    phase(o.id,plan.gaps.length?'needs_info':'awaiting_scope',plan.gaps.length?'已带入工单信息，请补齐其余缺失项':'已带入工单信息，请核对并确认执行方案');
   });
  }
  for(const row of db.prepare("SELECT w.order_id FROM gd_workflows w JOIN gd_orders o ON o.id=w.order_id WHERE w.confirmed_revision IS NULL AND o.status IN ('needs_info','awaiting_scope')").all()){
   const o=get(row.order_id);if(o.workflow.plan.materials?.some(a=>/\.xmind$/i.test(a.name)&&/未自动理解/.test(a.error||'')))void refreshMaterialInfo(o.id);
  }
  db.prepare("UPDATE gd_outbox SET status='pending',next_at=0 WHERE status='sending'").run();
  for(const r of db.prepare("SELECT w.order_id FROM gd_workflows w JOIN gd_orders o ON o.id=w.order_id WHERE o.status='analyzing'").all())void runAnalyze(r.order_id);
  jobsWorking=true;void recover().catch(e=>console.error('[gd recovery]',e.message)).finally(()=>{jobsWorking=false;void tick();});
  const timer=setInterval(()=>void tick(),2000);timer.unref();return()=>clearInterval(timer);
 }

 return {deliverables,analytics,takeover,deliveryContext,registerDeliveryFiles,deliveryFiles,deliveryFile,get,init,save,preview,reanalyze,confirm,review,accept,manual,retry,resubmit,bind,reopen,retryNotifications,refreshNotificationIdentity,tick,start};
}
