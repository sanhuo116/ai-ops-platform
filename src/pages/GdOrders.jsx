import GdDeliverables, { GdManualDelivery, deliveryHref } from '../components/GdDeliverables.jsx'
import { apiFetch, appPath } from '../platform.js'
import React, { useEffect, useState } from 'react'
import { RefreshCw, Inbox, Clock, Loader2, CheckCircle2, XCircle, Download, Send, Copy } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import GdWorkflow from '../components/GdWorkflow.jsx'
import { GD_STATUS_LABELS } from '../gdOperationSpec.js'
import { gdOrderStatus, gdCreatedAt } from '../gdOrderView.js'

// 工单库：全部工单 + 状态展示 + 详情抽屉（附件下载 / 状态流转 / 完成通知）

const STATUS = {
  ...Object.fromEntries(Object.entries(GD_STATUS_LABELS).map(([k,label])=>[k,{label,cls:'bg-secondary text-secondary-foreground',icon:Clock}])),
  submitted: { label: '已提交', cls: 'bg-secondary text-secondary-foreground', icon: Inbox },
  received: { label: '已接收', cls: 'bg-info-weak text-info-strong', icon: Clock },
  processing: { label: '制作中', cls: 'bg-warning-weak text-warning-strong', icon: Loader2 },
  done: { label: '完成', cls: 'bg-success-weak text-success-strong', icon: CheckCircle2 },
  overdue: { label: '已逾期', cls: 'bg-destructive-weak text-destructive-strong', icon: Clock },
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
  const [user,setUser]=useState(null)
  useEffect(()=>{apiFetch('/api/auth/me').then(r=>r.json()).then(setUser).catch(()=>{})},[])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('')
  const [sel, setSel] = useState(null)
  const [deliveryFocus,setDeliveryFocus]=useState('')
  useEffect(()=>{if(sel?.id===deliveryFocus)document.getElementById('gd-deliverables')?.scrollIntoView({block:'start'})},[sel?.id,deliveryFocus])
  const [notifying, setNotifying] = useState(false)
  const [notice, setNotice] = useState('')
  const [now, setNow] = useState(() => new Date())
  const [params] = useSearchParams()

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const load = async () => {
    setLoading(true)
    try {
    const r = await apiFetch('/api/gd/orders?limit=500')
    const d = await r.json()
    setRows(Array.isArray(d) ? d : (d.rows || []))
    } catch(e) { setNotice(e.message) }
    finally {setLoading(false)}
  }
  useEffect(() => { load() }, [])
  useEffect(()=>{const t=setInterval(()=>{load();if(sel?.id)refreshSel(sel.id)},5000);return()=>clearInterval(t)},[sel?.id])

  const refreshSel = async id => {
    const r = await apiFetch(`/api/gd/orders/${id}`)
    if (r.ok) setSel((await r.json()))
  }
  useEffect(() => {
    const id = params.get('order')
    if (id) refreshSel(id)
  }, [params])

  const setStatus = async (id, status, detail = '') => {
    const r = await apiFetch(`/api/gd/orders/${id}/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, detail }) })
    if(!r.ok){const d=await r.json();setNotice(d.error||'更新失败');return}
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

  const shown = filter ? rows.filter(r => gdOrderStatus(r, now) === filter) : rows
  const counts = {}
  for (const r of rows) {
    const status = gdOrderStatus(r, now)
    counts[status] = (counts[status] || 0) + 1
  }

  return (
    <div className="p-6 lg:p-8 max-w-[1800px] mx-auto space-y-5">
      <div className="page-header">
        <div className="eyebrow">Work Orders</div>
        <h1>工单库</h1>
        <p className="sub">查看工单、制作进度与交付要求；点击工单编号查看详情；所有工单均可“再来一单”，复制修改后重新提交</p>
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
        <table className="w-full min-w-[1500px] text-sm text-left">
          <caption className="sr-only">工单库</caption>
          <thead className="bg-secondary/50 text-muted-foreground">
            <tr>
              {['工单编号', '创建人', '工单提交时间', '工单类型', '工单制作人', '工单状态', '租户id', '期望完成日期', '需求附件', '具体话术需求', '交付物', '操作'].map(label => (
                <th key={label} scope="col" className="px-4 py-3 font-medium whitespace-nowrap">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {loading && <tr><td colSpan={12} className="p-8 text-center text-muted-foreground">加载中…</td></tr>}
            {!loading && !shown.length && <tr><td colSpan={12} className="p-8 text-center text-muted-foreground">暂无工单</td></tr>}
            {!loading && shown.map(o => (
              <tr key={o.id} className="align-top hover:bg-secondary/30 transition">
                <td className="px-4 py-4">
                  <button onClick={() => { setSel(o); setDeliveryFocus(''); setNotice('') }} className="font-mono text-xs text-primary hover:underline whitespace-nowrap" aria-label={`查看工单 ${o.id}`}>{o.id}</button>
                </td>
                <td className="px-4 py-4 whitespace-nowrap">{o.submitter && o.submitter !== '（未登录）' ? o.submitter : '未记录'}</td>
                <td className="px-4 py-4 whitespace-nowrap text-xs text-muted-foreground">{gdCreatedAt(o.created_at)}</td>
                <td className="px-4 py-4 whitespace-nowrap">
                  <div>{[o.media, o.type].filter(Boolean).join('-')}</div>
                  <div className="mt-1 text-xs text-muted-foreground">{[o.version, o.engine].filter(Boolean).join(' · ')}</div>
                </td>
                <td className="px-4 py-4 whitespace-nowrap">{o.receiver || '—'}</td>
                <td className="px-4 py-4 whitespace-nowrap"><StatusBadge s={gdOrderStatus(o, now)} /></td>
                <td className="px-4 py-4 font-mono text-xs break-all min-w-28">{o.tenant_id || '—'}</td>
                <td className="px-4 py-4 whitespace-nowrap">{o.due_date || '—'}</td>
                <td className="px-4 py-4 min-w-44 max-w-64">
                  {o.attachments?.length ? <div className="space-y-2">{o.attachments.map((a, i) => (
                    <a key={i} href={appPath(`/api/gd/orders/${o.id}/attachments/${i}`)} className="flex items-start gap-1 text-xs text-primary hover:underline">
                      <Download size={12} className="shrink-0 mt-0.5" /><span className="break-all">{a.name}</span>
                    </a>
                  ))}</div> : <span className="text-muted-foreground">—</span>}
                </td>
                <td className="px-4 py-4 min-w-64 max-w-96 whitespace-pre-wrap break-words">{o.requirements || '—'}</td>
                <td className="px-4 py-4 whitespace-nowrap">{o.deliverySummary?.directUrl?<a className="text-primary underline text-xs" href={deliveryHref(o.deliverySummary.directUrl)}>查看交付物 →</a>:<button className="text-primary underline text-xs" onClick={()=>{setSel(o);setDeliveryFocus(o.id);setNotice('')}}>{o.deliverySummary?.total?`查看交付集合（${o.deliverySummary.total}）`:'查看交付进度'}</button>}</td>
                <td className="px-4 py-4 whitespace-nowrap"><a href={appPath(`/gd/new?copyFrom=${o.id}`)} className="inline-flex items-center gap-1 text-primary text-xs hover:underline" aria-label={`复制工单 ${o.id} 再来一单`}><Copy size={12}/>再来一单</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {sel && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={() => setSel(null)}>
          <div className="w-full max-w-4xl bg-background border-l border-border overflow-auto" onClick={e => e.stopPropagation()}>
            <div className="p-5 space-y-4">
              <div className="flex items-center gap-3">
                <h2 className="text-lg font-semibold font-mono">{sel.id}</h2>
                <StatusBadge s={gdOrderStatus(sel, now)} />
                <a href={appPath(`/gd/new?copyFrom=${sel.id}`)} className="ml-auto inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-primary text-sm whitespace-nowrap"><Copy size={14}/>再来一单</a>
                <button onClick={() => setSel(null)} className="text-muted-foreground hover:text-foreground text-sm">关闭</button>
              </div>
              <div className="card p-4 space-y-1.5 text-sm">
                <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">类型</span><span>{sel.type}</span></div>
                <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">形态/版本</span><span>{[sel.media, sel.version, sel.engine].filter(Boolean).join(' · ') || '—'}</span></div>
                <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">接收人</span><span>{sel.receiver}</span></div>
                {!sel.workflow && <div className="flex gap-2">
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
                }
                {sel.call_direction && <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">通话方向</span><span>{sel.call_direction==='inbound'?'呼入（用户打进来）':'呼出（机器人主动拨打）'}</span></div>}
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
                  <span className="text-muted-foreground w-24 shrink-0">创建人</span><span>{sel.submitter && sel.submitter !== '（未登录）' ? sel.submitter : '未记录'}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{gdCreatedAt(sel.created_at)}</span>
                </div>
                {sel.source_order_id && <div className="flex gap-2"><span className="text-muted-foreground w-24 shrink-0">复制自工单</span><a className="text-primary underline break-all" href={appPath(`/gd/orders?order=${sel.source_order_id}`)}>{sel.source_order_id}</a></div>}
                {sel.status_detail && (
                  <div className="flex gap-2">
                    <span className="text-muted-foreground w-24 shrink-0">状态说明</span><span className="flex-1 text-xs">{sel.status_detail}</span>
                  </div>
                )}
              </div>

              <GdDeliverables key={`delivery-${sel.id}`} order={sel}/>
              {!sel.workflow&&user?.name===sel.receiver&&!['cancelled','rejected'].includes(sel.status)&&<GdManualDelivery key={`manual-${sel.id}`} order={sel} onChange={o=>{setSel(o);load()}}/>}
              {sel.workflow ? <GdWorkflow order={sel} user={user} onChange={o=>{setSel(o);load()}}/> : <div className="flex flex-wrap gap-2">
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
              }
              {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
