import { apiFetch, appPath } from '../platform.js'
import React, { useEffect, useState } from 'react'
import { RefreshCw, CheckCircle2, Loader2, AlarmClock, FileText, Download, X } from 'lucide-react'

// 工单库（表格视图）—— 列：标题/工单编号/创建人/提交时间/工单类型/制作人/工单状态/租户名称/期望完成日期/需求附件/具体话术需求
// 状态三态：完成 / 制作中 / 已逾期（逾期由期望完成日期自动推导）

const STATUS = {
  done: { label: '完成', cls: 'bg-success-weak text-success-strong', icon: CheckCircle2 },
  processing: { label: '制作中', cls: 'bg-warning-weak text-warning-strong', icon: Loader2 },
  overdue: { label: '已逾期', cls: 'bg-destructive-weak text-destructive-strong', icon: AlarmClock },
}

// 工单类型展示：文本-话术制作 / 语音-saas-规则版-话术巡检
function typeLabel(o) {
  const parts = []
  if (o.media) parts.push(o.media)
  if (o.version) parts.push(o.version)
  if (o.engine) parts.push(o.engine)
  parts.push(o.type)
  return parts.join('-')
}

function StatusBadge({ s }) {
  const st = STATUS[s] || STATUS.processing
  const Icon = st.icon
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${st.cls}`}>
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
    if (r.ok) setSel(await r.json())
  }

  const setStatus = async (id, status, detail = '') => {
    await apiFetch(`/api/gd/orders/${id}/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, detail }) })
    await load(); await refreshSel(id)
  }

  const notifyDone = async id => {
    setNotifying(true)
    await apiFetch(`/api/gd/orders/${id}/notify-done`, { method: 'POST' })
    setNotifying(false)
  }

  const shown = filter ? rows.filter(r => r.status === filter) : rows
  const counts = { done: 0, processing: 0, overdue: 0 }
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1

  return (
    <div className="p-6 lg:p-8 max-w-[1400px] mx-auto space-y-4">
      <div className="page-header">
        <div className="eyebrow">Work Orders</div>
        <h1>工单库</h1>
        <p className="sub">全部工单状态跟踪；「已逾期」按期望完成日期自动判定</p>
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

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="px-3 py-2.5 font-medium">标题</th>
              <th className="px-3 py-2.5 font-medium whitespace-nowrap">工单编号</th>
              <th className="px-3 py-2.5 font-medium whitespace-nowrap">创建人</th>
              <th className="px-3 py-2.5 font-medium whitespace-nowrap">提交时间</th>
              <th className="px-3 py-2.5 font-medium whitespace-nowrap">工单类型</th>
              <th className="px-3 py-2.5 font-medium whitespace-nowrap">制作人</th>
              <th className="px-3 py-2.5 font-medium whitespace-nowrap">工单状态</th>
              <th className="px-3 py-2.5 font-medium whitespace-nowrap">租户名称</th>
              <th className="px-3 py-2.5 font-medium whitespace-nowrap">期望完成日期</th>
              <th className="px-3 py-2.5 font-medium whitespace-nowrap">需求附件</th>
              <th className="px-3 py-2.5 font-medium">具体话术需求</th>
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={11} className="px-3 py-10 text-center text-muted-foreground">加载中…</td></tr>}
            {!loading && !shown.length && <tr><td colSpan={11} className="px-3 py-10 text-center text-muted-foreground">暂无工单</td></tr>}
            {shown.map(o => (
              <tr key={o.id} onClick={() => setSel(o)} className="border-b border-border/60 last:border-0 hover:bg-secondary/40 cursor-pointer transition">
                <td className="px-3 py-2.5 font-medium max-w-[180px] truncate" title={o.title}>{o.title || '—'}</td>
                <td className="px-3 py-2.5 font-mono text-xs text-muted-foreground whitespace-nowrap">{o.id}</td>
                <td className="px-3 py-2.5 whitespace-nowrap">{o.submitter || '—'}</td>
                <td className="px-3 py-2.5 text-xs text-muted-foreground whitespace-nowrap">{(o.created_at || '').slice(0, 16)}</td>
                <td className="px-3 py-2.5 text-xs whitespace-nowrap">{typeLabel(o)}</td>
                {/* 制作人 = 当前接收人（工单接收后由其制作） */}
                <td className="px-3 py-2.5 whitespace-nowrap">{o.receiver || '—'}</td>
                <td className="px-3 py-2.5"><StatusBadge s={o.status} /></td>
                <td className="px-3 py-2.5 text-xs whitespace-nowrap">{o.tenant_name || o.tenant_id || '—'}</td>
                <td className="px-3 py-2.5 text-xs whitespace-nowrap">{o.due_date || '—'}</td>
                <td className="px-3 py-2.5 text-xs whitespace-nowrap">
                  {o.attachments?.length
                    ? <span className="inline-flex items-center gap-1 text-primary"><FileText size={12} /> {o.attachments.length} 个</span>
                    : <span className="text-muted-foreground">—</span>}
                </td>
                <td className="px-3 py-2.5 text-xs text-muted-foreground max-w-[280px]">
                  <div className="truncate" title={o.requirements}>{o.requirements || '—'}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {sel && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={() => setSel(null)}>
          <div className="w-full max-w-xl bg-background border-l border-border overflow-auto" onClick={e => e.stopPropagation()}>
            <div className="p-5 space-y-4">
              <div className="flex items-center gap-3">
                <h2 className="text-lg font-semibold truncate">{sel.title || sel.id}</h2>
                <StatusBadge s={sel.status} />
                <button onClick={() => setSel(null)} className="ml-auto text-muted-foreground hover:text-foreground text-sm">关闭</button>
              </div>
              <div className="card p-4 space-y-1.5 text-sm">
                <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">工单编号</span><span className="font-mono text-xs">{sel.id}</span></div>
                <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">工单类型</span><span>{typeLabel(sel)}</span></div>
                <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">创建人</span><span>{sel.submitter || '—'}</span></div>
                <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">提交时间</span><span>{sel.created_at}</span></div>
                <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">制作人</span><span>{sel.receiver || '—'}</span></div>
                {sel.tenant_name && <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">租户名称</span><span>{sel.tenant_name}</span></div>}
                {sel.tenant_id && <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">租户id</span><span className="font-mono text-xs">{sel.tenant_id}</span></div>}
                {sel.bot_id && <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">botid</span><span className="font-mono text-xs">{sel.bot_id}</span></div>}
                {sel.period && <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">周期</span><span>{sel.period}</span></div>}
                <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">期望完成</span><span>{sel.due_date || '—'}</span></div>
                {sel.requirements && (
                  <div className="flex gap-2"><span className="text-muted-foreground w-28 shrink-0">具体需求</span>
                    <span className="whitespace-pre-wrap flex-1">{sel.requirements}</span></div>
                )}
                {sel.auto_task && (
                  <div className="flex gap-2 pt-1 border-t border-border mt-2">
                    <span className="text-muted-foreground w-28 shrink-0">自动任务</span>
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
                    <span className="text-muted-foreground w-28 shrink-0">需求附件</span>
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
                {sel.status_detail && (
                  <div className="flex gap-2">
                    <span className="text-muted-foreground w-28 shrink-0">备注</span><span className="flex-1 text-xs">{sel.status_detail}</span>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                {sel.status !== 'done' && (
                  <button onClick={() => setStatus(sel.id, 'processing', '制作中')}
                    className="rounded-lg bg-warning px-3 py-1.5 text-xs text-white inline-flex items-center gap-1">
                    <Loader2 size={12} /> 标记制作中
                  </button>
                )}
                <button onClick={() => setStatus(sel.id, 'done', '')}
                  className="rounded-lg bg-success px-3 py-1.5 text-xs text-white inline-flex items-center gap-1">
                  <CheckCircle2 size={12} /> 标记完成并通知
                </button>
                {sel.status === 'done' && (
                  <button onClick={() => notifyDone(sel.id)} disabled={notifying}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs inline-flex items-center gap-1 disabled:opacity-50">
                    重发完成通知
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
