import React, { useEffect, useState } from 'react'
import { Package, ExternalLink, Download, Bot } from 'lucide-react'
import { apiFetch, appPath } from '../platform.js'
import { GD_OPERATIONS, GD_MANUAL_DELIVERY, safeDeliveryHref, validateManualDelivery } from '../gdOperationSpec.js'

export function deliveryHref(value) {
  const url=safeDeliveryHref(value)
  return url.startsWith('/aiops/')?url:url.startsWith('/')?appPath(url):url
}
export function DeliveryCard({item}) {
  const href=deliveryHref(item.url)
  return <article className="rounded-xl border border-border bg-background p-4 space-y-2">
    <div className="flex flex-wrap gap-2 items-center"><strong className="text-sm">{item.label}</strong><span className={`text-xs rounded-full px-2 py-0.5 ${item.mode==='manual'?'bg-amber-50 text-amber-800':'bg-primary/10 text-primary'}`}>{item.mode==='manual'?'人工交付':'自动流程交付'}</span></div>
    {item.taskId&&<p className="text-xs font-mono text-muted-foreground break-all">任务 {item.taskId}</p>}
    {item.botId&&<a href={`https://sh.planet.byai.com/byplanet/botlab/bot/${encodeURIComponent(item.botId)}`} target="_blank" rel="noreferrer" className="inline-flex gap-1 items-center text-sm text-primary underline"><Bot size={14}/>Bot {item.botId}</a>}
    {item.objectId&&<p className="text-sm">分支／知识库 {item.objectId} · 场景 {item.sceneId}</p>}
    {item.detail&&<p className="text-sm whitespace-pre-wrap break-words">{item.detail}</p>}
    {href&&<a href={href} className="flex gap-1 items-center text-sm font-medium text-primary underline"><ExternalLink size={14}/>{item.mode==='automatic'?'打开自动流程交付页':'查看交付链接'}</a>}
    {item.files?.map(f=><a key={f.id} href={deliveryHref(f.url)} className="flex gap-1 text-sm text-primary underline break-all"><Download size={14} className="shrink-0 mt-0.5"/>{f.name}</a>)}
  </article>
}
export default function GdDeliverables({order,initialData}) {
  const [data,setData]=useState(initialData),[error,setError]=useState('')
  const version=JSON.stringify([order.updated_at,order.delivery_updated_at,order.workflow?.jobs?.map(j=>[j.id,j.status,j.updated_at])])
  useEffect(()=>{let active=true;apiFetch(`/api/gd/orders/${order.id}/deliverables`).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.error||'交付物加载失败');if(active){setData(d);setError('')}}).catch(e=>active&&setError(e.message));return()=>{active=false}},[order.id,version])
  return <section aria-label="工单交付物" className="card p-4 space-y-3 scroll-mt-4" id="gd-deliverables">
    <div className="flex gap-2 items-center"><Package size={19} className="text-primary"/><h3 className="font-semibold">工单交付物</h3>{data&&<span className="text-xs text-muted-foreground">{data.completedJobs} 项操作 · {data.total} 份交付</span>}</div>
    <p className="text-xs text-muted-foreground">单个自动流程可直接打开交付页；多个流程的成果在此集合展示。接收人确认后，再由提交人验收。</p>
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    {!data&&!error&&<p className="text-sm text-muted-foreground">正在加载交付物…</p>}
    {data&&!data.total&&<p className="text-sm text-muted-foreground">{order.status==='done'?'历史工单尚未登记交付物，请接收人在下方补录。':'操作完成后，交付物会自动汇集到这里。'}</p>}
    {!!data?.pendingJobs&&<p className="text-xs text-warning-strong">另有 {data.pendingJobs} 项尚未完成，以下为已完成部分。</p>}
    {data?.total===1&&<DeliveryCard item={data.items[0]}/>}
    {data?.total>1&&<details open className="rounded-xl border border-border p-3"><summary className="cursor-pointer text-primary font-medium text-sm">查看交付物集合（{data.total}份）</summary><div className="space-y-4 mt-4">{data.groups.map(g=><div key={g.id} className="space-y-2"><h4 className="text-sm font-semibold">{g.label}</h4><div className="grid sm:grid-cols-2 gap-3">{g.items.map(item=><DeliveryCard item={item} key={item.id}/>)}</div></div>)}</div></details>}
    {!!data?.history?.length&&<details className="rounded-xl border border-border p-3"><summary className="cursor-pointer text-sm">历史版本交付（{data.history.length}份，不计入当前成果）</summary><div className="grid sm:grid-cols-2 gap-3 mt-3">{data.history.map(item=><div key={item.id}><p className="text-xs text-muted-foreground mb-1">方案版本 {item.revision}</p><DeliveryCard item={item}/></div>)}</div></details>}
  </section>
}
const fieldClass='w-full rounded-lg border border-border bg-background px-3 py-2 text-sm'
export function GdManualDelivery({order,job,onChange}) {
  const legacy=!order.workflow,jobId=job?.id||'legacy'
  const initialKind=job?.kind||(order.type==='话术巡检'?(order.engine==='agent'?'zj':'xj'):order.type==='话术优化'?(order.engine==='agent'?'ao':order.version==='私有化'?'private':'saas'):order.engine==='agent'?'prompt':'flow')
  const [kind,setKind]=useState(initialKind),[values,setValues]=useState({botId:order.bot_id||'',detail:''}),[files,setFiles]=useState([]),[busy,setBusy]=useState(false),[message,setMessage]=useState('')
  const spec=GD_MANUAL_DELIVERY[kind]
  useEffect(()=>{apiFetch(`/api/gd/orders/${order.id}/jobs/${jobId}/delivery-files`).then(r=>r.ok?r.json():null).then(d=>{if(d)setFiles(d.files||[])}).catch(()=>{})},[order.id,jobId])
  const upload=async e=>{
    if(!e.target.files.length)return;setBusy(true);setMessage('');const fd=new FormData();for(const f of e.target.files)fd.append('files',f)
    try{const r=await apiFetch(`/api/gd/orders/${order.id}/jobs/${jobId}/delivery-files`,{method:'POST',body:fd});const d=await r.json();if(!r.ok)throw Error(d.error||'上传失败');setFiles(d.uploadedFiles||[])}catch(e){setMessage(e.message)}finally{setBusy(false);e.target.value=''}
  }
  const submit=async e=>{e.preventDefault();setBusy(true);setMessage('');try{validateManualDelivery(kind,values,files);const suffix=legacy?'manual-delivery':`jobs/${jobId}/deliver`;const r=await apiFetch(`/api/gd/orders/${order.id}/${suffix}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...values,kind})});const d=await r.json();if(!r.ok)throw Error(d.error||'提交失败');onChange(d);setMessage('交付物已登记，可在上方交付窗口查看')}catch(e){setMessage(e.message)}finally{setBusy(false)}}
  return <form onSubmit={submit} className="rounded-xl border border-amber-200 bg-amber-50/30 p-4 space-y-3" aria-label="人工交付登记">
    <h4 className="font-semibold text-sm">{legacy?'登记／补充人工交付物':'提交人工交付物'}</h4>
    <p className="text-xs text-muted-foreground">按实际完成内容填写，上传文件和交付链接可二选一。登记交付物后仍需按工单流程确认。</p>
    {legacy&&<label className="block text-sm">交付类型<select className={fieldClass} value={kind} disabled={busy} onChange={e=>setKind(e.target.value)}>{Object.entries(GD_OPERATIONS).map(([k,s])=><option key={k} value={k}>{s.label}</option>)}</select></label>}
    <div className="grid sm:grid-cols-2 gap-3">{spec.fields.map(([key,label,placeholder])=><label className="text-sm block space-y-1" key={key}><span>{label}{spec.required?.includes(key)?' *':''}</span><input className={fieldClass} value={values[key]||''} disabled={busy} placeholder={placeholder} onChange={e=>setValues(v=>({...v,[key]:e.target.value}))}/></label>)}</div>
    <label className="block text-sm space-y-1"><span>完成内容与验收说明 *</span><textarea className={fieldClass} rows={3} value={values.detail} disabled={busy} placeholder="例如：已完成燃气接待流程，Bot 6634220；已核对附件中的业务问答，可按测试用例验收。" onChange={e=>setValues(v=>({...v,detail:e.target.value}))}/></label>
    <label className="block text-sm space-y-1"><span>上传交付文件（可选，每项最多20个，单个≤50MB）</span><input className={fieldClass} type="file" multiple disabled={busy} onChange={upload}/></label>
    {!!files.length&&<div className="text-xs space-y-1">{files.map(f=><a className="block text-primary underline" key={f.id} href={deliveryHref(f.url)}>{f.name} · 已上传</a>)}</div>}
    {message&&<p role="status" className="text-sm text-warning-strong">{message}</p>}
    <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50">{busy?'正在保存…':'提交人工交付物'}</button>
  </form>
}
export function GdTakeover({order,job,onChange}) {
  const [open,setOpen]=useState(false),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const take=async()=>{setBusy(true);setError('');try{const r=await apiFetch(`/api/gd/orders/${order.id}/jobs/${job.id}/takeover`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason})});const d=await r.json();if(!r.ok)throw Error(d.error||'转人工失败');onChange(d)}catch(e){setError(e.message)}finally{setBusy(false)}}
  return <div className="space-y-2"><button className="text-sm text-primary underline" onClick={()=>setOpen(!open)}>转为人工处理</button>{open&&<div className="space-y-2"><p className="text-xs text-muted-foreground">确认后本项由接收人制作并提交对应产物，纳入人工处理统计。</p><input className={fieldClass} value={reason} onChange={e=>setReason(e.target.value)} placeholder="例如：自动取数失败，由运营人工完成报告"/><button disabled={busy||!reason.trim()} onClick={take} className="rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-50">确认接手</button></div>}{error&&<p className="text-sm text-destructive">{error}</p>}</div>
}
