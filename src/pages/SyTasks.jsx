import { apiFetch, appPath } from '../platform.js'
// SyTasks.jsx —— 私有化规则版话术优化 · 执行结果（任务列表 + 详情四件套 + 质检问题回归发起）
import { useState, useEffect, useRef } from 'react'
import { Link, useParams, useNavigate } from 'react-router-dom'
import { ArrowLeft, RefreshCw, Download, FileSpreadsheet, FileText, Loader2, CheckCircle2, XCircle, Clock, UploadCloud, PackageCheck, ShieldAlert, Info, RotateCcw } from 'lucide-react'
import { fmtTime } from '../time.js'
import SearchBox, { useSearch } from '../components/SearchBox.jsx'

const STAGE_LABEL = {
  pending: '排队中', import: '通话记录导入', bundle: '话术包导出', engine: '引擎构建',
  audit: '全量巡检', fix: '正则优化回归', deliver: '四件套交付', done: '完成', failed: '失败',
}
const STATUS_CLS = {
  queued: 'bg-secondary text-secondary-foreground',
  running: 'bg-info-weak text-info-strong',
  done: 'bg-success-weak text-success-strong',
  failed: 'bg-destructive-weak text-destructive-strong',
}
const DELIV = [
  ['problems', '全量巡检问题表', FileSpreadsheet, 'xlsx · 5 sheet（分支命中错误/走默认未命中/可补样本/优化方案/总览）'],
  ['changes', '正则改动汇总（分bot）', FileSpreadsheet, 'xlsx · 改动总览/每bot明细/验证口径'],
  ['report', '巡检报告', FileText, 'md · 巡检结论/优化方案/剩余问题/文件清单'],
  ['detail', '修改明细', FileText, 'md · 文件级对照/备份回滚/验证口径/平台写入状态'],
  ['bundle', '优化后话术包', PackageCheck, 'zip · 采纳改动已写回的完整话术包，可直接导入星球平台'],
]

