// DemoNew.jsx —— Agent-demo 生成 · 任务提交
// 用户提交：租户名称 + 资料文件 + 需求备注 → 复制模板 bot 到该租户并按 creat-prompt 写入提示词
import { apiFetch, appPath } from '../platform.js'
import React, { useState, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { Upload, Loader2, X, FileText, Sparkles, AlertCircle } from 'lucide-react'

export default function DemoNew() {
  const nav = useNavigate()
  const [tenantName, setTenantName] = useState('')
  const [needNote, setNeedNote] = useState('')
  const [files, setFiles] = useState([])
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [err, setErr] = useState('')
  const [drag, setDrag] = useState(false)
  const inputRef = useRef(null)

  const pick = () => inputRef.current?.click()

  const uploadFiles = async (list) => {
    if (!list?.length) return
    setUploading(true); setErr('')
    try {
      const fd = new FormData()
      for (const f of list) fd.append('files', f)
      const r = await apiFetch('/api/demo/upload', { method: 'POST', body: fd })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || '上传失败')
      setFiles(prev => [...prev, ...(d.files || [])])
    } catch (e) { setErr(e.message) } finally { setUploading(false) }
  }

  const onDrop = e => {
    e.preventDefault(); setDrag(false)
    uploadFiles([...e.dataTransfer.files])
  }

  const submit = async e => {
    e.preventDefault()
    setErr('')
    if (!tenantName.trim()) { setErr('请填写租户名称'); return }
    if (!files.length && !needNote.trim()) { setErr('请上传资料文件，或填写需求备注'); return }
    setBusy(true)
    try {
      const r = await apiFetch('/api/demo/tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantName: tenantName.trim(), needNote, files }),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || '创建失败')
      nav(`/demo/tasks`)
    } catch (e2) { setErr(e2.message) } finally { setBusy(false) }
  }

  return (
    <div className="p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <div className="page-header">
        <div className="eyebrow">AI Production · Agent Demo</div>
        <h1>Agent-demo 生成</h1>
        <p className="sub">
          提交租户名称、客户资料与需求备注，平台自动把模板 Agent 复制到该租户并按话术资料生成对话流提示词，产出可直接演示的 bot
        </p>
      </div>

      <form onSubmit={submit} className="card p-6 space-y-5">
        <div>
          <label className="block text-sm font-medium mb-2">租户名称 / 租户ID <span className="text-destructive">*</span></label>
          <input value={tenantName} onChange={e => setTenantName(e.target.value)}
            placeholder="例如：67966，或公安saas测试账号（67966），也可只填名称"
            className="w-full rounded-lg border border-input bg-card px-3 py-2 text-sm" />
          <div className="text-xs text-muted-foreground mt-1.5">
            支持名称、ID或名称（ID）；有ID时按ID核对。可在 <a href="https://sh.planet.byai.com/byplanet/customer/manage" target="_blank" rel="noreferrer" className="underline">客户中心</a> 查看，重名时请填写ID。
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium mb-2">资料文件</label>
          <div
            onDragOver={e => { e.preventDefault(); setDrag(true) }}
            onDragLeave={() => setDrag(false)}
            onDrop={onDrop}
            onClick={pick}
            className={`rounded-xl border-2 border-dashed p-8 text-center cursor-pointer transition
              ${drag ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/50 hover:bg-secondary/30'}`}>
            {uploading ? (
              <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                <Loader2 size={22} className="animate-spin" /> 上传中…
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <Upload size={22} className="text-muted-foreground" />
                <div className="text-sm">拖拽文件到此处，或点击选择</div>
                <div className="text-xs text-muted-foreground">支持 XMind 决策树 / Word / Excel / txt / md / json，单个 ≤20MB，最多 10 个</div>
              </div>
            )}
          </div>
          <input ref={inputRef} type="file" multiple hidden
            accept=".xmind,.docx,.xlsx,.xls,.csv,.txt,.md,.json"
            onChange={e => { uploadFiles([...e.target.files]); e.target.value = '' }} />

          {files.length > 0 && (
            <div className="mt-3 space-y-2">
              {files.map((f, i) => (
                <div key={i} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
                  <FileText size={14} className="text-muted-foreground shrink-0" />
                  <span className="truncate flex-1">{f.name}</span>
                  <span className="text-xs text-muted-foreground mono">{(f.size / 1024).toFixed(0)} KB</span>
                  <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))}
                    className="text-muted-foreground hover:text-destructive"><X size={14} /></button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium mb-2">需求备注</label>
          <textarea value={needNote} onChange={e => setNeedNote(e.target.value)} rows={4}
            placeholder="补充说明：业务场景、通话目标、必须遵守的口径或禁止事项等（可留空，若有资料文件）"
            className="w-full rounded-lg border border-input bg-card px-3 py-2 text-sm resize-y" />
        </div>

        {err && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive-weak p-3 text-sm text-destructive-strong">
            <AlertCircle size={15} className="mt-0.5 shrink-0" /> {err}
          </div>
        )}

        <div className="flex items-center justify-between pt-1">
          <div className="text-xs text-muted-foreground">
            执行链路：解析租户 → 复制模板 Agent → 解析资料 → 生成提示词 → 写入 Agent → 终检
          </div>
          <button type="submit" disabled={busy || uploading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-sm hover:opacity-90 disabled:opacity-50">
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
            提交生成任务
          </button>
        </div>
      </form>

      <div className="text-center">
        <a href={appPath('/demo/tasks')} className="text-sm text-accent-foreground hover:underline">查看任务库 →</a>
      </div>
    </div>
  )
}
