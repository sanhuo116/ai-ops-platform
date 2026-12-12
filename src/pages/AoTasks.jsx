import { apiFetch, appPath } from '../platform.js'
// AoTasks.jsx —— Agent自动优化 · 任务库（列表+详情） 与 质检回归测试（清单）
import React, { useEffect, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { Bot, ChevronLeft, Loader2, RefreshCw, CheckCircle2, XCircle, AlertTriangle, FlaskConical, RotateCcw, FileSearch, Upload, FileText, FileCheck } from 'lucide-react'
import { fmtTime } from '../time.js'
import SearchBox, { useSearch } from '../components/SearchBox.jsx'

const STAGE_LABEL = { export: '测试副本与基线', evidence: '问题输入', ledger: '政策台账', casebank: '测试集', freeze: '冻结', run: '真实跑测', review: '逐案归因', optimize:'副本优化', done: '完成' }
const REG_BADGE = {
  pass: ['bg-emerald-50 text-emerald-700', 'PASS'],
  fail: ['bg-red-50 text-red-700', 'FAIL'],
  blocked: ['bg-amber-50 text-amber-700', 'BLOCKED'],
  error: ['bg-slate-100 text-slate-500', '异常'],
  running: ['bg-blue-50 text-blue-700', '跑测中'],
  pending: ['bg-slate-100 text-slate-500', '排队'],
}
const RegBadge = ({ status }) => {
  const [cls, label] = REG_BADGE[status] || REG_BADGE.pending
  return <span className={`badge ${cls}`}>{label}</span>
}

// 优化报告区：平台自动生成 + 手工上传 + 下载/删除
function AoReports({ taskId, done }) {
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState('')
  const load = async () => { try { const r = await apiFetch(`/api/ao/tasks/${taskId}/reports`); setRows((await r.json()).rows || []) } catch { } }
  useEffect(() => { load() }, [taskId])
  const upload = async e => {
    const f = e.target.files?.[0]
    if (!f) return
    setBusy('upload')
    const fd = new FormData(); fd.append('file', f)
    try {
      const r = await apiFetch(`/api/ao/tasks/${taskId}/reports`, { method: 'POST', body: fd })
      if (!r.ok) throw new Error((await r.json()).error || '上传失败')
      await load()
    } catch (err) { alert(String(err.message || err)) } finally { setBusy(''); e.target.value = '' }
  }
  const gen = async () => {
    setBusy('gen')
    try {
      const r = await apiFetch(`/api/ao/tasks/${taskId}/reports/generate`, { method: 'POST' })
      if (!r.ok) throw new Error((await r.json()).error || '生成失败')
      await load()
    } catch (err) { alert(String(err.message || err)) } finally { setBusy('') }
  }
  const del = async id => {
    if (!confirm('删除该报告？')) return
    await apiFetch(`/api/ao/tasks/${taskId}/reports/${id}`, { method: 'DELETE' })
    load()
  }
  return (
    <div className="card p-4 space-y-2">
      <div className="flex items-center justify-between">
        <div className="font-medium text-sm">优化报告 <span className="text-xs text-slate-400">任务完成后平台自动生成标准报告，也可上传线下报告</span></div>
        <div className="flex items-center gap-2">
          <label className="btn-primary text-xs cursor-pointer inline-flex items-center gap-1">
            {busy === 'upload' ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />} 上传报告
            <input type="file" className="hidden" accept=".docx,.doc,.pdf,.xlsx,.xls,.csv,.md,.txt,.html" onChange={upload} disabled={busy === 'upload'} />
          </label>
          {done && (
            <button onClick={gen} disabled={busy === 'gen'} className="text-xs px-2.5 py-1.5 rounded-lg border border-border hover:bg-secondary inline-flex items-center gap-1">
              {busy === 'gen' ? <Loader2 size={12} className="animate-spin" /> : <FileCheck size={12} />} 生成平台报告
            </button>
          )}
        </div>
      </div>
      {rows.length === 0 ? <div className="text-xs text-slate-400 py-2">暂无报告{done ? '，点「生成平台报告」或上传线下报告' : '，任务完成后自动生成'}</div> : (
        <div className="divide-y">
          {rows.map(r => (
            <div key={r.id} className="py-2 flex items-center justify-between gap-3 text-sm">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <FileText size={14} className="text-slate-400 shrink-0" />
                  <span className="truncate">{r.name}</span>
                  {r.source === 'auto' ? <span className="badge bg-blue-50 text-blue-700 shrink-0">平台生成</span> : <span className="badge bg-slate-100 text-slate-500 shrink-0">手工上传</span>}
                </div>
                <div className="text-xs text-slate-400 mt-0.5">{r.note || ''} · {fmtTime(r.uploaded_at, true)} · {(r.size / 1024).toFixed(1)}KB</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a href={appPath(`/api/ao/tasks/${taskId}/reports/${r.id}/download`)} className="text-xs px-2 py-1 rounded border border-border hover:bg-secondary">下载</a>
                <button onClick={() => del(r.id)} className="text-xs px-2 py-1 rounded border border-destructive/30 text-destructive hover:bg-destructive-weak">删除</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ============ 任务库 ============
export default function AoTasks() {
  const [rows, setRows] = useState([])
  const load = async () => { try { const r = await apiFetch('/api/ao/tasks'); const d = await r.json(); setRows(d.rows || []) } catch { } }
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t) }, [])
  const { q, setQ, filtered } = useSearch(rows)
  return (
    <div className="p-6 max-w-6xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2"><Bot className="w-5 h-5 text-blue-600" /><h1 className="text-lg font-bold">Agent自动优化 · 任务库</h1></div>
        <div className="flex items-center gap-2">
          <SearchBox value={q} onChange={setQ} placeholder="搜任务名/bot/阶段/状态…" className="w-64" />
          <Link to="/ao/new" className="btn-primary text-sm">+ 新建任务</Link>
        </div>
      </div>
      {!rows.length ? <div className="card p-10 text-center text-slate-400 text-sm">暂无任务，先去 <Link className="text-blue-600 underline" to="/ao/new">任务提交</Link></div> : !filtered.length ? <div className="card p-10 text-center text-slate-400 text-sm">无匹配「{q}」的任务</div> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50"><tr>{['任务', 'bot', '模式', '阶段', '进度', '状态', '创建时间'].map(h => <th key={h} className="text-left px-3 py-2 text-xs font-medium text-slate-500">{h}</th>)}</tr></thead>
            <tbody>
              {filtered.map(t => (
                <tr key={t.id} className="border-t hover:bg-slate-50/60">
                  <td className="px-3 py-2"><Link className="text-blue-700 hover:underline font-medium" to={`/ao/tasks/${t.id}`}>{t.name || t.id}</Link></td>
                  <td className="px-3 py-2 mono text-xs">{t.bot_id}</td>
                  <td className="px-3 py-2"><span className={`badge ${t.mode === 'called' ? 'bg-emerald-50 text-emerald-700' : 'bg-violet-50 text-violet-700'}`}>{t.mode === 'called' ? '已有通话' : '尚无通话'}</span></td>
                  <td className="px-3 py-2 text-xs">{STAGE_LABEL[t.stage] || t.stage} · {t.stage_detail}</td>
                  <td className="px-3 py-2"><div className="w-24 h-1.5 bg-slate-100 rounded-full overflow-hidden"><div className="h-full bg-blue-500" style={{ width: `${t.progress || 0}%` }} /></div></td>
                  <td className="px-3 py-2">
                    {t.status === 'done' ? <span className="badge bg-emerald-50 text-emerald-700">完成</span>
                      : t.status === 'failed' ? <span className="badge bg-red-50 text-red-700">失败</span>
                        : t.status === 'running' ? <span className="badge bg-blue-50 text-blue-700">执行中</span> : <span className="badge">排队</span>}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-400">{fmtTime(t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ============ 任务详情 ============
function AoCaseCollection({ task }) {
  const [collection,setCollection]=useState(null)
  const [page,setPage]=useState(0)
  useEffect(()=>{apiFetch(`/api/ao/tasks/${task.id}/cases`).then(r=>r.json()).then(setCollection).catch(()=>{})},[task.id,task.status])
  if(!collection)return null
  const labels={knowledge:'知识标准问',policy:'政策与边界',persona:'MCP人设语料',history:'历史通话',quality:'用户确认的质检问题'}
  const cases=collection.cases||[]
  return <section className="card p-4 space-y-3">
    <h2 className="font-medium">持续测试用例集合 · v{collection.version||0}（{cases.length}案）</h2>
    <div className="flex gap-2 flex-wrap">{Object.entries(labels).map(([key,label])=><span key={key} className="badge bg-blue-50 text-blue-700">{label} {cases.filter(c=>c.origins?.includes(key)).length}</span>)}</div>
    <p className="text-xs text-slate-500">质检问题需在Agent质检中勾选确认；新问题追加到新版本，每次都执行完整集合。不同来源可共同覆盖同一案。</p>
    {collection.runs?.length>0&&<div className="flex gap-3 flex-wrap text-xs">{collection.runs.map(r=><Link className="text-blue-700 underline" key={r.task_id} to={`/ao/tasks/${r.task_id}`}>v{r.version}回归记录</Link>)}</div>}
    <div className="divide-y max-h-[600px] overflow-auto">{cases.slice(page*20,(page+1)*20).map(c=><details key={c.id} className="py-2 text-sm"><summary className="cursor-pointer">{c.category} · {c.turns?.[0]?.user}</summary><div className="mt-2 bg-slate-50 p-3 space-y-2">{c.persona&&<p>人设：{c.persona}</p>}{c.turns?.map((t,i)=><div key={i}><p>用户：{t.user}</p><p className="text-emerald-700 whitespace-pre-wrap">验收：{t.expected}</p>{t.forbidden&&<p className="text-red-600">禁止：{t.forbidden}</p>}</div>)}<p className="text-xs text-slate-500 break-all">来源：{c.source_refs?.join('、')}</p></div></details>)}</div>
    {cases.length>20&&<div className="flex items-center gap-3 text-sm"><button className="btn-ghost" disabled={!page} onClick={()=>setPage(p=>p-1)}>上一页</button><span>{page+1}/{Math.ceil(cases.length/20)}</span><button className="btn-ghost" disabled={(page+1)*20>=cases.length} onClick={()=>setPage(p=>p+1)}>下一页</button></div>}
  </section>
}

export function AoTaskDetail() {
  const { id } = useParams()
  const [t, setT] = useState(null)
  const load = async () => { try { const r = await apiFetch(`/api/ao/tasks/${id}`); const d = await r.json(); setT(d.error ? null : d) } catch { } }
  useEffect(() => { load(); const timer = setInterval(load, t?.status === 'running' || !t ? 2500 : 10000); return () => clearInterval(timer) }, [id, t?.status])
  if (!t) return <div className="p-6 text-sm text-slate-400">加载中…</div>
  const stat = t.result?.stat
  const stages = ['export', 'evidence', 'ledger', 'casebank', 'freeze', 'run', 'review']
  const curStage = stages.indexOf(t.stage)
  return (
    <div className="p-6 max-w-6xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Link to="/ao/tasks" className="text-slate-400 hover:text-slate-600"><ChevronLeft className="w-5 h-5" /></Link>
          <h1 className="text-lg font-bold">{t.name || t.id}</h1>
          <span className={`badge ${t.mode === 'called' ? 'bg-emerald-50 text-emerald-700' : 'bg-violet-50 text-violet-700'}`}>{t.mode === 'called' ? '已有通话' : '尚无通话'}</span>
        </div>
        <span className="mono text-xs text-slate-400">来源 Bot {t.bot_id}{t.result?.targetBotId?` → 测试副本 ${t.result.targetBotId}`:''}{t.tenant_id ? ` · 租户 ${t.tenant_id}` : ''}{t.mode==='called'?` · ${t.params?.table==='inbound'?'呼入':t.params?.table==='outbound'?'外呼／呼出':'通话方向待确认'}`:''}</span>
      </div>

      <AoCaseCollection task={t} />
      {t.result?.rounds?.length>0&&<div className="card p-4 text-sm space-y-2"><h2 className="font-medium">完整集合逐轮结果</h2>{t.result.rounds.map(r=><p key={r.round}>v{r.round} · {r.stat.cases}案 · PASS {r.stat.pass} / FAIL {r.stat.fail} / BLOCKED {r.stat.blocked}{r.receipt?' · 已保存副本修改与回读回执':''}</p>)}<p className={t.result.accepted?'text-emerald-700':'text-amber-700'}>{t.result.accepted?'本冻结文本测试集通过':'尚未验收通过'}</p></div>}

      <div className="card p-5 space-y-3">
        <div className="flex justify-between text-sm"><span>{STAGE_LABEL[t.stage] || t.stage} · {t.stage_detail}</span><span className="mono">{t.progress}%</span></div>
        <div className="h-2 rounded-full bg-secondary overflow-hidden"><div className={`h-full transition-all ${t.status === 'failed' ? 'bg-destructive' : 'bg-primary'}`} style={{ width: `${t.progress}%` }} /></div>
        <div className="grid grid-cols-4 lg:grid-cols-7 gap-2 pt-1">
          {stages.map((s, i) => (
            <div key={s} className={`rounded-lg border px-2 py-1.5 text-xs text-center ${i < curStage || t.status === 'done' ? 'border-success/40 bg-success-weak text-success-strong' : i === curStage && t.status === 'running' ? 'border-info/40 bg-info-weak text-info-strong' : 'border-border text-muted-foreground'}`}>{STAGE_LABEL[s]}</div>
          ))}
        </div>
        {t.status === 'failed' && (
          <div className="rounded-lg border border-destructive/40 bg-destructive-weak p-3 text-sm text-destructive-strong flex items-center justify-between gap-3">
            <span>{t.error}</span>
            <button className="btn-primary text-xs shrink-0" onClick={async()=>{const r=await apiFetch(`/api/ao/tasks/${t.id}/retry`,{method:'POST'});const d=await r.json();if(d.error)alert(d.error);else load()}}>继续执行</button>
            {/AUTH_REQUIRED|会话过期|登录/.test(t.error || '') && (
              <a href={appPath('/planet/qr')} target="_blank" className="btn-primary text-xs shrink-0 inline-flex items-center gap-1">扫码验证星球会话 →</a>
            )}
          </div>
        )}
        {t.result?.note && <div className="text-xs text-slate-500 bg-slate-50 rounded p-2">{t.result.note}</div>}
        {t.result?.coverageGaps?.length>0&&<ul className="text-xs text-amber-700 list-disc pl-5">{t.result.coverageGaps.map((g,i)=><li key={i}>{g}</li>)}</ul>}
      </div>

      {stat && (
        <>
          <div className="grid grid-cols-4 gap-3">
            {[['用例总数', stat.cases], ['PASS', stat.pass], ['FAIL', stat.fail], ['BLOCKED', stat.blocked]].map(([k, v]) => (
              <div key={k} className="card p-4"><div className="text-xs text-slate-400">{k}</div><div className={`text-xl font-bold mt-1 mono ${k === 'PASS' ? 'text-emerald-600' : k === 'FAIL' ? 'text-red-600' : ''}`}>{v}</div></div>
            ))}
          </div>
          <AoReports taskId={t.id} done={t.status === 'done'} />
          <div className="card p-4 space-y-2">
            <div className="font-medium text-sm">逐案审核结果</div>
            <div className="divide-y max-h-96 overflow-auto">
              {(t.result.review || []).map(r => (
                <div key={r.caseId} className="py-2 flex items-start gap-3 text-sm">
                  <RegBadge status={r.verdict.toLowerCase()} />
                  <div className="min-w-0">
                    <div className="font-medium">{r.caseId} {r.persona && <span className="badge bg-violet-50 text-violet-700">{r.persona}</span>} <span className="text-xs text-slate-400">({r.category})</span></div>
                    <div className="text-xs text-slate-500 mt-0.5">{r.rationale}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

// ============ 质检回归测试 ============
export function AoRegression() {
  const [rows, setRows] = useState([])
  const [runs, setRuns] = useState([])
  const [statusFilter, setStatusFilter] = useState('')
  const load = async () => {
    try { const r = await apiFetch(`/api/ao/regressions${statusFilter ? `?status=${statusFilter}` : ''}`); const d = await r.json(); setRows(d.rows || []) } catch { }
    try { const r=await apiFetch('/api/ao/tasks?limit=200');const d=await r.json();setRuns((d.rows||[]).filter(t=>t.params?.rolling)) } catch {}
  }
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t) }, [statusFilter])
  const { q, setQ, filtered } = useSearch(rows)
  return (
    <div className="p-6 max-w-6xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2"><FlaskConical className="w-5 h-5 text-amber-600" />
          <h1 className="text-lg font-bold">质检回归测试</h1>
          <span className="text-xs text-slate-400">用户确认质检问题 → 追加用例集合 → 测试副本全量回归</span>
        </div>
        <div className="flex items-center gap-2">
          <SearchBox value={q} onChange={setQ} placeholder="搜通话ID/bot/问题/结论…" className="w-60" />
          <select className="input w-36 text-sm" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="">全部状态</option>
            {['pending', 'running', 'pass', 'fail', 'blocked', 'error'].map(s => <option key={s} value={s}>{REG_BADGE[s]?.[1] || s}</option>)}
          </select>
        </div>
      </div>
      <section className="card p-4 space-y-3"><h2 className="font-medium text-sm">持续集合回归</h2>{!runs.length?<p className="text-sm text-slate-500">暂无记录。到Agent质检勾选问题，选择对应优化任务，确认同意纳入后自动执行完整集合。</p>:runs.filter(t=>(!q||JSON.stringify(t).toLowerCase().includes(q.toLowerCase()))&&(!statusFilter||({done:t.result?.accepted?'pass':'fail',failed:'error',running:'running',pending:'pending',queued:'pending'}[t.status]===statusFilter))).map(t=><Link className="block border rounded-lg p-3 text-sm hover:bg-slate-50" key={t.id} to={`/ao/tasks/${t.id}`}><div className="font-medium text-blue-700">{t.name} · 集合v{t.params.collectionVersion}</div><p className="text-xs text-slate-500 mt-1">来源Bot {t.bot_id} → 测试副本 {t.result?.targetBotId||'核验中'} · {t.stage_detail}</p>{t.result?.stat&&<p className="text-xs mt-1">全量{t.result.stat.cases}案 · PASS {t.result.stat.pass} / FAIL {t.result.stat.fail} / BLOCKED {t.result.stat.blocked}</p>}</Link>)}</section>
      {rows.length>0&&<h2 className="text-sm text-slate-500">历史单案回归记录（新问题使用上方持续集合）</h2>}
      {!rows.length ? null : !filtered.length ? <div className="card p-10 text-center text-slate-400 text-sm">无匹配「{q}」的历史回归任务</div> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50"><tr>{['通话ID', 'bot', '问题类型', '回归用例', '跑测状态', '审核结论', '时间', ''].map(h => <th key={h} className="text-left px-3 py-2 text-xs font-medium text-slate-500">{h}</th>)}</tr></thead>
            <tbody>
              {filtered.map(r => (
                <tr key={r.id} className="border-t hover:bg-slate-50/60 align-top">
                  <td className="px-3 py-2 mono text-xs">{r.call_id || '-'}</td>
                  <td className="px-3 py-2 mono text-xs">{r.bot_id}</td>
                  <td className="px-3 py-2"><span className="badge bg-slate-100 text-slate-600">{r.problem_kind || '-'}</span><div className="text-xs text-slate-400 mt-1 max-w-[260px] truncate" title={r.problem_brief}>{r.problem_brief}</div></td>
                  <td className="px-3 py-2 text-xs text-slate-500 max-w-[200px] truncate">{r.case_json ? `${r.case_json.turns?.length || 0} 轮 · ${r.case_json.category || ''}` : '待生成'}</td>
                  <td className="px-3 py-2"><RegBadge status={r.status} /><div className="text-xs text-slate-400 mt-1">{r.stage_detail}</div></td>
                  <td className="px-3 py-2 text-xs max-w-[220px]">
                    {r.verdict && <span className={`font-medium ${r.verdict === 'PASS' ? 'text-emerald-600' : 'text-red-600'}`}>{r.verdict}</span>}
                    {r.rationale && <div className="text-slate-500 mt-0.5">{r.rationale}</div>}
                    {r.error && <div className="text-red-500 mt-0.5">{r.error.slice(0, 120)}
                      {/AUTH_REQUIRED|会话过期|登录/.test(r.error || '') && <> · <a href={appPath('/planet/qr')} target="_blank" className="underline text-blue-600">扫码验证 →</a></>}
                    </div>}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-400">{fmtTime(r.created_at)}</td>
                  <td className="px-3 py-2">{['error', 'fail', 'blocked'].includes(r.status) && (
                    <button className="btn-ghost text-xs flex items-center gap-1" onClick={async () => { await apiFetch(`/api/ao/regressions/${r.id}/retry`, { method: 'POST' }); load() }}><RotateCcw className="w-3.5 h-3.5" />重试</button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
