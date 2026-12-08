import { apiFetch, appPath } from '../platform.js'
import React, { useEffect, useState } from 'react'
import { Library, RefreshCw, Inbox, Clock, Loader2, CheckCircle2, XCircle, FileText, Download, Send } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'

// 工单库：全部工单 + 状态展示 + 详情抽屉（附件下载 / 状态流转 / 完成通知）

const STATUS = {
  submitted: { label: '已提交', cls: 'bg-secondary text-secondary-foreground', icon: Inbox },
  received: { label: '已接收', cls: 'bg-info-weak text-info-strong', icon: Clock },
  processing: { label: '处理中', cls: 'bg-warning-weak text-warning-strong', icon: Loader2 },
  done: { label: '已完成', cls: 'bg-success-weak text-success-strong', icon: CheckCircle2 },
  rejected: { label: '已驳回', cls: 'bg-destructive-weak text-destructive-strong', icon: XCircle },
}

function StatusBadge({ s }) {
  const st = STATUS[s] || STATUS.submitted
  const Icon = st.icon
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${st.cls}`}>
      <Icon size={11} className={s === 'processing' ? 'animate-spin' : ''} /> {st.label}
    </span>
  )
}

export default function GdOrders() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('')
  const [sel, setSel] = useState(null)
  const [notifying, setNotifying] = useState(false)
  const [notice, setNotice] = useState('')
  const [params] = useSearchParams()

  const load = async () => {
    setLoading(true)
    const r = await apiFetch('/api/gd/orders?limit=500')
    const d = await r.json()
    setRows(Array.isArray(d) ? d : (d.rows || []))
    setLoading(false)
  }
  useEffect(() => { load() }, [])

  const refreshSel = async id => {
    const r = await apiFetch(`/api/gd/orders/${id}`)
    if (r.ok) setSel((await r.json()))
  }
  useEffect(() => {
    const id = params.get('order')
    if (id) refreshSel(id)
  }, [params])

  const setStatus = async (id, status, detail = '') => {
    await apiFetch(`/api/gd/orders/${id}/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, detail }) })
    await load(); await refreshSel(id)
  }

  const notifyDone = async id => {
    setNotifying(true)
    setNotice('')
    try {
      const r = await apiFetch(`/api/gd/orders/${id}/notify-done`, { method: 'POST' })
      const d = await r.json()
      setNotice(r.ok && d.notified ? '完成通知已发送' : (d.error || '完成通知发送失败，请检查飞书配置'))
    } catch { setNotice('通知请求失败，请稍后重试') }
    finally { setNotifying(false) }
  }

  const notifyCreated = async id => {
    setNotifying(true); setNotice('')
    try {
      const r = await apiFetch(`/api/gd/orders/${id}/notify-created`, { method: 'POST' })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || '通知失败')
      setSel(d.order)
      setNotice(d.notification?.status === 'sent' ? '接收通知已发送' : (d.notification?.error || '通知未送达'))
      await load()
    } catch (e) { setNotice(e.message) }
    finally { setNotifying(false) }
  }

  const shown = filter ? rows.filter(r => r.status === filter) : rows
  const counts = {}
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1

  return (
    <div className="p-6 lg:p-8 max-w-6xl mx-auto space-y-5">
      <div className="page-header">
        <div className="eyebrow">Work Orders</div>
        <h1>工单库</h1>
        <p className="sub">全部工单与状态流转；自动化任务完成后通知提交人与接收人</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setFilter('')} className={`rounded-full px-3 py-1 text-xs ${!filter ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground'}`}>
          全部 {rows.length}
        </button>
        {Object.entries(STATUS).map(([k, v]) => (
          <button key={k} onClick={() => setFilter(k)} className={`rounded-full px-3 py-1 text-xs ${filter === k ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground'}`}>
            {v.label} {counts[k] || 0}
          </button>
        ))}
        <button onClick={load} className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> 刷新
        </button>
      </div>

      <div className="card divide-y divide-border">
        {loading && <div className="p-8 text-center text-sm text-muted-foreground">加载中…</div>}
        {!loading && !shown.length && <div className="p-8 text-center text-sm text-muted-foreground">暂无工单</div>}
        {shown.map(o => (
          <button key={o.id} onClick={() => { setSel(o); setNotice('') }} className="w-full p-4 text-left hover:bg-secondary/40 transition">
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs text-muted-foreground shrink-0">{o.id}</span>
              <span className="font-medium text-sm">{o.type}</span>
              <span className="text-xs text-muted-foreground">
                {[o.media, o.version, o.engine].filter(Boolean).join(' · ')}
              </span>
              <span className="ml-auto"><StatusBadge s={o.status} /></span>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
              <span>接收人：{o.receiver}</span>
              {o.bot_id && <span className="font-mono">bot {o.bot_id}</span>}
              {o.period && <span>周期 {o.period}</span>}
              {o.due_date && <span>交付 {o.due_date}</span>}
              {o.attachments?.length > 0 && <span className="inline-flex items-center gap-0.5"><FileText size={11} /> {o.attachments.length} 附件</span>}
              <span className="ml-auto">{o.created_at}</span>
            </div>
            {o.status_detail && <div className="mt-1 text-xs text-muted-foreground truncate">↳ {o.status_detail}</div>}
          </button>
        ))}
      </div>

      {sel && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={() => setSel(null)}>
          <div className="w-full max-w-xl bg-background border-l border-border overflow-auto" onClick={e => e.stopPropagation()}>
            <div className="p-5 space-y-4">
              <div className="flex items-center gap-3">
                <h2 className="text-lg font-semibold font-mono">{sel.id}</h2>
                <StatusBadge s={sel.status} />
                <button onClick={() => setSel(null)} className="ml-auto text-muted-foreground hover:text-foreground text-sm">关闭</button>
              </div>
              <div className="card p-4 space-y-1.5 text-sm">
                <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">类型</span><span>{sel.type}</span></div>
                <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">形态/版本</span><span>{[sel.media, sel.version, sel.engine].filter(Boolean).join(' · ') || '—'}</span></div>
                <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">接收人</span><span>{sel.receiver}</span></div>
                <div className="flex gap-2">
                  <span className="text-muted-foreground w-24 shrink-0">飞书通知</span>
                  <span className="flex-1 text-xs">
                    {sel.notification?.status === 'sent'
                      ? `已发送 · ${sel.notification.sentAt || ''}`
                      : sel.notification?.status === 'failed'
                        ? `发送失败：${sel.notification.error}`
                        : sel.notification?.status === 'sending' ? '正在发送，可刷新查看结果' : '暂无发送回执'}
                    {sel.notification?.messageId && <span className="block text-muted-foreground break-all">回执：{sel.notification.messageId}</span>}
                  </span>
                </div>
                {sel.tenant_id && <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">租户id</span><span className="font-mono text-xs">{sel.tenant_id}</span></div>}
                {sel.bot_id && <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">botid</span><span className="font-mono text-xs">{sel.bot_id}</span></div>}
                {sel.period && <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">周期</span><span>{sel.period}</span></div>}
                {sel.due_date && <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">期望交付</span><span>{sel.due_date}</span></div>}
                {sel.requirements && (
                  <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">要点/交付</span>
                    <span className="whitespace-pre-wrap flex-1">{sel.requirements}</span></div>
                )}
                {sel.auto_task && (
                  <div className="flex gap-2 pt-1 border-t border-border mt-2">
                    <span className="text-muted-foreground w-24 shrink-0">自动任务</span>
                    <span className="flex-1">
                      {sel.auto_task.module}
                      {sel.auto_task.taskId && <> · <span className="font-mono text-xs">{sel.auto_task.taskId}</span></>}
                      {sel.auto_task.url && <a href={appPath(sel.auto_task.url)} className="ml-2 underline text-xs">打开 →</a>}
                      {sel.auto_task.message && <div className="text-xs text-muted-foreground mt-0.5">{sel.auto_task.message}</div>}
                    </span>
                  </div>
                )}
                {sel.attachments?.length > 0 && (
                  <div className="flex gap-2 pt-1 border-t border-border mt-2">
                    <span className="text-muted-foreground w-24 shrink-0">提交材料</span>
                    <span className="flex-1 space-y-1">
                      {sel.attachments.map((a, i) => (
                        <a key={i} href={appPath(`/api/gd/orders/${sel.id}/attachments/${i}`)}
                          className="flex items-center gap-1 text-xs hover:underline">
                          <Download size={11} /> {a.name}（{(a.size / 1024).toFixed(0)}KB）
                        </a>
                      ))}
                    </span>
                  </div>
                )}
                <div className="flex gap-2 pt-1 border-t border-border mt-2">
                  <span className="text-muted-foreground w-24 shrink-0">提交人</span><span>{sel.submitter || '—'}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{sel.created_at}</span>
                </div>
                {sel.status_detail && (
                  <div className="flex gap-2">
                    <span className="text-muted-foreground w-24 shrink-0">状态说明</span><span className="flex-1 text-xs">{sel.status_detail}</span>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                {sel.notification?.status !== 'sent' && (
                  <button onClick={() => notifyCreated(sel.id)} disabled={notifying}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs inline-flex items-center gap-1 disabled:opacity-50">
                    <Send size={12} /> {notifying ? '通知中…' : '补发接收通知'}
                  </button>
                )}
                {['submitted', 'received'].includes(sel.status) && (
                  <button onClick={() => setStatus(sel.id, 'processing', '开始处理')}
                    className="rounded-lg bg-primary px-3 py-1.5 text-xs text-primary-foreground">开始处理</button>
                )}
                {sel.status === 'processing' && (
                  <button onClick={() => setStatus(sel.id, 'done', '')}
                    className="rounded-lg bg-success px-3 py-1.5 text-xs text-success-foreground inline-flex items-center gap-1">
                    <CheckCircle2 size={12} /> 标记完成并通知
                  </button>
                )}
                {!['done', 'rejected'].includes(sel.status) && (
                  <button onClick={() => setStatus(sel.id, 'rejected', '需求不明确或材料不足')}
                    className="rounded-lg border border-destructive/50 px-3 py-1.5 text-xs text-destructive">驳回</button>
                )}
                {sel.status === 'done' && (
                  <button onClick={() => notifyDone(sel.id)} disabled={notifying}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs inline-flex items-center gap-1 disabled:opacity-50">
                    <Send size={12} /> {notifying ? '通知中…' : '重发完成通知'}
                  </button>
                )}
              </div>
              {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