function Status({ t }) {
  const Icon = t.status === 'done' ? CheckCircle2 : t.status === 'failed' ? XCircle : t.status === 'running' ? Loader2 : Clock
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${STATUS_CLS[t.status] || 'bg-secondary'}`}>
      <Icon size={12} className={t.status === 'running' ? 'animate-spin' : ''} />
      {STAGE_LABEL[t.status] || t.status}
    </span>
  )
}

export default function SyTasks() {
  const [rows, setRows] = useState([])
  const { q, setQ, filtered: rowsF } = useSearch(rows)
  const [busy, setBusy] = useState(false)
  const load = () => apiFetch('/api/sy/tasks').then(r => r.json()).then(setRows).catch(() => { })
  useEffect(() => {
    load()
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [])
  return (
    <div className="p-6 lg:p-8 max-w-5xl mx-auto space-y-5">
      <div className="flex items-center justify-between">
        <div className="page-header">
          <div className="eyebrow">Private Rule Optimizer</div>
          <h1>执行结果</h1>
          <p className="sub">点开任务查看执行阶段、进度与四件套交付清单</p>
        </div>
        <div className="flex items-center gap-2">
          <SearchBox value={q} onChange={setQ} placeholder="搜bot/任务ID/阶段/错误…" className="w-64" />
          <Link to="/sy/new" className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground hover:opacity-90">
            新建任务
          </Link>
        </div>
      </div>
      <div className="card card-hover divide-y divide-border">
        {rows.length === 0 && <div className="p-8 text-center text-muted-foreground text-sm">暂无任务 · 请先在「提交入口」创建</div>}
        {rowsF.map(t => (
          <Link key={t.id} to={`/sy/tasks/${t.id}`} className="flex items-center justify-between px-5 py-4 hover:bg-secondary/50 transition">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <span className="font-medium">bot {t.bot_id}</span>
                <Status t={t} />
                {t.call_count > 0 && <span className="text-xs text-muted-foreground mono">{t.call_count.toLocaleString()} 通</span>}
              </div>
              <div className="text-xs text-muted-foreground mt-1 mono truncate">
                {t.id} · {t.stage_detail || STAGE_LABEL[t.stage] || ''} {t.error ? `· ${t.error.slice(0, 60)}` : ''}
              </div>
            </div>
            <div className="text-xs text-muted-foreground shrink-0">{fmtTime(t.created_at, false)}</div>
          </Link>
        ))}
      </div>
    </div>
  )
}

export function SyTaskDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const [t, setT] = useState(null)
  const [busy, setBusy] = useState(false)
  const load = () => apiFetch(`/api/sy/tasks/${id}`).then(r => r.json()).then(setT).catch(() => { })
  useEffect(() => {
    load()
    const timer = setInterval(load, 2500)
    return () => clearInterval(timer)
  }, [id])
  if (!t) return <div className="p-8 text-muted-foreground">加载中…</div>
  const result = t.result
  const taskParams = (() => { try { return JSON.parse(t.params || '{}'); } catch { return {}; } })()
  const running = t.status === 'running' || t.status === 'queued'
  const stageOrder = ['import', 'bundle', 'engine', 'audit', 'fix', 'deliver']
  const curStage = stageOrder.indexOf(t.stage)

  return (
    <div className="p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button onClick={() => nav('/sy/tasks')} className="rounded-lg border border-border p-2 hover:bg-secondary"><ArrowLeft size={16} /></button>
          <div className="page-header">
            <h1>任务 {t.id}</h1>
            <div className="text-sm text-muted-foreground mono">
              bot {t.bot_id}{result?.botName ? ` · ${result.botName}` : ''}{t.call_count ? ` · ${t.call_count.toLocaleString()} 通通话` : ''}
            </div>
          </div>
        </div>
        <Status t={t} />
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
        <div className="grid grid-cols-3 lg:grid-cols-6 gap-2 pt-1">
          {stageOrder.map((s, i) => (
            <div key={s} className={`rounded-lg border px-2 py-1.5 text-xs text-center
              ${i < curStage || t.status === 'done' ? 'border-success/40 bg-success-weak text-success-strong'
                : i === curStage && running ? 'border-info/40 bg-info-weak text-info-strong'
                  : t.status === 'failed' && i === curStage ? 'border-destructive/40 bg-destructive-weak text-destructive-strong'
                    : 'border-border text-muted-foreground'}`}>
              {STAGE_LABEL[s]}
            </div>
          ))}
        </div>
        {t.log?.length > 0 && (
          <div className="rounded-lg bg-muted/60 p-3 font-mono text-xs text-muted-foreground max-h-44 overflow-auto space-y-0.5">
            {t.log.map((l, i) => <div key={i}>{l}</div>)}
          </div>
        )}
        {t.status === 'failed' && (
          <div className="rounded-lg border border-destructive/40 bg-destructive-weak p-3 text-sm text-destructive-strong flex items-start justify-between gap-3">
            <span className="break-all">{t.error}</span>
            <button
              onClick={async e => {
                e.currentTarget.disabled = true
                await apiFetch(`/api/sy/tasks/${t.id}/rerun`, { method: 'POST' })
                setTimeout(() => load(), 1200)
              }}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-destructive/50 px-3 py-1.5 text-xs hover:bg-destructive/10">
              <RotateCcw size={13} /> 重跑任务
            </button>
          </div>
        )}
      </div>

      {/* 巡检结论 KPI */}
      {result?.stat && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            ['通话记录', result.stat.calls?.toLocaleString()],
            ['可判定用户段', result.stat.judged?.toLocaleString()],
            ['走向正确率', `${(100 * (result.stat.ok + result.stat.okDefault + result.stat.okSemantic + result.stat.okInternalSeq) / Math.max(1, result.stat.judged)).toFixed(1)}%`],
            ['采纳正则改动', `${result.keptChanges} 条`],
            ['分支命中错误', result.stat.errWrong?.toLocaleString()],
            ['走默认未命中', result.stat.errDefault?.toLocaleString()],
            ['未命中(可补)', result.stat.noBranchHit?.toLocaleString()],
            ['badcase 簇', result.clusters],
          ].map(([k, v]) => (
            <div key={k} className="card p-4">
              <div className="text-xs text-muted-foreground">{k}</div>
              <div className="text-lg font-semibold mt-1 mono">{v}</div>
            </div>
          ))}
        </div>
      )}

      {/* 四件套交付 */}
      {t.status === 'done' && result?.deliverables && (
        <div className="card p-5 space-y-3 shadow-sm">
          <div className="font-medium">交付清单（四件套）</div>
          <div className="grid gap-3 sm:grid-cols-2">
            {DELIV.map(([key, name, Icon, desc]) => {
              const file = key === 'bundle'
                ? (taskParams?.syncState?.bundle?.zip ? 'synced' : null)
                : result.deliverables[key]
              const href = key === 'bundle'
                ? appPath(`/api/sy/tasks/${t.id}/optimized-bundle`)
                : appPath(`/api/sy/tasks/${t.id}/deliverables/${key}`)
              return (
                <a key={key} href={href}
                  className={`flex items-start gap-3 rounded-xl border p-4 transition ${file ? 'border-border hover:bg-secondary/50' : 'border-border opacity-50 pointer-events-none'}`}>
                  <Icon size={20} className="mt-0.5 text-primary shrink-0" />
                  <div className="min-w-0">
                    <div className="text-sm font-medium flex items-center gap-2">
                      {name} <Download size={13} className="text-muted-foreground" />
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">{desc}</div>
                    {file && <div className="text-xs text-muted-foreground mt-1 mono truncate">{file.split('/').pop()}</div>}
                  </div>
                </a>
              )
            })}
          </div>
        </div>
      )}

      {/* 正则改动写回（授权操作） */}
      {t.status === 'done' && result?.keptChanges > 0 && (
        <SyncCard t={t} result={result} params={(() => { try { return JSON.parse(t.params || '{}'); } catch { return {}; } })()} />
      )}

    </div>
  )
}

// 写回卡片：按任务来源展示对应模式（上传包→写回话术包+下载；botId→写入平台）
function SyncCard({ t, result, params }) {
  const isUpload = params?.bundleSource === 'upload'
  const syncState = params?.syncState || {}
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [plat, setPlat] = useState(null)     // 平台写回结果
  const [bund, setBund] = useState(null)     // 包写回结果
  const [confirming, setConfirming] = useState('')   // 'platform' | 'bundle' | ''
  const pollRef = useRef(null)

  // 平台写回为异步：提交后轮询
  useEffect(() => () => clearInterval(pollRef.current), [])
  const poll = () => {
    clearInterval(pollRef.current)
    pollRef.current = setInterval(() => {
      apiFetch(`/api/sy/tasks/${t.id}/sync-platform`).then(r => r.json()).then(j => {
        if (j.status && j.status !== 'running') {
          clearInterval(pollRef.current)
          setPlat(j)
          setBusy('')
        }
      }).catch(() => { })
    }, 2000)
  }

  const doSync = async (target, dryRun = false) => {
    setBusy(target); setMsg('')
    try {
      if (target === 'platform') {
        const r = await apiFetch(`/api/sy/tasks/${t.id}/sync-platform`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dryRun }),
        })
        const d = await r.json()
        if (!r.ok) throw new Error(d.error || '提交失败')
        poll()
      } else {
        const r = await apiFetch(`/api/sy/tasks/${t.id}/sync`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'bundle' }),
        })
        const d = await r.json()
        if (!r.ok) throw new Error(d.error || '写回失败')
        setBund(d)
        setBusy('')
      }
    } catch (e) { setMsg(e.message); setBusy('') }
  }

  return (
    <div className="card p-5 space-y-4 shadow-sm">
      <div className="flex items-center gap-2 font-medium">
        <PackageCheck size={16} className="text-primary" /> 正则改动写回（{isUpload ? '话术包模式' : '平台模式'}）
        <span className="inline-flex items-center gap-1 rounded-full bg-warning-weak text-warning-strong px-2 py-0.5 text-xs">
          <ShieldAlert size={11} /> 授权操作
        </span>
      </div>
      <p className="text-xs text-muted-foreground leading-relaxed">
        将回归验证通过（误翻转=0）的 {result?.keptChanges || ''} 条正则改动，按「keyword + answerKeywordDef 双字段、元素级替换/追加」写入
        {isUpload
          ? '本地话术包副本，并重新打包供下载导入平台。'
          : '平台线上话术（dev 环境）：写前自动备份原树到 sync-backup/，写后回读元素级比对验证。'}
      </p>

      {isUpload ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {confirming !== 'bundle' ? (
              <button onClick={() => setConfirming('bundle')} disabled={!!busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50">
                {busy === 'bundle' ? <Loader2 size={14} className="animate-spin" /> : <UploadCloud size={14} />}
                写回话术包并打包
              </button>
            ) : (
              <>
                <button onClick={() => { setConfirming(''); doSync('bundle') }} disabled={!!busy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-destructive px-4 py-2 text-sm text-destructive-foreground hover:opacity-90 disabled:opacity-50">
                  确认写回
                </button>
                <button onClick={() => setConfirming('')} className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-secondary">取消</button>
              </>
            )}
            {syncState.bundle?.zip && (
              <a href={appPath(`/api/sy/tasks/${t.id}/optimized-bundle`)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-success/40 bg-success-weak px-4 py-2 text-sm text-success-strong hover:opacity-90">
                <Download size={14} /> 下载优化后话术包
              </a>
            )}
          </div>
          {syncState.bundle && (
            <div className="text-xs text-muted-foreground">
              上次写回：{syncState.bundle.at ? new Date(syncState.bundle.at).toLocaleString() : ''} · 成功 {syncState.bundle.ok}/{syncState.bundle.total} 处 · 包：{syncState.bundle.zip}
            </div>
          )}
          {bund && (
            <div className="rounded-lg border p-3 space-y-1.5 bg-muted/40">
              <div className="text-sm font-medium">写回结果：成功 {bund.summary.ok}/{bund.summary.total} 处 · 包已生成 {bund.zip}</div>
              <div className="max-h-40 overflow-auto space-y-1 font-mono text-xs">
                {bund.results.map((r, i) => (
                  <div key={i} className={r.ok ? 'text-success-strong' : 'text-warning-strong'}>
                    {r.ok ? '✓' : '⚠'} [{r.bot}/{r.env}] {r.node}·{r.branch}：{r.msg}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {confirming !== 'platform' ? (
              <>
                <button onClick={() => setConfirming('platform')} disabled={!!busy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50">
                  {busy === 'platform' ? <Loader2 size={14} className="animate-spin" /> : <UploadCloud size={14} />}
                  写入平台（dev 环境）
                </button>
                <button onClick={() => doSync('platform', true)} disabled={!!busy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-4 py-2 text-sm hover:bg-secondary disabled:opacity-50">
                  <Info size={14} /> 先预检（不写入）
                </button>
              </>
            ) : (
              <>
                <button onClick={() => { setConfirming(''); doSync('platform') }} disabled={!!busy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-destructive px-4 py-2 text-sm text-destructive-foreground hover:opacity-90 disabled:opacity-50">
                  确认写入
                </button>
                <button onClick={() => setConfirming('')} className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-secondary">取消</button>
              </>
            )}
          </div>
          <div className="text-xs text-muted-foreground flex items-start gap-1.5">
            <Info size={12} className="mt-0.5 shrink-0" />
            需本机 Chrome（CDP 9222）已登录 sh.planet.byai.com；写入仅 dev 环境，发布前请人工核对；原树自动备份在 sync-backup/。
          </div>
          {plat && (
            <div className="rounded-lg border p-3 space-y-1.5 bg-muted/40">
              {plat.status === 'running' ? (
                <div className="text-sm flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> 平台写入中…</div>
              ) : plat.error ? (
                <div className="text-sm text-destructive-strong">写回失败：{plat.error}</div>
              ) : (
                <>
                  <div className="text-sm font-medium">
                    写入结果：成功 {plat.summary?.ok ?? 0}/{plat.summary?.total ?? plat.results?.length ?? 0} 处
                  </div>
                  <div className="max-h-40 overflow-auto space-y-1 font-mono text-xs">
                    {(plat.results || []).map((r, i) => (
                      <div key={i} className={r.ok ? 'text-success-strong' : 'text-warning-strong'}>
                        {r.ok ? '✓' : '⚠'} [{r.node}·{r.branch}] {r.kind === 'modify' ? '替换' : '追加'}：{r.msg}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {msg && <div className="rounded-lg border border-destructive/40 bg-destructive-weak p-3 text-sm text-destructive-strong">{msg}</div>}
    </div>
  )
}

