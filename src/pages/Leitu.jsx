import { useSearchParams } from 'react-router-dom'
import { apiFetch, appPath } from '../platform.js'
import React, { useEffect, useState, useCallback } from 'react'
import { Loader2, Clock, CheckCircle2, XCircle, RotateCcw, Trash2, GitBranch, BookOpen, Link2 } from 'lucide-react'

const STATUS_META = {
  queued: { label: '排队中', cls: 'bg-secondary text-secondary-foreground', icon: Clock },
  running: { label: '执行中', cls: 'bg-info-weak text-info-strong', icon: Loader2, spin: true },
  done: { label: '已完成', cls: 'bg-success-weak text-success-strong', icon: CheckCircle2 },
  failed: { label: '失败', cls: 'bg-destructive-weak text-destructive-strong', icon: XCircle },
}

export function LtStatusPill({ status, error }) {
  const meta = STATUS_META[status] || STATUS_META.queued
  return (
    <span title={error || ''} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${meta.cls}`}>
      <meta.icon size={13} className={meta.spin ? 'animate-spin' : ''} />
      {meta.label}
    </span>
  )
}

// 提交表单（分支 / 知识库共用）：名称 + 场景 id + 可选问句/正则
export function LtSubmitForm({ kind, title, namePh, hint }) {
  const [name, setName] = useState('')
  const [sceneId, setSceneId] = useState('659')
  const [question, setQuestion] = useState('')
  const [regex, setRegex] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [taskId, setTaskId] = useState(null)

  const submit = async () => {
    const n = name.trim()
    if (!n) { setErr('请输入名称'); return }
    if (!question.trim() && !regex.trim()) { setErr('请填写「用户问句」（自动生成正则）或直接粘贴「正则」'); return }
    setErr(''); setBusy(true)
    try {
      const r = await apiFetch('/api/lt/tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, name: n, sceneId: Number(sceneId) || 659, question: question.trim(), regex: regex.trim() }),
      })
      const d = await r.json()
      if (!r.ok) { setErr(d.error || '提交失败'); return }
      setTaskId(d.id)
    } catch (e) { setErr(String(e.message)) } finally { setBusy(false) }
  }

  return (
    <div className="max-w-2xl">
      <div className="rounded-2xl border border-border bg-card p-6 space-y-4">
        <div>
          <div className="text-sm font-medium mb-1.5">{title}名称 <span className="text-destructive">*</span></div>
          <input value={name} onChange={e => setName(e.target.value)} placeholder={namePh}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary" />
        </div>
        <div>
          <div className="text-sm font-medium mb-1.5">需要绑定的垒土场景 id <span className="text-destructive">*</span></div>
          <input value={sceneId} onChange={e => setSceneId(e.target.value)} placeholder="659"
            inputMode="numeric"
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary" />
          <div className="text-xs text-muted-foreground mt-1.5 flex items-center gap-1"><Link2 size={12} /> 默认 659（政务垒土测试），租户 67966 公安 SaaS 测试账号</div>
        </div>
        <div>
          <div className="text-sm font-medium mb-1.5">用户问句 <span className="text-xs text-muted-foreground font-normal">（用于自动生成关键词正则；与正则二选一）</span></div>
          <input value={question} onChange={e => setQuestion(e.target.value)} placeholder="例：我的低保补贴怎么还没发"
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary" />
          <div className="text-xs text-muted-foreground mt-1.5">留空则由平台调用 zhengze-shengcheng 技能自动生成并本地验证（15 泛化命中 + 10 规避不中）</div>
        </div>
        <div>
          <div className="text-sm font-medium mb-1.5">正则 <span className="text-xs text-muted-foreground font-normal">（可选：直接指定，跳过自动生成）</span></div>
          <input value={regex} onChange={e => setRegex(e.target.value)} placeholder="例：(?<!没)(低保|补贴).{0,10}(几号|什么时候)(?!.{0,8}(吗|怎么))"
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono outline-none focus:border-primary" />
        </div>
        {err && <div className="rounded-lg bg-destructive-weak text-destructive-strong text-sm px-3 py-2">{err}</div>}
        <div className="flex gap-2">
          <button onClick={submit} disabled={busy}
            className="rounded-lg bg-primary text-primary-foreground px-4 py-2 text-sm font-medium hover:bg-primary/90 disabled:opacity-50 inline-flex items-center gap-1.5">
            {busy ? <Loader2 size={14} className="animate-spin" /> : null}
            提交创建任务
          </button>
        </div>
        {taskId && <div className="text-xs text-muted-foreground">已提交：{taskId} —— 前往 <a className="text-primary underline" href="#/lt/tasks">任务库</a> 查看执行进度</div>}
      </div>
      <div className="mt-4 rounded-xl border border-border/60 bg-muted/40 p-4 text-xs text-muted-foreground leading-relaxed">
        执行链路（leitu-branch-question 技能）：会话健康检查/自动切马甲登录 33023920 → 建条目 → 写入关键词正则 → 提交上线审核 → 审核通过 → 导入场景 {sceneId || 659}。
        全程平台 API 直连，无人工点击。
      </div>
    </div>
  )
}

// 任务库（分支 / 知识库共用，kind 过滤）
export function LtTasksList({ kind, title, icon: Icon }) {
  const [params]=useSearchParams()
  const targetTask=params.get('task')||''
  const [error,setError]=useState('')
  const [rows, setRows] = useState(null)
  const [q, setQ] = useState('')
  const load = useCallback(() => {
    apiFetch(targetTask?`/api/lt/tasks/${encodeURIComponent(targetTask)}`:`/api/lt/tasks?kind=${kind}&limit=200`).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.error||'任务加载失败');return d}).then(d=>{setRows(targetTask?(d.kind===kind?[d]:[]):d.rows||[]);setError('')}).catch(e=>setError(e.message))
  }, [kind,targetTask])
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t) }, [load])

  const del = async id => { await apiFetch(`/api/lt/tasks/${id}`, { method: 'DELETE' }); load() }
  const rerun = async id => { await apiFetch(`/api/lt/tasks/${id}/rerun`, { method: 'POST' }); load() }

  const filtered = (rows || []).filter(r => !q || JSON.stringify(r).toLowerCase().includes(q.toLowerCase()))
  const K = kind === 'branch' ? '分支' : '知识库'

  return (
    <div>
      <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
        <div>
          <h1 className="text-lg font-semibold flex items-center gap-2">{Icon && <Icon size={18} />}垒土{K} · 任务库</h1>
          <p className="text-xs text-muted-foreground mt-0.5">{title}——经 leitu-branch-question 技能全链路执行：建条目 → 写正则 → 审核 → 导入场景</p>
        </div>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜索全部字段…"
          className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm outline-none focus:border-primary w-64" />
      </div>
      {targetTask&&<p className="mb-3 text-sm text-primary">正在查看工单关联任务 {targetTask} · <a className="underline" href={appPath(`/lt/${kind}`)}>查看全部任务</a></p>}
      {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
      {!rows ? (
        <div className="text-sm text-muted-foreground py-8 text-center"><Loader2 size={16} className="animate-spin inline mr-2" />加载中…</div>
      ) : !filtered.length ? (
        <div className="text-sm text-muted-foreground py-8 text-center">暂无任务——从上方导航「创建垒土{K}」提交</div>
      ) : (
        <div className="rounded-2xl border border-border bg-card overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-muted-foreground text-xs">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">名称</th>
                <th className="text-left px-4 py-2.5 font-medium">场景</th>
                <th className="text-left px-4 py-2.5 font-medium">正则来源</th>
                <th className="text-left px-4 py-2.5 font-medium">状态</th>
                <th className="text-left px-4 py-2.5 font-medium">结果</th>
                <th className="text-left px-4 py-2.5 font-medium">时间</th>
                <th className="px-4 py-2.5"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(r => {
                const res = r.result || {}
                const created = (res.created || [])[0] || {}
                const imported = res.imported
                return (
                  <tr key={r.id} className="border-t border-border/60 hover:bg-muted/30">
                    <td className="px-4 py-3 font-medium max-w-[220px] truncate" title={r.name}>{r.name}</td>
                    <td className="px-4 py-3">{r.scene_id}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2 py-0.5 text-xs ${res.regexSource === 'llm' ? 'bg-violet-50 text-violet-700' : res.regexSource === 'user' ? 'bg-secondary text-secondary-foreground' : 'bg-muted text-muted-foreground'}`}>
                        {res.regexSource === 'llm' ? '技能生成' : res.regexSource === 'user' ? '手工提供' : '—'}
                      </span>
                    </td>
                    <td className="px-4 py-3"><LtStatusPill status={r.status} error={r.error} /></td>
                    <td className="px-4 py-3 text-xs text-muted-foreground max-w-[240px] truncate" title={JSON.stringify(res)}>
                      {r.status === 'done'
                        ? `条目 ${created.id || '—'}${created.existed ? '（已存在复用）' : ''}${imported ? ` · 已导入场景（${imported.count || '?'} 条）` : ''}`
                        : (r.error || '—')}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">{(r.created_at || '').replace('T', ' ').slice(0, 16)}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 justify-end">
                        {r.status === 'failed' && <button onClick={() => rerun(r.id)} className="p-1.5 rounded hover:bg-secondary" title="重跑"><RotateCcw size={14} /></button>}
                        <button onClick={() => del(r.id)} className="p-1.5 rounded hover:bg-secondary text-muted-foreground hover:text-destructive" title="删除"><Trash2 size={14} /></button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
