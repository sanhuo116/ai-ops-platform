// DemoTasks.jsx —— Agent-demo 生成 · 任务库
// 展示：用户需求执行后创建的 botId + 任务执行状态 + 提示词产出
import { apiFetch } from '../platform.js'
import React, { useEffect, useState, useCallback } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Loader2, Clock, CheckCircle2, XCircle, RefreshCw, Bot, ChevronRight, FileText, RefreshCcwDot } from 'lucide-react'
import { fmtTime } from '../time.js'

const STAGE_LABEL = {
  pending: '排队', tenant: '解析租户', copy: '复制模板 Agent', parse: '解析资料',
  prompt: '生成提示词', write: '写入 Agent', verify: '终检', done: '完成',
}
const STATUS_META = {
  queued: { label: '排队中', cls: 'bg-secondary text-secondary-foreground', icon: Clock },
  running: { label: '执行中', cls: 'bg-info-weak text-info-strong', icon: Loader2, spin: true },
  done: { label: '已完成', cls: 'bg-success-weak text-success-strong', icon: CheckCircle2 },
  failed: { label: '失败', cls: 'bg-destructive-weak text-destructive-strong', icon: XCircle },
}

export default function DemoTasks() {
  const nav = useNavigate()
  const [rows, setRows] = useState([])

  const load = useCallback(async () => {
    const r = await apiFetch('/api/demo/tasks')
    const d = await r.json()
    setRows(d.rows || [])
  }, [])
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t) }, [load])

  const rerun = async (e, id) => {
    e.stopPropagation()
    await apiFetch(`/api/demo/tasks/${id}/rerun`, { method: 'POST' })
    load()
  }

  return (
    <div className="p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div className="page-header">
          <div className="eyebrow">AI Production · Agent Demo</div>
          <h1>任务库</h1>
          <p className="sub">需求执行后创建的 Agent bot 与任务执行状态；新任务请前往「任务提交」</p>
        </div>
        <button onClick={() => nav('/demo/new')}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-sm hover:opacity-90">
          <Bot size={16} /> 新建 Demo 任务
        </button>
      </div>

      <div className="card card-hover overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-secondary/50 text-muted-foreground">
            <tr>
              <th className="text-left font-medium px-4 py-2.5">任务</th>
              <th className="text-left font-medium px-4 py-2.5">租户</th>
              <th className="text-left font-medium px-4 py-2.5">生成的 Bot ID</th>
              <th className="text-left font-medium px-4 py-2.5">状态</th>
              <th className="text-left font-medium px-4 py-2.5">当前阶段</th>
              <th className="text-left font-medium px-4 py-2.5">资料</th>
              <th className="text-left font-medium px-4 py-2.5">创建时间</th>
              <th className="px-4 py-2.5"></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">暂无任务，点右上角「新建 Demo 任务」开始</td></tr>
            )}
            {rows.map(t => {
              const meta = STATUS_META[t.status] || STATUS_META.queued
              return (
                <tr key={t.id} className="border-t border-border hover:bg-secondary/30 cursor-pointer" onClick={() => nav(`/demo/tasks/${t.id}`)}>
                  <td className="px-4 py-3 mono">{t.id}</td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{t.company_name || t.tenant_name}</div>
                    {t.company_id && <div className="text-xs text-muted-foreground mono">租户ID {t.company_id}</div>}
                  </td>
                  <td className="px-4 py-3">
                    {t.bot_id ? (
                      <a href={`https://sh.planet.byai.com/byplanet/botlab/bot/${t.bot_id}`} target="_blank" rel="noreferrer"
                        onClick={e => e.stopPropagation()}
                        className="inline-flex items-center gap-1.5 font-medium text-accent-foreground hover:underline mono">
                        <Bot size={13} /> {t.bot_id} <ChevronRight size={12} />
                      </a>
                    ) : <span className="text-muted-foreground">—</span>}
                    {t.bot_name && <div className="text-xs text-muted-foreground truncate max-w-52">{t.bot_name}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${meta.cls}`}>
                      <meta.icon size={13} className={meta.spin ? 'animate-spin' : ''} />
                      {meta.label}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-xs">{STAGE_LABEL[t.stage] || t.stage}{t.stage_detail ? ` · ${t.stage_detail.slice(0, 36)}` : ''}</div>
                    {t.status === 'running' && (
                      <div className="mt-1.5 h-1.5 w-40 rounded-full bg-secondary overflow-hidden">
                        <div className="h-full bg-primary transition-all" style={{ width: `${t.progress}%` }} />
                      </div>
                    )}
                    {t.status === 'failed' && <div className="text-xs text-destructive mt-1">{(t.error || '').slice(0, 56)}</div>}
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    {t.files?.length ? `${t.files.length} 个文件` : '仅需求备注'}
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground mono">{fmtTime(t.created_at)}</td>
                  <td className="px-4 py-3 text-right space-x-2">
                    {t.status === 'done' && t.prompt_text && (
                      <button className="text-xs text-accent-foreground hover:underline"
                        onClick={e => { e.stopPropagation(); nav(`/demo/tasks/${t.id}`) }}>查看</button>
                    )}
                    {(t.status === 'failed' || t.status === 'done') && (
                      <button className="text-xs text-muted-foreground hover:text-accent-foreground"
                        onClick={e => rerun(e, t.id)} title={t.bot_id && t.prompt_text ? '重试写入现有Agent' : '重试任务'}><RefreshCcwDot size={14} className="inline" /></button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// 任务详情（/demo/tasks/:id）
export function DemoTaskDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const [t, setT] = useState(null)
  const [showPrompt, setShowPrompt] = useState(false)
  const [writing, setWriting] = useState(false)
  const [writeError, setWriteError] = useState('')

  const load = useCallback(async () => {
    const r = await apiFetch(`/api/demo/tasks/${id}`)
    if (r.ok) setT(await r.json())
  }, [id])
  useEffect(() => { load(); const ti = setInterval(load, 2500); return () => clearInterval(ti) }, [load])

  const retryWrite = async () => {
    setWriting(true); setWriteError('')
    try {
      const r = await apiFetch(`/api/demo/tasks/${id}/rerun`, { method: 'POST' })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || '写入未启动，请稍后重试')
      await load()
    } catch (e) { setWriteError(e.message) } finally { setWriting(false) }
  }

  if (!t) return <div className="p-8 text-muted-foreground">加载中…</div>
  const meta = STATUS_META[t.status] || STATUS_META.queued
  const stageOrder = ['pending', 'tenant', 'copy', 'parse', 'prompt', 'write', 'verify', 'done']
  const cur = stageOrder.indexOf(t.stage)

  return (
    <div className="p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button onClick={() => nav('/demo/tasks')} className="rounded-lg border border-border p-2 hover:bg-secondary">←</button>
          <div className="page-header">
            <h1>任务 {t.id}</h1>
            <div className="text-sm text-muted-foreground mono">
              租户 {t.company_name || t.tenant_name}{t.company_id ? `（${t.company_id}）` : ''}
              {t.bot_id ? ` · 产出 Bot ${t.bot_id}` : ''}
            </div>
          </div>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium ${meta.cls}`}>
          <meta.icon size={14} className={meta.spin ? 'animate-spin' : ''} />{meta.label}
        </span>
      </div>

      {/* 阶段进度 */}
      <div className="card p-5 space-y-3 shadow-sm">
        <div className="flex justify-between text-sm">
          <span>{STAGE_LABEL[t.stage] || t.stage} · {t.stage_detail}</span>
          <span className="mono">{t.progress}%</span>
        </div>
        <div className="h-2 rounded-full bg-secondary overflow-hidden">
          <div className={`h-full transition-all ${t.status === 'failed' ? 'bg-destructive' : 'bg-primary'}`} style={{ width: `${t.progress}%` }} />
        </div>
        <div className="grid grid-cols-4 lg:grid-cols-8 gap-2 pt-1">
          {stageOrder.map((s, i) => (
            <div key={s} className={`rounded-lg border px-1.5 py-1.5 text-xs text-center
              ${i < cur || t.status === 'done' ? 'border-success/40 bg-success-weak text-success-strong'
                : i === cur && t.status === 'running' ? 'border-info/40 bg-info-weak text-info-strong'
                  : t.status === 'failed' && i === cur ? 'border-destructive/40 bg-destructive-weak text-destructive-strong'
                    : 'border-border text-muted-foreground'}`}>
              {STAGE_LABEL[s]}
            </div>
          ))}
        </div>
        {t.status === 'failed' && (
          <div className="rounded-lg border border-destructive/40 bg-destructive-weak p-3 text-sm text-destructive-strong">{t.error}</div>
        )}
      </div>

      {/* 产出 */}
      {t.bot_id && (
        <div className="card p-5 flex flex-wrap items-center gap-x-8 gap-y-2">
          <div className="flex items-center gap-2">
            <Bot size={16} className="text-primary" />
            <span className="text-sm text-muted-foreground">生成的 Agent：</span>
            <a href={`https://sh.planet.byai.com/byplanet/botlab/bot/${t.bot_id}`} target="_blank" rel="noreferrer"
              className="mono font-semibold text-accent-foreground hover:underline">{t.bot_id}</a>
          </div>
          {t.bot_name && <div className="text-sm text-muted-foreground mono">{t.bot_name}</div>}
          {t.result?.written && <span className="rounded-full bg-success-weak text-success-strong px-2.5 py-1 text-xs font-medium">提示词已写入</span>}
          {t.result && !t.result.written && <span className="rounded-full bg-warning-weak text-warning-strong px-2.5 py-1 text-xs font-medium">提示词待自动写入</span>}
          {t.prompt_text && !t.result?.written && !['queued', 'running'].includes(t.status) && (
            <button onClick={retryWrite} disabled={writing} className="rounded-lg bg-primary text-primary-foreground px-3 py-1.5 text-sm disabled:opacity-50">{writing ? '正在启动…' : '重试自动写入'}</button>
          )}
          {writeError && <div className="text-sm text-destructive">{writeError}</div>}
        </div>
      )}

      {/* 资料与备注 */}
      <div className="card p-5 space-y-2">
        <div className="text-sm font-medium mb-1">需求输入</div>
        <div className="text-sm"><span className="text-muted-foreground">租户：</span>{t.company_name || t.tenant_name}{t.company_id && `（${t.company_id}）`}</div>
        {t.files?.length > 0 && (
          <div className="text-sm"><span className="text-muted-foreground">资料：</span>{t.files.map(f => f.name).join('、')}</div>
        )}
        {t.need_note && (
          <div className="text-sm"><span className="text-muted-foreground">备注：</span><span className="whitespace-pre-wrap">{t.need_note}</span></div>
        )}
        <div className="text-sm"><span className="text-muted-foreground">模板 Agent：</span><span className="mono">{t.template_bot_id}</span></div>
      </div>

      {/* 提示词产出 */}
      {t.prompt_text && (
        <div className="card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-sm font-medium">生成的提示词 <span className="text-muted-foreground font-normal">（{t.prompt_text.length} 字）</span></div>
            <div className="space-x-2">
              <button onClick={() => setShowPrompt(v => !v)} className="text-xs text-accent-foreground hover:underline">
                {showPrompt ? '收起' : '展开全文'}
              </button>
              <button onClick={() => navigator.clipboard.writeText(t.prompt_text)} className="text-xs text-accent-foreground hover:underline">复制</button>
              <a href={`data:text/markdown;charset=utf-8,${encodeURIComponent(t.prompt_text)}`} download={`提示词_${t.id}.md`}
                className="text-xs text-accent-foreground hover:underline">下载 .md</a>
            </div>
          </div>
          {t.opening_text && (
            <div className="rounded-lg bg-secondary/50 p-3 text-sm">
              <span className="text-muted-foreground">开场白：</span>{t.opening_text}
            </div>
          )}
          {showPrompt && (
            <pre className="rounded-lg bg-muted/60 p-4 text-xs whitespace-pre-wrap font-mono max-h-96 overflow-auto">{t.prompt_text}</pre>
          )}
        </div>
      )}

      {/* 执行日志 */}
      {t.log?.length > 0 && (
        <div className="card p-5">
          <div className="text-sm font-medium mb-2">执行日志</div>
          <div className="rounded-lg bg-muted/60 p-3 font-mono text-xs text-muted-foreground max-h-52 overflow-auto space-y-0.5">
            {t.log.map((l, i) => <div key={i}>{l}</div>)}
          </div>
        </div>
      )}
    </div>
  )
}
