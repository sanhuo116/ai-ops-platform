import React, { useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Upload, X, Loader2, ArrowRight } from 'lucide-react'
import { apiFetch } from '../platform.js'
import { XJ_TEMPLATES } from '../xjReportSpec.js'

const SCENES = [['inbound', '呼入巡检'], ['outbound', '外呼巡检'], ['text', '文本巡检']]
const defaultTemplate = scene => Object.keys(XJ_TEMPLATES).find(id => XJ_TEMPLATES[id].scene === scene) || ''
const inputClass = 'mt-2 w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring'

export default function XjSubmit() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const initialScene = SCENES.some(([key]) => key === params.get('scene')) ? params.get('scene') : ''
  const [scene, setScene] = useState(initialScene)
  const [templateId, setTemplateId] = useState(defaultTemplate(initialScene))
  const [source, setSource] = useState('auto')
  const [tenant, setTenant] = useState('')
  const [tenantId, setTenantId] = useState('')
  const [botId, setBotId] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [remarks, setRemarks] = useState('')
  const [metricsJson, setMetricsJson] = useState('')
  const [files, setFiles] = useState([])
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const fileRef = useRef(null)
  const voice = scene === 'inbound' || scene === 'outbound'
  const tpl = XJ_TEMPLATES[templateId]
  const hangzhou = templateId === 'hangzhou-shebao'
  const showUpload = scene && (!voice || source === 'upload')
  const accept = voice ? '.xlsx,.csv' : hangzhou ? '.docx,.png,.jpg,.jpeg' : '.json,.png,.jpg,.jpeg'

  const chooseScene = value => {
    setScene(value); setTemplateId(defaultTemplate(value)); setFiles([]); setMetricsJson(''); setError('')
  }
  const addFiles = list => setFiles(prev => {
    const seen = new Set(prev.map(f => `${f.name}-${f.size}`))
    const next = [...prev, ...Array.from(list || []).filter(f => !seen.has(`${f.name}-${f.size}`))]
    return voice ? next.slice(-1) : next
  })
  const submit = async e => {
    e.preventDefault()
    if (submitting) return
    setError('')
    if (!tpl || tpl.scene !== scene) return setError('请选择巡检场景和模板')
    if (!start || !end || start > end) return setError('请选择正确的报告起止日期')
    if (voice && source === 'auto' && !/^[1-9]\d*$/.test(tenantId.trim())) return setError('请填写数字租户ID，例如 67966')
    if (voice && botId && !/^[1-9]\d*$/.test(botId.trim())) return setError('Bot ID须为数字，例如 6090720')
    if (voice && source === 'upload' && !files.length) return setError('请上传一份通话记录（Excel或CSV）')
    if (!voice && !tenant.trim()) return setError('请填写客户或项目名称')
    if (!voice) {
      if (metricsJson.trim()) { try { JSON.parse(metricsJson) } catch { return setError('指标数据不是有效JSON，请检查括号、逗号和引号') } }
      if (hangzhou && (!metricsJson.trim() || !files.some(f => /\.docx$/i.test(f.name)) || files.filter(f => /\.(png|jpe?g)$/i.test(f.name)).length !== 7)) return setError('杭州社保需要指标JSON、上月报告Word和7张图表截图')
      if (!hangzhou && !metricsJson.trim() && !files.some(f => /\.json$/i.test(f.name))) return setError('请填写指标JSON，或上传指标JSON文件')
    }
    const payload = {
      tenant: tenant.trim() || (tenantId.trim() ? `租户${tenantId.trim()}` : tpl.taskName),
      scenario: SCENES.find(([key]) => key === scene)?.[1], templateId, template: tpl.name,
      taskName: tpl.taskName, periodStart: start, periodEnd: end,
      tenantId: voice && source === 'auto' ? tenantId.trim() : '',
      table: voice ? scene : undefined, botId: voice ? botId.trim() : '',
      remarks: remarks.trim(), metricsJson: !voice ? metricsJson.trim() || undefined : undefined,
    }
    const fd = new FormData()
    fd.append('payload', JSON.stringify(payload))
    if (showUpload) files.forEach(f => fd.append('files', f))
    setSubmitting(true)
    try {
      const res = await apiFetch('/api/xj/requests', { method: 'POST', body: fd })
      const data = await res.json()
      if (!res.ok) throw Error(data.error || '提交失败，请重试')
      navigate(`/xj/reports?task=${encodeURIComponent(data.id)}`)
    } catch (err) { setError(err.message) }
    finally { setSubmitting(false) }
  }
  return (
    <div className="max-w-3xl mx-auto px-5 py-8 space-y-6">
      <div className="page-header"><h1>新建巡检报告</h1></div>
      <form onSubmit={submit} className="card p-5 sm:p-6 space-y-6">
        <fieldset>
          <legend className="text-sm font-medium mb-3">巡检场景 <span className="text-destructive">*</span></legend>
          <div className="grid grid-cols-3 gap-2">
            {SCENES.map(([key, label]) => <label key={key} className={`cursor-pointer rounded-xl border px-3 py-4 text-center text-sm font-medium ${scene === key ? 'border-primary bg-accent text-primary ring-1 ring-primary' : 'border-border hover:bg-secondary/50'}`}>
              <input type="radio" name="scene" value={key} checked={scene === key} onChange={() => chooseScene(key)} required className="sr-only" />{label}
            </label>)}
          </div>
        </fieldset>
        {scene && <>
          {Object.values(XJ_TEMPLATES).filter(t => t.scene === scene).length > 1 && <label className="block text-sm font-medium">报告模板
            <select value={templateId} onChange={e => { setTemplateId(e.target.value); setFiles([]); setMetricsJson(''); setError('') }} className={inputClass}>
              {Object.entries(XJ_TEMPLATES).filter(([, t]) => t.scene === scene).map(([id, t]) => <option key={id} value={id}>{t.name}</option>)}
            </select>
          </label>}
          <fieldset><legend className="text-sm font-medium mb-2">报告周期 <span className="text-destructive">*</span></legend>
            <div className="flex items-center gap-3">
              <input aria-label="开始日期" type="date" required value={start} max={end || undefined} onChange={e => setStart(e.target.value)} className={inputClass + ' min-w-0 !mt-0'} />
              <span className="text-muted-foreground text-sm">至</span>
              <input aria-label="结束日期" type="date" required value={end} min={start || undefined} onChange={e => setEnd(e.target.value)} className={inputClass + ' min-w-0 !mt-0'} />
            </div>
          </fieldset>
          {voice ? <>
            <fieldset><legend className="text-sm font-medium mb-2">数据来源</legend>
              <div className="flex gap-5 text-sm">{[['auto', '自动取数'], ['upload', '上传通话记录']].map(([key, label]) => <label key={key} className="flex items-center gap-2 cursor-pointer"><input type="radio" name="source" checked={source === key} onChange={() => { setSource(key); setError('') }} />{label}</label>)}</div>
            </fieldset>
            <div className={`grid gap-4 ${source === 'auto' ? 'sm:grid-cols-2' : ''}`}>
              {source === 'auto' && <label className="block text-sm font-medium">租户ID <span className="text-destructive">*</span>
                <input required inputMode="numeric" pattern="[1-9][0-9]*" value={tenantId} onChange={e => setTenantId(e.target.value)} placeholder="例如 67966" className={inputClass} />
              </label>}
              <label className="block text-sm font-medium">Bot ID（选填）
                <input inputMode="numeric" pattern="[1-9][0-9]*" value={botId} onChange={e => setBotId(e.target.value)} placeholder="留空巡检整个租户" className={inputClass} />
              </label>
            </div>
          </> : <>
            <label className="block text-sm font-medium">客户 / 项目名称 <span className="text-destructive">*</span><input required value={tenant} onChange={e => setTenant(e.target.value)} className={inputClass} /></label>
            <label className="block text-sm font-medium">指标数据（JSON）<textarea value={metricsJson} onChange={e => setMetricsJson(e.target.value)} rows={6} placeholder="填写指标JSON，或上传JSON文件" className={inputClass + ' font-mono'} /></label>
          </>}
          {showUpload && <div>
            <div className="text-sm font-medium mb-2">{voice ? '通话记录' : hangzhou ? '上月报告Word + 7张图表' : '指标JSON / 案例截图（可选）'}</div>
            <button type="button" onClick={() => fileRef.current?.click()} className="w-full rounded-xl border border-dashed border-border bg-secondary/30 p-6 text-sm hover:border-primary"><Upload size={22} className="mx-auto mb-2 text-muted-foreground" />选择文件{voice && <span className="block mt-1 text-xs text-muted-foreground">Excel / CSV</span>}</button>
            <input ref={fileRef} type="file" accept={accept} multiple={!voice} hidden onChange={e => { addFiles(e.target.files); e.target.value = '' }} />
            {files.map((f, i) => <div key={`${f.name}-${i}`} className="mt-2 flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm"><span className="flex-1 truncate">{f.name}</span><button type="button" aria-label={`移除${f.name}`} onClick={() => setFiles(prev => prev.filter((_, j) => j !== i))}><X size={15} /></button></div>)}
          </div>}
          <details className="text-sm"><summary className="cursor-pointer text-muted-foreground">更多选项</summary><div className="mt-3 space-y-4">
            {voice && <label className="block">客户 / 项目名称（选填）<input value={tenant} onChange={e => setTenant(e.target.value)} placeholder="用于报告标题" className={inputClass} /></label>}
            <label className="block">补充要求（选填）<textarea value={remarks} maxLength={500} onChange={e => setRemarks(e.target.value)} rows={3} className={inputClass} /></label>
          </div></details>
        </>}
        {error && <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}
        <div className="flex justify-end border-t border-border pt-4"><button type="submit" disabled={submitting || !scene} className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-50">{submitting ? <><Loader2 size={16} className="animate-spin" />提交中…</> : <>生成报告<ArrowRight size={16} /></>}</button></div>
      </form>
    </div>
  )
}
