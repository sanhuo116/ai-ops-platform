import { GD_OPERATIONS, safeDeliveryHref } from '../src/gdOperationSpec.js';
const parse = (v, fallback) => { try { return typeof v === 'string' ? JSON.parse(v) : v ?? fallback; } catch { return fallback; } };
export function effectiveJobs(order) {
  if (!order.workflow) return [];
  const current = order.workflow.jobs || [], ids = new Set(current.map(j => j.op_id));
  const planned = new Set((order.workflow.plan?.operations || []).map(o => o.id));
  const previous = new Map();
  for (const j of order.workflow.historyJobs || []) if (planned.has(j.op_id) && !ids.has(j.op_id) && (!previous.has(j.op_id) || j.revision > previous.get(j.op_id).revision)) previous.set(j.op_id,j);
  return [...previous.values()].filter(j=>j.status==='done').concat(current);
}
export const executionMode = job => job.execution_mode || (job.kind === 'flow' || job.status === 'manual' || parse(job.delivery,{})?.mode === 'manual' ? 'manual' : 'automatic');
const labels = {demo:'Agent Demo',kw:'批量关键词',xs:'批量相似问',xj:'巡检报告',zj:'Agent质检',ao:'Agent自动优化',saas:'SaaS规则优化',private:'私有化规则优化',lt:'垒土创建'};
export function taskDeliveryUrl(t) {
  if (!/^[\w-]+$/.test(t.id || '')) return '';
  const paths = {demo:`/demo/tasks/${t.id}`,kw:`/kw/batch/tasks/${t.id}`,xs:`/xs/tasks/${t.id}`,xj:`/xj/reports?task=${t.id}`,zj:`/zj/tasks/${t.id}`,ao:`/ao/tasks/${t.id}`,saas:`/tasks/${t.id}`,private:`/sy/tasks/${t.id}`};
  if(t.module==='lt'){const base=String(t.url||'').match(/^\/lt\/(branch|question)(?:[?#]|$)/)?.[1];return base?`/lt/${base}?task=${t.id}`:'';}
  return paths[t.module] || safeDeliveryHref(t.url);
}
export function inferLegacyKind(o) {
  if (o.type === '话术巡检') return o.engine === 'agent' ? 'zj' : 'xj';
  if (o.type === '话术优化') return o.engine === 'agent' ? 'ao' : o.version === '私有化' ? 'private' : 'saas';
  return o.engine === 'agent' ? 'prompt' : 'flow';
}
function manualItem(order,job,delivery,files) {
  const d = parse(delivery,{}), attached = files.filter(f=>f.job_id===job.id).map(f=>({id:f.id,name:f.name,size:f.size,url:`/api/gd/orders/${order.id}/delivery-files/${f.id}`}));
  return {id:job.id,jobId:job.id,kind:job.kind,label:GD_OPERATIONS[job.kind]?.label || '人工交付',mode:'manual',revision:job.revision,
    completed:job.status==='done',detail:d.detail||'',botId:d.botId||'',objectId:d.objectId||'',sceneId:d.sceneId||'',
    url:safeDeliveryHref(d.artifactUrl),files:attached,at:d.at||job.updated_at};
}
export function orderDeliverables(order,{readTask=()=>null,files=[],legacy=null,includeHistory=true}={}) {
  const jobs = effectiveJobs(order), items = [];
  for (const j of jobs) {
    if (j.status !== 'done') continue;
    if (executionMode(j)==='manual') { items.push(manualItem(order,j,j.delivery,files)); continue; }
    for (const t of j.tasks || []) {
      const state = readTask(t), snapshots=parse(j.delivery,[]), saved=Array.isArray(snapshots)?snapshots.find(d=>d?.id===t.id):null;
      if (state && state.status !== 'done') continue;
      const d=state?.delivery || saved || {}, result=parse(d.result,{});
      const botId=state?.botId || d.botId || result?.botId || result?.bot_id || '';
      items.push({id:`${j.id}:${t.id}`,jobId:j.id,kind:j.kind,label:GD_OPERATIONS[j.kind]?.label || labels[t.module] || '自动交付',mode:'automatic',revision:j.revision,completed:true,
        taskId:t.id,module:t.module,url:taskDeliveryUrl(t),botId:String(botId),objectId:String(d.objectId||result?.created?.[0]?.id||''),sceneId:String(d.sceneId||''),detail:d.report||'',files:[],at:j.updated_at});
    }
  }
  if (!order.workflow && legacy) items.push(manualItem(order,{id:'legacy',kind:legacy.kind,status:'done',revision:0,updated_at:legacy.updated_at},legacy.delivery,files));
  if (!order.workflow && !legacy && order.auto_task?.taskId) {
    const t={id:order.auto_task.taskId,module:order.auto_task.module,url:order.auto_task.url},state=readTask(t);
    if(state?.status==='done')items.push({id:t.id,jobId:'legacy-auto',kind:inferLegacyKind(order),label:labels[t.module]||'历史自动交付',mode:'automatic',completed:true,taskId:t.id,url:taskDeliveryUrl(t),botId:state.botId||'',files:[]});
  }
  const groups = [...new Set(items.map(i=>i.jobId))].map(id=>({id,label:items.find(i=>i.jobId===id).label,items:items.filter(i=>i.jobId===id)}));
  const directUrl=items.length===1&&items[0].mode==='automatic'?items[0].url:'';
  const effectiveIds=new Set(jobs.map(j=>j.id)),previous=(order.workflow?.historyJobs||[]).filter(j=>j.status==='done'&&!effectiveIds.has(j.id));
  const history=includeHistory&&previous.length?orderDeliverables({...order,workflow:{...order.workflow,jobs:previous,historyJobs:[]}},{readTask,files,includeHistory:false}).items:[];
  return {orderId:order.id,items,groups,directUrl,total:items.length,completedJobs:groups.length,pendingJobs:jobs.filter(j=>j.status!=='done').length,history};
}
function day(value) {
  if (!value) return '';
  const d=new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(value)?value:value.replace(' ','T')+'Z');
  if (!Number.isFinite(+d)) return '';
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
}
export function buildGdAnalytics(orders,filters={},legacyById=new Map(),legacyAutomaticIds=new Map()) {
  for (const k of ['from','to']) if(filters[k] && (!/^\d{4}-\d{2}-\d{2}$/.test(filters[k]) || Number.isNaN(Date.parse(filters[k])) || new Date(filters[k]).toISOString().slice(0,10)!==filters[k])) throw Error('请使用有效日期，例如：2026-12-01');
  if(filters.from&&filters.to&&filters.from>filters.to)throw Error('开始日期不能晚于结束日期');
  const today=day(new Date().toISOString()), selected=orders.filter(o=>(!filters.from||day(o.created_at)>=filters.from)&&(!filters.to||day(o.created_at)<=filters.to)&&(!filters.receiver||o.receiver===filters.receiver)&&(!filters.type||o.type===filters.type));
  const totals={orders:selected.length,done:0,open:0,overdue:0,automatic:0,manual:0,unknownCompleted:0};
  const modes={automatic:0,manual:0,mixed:0,unknown:0,pending:0}, byKind=new Map(), byReceiver=new Map(), byStatus=new Map(),trend=new Map();
  const rows=selected.map(o=>{
    const jobs=effectiveJobs(o), completed=jobs.filter(j=>j.status==='done');
    let automatic=completed.filter(j=>executionMode(j)==='automatic').length,manual=completed.filter(j=>executionMode(j)==='manual').length;
    if(!o.workflow && legacyById.has(o.id))manual=1;
    else if(!o.workflow && legacyAutomaticIds.has(o.id))automatic=1;
    let mode=automatic&&manual?'mixed':automatic?'automatic':manual?'manual':o.status==='done'?'unknown':'pending';
    if(o.status==='done')totals.done++;else if(!['cancelled','rejected'].includes(o.status))totals.open++;
    if(o.due_date&&o.due_date<today&&!['done','cancelled','rejected'].includes(o.status))totals.overdue++;
    if(mode==='unknown')totals.unknownCompleted++;
    totals.automatic+=automatic;totals.manual+=manual;modes[mode]++;
    const receiver=o.receiver||'未记录',r=byReceiver.get(receiver)||{name:receiver,orders:0,automatic:0,manual:0};r.orders++;r.automatic+=automatic;r.manual+=manual;byReceiver.set(receiver,r);
    byStatus.set(o.status,(byStatus.get(o.status)||0)+1);
    const date=day(o.created_at)||'未记录',tr=trend.get(date)||{date,orders:0,automatic:0,manual:0};tr.orders++;tr.automatic+=automatic;tr.manual+=manual;trend.set(date,tr);
    for(const j of completed){const k=byKind.get(j.kind)||{kind:j.kind,label:GD_OPERATIONS[j.kind]?.label||j.kind,automatic:0,manual:0};k[executionMode(j)]++;byKind.set(j.kind,k);}
    if(!o.workflow&&(legacyById.has(o.id)||legacyAutomaticIds.has(o.id))){const kind=legacyById.get(o.id)?.kind||legacyAutomaticIds.get(o.id),k=byKind.get(kind)||{kind,label:GD_OPERATIONS[kind]?.label||kind,automatic:0,manual:0};k[manual?'manual':'automatic']++;byKind.set(kind,k);}
    return {id:o.id,title:o.title||o.id,type:o.type,status:o.status,submitter:o.submitter,receiver,createdAt:o.created_at,mode,automatic,manual,totalJobs:jobs.length};
  }).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  const denominator=totals.automatic+totals.manual;totals.automaticPercent=denominator?Math.round(totals.automatic/denominator*1000)/10:0;totals.manualPercent=denominator?Math.round(totals.manual/denominator*1000)/10:0;
  const requested=Number(filters.page),page=Number.isFinite(requested)?Math.max(1,Math.floor(requested)||1):1,limit=50;
  return {totals,modes,byKind:[...byKind.values()],byReceiver:[...byReceiver.values()],byStatus:[...byStatus].map(([status,count])=>({status,count})),trend:[...trend.values()].sort((a,b)=>a.date.localeCompare(b.date)),rows:rows.slice((page-1)*limit,page*limit),page,limit,totalRows:rows.length,
    receivers:[...new Set(orders.map(o=>o.receiver).filter(Boolean))],definition:'工作占比＝已完成操作项数占比，一项操作拆成多个自动任务仍只计一项；不包含人工验收，不代表工时占比。按工单创建日期（北京时间）筛选；未记录处理方式的历史完成工单单列，失败及待执行项不计入。'};
}
