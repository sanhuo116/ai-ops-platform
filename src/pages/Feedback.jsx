import React, { useEffect, useRef, useState } from 'react'
import { MessageSquarePlus, Send, CheckCircle2, RefreshCw } from 'lucide-react'
import { apiFetch } from '../platform.js'
import { fmtTime } from '../time.js'
const input='w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm disabled:opacity-60'
const requestKey=()=>globalThis.crypto?.randomUUID?.()||`feedback-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
export function FeedbackForm({features,feature,detail,busy,onFeature,onDetail,onSubmit}) {
  return <form onSubmit={onSubmit} className="card p-5 sm:p-6 space-y-5" aria-label="问题反馈表单">
    <label className="block space-y-2"><span className="text-sm font-medium">哪一项功能 <span className="text-destructive">*</span></span><select required className={input} value={feature} disabled={busy||!features.length} onChange={e=>onFeature(e.target.value)}><option value="">请选择需要反馈的功能</option>{[...new Set(features.map(f=>f.group))].map(group=><optgroup label={group} key={group}>{features.filter(f=>f.group===group).map(f=><option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>)}</select></label>
    <label className="block space-y-2"><span className="text-sm font-medium">功能需要优化的地方 <span className="text-destructive">*</span></span><textarea required maxLength={5000} rows={6} className={input+' resize-y'} value={detail} disabled={busy} onChange={e=>onDetail(e.target.value)} placeholder="请描述遇到的问题，以及希望如何改进。&#10;例如：巡检报告生成时看不到取数进度，希望增加当前进度和预计完成时间。"/><span className="block text-right text-xs text-muted-foreground">{detail.length} / 5000</span></label>
    <div className="flex flex-wrap gap-3 items-center justify-between"><p className="text-xs text-muted-foreground">提交人和时间会自动记录，无需重复填写。</p><button type="submit" disabled={busy||!feature||!detail.trim()} className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm text-primary-foreground disabled:opacity-50"><Send size={15}/>{busy?'正在提交…':'提交反馈'}</button></div>
  </form>
}
export function FeedbackRecords({data}) {
  return <div className="space-y-3">{data.rows.map(f=><article className="rounded-xl border border-border p-4 space-y-2" key={f.id}><div className="flex flex-wrap justify-between gap-2"><strong className="text-sm text-primary">{f.featureLabel}</strong><time className="text-xs text-muted-foreground">{fmtTime(f.createdAt)}</time></div><p className="text-sm whitespace-pre-wrap break-words">{f.detail}</p><p className="text-xs text-muted-foreground">反馈编号：{f.id}</p></article>)}{!data.rows.length&&<p className="py-6 text-center text-sm text-muted-foreground">还没有反馈记录，欢迎告诉我们你希望改进的地方。</p>}</div>
}
export default function Feedback() {
  const [features,setFeatures]=useState([]),[feature,setFeature]=useState(''),[detail,setDetail]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState(''),[featureError,setFeatureError]=useState(''),[historyError,setHistoryError]=useState(''),[history,setHistory]=useState(null),[page,setPage]=useState(1)
  const key=useRef(requestKey()),submitting=useRef(false),historyRequest=useRef(0)
  const loadFeatures=async()=>{try{const r=await apiFetch('/api/feedback/features'),d=await r.json();if(!r.ok)throw Error(d.error||'功能列表加载失败');setFeatures(d.features||[]);setFeatureError('')}catch(e){setFeatureError(e.message)}}
  const loadHistory=async currentPage=>{const n=++historyRequest.current;try{const r=await apiFetch(`/api/feedback?page=${currentPage}`),d=await r.json();if(!r.ok)throw Error(d.error||'反馈记录加载失败');if(n===historyRequest.current){setHistory(d);setHistoryError('')}}catch(e){if(n===historyRequest.current)setHistoryError(e.message)}}
  useEffect(()=>{void loadFeatures()},[])
  useEffect(()=>{void loadHistory(page);return()=>{historyRequest.current++}},[page])
  const edit=(set,value)=>{set(value);key.current=requestKey();setError('');setSuccess('')}
  const submit=async e=>{e.preventDefault();if(submitting.current)return;submitting.current=true;setBusy(true);setError('');setSuccess('');try{const r=await apiFetch('/api/feedback',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({feature,detail,requestId:key.current})}),d=await r.json();if(!r.ok)throw Error(d.error||'提交失败，请稍后重试');setSuccess('反馈已保存，感谢你的建议。');setDetail('');key.current=requestKey();if(page!==1)setPage(1);else void loadHistory(1)}catch(e){setError(e.message)}finally{submitting.current=false;setBusy(false)}}
  return <div className="p-6 lg:p-8 max-w-3xl mx-auto space-y-5"><div className="page-header"><div className="eyebrow">Feedback</div><h1 className="flex items-center gap-2"><MessageSquarePlus size={23}/>问题反馈</h1><p className="sub">选择功能，告诉我们哪里需要优化。你的建议会保存在平台中。</p></div>
    {featureError&&<div role="alert" className="card p-4 text-sm text-destructive">{featureError} <button className="underline" onClick={loadFeatures}>重新加载功能列表</button></div>}
    {error&&<p role="alert" className="rounded-xl border border-destructive/30 bg-destructive-weak p-4 text-sm text-destructive-strong">{error}</p>}
    {success&&<p role="status" className="flex gap-2 items-center rounded-xl border border-success/30 bg-success-weak p-4 text-sm text-success-strong"><CheckCircle2 size={17}/>{success}</p>}
    <FeedbackForm features={features} feature={feature} detail={detail} busy={busy} onFeature={value=>edit(setFeature,value)} onDetail={value=>edit(setDetail,value)} onSubmit={submit}/>
    <section className="card p-5 space-y-4" aria-label="我的反馈"><div className="flex justify-between items-center"><h2 className="font-semibold">我的反馈</h2><button className="inline-flex items-center gap-1 text-xs text-primary" onClick={()=>loadHistory(page)}><RefreshCw size={13}/>刷新</button></div>{historyError&&<p role="alert" className="text-sm text-destructive">{historyError}</p>}{history?<><FeedbackRecords data={history}/>{history.total>history.limit&&<div className="flex gap-3 items-center justify-end text-sm"><button className="rounded-lg border border-border px-3 py-1.5 disabled:opacity-40" disabled={page<=1} onClick={()=>setPage(p=>p-1)}>上一页</button><span>{page} / {Math.max(1,Math.ceil(history.total/history.limit))}</span><button className="rounded-lg border border-border px-3 py-1.5 disabled:opacity-40" disabled={page*history.limit>=history.total} onClick={()=>setPage(p=>p+1)}>下一页</button></div>}</>:!historyError&&<p className="text-sm text-muted-foreground">正在加载反馈记录…</p>}</section>
  </div>
}
