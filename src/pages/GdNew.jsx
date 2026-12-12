import { apiFetch, appPath } from '../platform.js'
import React, { useState, useRef, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Loader2, CheckCircle2, AlertCircle, Play, Upload, X, FileText, Mic } from 'lucide-react'

// 工单提交：字段与必填规则严格对齐 wiki《工单中心》表单
// 话术制作：版本/引擎/接收人/要点交付要求/材料/租户id/期望交付日期必填（私有化租户默认公安saas；botid 非必填）
// 话术巡检 & 话术优化：指定接收人/租户id/周期/期望交付日期必填；优化另需 botid；语音场景需 saas|私有化 + agent|规则版

const TYPES = ['话术制作', '话术巡检', '话术优化']

const Field = ({ label, required, hint, children }) => (
  <div className="space-y-1.5">
    <label className="flex items-center gap-1 text-sm font-medium">
      {label}
      {required && <span className="text-destructive">*</span>}
      {hint && <span className="text-xs font-normal text-muted-foreground">（{hint}）</span>}
    </label>
    {children}
  </div>
)

const Select = ({ value, onChange, options, placeholder }) => (
  <select value={value} onChange={e => onChange(e.target.value)}
    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30">
    <option value="">{placeholder || '请选择'}</option>
    {options.map(o => <option key={o} value={o}>{o}</option>)}
  </select>
)

