import { PeriodPicker } from './DateRangePicker.jsx'
import { GD_CALL_DIRECTIONS, requiresGdDirection, requiresGdBot } from '../gdOrderInput.js'
import { GdManualDelivery, GdTakeover } from './GdDeliverables.jsx'
import React, { useEffect, useState } from 'react'
import { apiFetch, appPath } from '../platform.js'
import { GD_OPERATIONS, GD_STATUS_LABELS, inheritPlan, resolveAttachmentRefs } from '../gdOperationSpec.js'
import { explainGaps } from '../gdGuidance.js'
import { understandingPoints, selectOperation, confirmProposedPlan } from '../gdConfirmation.js'
const inputClass='w-full rounded-lg border border-border bg-background px-3 py-2 text-sm disabled:opacity-70'
const buttonClass='rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-50'
const primaryClass='rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50'
const values={fetch:'平台取数',upload:'上传记录',outbound:'外呼',inbound:'呼入',called:'已有通话',draft:'尚无通话',branch:'分支',question:'知识库',wenlv:'文旅',ranqi:'燃气',yiyuan:'医院',shebao:'社保',fanzha:'反诈',yibao:'医保',xinfang:'信访',yunyingshang:'运营商',yinhang:'银行',other:'其他','voice-inbound':'呼入通用','saas-general':'外呼通用（兼容历史呼入）','text-project':'文本项目','hangzhou-shebao':'杭州社保','yuhang-shebao':'余杭社保（呼入）'}
const jobLabels={waiting:'等待依赖或排队',dispatching:'派发中',running:'执行中',manual:'待人工制作',done:'已完成',failed:'失败'}
const arrayValue=v=>{if(Array.isArray(v))return v;try{const a=JSON.parse(v||'[]');return Array.isArray(a)?a:[]}catch{return []}}
export function HighlightedText({text,order}){
 const keys=[order.tenant_name,order.tenant_id,order.bot_id,order.due_date,...Object.values(GD_OPERATIONS).map(o=>o.label)].filter(Boolean).map(String).sort((a,b)=>b.length-a.length)
 const escaped=keys.map(key=>key.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
 if(!escaped.length)return text
 return String(text).split(new RegExp(`(${escaped.join('|')})`,'g')).map((part,i)=>keys.includes(part)?<strong key={i} className="rounded bg-primary/10 px-1 font-semibold text-primary">{part}</strong>:part)
}
export function GuidancePanel({issues}){
 const user=issues.filter(i=>i.owner==='submitter'),system=issues.filter(i=>i.owner==='system')
 return <div className="space-y-3">{[{items:user,title:`还需你补充 ${user.length} 项`,tone:'text-warning-strong'},{items:system,title:`系统需要处理 ${system.length} 项（无需补填技术参数）`,tone:'text-destructive'}].map(group=>group.items.length>0&&<div className="space-y-3" key={group.title}><h3 className={`font-semibold ${group.tone}`}>{group.title}</h3>{group.items.map((issue,i)=><div key={issue.key} className="rounded-lg border border-border p-3 space-y-2 text-sm"><p className="font-medium">{i+1}、{issue.title}</p><p className="text-muted-foreground">{issue.reason}</p><p><strong>怎么处理：</strong>{issue.action}</p><p className="rounded bg-primary/5 p-2 text-primary"><strong>举个例子：</strong>{issue.example}</p>{issue.target&&<a className="inline-block text-primary underline text-sm" href={`#${issue.target}`} onClick={()=>{const el=document.getElementById(issue.target);for(let parent=el?.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;setTimeout(()=>el?.querySelector('input,select,textarea')?.focus(),0)}}>去填写</a>}</div>)}</div>)}</div>
}
function OperationField({f,op,order,disabled,change,operations,help}){
 const value=op.params[f.key]??''
 let control
 if(['materialFiles','reportFiles'].includes(f.key)){
  const ids=resolveAttachmentRefs(value,order.attachments).indexes
  control=<div className="space-y-2 rounded-lg border border-border p-3">{!order.attachments.length&&<p className="text-xs text-muted-foreground">暂无附件，可在下方补充材料</p>}{order.attachments.map((a,i)=><label key={i} className="flex gap-2 text-xs items-start"><input type="checkbox" disabled={disabled} checked={ids.includes(i)} onChange={e=>change(f.key,(e.target.checked?[...ids,i]:ids.filter(v=>v!==i)).join(','))}/><span>{a.name}{ids.includes(i)?` · 顺序${ids.indexOf(i)+1}`:''}</span></label>)}</div>
 }else if(f.key==='kb'){
  const rows=arrayValue(value),setRows=rows=>change(f.key,JSON.stringify(rows))
  control=<div className="space-y-2">{rows.map((r,i)=><div key={i} className="grid sm:grid-cols-[1fr_1fr_100px_auto] gap-2">{[['title','标准问'],['answer','答案'],['group','分组']].map(([key,label])=><input aria-label={`知识库第${i+1}条${label}`} key={key} className={inputClass} disabled={disabled} value={r[key]||''} placeholder={label} onChange={e=>setRows(rows.map((x,j)=>j===i?{...x,[key]:e.target.value}:x))}/>)}{!disabled&&<button className={buttonClass} onClick={()=>setRows(rows.filter((_,j)=>j!==i))}>移除</button>}</div>)}{!disabled&&<button className={buttonClass} onClick={()=>setRows([...rows,{title:'',answer:'',group:''}])}>添加知识库条目</button>}</div>
 }else if(f.key==='customRules'){
  const rows=arrayValue(value),setRows=rows=>change(f.key,JSON.stringify(rows))
  control=<div className="space-y-2">{rows.map((r,i)=><div className="grid sm:grid-cols-2 gap-2 border border-border p-3 rounded-lg" key={i}>{[['name','规则名称'],['pattern','触发正则'],['denyPattern','排除正则'],['score','扣分分值']].map(([key,label])=><input key={key} className={inputClass} disabled={disabled} value={r[key]??''} placeholder={label} aria-label={label} onChange={e=>setRows(rows.map((x,j)=>j===i?{...x,[key]:e.target.value}:x))}/>)}{!disabled&&<button className={buttonClass} onClick={()=>setRows(rows.filter((_,j)=>j!==i))}>移除规则</button>}</div>)}{!disabled&&<button className={buttonClass} onClick={()=>setRows([...rows,{name:'',pattern:'',score:25,level:'扣分'}])}>添加自定义规则</button>}</div>
 }else if(f.key==='botId'){
  const ref=typeof value==='string'&&value.startsWith('@'),demos=operations.filter(o=>o.selected&&o.kind==='prompt'&&o.id!==op.id)
  control=<div className="space-y-2">{demos.length>0&&<select className={inputClass} disabled={disabled} value={ref?value:''} onChange={e=>change('botId',e.target.value)}><option value="">使用已有bot，填写编号</option>{demos.map((o,i)=><option key={o.id} value={`@${o.id}.botId`}>使用prompt制作{i+1}生成的新bot（系统安排执行顺序）</option>)}</select>}{!ref&&<input className={inputClass} disabled={disabled} value={value} placeholder="填写botID" onChange={e=>change(f.key,e.target.value)}/>}</div>
 }else if(f.type==='textarea')control=<textarea aria-label={`${op.id}-${f.label}`} rows={4} className={inputClass} disabled={disabled} value={typeof value==='object'?JSON.stringify(value,null,2):value} onChange={e=>change(f.key,e.target.value)}/>
 else if(f.type==='select')control=<select className={inputClass} disabled={disabled} value={value} onChange={e=>change(f.key,e.target.value)}><option value="">请选择</option>{f.options.map(v=><option key={v} value={v}>{values[v]||v}</option>)}</select>
 else if(f.type==='file')control=<select className={inputClass} disabled={disabled} value={value} onChange={e=>change(f.key,e.target.value)}><option value="">未选择</option>{order.attachments.map((a,i)=><option key={i} value={i}>{a.name}</option>)}</select>
 else control=<input aria-label={`${op.id}-${f.label}`} className={inputClass} disabled={disabled} type={f.type==='date'?'date':f.type==='number'?'number':'text'} min={f.key==='periodEnd'?op.params.periodStart||undefined:undefined} max={f.key==='periodStart'?op.params.periodEnd||undefined:undefined} value={value} onChange={e=>change(f.key,e.target.value)}/>
 return <div id={`gd-${op.id}-${f.key}`} className={`scroll-mt-6 text-sm space-y-1 ${['textarea'].includes(f.type)||['materialFiles','reportFiles'].includes(f.key)?'sm:col-span-2':''}`}><span className="block font-medium">{f.label}</span>{control}{help&&<p className="text-xs text-muted-foreground leading-relaxed">{help.action}<span className="block mt-1">{help.example}</span></p>}</div>
}
export default function GdWorkflow({order,onChange,user}){
 const w=order.workflow, fingerprint=JSON.stringify(w.plan)
 const hydrate=plan=>w.confirmed_revision?plan:inheritPlan(plan,order)
 const initialBase=()=>Object.fromEntries(['receiver','due_date','requirements','remarks','call_direction','tenant_id','bot_id','period','version','engine'].map(k=>[k,order[k]||'']))
 const [draft,setDraft]=useState(()=>hydrate(w.plan)),[base,setBase]=useState(initialBase),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[detail,setDetail]=useState(''),[identity,setIdentity]=useState(''),[checking,setChecking]=useState(false),[checkError,setCheckError]=useState(''),[baseOpen,setBaseOpen]=useState(false),[editingFields,setEditingFields]=useState(()=>new Set())
 useEffect(()=>{setDraft(hydrate(w.plan));setBase(Object.fromEntries(['receiver','due_date','requirements','remarks','call_direction','tenant_id','bot_id','period','version','engine'].map(k=>[k,order[k]||''])));setDirty(false);setEditingFields(new Set())},[order.id,fingerprint,w.revision])
 const owner=user?.id&&w.submitter_id===`account:${user.id}`,receiver=user?.name===order.receiver
 const editable=owner&&['needs_info','awaiting_scope'].includes(order.status)
 const issues=explainGaps(draft,{...order,...base}), userIssues=issues.filter(i=>i.owner==='submitter'), systemIssues=issues.filter(i=>i.owner==='system')
 const draftKey=JSON.stringify({summary:draft.summary,operations:draft.operations,base})
 useEffect(()=>{
  if(!editable||!dirty||busy){setChecking(false);return}
  let active=true;const controller=new AbortController();setChecking(true);setCheckError('')
  const timer=setTimeout(async()=>{
   try{const r=await apiFetch(`/api/gd/orders/${order.id}/plan-preview`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:w.revision,plan:draft,order:base}),signal:controller.signal});const d=await r.json();if(!r.ok)throw Error(r.status===409?'方案已被更新，请刷新工单后核对。':'自动检查暂不可用，确认下发时会再次检查。');if(active)setDraft(prev=>({...prev,gaps:d.plan.gaps,gapDetails:d.plan.gapDetails}))}catch(e){if(active&&e.name!=='AbortError')setCheckError(e.message)}finally{if(active)setChecking(false)}
  },600)
  return()=>{active=false;clearTimeout(timer);controller.abort()}
 },[draftKey,dirty,editable,busy,w.revision,order.id])
 const update=plan=>{setDraft(plan);setDirty(true)}
 const patchOp=(id,patch)=>update({...draft,operations:draft.operations.map(o=>o.id===id?{...o,...patch}:o)})
 const fieldIsVisible=(opId,key)=>key==='table'||userIssues.some(i=>i.opId===opId&&i.field===key)||editingFields.has(`${opId}:${key}`)
 const changeParam=(op,key,value)=>{
  if(userIssues.some(i=>i.opId===op.id&&i.field===key))setEditingFields(prev=>new Set([...prev,`${op.id}:${key}`]))
  const deps=key==='botId'?(op.dependsOn||[]).filter(id=>`@${id}.botId`!==op.params.botId):op.dependsOn
  patchOp(op.id,{params:{...op.params,[key]:value},dependsOn:key==='botId'&&String(value).startsWith('@')?[...new Set([...(deps||[]),String(value).slice(1).split('.')[0]])]:deps})
 }
 async function send(suffix,body,method='POST'){
  const r=await apiFetch(`/api/gd/orders/${order.id}/${suffix}`,{method,headers:body instanceof FormData?{}:{'Content-Type':'application/json'},body:body instanceof FormData?body:JSON.stringify(body||{})});const d=await r.json();if(!r.ok)throw Error(d.error||'操作失败');onChange(d);return d
 }
 async function request(suffix,body,method='POST'){
  setBusy(true);setMessage('')
  try{return await send(suffix,body,method)}catch(e){setMessage(e.message)}finally{setBusy(false)}
 }
 const save=()=>request('plan',{revision:w.revision,plan:draft,order:base},'PUT')
 async function confirmAndDispatch(){
  setBusy(true);setMessage('')
  try{await confirmProposedPlan({dirty,order,save:()=>send('plan',{revision:w.revision,plan:draft,order:base},'PUT'),confirm:revision=>send('confirm',{revision})})}catch(e){setMessage(e.message)}finally{setBusy(false)}
 }
 async function continueWithDraft(suffix,body){
  setBusy(true);setMessage('')
  try{const current=dirty?await send('plan',{revision:w.revision,plan:draft,order:base},'PUT'):order;await send(suffix,body instanceof FormData?body:{...(body||{}),revision:current.workflow.revision})}catch(e){setMessage(e.message)}finally{setBusy(false)}
 }
 const changeBase=(key,value)=>{const before={...order,...base},next={...before,[key]:value};setBase({...base,[key]:value});setDraft(inheritPlan(draft,next,before));setDirty(true)}
 return <div className="space-y-5">
  <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm space-y-2">
   <p className="font-medium">{GD_STATUS_LABELS[order.status]||order.status}</p>
   <p>确认范围后派单执行 → 接收人检查交付 → 提交人最终验收</p>
   <p className="text-muted-foreground">方案版本 {w.revision}{w.confirmed_revision?` · 已确认版本 ${w.confirmed_revision}`:''}</p>
  </div>
  {editable&&<details className="card p-4 space-y-3" open={baseOpen||userIssues.some(i=>i.target.startsWith('gd-base-'))} onToggle={e=>setBaseOpen(e.currentTarget.open)}>
   <summary className="cursor-pointer font-semibold">工单信息（已自动带入，可展开修改）</summary>
   <p className="text-xs text-muted-foreground">已录入信息会直接带入下方建议操作；需求有变化时，直接点击“重新分析需求”，系统会一并保存修改。</p>
   {editable&&<div className="grid sm:grid-cols-2 gap-3">{[['receiver','接收人'],['due_date','期望交付日期'],['call_direction','通话方向'],['tenant_id','租户ID'],['bot_id','botID'],['period','需求周期'],['version','版本'],['engine','引擎'],['requirements','需求与交付要求'],['remarks','备注']].filter(([k])=>(k!=='call_direction'||requiresGdDirection(order.type))&&(k!=='bot_id'||requiresGdBot(order.type,base.call_direction))).map(([k,label])=>k==='period'?<div key={k} id="gd-base-period" className="scroll-mt-6"><PeriodPicker label="需求周期" value={base.period||''} onChange={v=>changeBase('period',v)} disabled={busy}/></div>:<label id={`gd-base-${k}`} key={k} className="scroll-mt-6 text-sm space-y-1 block"><span>{label}</span>{['receiver','version','engine','call_direction'].includes(k)?<select disabled={busy} className={inputClass} value={base[k]||''} onChange={e=>{changeBase(k,e.target.value)}}><option value="">请选择</option>{(k==='receiver'?['三火','吉米']:k==='version'?['saas','私有化']:k==='engine'?['agent','规则版']:GD_CALL_DIRECTIONS.map(d=>d.value)).map(v=><option key={v} value={v}>{GD_CALL_DIRECTIONS.find(d=>d.value===v)?.label||v}</option>)}</select>:<input disabled={busy} className={inputClass} type={k==='due_date'?'date':'text'} value={base[k]||''} onChange={e=>changeBase(k,e.target.value)}/>}</label>)}</div>}
  </details>}
  <section className="card p-4 space-y-5" aria-label="需求理解与操作确认">
   <div className="space-y-3">
    <h3 className="font-semibold">需求理解</h3>
    <ol className="space-y-3">{understandingPoints(draft,{...order,...base}).map(point=><li key={point.number} className={`rounded-lg border p-3 text-sm ${point.warning?'border-amber-200 bg-amber-50/60':'border-border bg-background'}`}><h4 className={`font-semibold mb-1 ${point.warning?'text-warning-strong':'text-primary'}`}>{point.number}、{point.title}</h4><p className="whitespace-pre-wrap break-words leading-relaxed"><HighlightedText text={point.text} order={{...order,...base}}/></p></li>)}</ol>
    {draft.summary&&<details className="text-xs text-muted-foreground"><summary className="cursor-pointer">查看完整分析依据</summary><p className="whitespace-pre-wrap mt-2">{draft.summary}</p></details>}
    {draft.analysisError&&<p role="alert" className="text-sm text-destructive">{draft.analysisError}</p>}
   </div>
   <div className="border-t border-border pt-4 space-y-2"><h3 className="font-semibold">系统建议操作（{draft.operations.length} 项建议，{draft.operations.filter(o=>o.selected).length} 项纳入执行）</h3><p className="text-sm text-muted-foreground">系统已根据需求、材料和备注列出建议及依据。请核对范围和已带入的信息，可取消不需要的操作；点击“确认操作并下发工单”后自动启动后续流程。</p></div>
   {!draft.operations.length&&<div className="rounded-lg border border-amber-200 bg-amber-50/60 p-4 text-sm text-warning-strong">{order.status==='analyzing'?'正在分析需求并生成建议操作，请稍候…':'系统尚未生成有效操作清单，请点击下方“重新分析需求”。'}</div>}
   {draft.operations.map(op=>{const spec=GD_OPERATIONS[op.kind];if(!spec)return null;return <details id={`gd-${op.id}`} key={op.id} open={op.selected} className="card p-4 space-y-3">
    <summary className="cursor-pointer"><span className="inline-flex items-center gap-2"><input aria-label={`确认执行${spec.label}`} type="checkbox" checked={op.selected} disabled={!editable||busy} onClick={e=>e.stopPropagation()} onChange={e=>update({...draft,operations:selectOperation(draft.operations,op.id,e.target.checked)})}/><strong>{spec.label}</strong><span className={`text-xs ${op.selected?'text-primary':'text-muted-foreground'}`}>{op.selected?'纳入执行':'暂不执行'}</span><span className="text-xs text-muted-foreground">{op.id} · {spec.manual?'人工处理':spec.module}</span></span></summary>
    <p className="text-sm text-muted-foreground mt-3">{op.reason}</p>
    {op.kind==='prompt'&&<p className="text-sm text-warning-strong">执行会在所填目标租户创建新的Demo bot并写入提示词。</p>}
    {op.kind==='lt'&&<p className="text-sm text-warning-strong">当前垒土创建目标固定为租户67966；执行包含创建、审核、导入所填场景。</p>}
    {['saas','private','ao'].includes(op.kind)&&<p className="text-xs text-muted-foreground">先执行分析与产出；话术改动沿用对应功能的写入确认流程。</p>}
    {op.kind==='kw'&&<p className="text-xs text-muted-foreground">自动产出关键词正则；知识答案及导入由接收人核对，超200条自动拆批保留全部问句。</p>}
    <div className="grid sm:grid-cols-2 gap-3">{spec.fields.filter(f=>fieldIsVisible(op.id,f.key)).map(f=><OperationField key={f.key} f={f} help={userIssues.find(i=>i.opId===op.id&&i.field===f.key)} op={op} order={order} disabled={!editable||busy} operations={draft.operations} change={(key,value)=>changeParam(op,key,value)}/>)}</div>
    <details className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm text-primary">已带入的信息与其他参数（可选，展开查看或调整）</summary><p className="text-xs text-muted-foreground mt-2">系统已关联已有信息和材料，通常无需重复填写。</p><div className="grid sm:grid-cols-2 gap-3 mt-3">{spec.fields.filter(f=>!fieldIsVisible(op.id,f.key)).map(f=><OperationField key={f.key} f={f} help={userIssues.find(i=>i.opId===op.id&&i.field===f.key)} op={op} order={order} disabled={!editable||busy} operations={draft.operations} change={(key,value)=>changeParam(op,key,value)}/>)}</div></details>
    {!!op.dependsOn?.length&&<p className="text-xs text-muted-foreground">执行顺序：等待{op.dependsOn.map(id=>GD_OPERATIONS[draft.operations.find(o=>o.id===id)?.kind]?.label||id).join('、')}完成后自动启动。依赖由系统安排。</p>}
   </details>})}
  </section>
  {editable&&<section className="card p-4 space-y-3">
   <GuidancePanel issues={issues}/>
   {checking&&<p role="status" className="text-xs text-muted-foreground">正在自动检查刚填写的信息，无需先点保存…</p>}
   {checkError&&<p className="text-xs text-warning-strong">{checkError}</p>}
   <div className="flex flex-wrap gap-2"><button className={buttonClass} disabled={busy} onClick={save}>保存草稿（可选）</button><button className={primaryClass} disabled={busy||!draft.operations.some(o=>o.selected)} onClick={confirmAndDispatch}>{busy?'正在处理…':'确认操作并下发工单'}</button><button className={buttonClass} disabled={busy} onClick={()=>continueWithDraft('analyze')}>重新分析需求</button></div>
   {dirty&&<p className="text-xs text-muted-foreground">确认下发会一并保存当前修改、校验材料；信息齐全后立即派单执行。</p>}
   <label className="block text-sm">补充附件（上传后自动整理，并重新生成待确认方案）<input className="block mt-2" disabled={busy} type="file" multiple onChange={e=>{if(!e.target.files.length)return;const fd=new FormData();Array.from(e.target.files).forEach(f=>fd.append('files',f));continueWithDraft('attachments',fd);e.target.value=''}}/></label>
  </section>}
  {owner&&(['rework','task_failed'].includes(order.status)||(order.status==='processing'&&w.plan.operations.some(op=>op.selected&&['xj','zj','saas','ao'].includes(op.kind)&&!op.params?.table)))&&<div className="card p-4 space-y-2"><p className="text-sm">需修改需求、材料或操作范围时，由提交人重新确认；已交付的结果会保留。</p><button className={buttonClass} disabled={busy} onClick={()=>request('reopen',{})}>调整方案与材料，重新确认</button></div>}
  {!!w.historyJobs?.length&&<details className="card p-4"><summary className="cursor-pointer text-sm font-medium">历史版本交付（{w.historyJobs.length}项，保留原产物）</summary>{w.historyJobs.map(j=><div className="text-sm mt-2" key={j.id}>版本{j.revision} · {GD_OPERATIONS[j.kind]?.label} · {jobLabels[j.status]||j.status}{j.tasks.map(t=><a className="block text-xs text-primary underline" key={t.id} href={appPath(t.url)}>查看历史任务 {t.id}</a>)}</div>)}</details>}
  {!!w.jobs.length&&<section className="card p-4 space-y-3"><h3 className="font-semibold">执行与交付</h3>{w.jobs.map(j=><div className="border-t border-border pt-3 space-y-2" key={j.id}><p className="text-sm font-medium">{GD_OPERATIONS[j.kind]?.label} · {jobLabels[j.status]||j.status}</p>{j.tasks.map(t=><a className="block text-xs text-primary underline break-all" key={t.id} href={appPath(t.url)} target="_blank" rel="noreferrer">{t.id} · 查看进度与产物</a>)}{j.error&&<p className="text-sm text-destructive">{j.error}</p>}{j.delivery?.detail&&<p className="whitespace-pre-wrap text-sm">{j.delivery.detail}</p>}{receiver&&(j.status==='manual'||j.status==='failed'&&j.execution_mode==='manual')&&<GdManualDelivery order={order} job={j} onChange={onChange}/>}{receiver&&['waiting','failed'].includes(j.status)&&j.execution_mode!=='manual'&&j.kind!=='flow'&&['processing','task_failed','rework'].includes(order.status)&&<GdTakeover order={order} job={j} onChange={onChange}/>}{receiver&&['failed','done'].includes(j.status)&&['rework','task_failed','processing'].includes(order.status)&&<button className={buttonClass} disabled={busy} onClick={()=>request(`jobs/${j.id}/retry`,{})}>{j.status==='done'?'返工重做该项':'重试该项'}</button>}</div>)}</section>}
  {((receiver&&['awaiting_receiver','rework'].includes(order.status))||(owner&&order.status==='awaiting_acceptance'))&&<section className="card p-4 space-y-3"><h3 className="font-semibold">{order.status==='awaiting_receiver'?'接收人确认交付':order.status==='rework'?'返工处理':'提交人验收'}</h3><textarea className={inputClass} rows={3} value={detail} onChange={e=>setDetail(e.target.value)} placeholder="确认说明或退回原因（退回必填）"/><div className="flex gap-2">{order.status==='rework'?<button className={primaryClass} disabled={busy||!detail.trim()} onClick={()=>request('resubmit',{detail})}>提交返工结果，再次确认</button>:<><button className={primaryClass} disabled={busy} onClick={()=>request(order.status==='awaiting_receiver'?'receiver-review':'acceptance',{approved:true,detail})}>{order.status==='awaiting_receiver'?'确认通过，通知提交人验收':'验收通过，关闭工单'}</button><button className={buttonClass} disabled={busy||!detail.trim()} onClick={()=>request(order.status==='awaiting_receiver'?'receiver-review':'acceptance',{approved:false,detail})}>退回返工</button></>}</div></section>}
  {w.receiver_review&&<p className="text-sm">接收人确认：{w.receiver_review.approved?'通过':'退回'} · {w.receiver_review.detail||'无补充说明'}</p>}
  {w.acceptance&&<p className="text-sm">提交人验收：{w.acceptance.approved?'通过':'退回'} · {w.acceptance.detail||'无补充说明'}</p>}
  <section className="card p-4 space-y-3"><div className="flex justify-between items-center"><h3 className="font-semibold">飞书通知记录</h3>{(owner||receiver)&&<button className={buttonClass} disabled={busy} onClick={()=>request('notifications-retry',{})}>重试失败通知</button>}</div><p className="text-xs text-muted-foreground">消息即时入队；失败自动重试，收到飞书消息ID才标记送达。</p>{w.notifications.map(n=><div key={n.id} className="text-xs border-t border-border pt-2 space-y-1"><p>{n.text.split('\n')[0]} · {n.target==='receiver'?'接收人':'提交人'} · {{pending:'待发送',sending:'发送中',sent:'已送达',failed:'发送失败，等待重试',superseded:'已由后续通知替代'}[n.status]}</p>{n.result?.error&&<p className="text-destructive">{n.result.error}</p>}{n.result?.messageId&&<p className="text-muted-foreground break-all">回执：{n.result.messageId}</p>}<p className="text-muted-foreground">尝试{n.attempts}次 · {n.updated_at}</p></div>)}
  {owner&&!w.submitter_open_id&&<div className="rounded-lg bg-primary/5 p-3 space-y-2"><p className="text-sm">系统会根据你的登录账号自动匹配飞书通知身份，已有工单和方案无需重新提交。</p><button className={buttonClass} disabled={busy} onClick={()=>request('notification-identity/resolve',{})}>自动识别并恢复通知</button><p className="text-xs text-muted-foreground">如果提示服务授权或通讯录范围不足，请联系管理员；普通提交人无需查找或填写技术ID。</p><details><summary className="text-xs cursor-pointer">管理员协助补录</summary><p className="text-xs text-muted-foreground my-2">仅使用通知应用cli_aaea1b9ba8619be0下的本人ID，保存前系统会核对是否属于当前登录账号。</p><input aria-label="本人通知身份（管理员协助）" className={inputClass} value={identity} onChange={e=>setIdentity(e.target.value)} placeholder="管理员提供的本人通知ID"/><button className={buttonClass} disabled={busy||!identity} onClick={()=>request('notification-identity',{openId:identity})}>核对并保存</button></details></div>}
  </section>
  {message&&<p role="alert" className="text-sm text-destructive whitespace-pre-wrap">{message}</p>}
 </div>
}
