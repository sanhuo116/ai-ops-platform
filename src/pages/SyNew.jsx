import { apiFetch, appPath } from '../platform.js'
// SyNew.jsx —— 私有化规则版话术优化 · 任务提交入口
// 通话记录导入（zip/xlsx/csv/jsonl）+ botId 或 话术包（二选一）→ 任务执行（阶段+进度实时展示）
import { useState, useRef } from 'react'
import { Upload, Play, Loader2, CheckCircle2, AlertCircle, Phone, Bot, FileArchive, Package, X } from 'lucide-react'

const STAGES = [
  ['import', '通话记录导入'],
  ['bundle', '话术包导出（CDP）'],
  ['engine', '引擎构建'],
  ['audit', '全量巡检'],
  ['fix', '正则优化回归'],
  ['deliver', '四件套交付'],
]

export default function SyNew() {
  const [file, setFile] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [upload, setUpload] = useState(null)   // {uploadId, calls, turns, name}
  const [mode, setMode] = useState('bot')          // 'bot' | 'bundle'
  const [botId, setBotId] = useState('')
  const [bundleFile, setBundleFile] = useState(null)
  const [bundleUploading, setBundleUploading] = useState(false)
  const [bundle, setBundle] = useState(null)       // {bundleId, name, bots, botId}
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [taskId, setTaskId] = useState('')
  const fileRef = useRef(null)
  const bundleRef = useRef(null)

  const pickFile = f => {
    setError('')
    setUpload(null)
    setFile(f)
    if (f) doUpload(f)   // 选完即自动上传，避免漏点「上传并解析」导致开始按钮一直置灰
  }

  const doUpload = async (fArg) => {
    const f = fArg || file
    if (!f) return
    setUploading(true); setError('')
    try {
      const fd = new FormData()
      fd.append('file', f)
      const r = await apiFetch('/api/sy/upload', { method: 'POST', body: fd })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || '上传失败')
      // 上传即返回（只落盘原始文件）；解析在任务「通话记录导入」阶段进行，进度见执行结果页
      setUpload({ uploadId: d.uploadId, status: 'received', calls: 0, name: f.name })
    } catch (e) { setError(e.message); setUpload(null) }
    setUploading(false)
  }

  const doBundleUpload = async f => {
    if (!f) return
    setBundleFile(f); setBundleUploading(true); setError(''); setBundle(null)
    try {
      const fd = new FormData()
      fd.append('file', f)
      const r = await apiFetch('/api/sy/bundle', { method: 'POST', body: fd })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || '话术包上传失败')
      setBundle(d)
    } catch (e) { setError(e.message); setBundleFile(null) }
    setBundleUploading(false)
  }

  // 二选一：botId 模式需填 ID；话术包模式需上传成功
  const canSubmit = !!upload && (mode === 'bot' ? !!botId : !!bundle?.bundleId)

  const submit = async () => {
    if (!canSubmit) return
    setSubmitting(true); setError('')
    try {
      const payload = mode === 'bot'
        ? { botId, uploadId: upload.uploadId, uploadName: upload.name }
        : { bundleId: bundle.bundleId, botId: bundle.botId, uploadId: upload.uploadId, uploadName: upload.name }
      const r = await apiFetch('/api/sy/tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || '提交失败')
      setTaskId(d.id)
    } catch (e) { setError(e.message) }
    setSubmitting(false)
  }

  return (
    <div className="p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <div className="page-header">
        <div className="eyebrow">Private Rule Optimizer</div>
        <h1>私有化规则版话术优化 · 任务提交</h1>
        <p className="sub">上传通话记录（zip/xlsx/jsonl）+ 话术来源（botId 在线导出 或 直接上传话术包，二选一）：自动完成 引擎构建 → 全量巡检 → 正则优化回归 → 四件套交付</p>
      </div>

      {taskId ? (
        <div className="card card-hover p-5 space-y-3">
          <div className="flex items-center gap-2 text-success">
            <CheckCircle2 size={18} />
            <span className="font-medium">任务已创建：{taskId}</span>
          </div>
          <p className="text-sm text-muted-foreground">执行进度请前往「执行结果」查看该任务详情。</p>
          <a href={appPath('/sy/tasks')} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground hover:opacity-90">
            前往执行结果 →
          </a>
        </div>
      ) : (
        <>
          {/* 通话记录导入 */}
          <div className="card p-5 space-y-4">
            <div className="flex items-center gap-2 font-medium">
              <Phone size={16} className="text-primary" /> 第一步：通话记录导入
            </div>
            <div
              onClick={() => fileRef.current?.click()}
              className="border-2 border-dashed border-border rounded-xl p-8 text-center cursor-pointer hover:bg-secondary/50 transition"
            >
              <input ref={fileRef} type="file" className="hidden" accept=".zip,.xlsx,.csv,.jsonl"
                onChange={e => pickFile(e.target.files?.[0])} />
              <FileArchive size={28} className="mx-auto text-muted-foreground mb-2" />
              {file ? (
                <div>
                  <div className="text-sm font-medium">{file.name}</div>
                  <div className="text-xs text-muted-foreground mt-1">{(file.size / 1048576).toFixed(1)} MB · 点击可重新选择</div>
                </div>
              ) : (
                <div>
                  <div className="text-sm text-muted-foreground">点击选择文件：zip / xlsx / csv / jsonl</div>
                  <div className="text-xs text-muted-foreground mt-1">百应线索导出格式（含「通话详情」列：AI:/ME: 逐轮）</div>
                </div>
              )}
            </div>
            {file && !upload && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {uploading ? (
                  <><Loader2 size={13} className="animate-spin" /> 正在接收文件…</>
                ) : (
                  <>
                    <button onClick={() => doUpload()} className="underline hover:text-foreground">重新上传</button>
                    <span>· 选完文件会自动上传，无需手动操作</span>
                  </>
                )}
              </div>
            )}
            {upload && (
              <div className="flex items-center gap-2 text-sm text-success">
                <CheckCircle2 size={15} />
                已接收：{upload.name}（{((file?.size || 0) / 1048576).toFixed(1)} MB）· 解析在任务「通话记录导入」阶段执行
              </div>
            )}
          </div>

          {/* 第二步：botId / 话术包 二选一 */}
          <div className="card p-5 space-y-4">
            <div className="flex items-center gap-2 font-medium">
              <Bot size={16} className="text-primary" /> 第二步：话术来源（botId 或 话术包，二选一）
            </div>
            <div className="flex gap-2">
              <button onClick={() => setMode('bot')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm border transition ${mode === 'bot' ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-muted-foreground hover:bg-secondary/50'}`}>
                <Bot size={14} /> 填 botId
              </button>
              <button onClick={() => setMode('bundle')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm border transition ${mode === 'bundle' ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-muted-foreground hover:bg-secondary/50'}`}>
                <Package size={14} /> 上传话术包
              </button>
            </div>

            {mode === 'bot' ? (
              <div className="space-y-2">
                <input value={botId} onChange={e => setBotId(e.target.value.replace(/\D/g, ''))}
                  placeholder="如 2927710（规则版话术 bot）"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2.5 text-sm mono focus:outline-none focus:ring-2 focus:ring-primary/30" />
                <div className="text-xs text-muted-foreground">
                  话术包导出：本机 Chrome（CDP 9222）已登录的 sh.planet.byai.com 页签在线导出
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div onClick={() => bundleRef.current?.click()}
                  className="border-2 border-dashed border-border rounded-xl p-6 text-center cursor-pointer hover:bg-secondary/50 transition">
                  <input ref={bundleRef} type="file" className="hidden" accept=".zip"
                    onChange={e => doBundleUpload(e.target.files?.[0])} />
                  {bundleUploading ? (
                    <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 size={20} className="animate-spin" /> 识别话术包内 bot…
                    </div>
                  ) : bundle ? (
                    <div className="text-sm space-y-1">
                      <div className="flex items-center justify-center gap-2">
                        <CheckCircle2 size={16} className="text-success" />
                        <span className="font-medium">{bundle.name}</span>
                        <span className="text-muted-foreground">· 包内 {bundle.bots.length} 个 bot{bundle.kind === 'native' ? '（平台原生导出包）' : ''}</span>
                        <button onClick={e => { e.stopPropagation(); setBundle(null); setBundleFile(null); if (bundleRef.current) bundleRef.current.value = '' }}
                          className="text-muted-foreground hover:text-destructive"><X size={14} /></button>
                      </div>
                      {bundle.botNames?.length > 1 ? (
                        <div className="text-xs text-muted-foreground max-h-20 overflow-auto">
                          {bundle.botNames.map(b => (
                            <div key={b.id} className="flex justify-between gap-3 px-4">
                              <span className="mono">{b.id}</span>
                              <span className="truncate">{b.name || '（未命名）'}</span>
                              {b.nodesWithKeyword === 0 && <span className="text-warning-strong shrink-0">无分支词</span>}
                            </div>
                          ))}
                        </div>
                      ) : bundle.botNames?.[0]?.nodesWithKeyword === 0 ? (
                        <div className="text-xs text-warning-strong px-4">
                          ⚠ 该包导出的 {bundle.botNames[0].decisionNodes} 个节点均无分支词（多为通知/告知型话术，无可巡检的正则分支），建任务后巡检结果为空。
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div>
                      <div className="text-sm text-muted-foreground">点击选择话术包 zip（由 huashubao 技能 / 平台导出）</div>
                      <div className="text-xs text-muted-foreground mt-1">自动识别包内 botId，跳过 CDP 在线导出</div>
                    </div>
                  )}
                </div>
                <div className="text-xs text-muted-foreground">
                  · 包内含多个 bot 时默认取第一个，其余 bot 可后续单独建任务
                </div>
              </div>
            )}

            <div className="text-xs text-muted-foreground">
              · 正则改动仅产出本地清单与建议，写入平台（updateTree）需另行明确授权
            </div>
            <button onClick={submit} disabled={!canSubmit || submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">
              {submitting ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
              开始任务
            </button>
            {!canSubmit && !submitting && (
              <div className="text-xs text-warning-strong">
                {!upload && '· 还差第一步：请选择通话记录文件（选完自动上传，等出现绿色「已接收」）'}
                {upload && mode === 'bundle' && !bundle && !bundleUploading && '· 还差第二步：请在上方上传话术包 zip'}
                {upload && mode === 'bundle' && bundleUploading && '· 话术包识别中，请稍候…'}
              </div>
            )}
          </div>
        </>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive-weak p-4 text-sm text-destructive-strong flex items-start gap-2">
          <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
        </div>
      )}
    </div>
  )
}