export default function GdNew() {
  const [params] = useSearchParams()
  const copyFrom = params.get('copyFrom') || ''
  const [repeat, setRepeat] = useState(null)
  const [copyLoading, setCopyLoading] = useState(!!copyFrom)
  const [copyError, setCopyError] = useState('')
  const [inheritedIndices, setInheritedIndices] = useState([])
  const [remarks, setRemarks] = useState('')
  const [title, setTitle] = useState('')
  const [tenantName, setTenantName] = useState('')
  const [type, setType] = useState('')
  const [media, setMedia] = useState('')
  const [version, setVersion] = useState('')
  const [engine, setEngine] = useState('')
  const [receiver, setReceiver] = useState('')
  const [requirements, setRequirements] = useState('')
  const [tenantId, setTenantId] = useState('')
  const [botId, setBotId] = useState('')
  const [period, setPeriod] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [files, setFiles] = useState([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)
  const fileRef = useRef(null)

  useEffect(() => {
    let active = true
    setDone(null); setError(''); setCopyError(''); setRepeat(null); setFiles([]); setInheritedIndices([])
    const setters = {title:setTitle,tenant_name:setTenantName,type:setType,media:setMedia,version:setVersion,engine:setEngine,receiver:setReceiver,requirements:setRequirements,tenant_id:setTenantId,bot_id:setBotId,period:setPeriod,due_date:setDueDate,remarks:setRemarks}
    for (const setter of Object.values(setters)) setter('')
    setCopyLoading(!!copyFrom)
    if (copyFrom) (async () => {
      try {
        const r = await apiFetch(`/api/gd/orders/${encodeURIComponent(copyFrom)}/repeat-template`)
        const data = await r.json()
        if (!r.ok) throw new Error(data.error || '原工单读取失败')
        if (!active) return
        for (const [key, setter] of Object.entries(setters)) setter(data.fields[key] || '')
        setRepeat(data); setInheritedIndices(data.attachments.filter(a => a.available).map(a => a.index))
      } catch (e) { if (active) setCopyError(e.message) }
      finally { if (active) setCopyLoading(false) }
    })()
    return () => { active = false }
  }, [copyFrom])

  const isMake = type === '话术制作'
  const isVoice = media === '语音'
  const needEngine = isMake || isVoice

  const submit = async () => {
    if (submitting || copyLoading || copyError) return
    setSubmitting(true); setError('')
    try {
      if (needEngine && !version) throw new Error('请选择版本（saas 或私有化）')
      if (needEngine && !engine) throw new Error('请选择引擎（agent 或规则版）')
      const fd = new FormData()
      fd.append('title', title || [media, type].filter(Boolean).join('-'))
      fd.append('tenant_name', tenantName)
      fd.append('type', type)
      if (media) fd.append('media', media)
      if (version) fd.append('version', version)
      if (engine) fd.append('engine', engine)
      fd.append('receiver', receiver)
      fd.append('requirements', requirements)
      fd.append('tenant_id', tenantId)
      fd.append('bot_id', botId)
      fd.append('period', period)
      fd.append('due_date', dueDate)
      fd.append('remarks', remarks)
      if (repeat) {
        fd.append('source_order_id', repeat.sourceOrderId)
        fd.append('source_attachment_indices', JSON.stringify(inheritedIndices))
        fd.append('source_attachment_version', repeat.attachmentVersion)
      }
      for (const f of files) fd.append('files', f)
      const r = await apiFetch('/api/gd/orders', { method: 'POST', body: fd })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || '提交失败')
      setDone(d)
    } catch (e) { setError(e.message) }
    setSubmitting(false)
  }

  if (done) {
    return (
      <div className="p-6 lg:p-8 max-w-3xl mx-auto space-y-4">
        <div className="card p-6 space-y-3">
          <div className="flex items-center gap-2 text-success font-medium">
            <CheckCircle2 size={20} /> 工单已提交：{done.order?.title || done.id}
          </div>
          <div className="text-sm text-muted-foreground">需求已保存，正在分析材料与操作范围。请进入工单详情核对方案、补齐信息并确认，随后正式下发接收人并执行自动化。</div>
          <a className="text-primary underline text-sm" href={appPath(`/gd/orders?order=${done.id}`)}>查看方案并确认 →</a>
          <div className="flex gap-2 pt-1">
            <a href={appPath('/gd/orders')} className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90">查看工单库</a>
            <a href={appPath(`/gd/new?copyFrom=${done.id}`)} className="rounded-lg border border-border px-4 py-2 text-sm hover:bg-secondary">再来一单</a>
          </div>
        </div>
      </div>
    )
  }

  if (copyLoading || copyError) return <div className="p-6 lg:p-8 max-w-3xl mx-auto space-y-4">
    <h1 className="text-xl font-semibold">再来一单</h1>
    {copyLoading ? <p role="status" className="flex items-center gap-2"><Loader2 size={16} className="animate-spin"/>正在复制工单需求与材料…</p> : <><p role="alert" className="text-destructive">{copyError}</p><a className="text-primary underline" href={appPath('/gd/orders')}>返回工单库重新选择</a></>}
  </div>

  return (
    <div className="p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <div className="page-header">
        <div className="eyebrow">Work Order</div>
        <h1>{repeat ? '再来一单' : '工单提交'}</h1>
        <p className="sub">提交后先理解需求、列出操作并检查材料；由提交人确认范围后，再通知接收人并启动自动化</p>
      </div>

      {repeat && <div className="card p-4 space-y-2 text-sm" role="status">
        <p>已复制工单 <a className="text-primary underline" href={appPath(`/gd/orders?order=${repeat.sourceOrderId}`)}>{repeat.sourceOrderId}</a> 的需求和可用附件，请修改后提交。</p>
        <p className="text-muted-foreground">新单由当前登录用户提交，重新分析操作清单，确认后下发。</p>
        {repeat.expiredDueDate && <p className="text-warning-strong">原交付日期 {repeat.expiredDueDate} 已过期，请选择新的期望交付日期。</p>}
      </div>}

      <div className="card p-5 space-y-5">
        <Field label="标题" required hint="工单名称，留空自动按「形态-类型」生成">
          <input value={title} onChange={e => setTitle(e.target.value)}
            placeholder="如 泸州挪车-催促车主挪车话术制作"
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
        </Field>

        <Field label="工单类型" required>
          <div className="flex gap-2">
            {TYPES.map(t => (
              <button key={t} onClick={() => setType(t)}
                className={`rounded-lg border px-4 py-2 text-sm transition ${type === t ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-muted-foreground hover:bg-secondary/50'}`}>
                {t}
              </button>
            ))}
          </div>
        </Field>

        {type && (
          <>
            <Field label="形态" required={!isMake}>
              <div className="flex gap-2">
                {['文本', '语音'].map(t => (
                  <button key={t} onClick={() => { setMedia(t); if (t === '文本') setReceiver('吉米'); }}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-4 py-2 text-sm transition ${media === t ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-muted-foreground hover:bg-secondary/50'}`}>
                    {t === '语音' ? <Mic size={14} /> : <FileText size={14} />} {t}
                  </button>
                ))}
              </div>
            </Field>

            {needEngine && (
              <>
                <Field label="版本" required>
                  <Select value={version} onChange={setVersion} options={['saas', '私有化']} />
                </Field>
                <Field label="引擎" required>
                  <Select value={engine} onChange={setEngine} options={['agent', '规则版']} />
                </Field>
              </>
            )}

            <Field label="指定接收人" required hint={isMake ? '话术制作必填' : isVoice ? '语音场景仅 三火 / 吉米' : ''}>
              <Select value={receiver} onChange={setReceiver} options={['三火', '吉米']} />
            </Field>

            {type && (
              <Field label="要点和交付要求" required={isMake} hint={isMake ? '必填' : ''}>
                <textarea value={requirements} onChange={e => setRequirements(e.target.value)} rows={3}
                  placeholder="描述需求要点、验收标准与交付要求"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
              </Field>
            )}

            <Field label="提交材料" hint="支持多个文件（知识库、需求文档等）">
              <div onClick={() => fileRef.current?.click()}
                className="border-2 border-dashed border-border rounded-xl p-4 text-center cursor-pointer hover:bg-secondary/50 transition">
                <input ref={fileRef} type="file" multiple className="hidden"
                  onChange={e => setFiles([...files, ...Array.from(e.target.files || [])])} />
                <Upload size={20} className="mx-auto text-muted-foreground mb-1" />
                <div className="text-sm text-muted-foreground">点击选择文件（可多选）</div>
              </div>
              {repeat?.attachments.length > 0 && <div className="space-y-2 mt-2">
                <p className="text-xs text-muted-foreground">原工单附件（取消勾选即可移除，也可上传新材料）</p>
                {repeat.attachments.map(a => <label key={a.index} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" disabled={!a.available} checked={inheritedIndices.includes(a.index)} onChange={e => setInheritedIndices(prev => e.target.checked ? [...prev, a.index] : prev.filter(i => i !== a.index))}/>
                  <span className="break-all">{a.name}{a.available ? <span className="text-muted-foreground text-xs">（{(a.size/1024).toFixed(0)}KB）</span> : <span className="text-warning-strong">：原文件不可用，请重新上传此材料</span>}</span>
                </label>)}
              </div>}
              {files.length > 0 && (
                <div className="space-y-1 mt-1">
                  {files.map((f, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs text-muted-foreground">
                      <FileText size={12} />
                      <span className="flex-1 truncate">{f.name}</span>
                      <span>{(f.size / 1024).toFixed(0)}KB</span>
                      <button onClick={() => setFiles(files.filter((_, j) => j !== i))} className="hover:text-destructive"><X size={12} /></button>
                    </div>
                  ))}
                </div>
              )}
            </Field>

            <Field label="租户名称" hint="如 公安SaaS测试账号 / 九江文旅">
              <input value={tenantName} onChange={e => setTenantName(e.target.value)}
                placeholder="如 公安SaaS测试账号"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </Field>

            <Field label="租户id" hint="可在方案确认前补齐，填写实际目标租户">
              <input value={tenantId}
                onChange={e => setTenantId(e.target.value)}
                placeholder="如 33023920"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm mono focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60" />
            </Field>

            <Field label="botid" hint={isMake ? '话术制作可不填' : ''}>
              <input value={botId} onChange={e => setBotId(e.target.value.replace(/\D/g, ''))} placeholder="如 358011"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm mono focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </Field>

            {!isMake && (
              <Field label="周期" required>
                <input value={period} onChange={e => setPeriod(e.target.value)} placeholder="如 2024-08 或 2024-07-01~2024-08-31"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
              </Field>
            )}

            <Field label="备注">
              <textarea value={remarks} onChange={e => setRemarks(e.target.value)} rows={2} placeholder="其他说明（选填）"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </Field>

            <Field label="期望交付日期" required>
              <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </Field>

            <div className="pt-1">
              <button onClick={submit} disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">
                {submitting ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
                {submitting ? '提交中…' : repeat ? '提交新工单并分析' : '提交工单'}
              </button>
            </div>
          </>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive-weak p-4 text-sm text-destructive-strong flex items-start gap-2">
          <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
        </div>
      )}
    </div>
  )
}
