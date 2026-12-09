import { apiFetch, appPath } from '../platform.js'
import React, { useState, useRef } from 'react'
import { ClipboardList, Loader2, CheckCircle2, AlertCircle, Play, Upload, X, FileText, Mic, Bot } from 'lucide-react'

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

  const isMake = type === '话术制作'
  const isVoice = media === '语音'
  const needEngine = isMake || isVoice

  const submit = async () => {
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
      fd.append('tenant_id', version === '私有化' && isMake ? '公安saas测试账号' : tenantId)
      fd.append('bot_id', botId)
      fd.append('period', period)
      fd.append('due_date', dueDate)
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
          <div className="text-sm text-muted-foreground">
            {done.notification?.status === 'sent'
              ? `已通过飞书通知接收人「${done.order?.receiver}」。`
              : `工单已保存，飞书通知未送达：${done.notification?.error || '暂无发送回执'}。可在工单详情补发。`}
          </div>
          {done.auto && (
            <div className={`rounded-lg border p-3 text-sm ${done.auto.taskId ? 'border-success/40 bg-success-weak text-success-strong' : 'border-warning-strong/40 bg-warning-weak text-warning-strong'}`}>
              <div className="font-medium">{done.auto.taskId ? '已自动创建任务' : '需人工接续'}</div>
              <div className="mt-1">{done.auto.module}{done.auto.taskId ? ` · ${done.auto.taskId}` : ''}</div>
              {done.auto.message && <div className="mt-1 text-xs">{done.auto.message}</div>}
              {done.auto.url && (
                <a href={appPath(done.auto.url)} className="inline-flex items-center gap-1 mt-2 text-xs underline">
                  前往任务页 →
                </a>
              )}
            </div>
          )}
          <div className="flex gap-2 pt-1">
            <a href={appPath('/gd/orders')} className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90">查看工单库</a>
            <button onClick={() => { setDone(null); setType(''); setFiles([]); setRequirements(''); setTitle(''); setTenantName('') }}
              className="rounded-lg border border-border px-4 py-2 text-sm hover:bg-secondary">再提一单</button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <div className="page-header">
        <div className="eyebrow">Work Order</div>
        <h1>工单提交</h1>
        <p className="sub">选择工单类型后填写对应字段；提交即通过飞书通知接收人，平台可自动衔接的功能会直接建任务</p>
      </div>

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
              {isVoice ? (
                <Select value={receiver} onChange={setReceiver} options={['三火', '吉米']} />
              ) : (
                <input value={receiver} onChange={e => setReceiver(e.target.value)} placeholder="如 吉米"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
              )}
            </Field>

            {(isMake || type === '话术优化') && (
              <Field label="要点和交付要求" required={isMake} hint={isMake ? '必填' : ''}>
                <textarea value={requirements} onChange={e => setRequirements(e.target.value)} rows={3}
                  placeholder="描述需求要点、验收标准与交付要求"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
              </Field>
            )}

            <Field label="提交材料" required={isMake} hint="支持多个文件（知识库、需求文档等）">
              <div onClick={() => fileRef.current?.click()}
                className="border-2 border-dashed border-border rounded-xl p-4 text-center cursor-pointer hover:bg-secondary/50 transition">
                <input ref={fileRef} type="file" multiple className="hidden"
                  onChange={e => setFiles([...files, ...Array.from(e.target.files || [])])} />
                <Upload size={20} className="mx-auto text-muted-foreground mb-1" />
                <div className="text-sm text-muted-foreground">点击选择文件（可多选）</div>
              </div>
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

            <Field label="租户名称" required hint="如 公安SaaS测试账号 / 九江文旅">
              <input value={tenantName} onChange={e => setTenantName(e.target.value)}
                placeholder="如 公安SaaS测试账号"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </Field>

            <Field label="租户id" required hint={isMake && version === '私有化' ? '私有化默认公安saas测试账号' : ''}>
              <input value={version === '私有化' && isMake ? '公安saas测试账号' : tenantId}
                onChange={e => setTenantId(e.target.value)}
                disabled={version === '私有化' && isMake}
                placeholder="如 33023920"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm mono focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60" />
            </Field>

            <Field label="botid" required={type === '话术优化'} hint={isMake ? '话术制作可不填' : ''}>
              <input value={botId} onChange={e => setBotId(e.target.value.replace(/\D/g, ''))} placeholder="如 358011"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm mono focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </Field>

            {!isMake && (
              <Field label="周期" required>
                <input value={period} onChange={e => setPeriod(e.target.value)} placeholder="如 2024-08 或 2024-07-01~2024-08-31"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
              </Field>
            )}

            <Field label="期望交付日期" required>
              <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </Field>

            <div className="pt-1">
              <button onClick={submit} disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">
                {submitting ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
                {submitting ? '提交中…' : '提交工单'}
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
