import React, { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch, appPath } from '../platform.js'
import { CheckCircle2, Download, Loader2, Search } from 'lucide-react'

const STATUS = { unselected:'未选择', pending:'待提交', applying:'写入中', applied:'已写入', failed:'写入失败' }

export default function OptimizationReview({ scope, taskId }) {
  const base = `/api/${scope === 'sy' ? 'sy/' : ''}tasks/${taskId}/review`
  const [data, setData] = useState(null)
  const [category, setCategory] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [saving, setSaving] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const viewKey = `${base}|${category}|${q}|${page}`
  const currentView = useRef(viewKey)
  currentView.current = viewKey
  const load = useCallback(async (signal) => {
    const r = await apiFetch(`${base}?category=${encodeURIComponent(category)}&q=${encodeURIComponent(q)}&page=${page}`, { signal })
    const d = await r.json()
    if (!r.ok) throw new Error(d.error || '问题清单加载失败')
    if (currentView.current === viewKey) { setData(d); setLoading(false) }
    return d
  }, [base, category, q, page, viewKey])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError('')
    load(controller.signal).catch(e => { if (e.name !== 'AbortError') { setError(e.message); setLoading(false) } })
    return () => controller.abort()
  }, [load])
  const running = data?.job?.status === 'running'
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => load().catch(e => setError(e.message)), 2000)
    return () => clearInterval(timer)
  }, [running, load])
  const choose = async (issueId, selected) => {
    setSaving(true); setError('')
    try {
      const r = await apiFetch(`${base}/selection`, { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({revision:data.revision,issueId,selected}) })
      const d = await r.json(); if (!r.ok) throw new Error(d.error || '保存选择失败')
      await load()
    } catch (e) { setError(e.message) }
    finally { setSaving(false) }
  }
  const submit = async () => {
    setSubmitting(true); setError('')
    try {
      const r = await apiFetch(`${base}/submit`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({revision:data.revision}) })
      const d = await r.json(); if (!r.ok) throw new Error(d.error || '提交失败')
      await load()
    } catch (e) { setError(e.message) }
    finally { setSubmitting(false) }
  }
  const busy = saving || submitting || running
  return (
    <section className="card overflow-hidden" aria-label="巡检问题清单">
      <div className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-medium">巡检问题清单</h2>
            <p className="text-xs text-muted-foreground mt-1">逐项勾选后进入待提交；点击提交，将四个分类中已选的优化统一写入。</p>
          </div>
          <button onClick={submit} disabled={busy || loading || !data?.pending} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50">
            {running || submitting ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
            {running ? '写入中…' : `提交${data?.pending ? `（${data.pending} 项）` : ''}`}
          </button>
        </div>
        {data && <p className="text-xs text-muted-foreground">写入目标：{data.targetLabel}。写前备份，写后回读验证；选择会自动保存。</p>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(data?.categories || [['kb-miss','知识库-未命中'],['kb-wrong','知识库-命中错误'],['branch-miss','分支-未命中'],['branch-wrong','分支-命中错误']].map(([key,label])=>({key,label}))).map(c => (
            <button key={c.key} aria-pressed={category === c.key} onClick={() => { setCategory(c.key); setPage(1) }} className={`rounded-xl border p-4 text-left transition ${category === c.key ? 'border-primary bg-primary/5' : 'border-border hover:bg-secondary/50'}`}>
              <div className="text-sm font-medium">{c.label}</div>
              <div className="mt-2 text-xl font-semibold">{c.total ?? '—'} <span className="text-xs font-normal text-muted-foreground">项</span></div>
              <div className="mt-1 text-xs text-muted-foreground">待提交 {c.pending || 0} · 已写入 {c.applied || 0}</div>
            </button>
          ))}
        </div>
        {data?.warnings?.map((w,i) => <p key={i} className="text-xs text-warning-strong">{w}</p>)}
        {data?.job?.error && <p role="status" className="text-sm text-destructive">{data.job.error}</p>}
        {data?.job?.status === 'done' && <p role="status" className="text-sm text-success-strong">本次提交已完成，所选优化已写入并验证。</p>}
        {data?.bundleAvailable && <a href={appPath(`${base}/bundle`)} className="inline-flex items-center gap-1 text-sm text-primary hover:underline"><Download size={14} /> 下载优化后话术包</a>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button onClick={() => { setCategory(''); setPage(1) }} className={`text-sm ${!category ? 'text-primary font-medium' : 'text-muted-foreground hover:text-foreground'}`}>全部问题{data ? `（${data.categories.reduce((sum,c)=>sum+c.total,0)} 项）` : ''}</button>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-2.5 text-muted-foreground" />
            <input aria-label="搜索巡检问题" value={q} onChange={e => { setQ(e.target.value); setPage(1) }} placeholder="搜问句 / 正则 / 证据" className="w-64 rounded-lg border border-border bg-background py-1.5 pl-8 pr-3 text-sm" />
          </div>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <div className="overflow-x-auto border-t border-border">
        <table className="w-full min-w-[1200px] text-sm text-left">
          <thead className="bg-secondary/50 text-muted-foreground"><tr>
            {['写入话术包', '分类 / 节点', '问题问句', '原正则', '优化后正则', '句次', '状态', '证据 / 问题详情'].map(label => <th key={label} scope="col" className="px-4 py-3 font-medium whitespace-nowrap">{label}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-border">
            {loading ? <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">加载问题清单…</td></tr> : !data?.rows?.length ? <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">{error ? '问题清单暂不可用' : '该分类暂无问题'}</td></tr> : data.rows.map(row => (
              <tr key={row.id} className="align-top hover:bg-secondary/20">
                <td className="px-4 py-4 w-36">
                  <label className="inline-flex items-center gap-2 whitespace-nowrap"><input type="checkbox" aria-label={`选择写入：${row.question}`} checked={row.selected || row.status === 'applied'} disabled={busy || row.status === 'applied' || !row.writable} onChange={e => choose(row.id,e.target.checked)} />{row.status === 'applied' ? '已写入' : '写入'}</label>
                  {!row.writable && <p className="mt-2 text-xs text-muted-foreground whitespace-normal">{row.blockedReason}</p>}
                </td>
                <td className="px-4 py-4 min-w-40"><span className="rounded-full bg-secondary px-2 py-0.5 text-xs">{data.categories.find(c=>c.key===row.category)?.label}</span><div className="mt-2 text-xs text-muted-foreground break-all">{[row.node,row.path,row.branch].filter(Boolean).join(' / ')}</div></td>
                <td className="px-4 py-4 min-w-52 max-w-80 whitespace-pre-wrap break-words">{row.question || '—'}</td>
                <td className="px-4 py-4 min-w-44 max-w-64"><code className="text-xs whitespace-pre-wrap break-all">{row.oldRegex || '—'}</code></td>
                <td className="px-4 py-4 min-w-64 max-w-96"><code className="block rounded bg-accent/60 p-2 text-xs whitespace-pre-wrap break-all">{row.newRegex || '暂无可写入方案'}</code></td>
                <td className="px-4 py-4 font-mono">{row.hits || '—'}</td>
                <td className="px-4 py-4 min-w-36"><span className={row.status === 'applied' ? 'text-success-strong' : row.status === 'failed' ? 'text-destructive' : row.selected ? 'text-warning-strong' : 'text-muted-foreground'}>{STATUS[row.status] || row.status}</span>{row.error && <p className="mt-2 text-xs text-destructive whitespace-pre-wrap break-all">{row.error}</p>}</td>
                <td className="px-4 py-4 min-w-64 max-w-96 text-xs text-muted-foreground whitespace-pre-wrap break-words">{row.evidence || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data?.total > data?.size && <div className="flex justify-end items-center gap-3 border-t border-border px-5 py-3 text-sm"><button disabled={loading || data.page <= 1} onClick={()=>setPage(data.page-1)} className="disabled:opacity-40">上一页</button><span>{data.page} / {Math.ceil(data.total/data.size)}</span><button disabled={loading || data.page*data.size >= data.total} onClick={()=>setPage(data.page+1)} className="disabled:opacity-40">下一页</button></div>}
    </section>
  )
}
