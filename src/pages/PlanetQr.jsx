import { apiFetch } from '../platform.js'
import React, { useEffect, useState } from 'react'
import { ShieldCheck, Loader2, CheckCircle2, RefreshCw } from 'lucide-react'

async function readQrStream(signal, update) {
  const res = await apiFetch('/api/planet/qr/stream', { method: 'POST', signal })
  if (!res.ok) throw new Error((await res.json()).error || '无法打开扫码窗口')
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) throw new Error('扫码连接已断开，请刷新二维码')
      buffer += value
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        if (!line) continue
        const event = JSON.parse(line)
        if (event.type === 'error') throw new Error(event.message)
        if (event.type === 'ready') { update({ phase: 'ok' }); return }
        if (event.type === 'qr') update({ phase: 'scan', png: event.png })
      }
    }
  } finally { reader.releaseLock() }
}

export default function PlanetQr() {
  const [attempt, setAttempt] = useState(0)
  const [view, setView] = useState({ phase: 'loading' })
  const [repairing, setRepairing] = useState(false)
  const [repairMsg, setRepairMsg] = useState('')
  useEffect(() => {
    const stop = new AbortController()
    const update = state => { if (!stop.signal.aborted) setView(state) }
    async function load() {
      update({ phase: 'loading' })
      const r = await apiFetch('/api/planet/qr/status', { signal: stop.signal })
      if (!r.ok) throw new Error('无法检测星球会话，请重试')
      const status = await r.json()
      if (status.valid) return update({ phase: 'ok' })
      if (!status.auth_required) throw new Error(status.detail || '星球身份接口不可达')
      update({ phase: 'opening' })
      await readQrStream(stop.signal, update)
    }
    load().catch(e => update({ phase: 'error', message: e.message }))
    return () => stop.abort()
  }, [attempt])

  const retry = () => { setRepairMsg(''); setAttempt(n => n + 1) }
  async function repair() {
    setRepairing(true)
    setRepairMsg('')
    try {
      const r = await apiFetch('/api/planet/session/repair', { method: 'POST' })
      const d = await r.json()
      if (!d.ok) throw new Error(d.reason || d.error || '修复失败')
      retry()
    } catch (e) { setRepairMsg(e.message) }
    finally { setRepairing(false) }
  }

  return <div className="p-6 max-w-md mx-auto">
    <div className="card p-6 text-center space-y-4">
      <h1 className="flex items-center justify-center gap-2 text-base font-bold">
        <ShieldCheck className="w-5 h-5 text-blue-600" />星球扫码验证
      </h1>
      {['loading', 'opening'].includes(view.phase) && <div role="status" className="py-10 flex justify-center gap-2 text-sm">
        <Loader2 className="w-4 h-4 animate-spin" />
        {view.phase === 'loading' ? '正在检测星球会话…' : '正在获取星球登录二维码…'}
      </div>}
      {view.phase === 'ok' && <div role="status" className="py-6 space-y-2">
        <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
        <p>星球会话已验证</p><p className="text-sm text-slate-500">可返回任务页继续操作。</p>
      </div>}
      {view.phase === 'scan' && <>
        <img className="mx-auto max-w-full" src={'data:image/png;base64,' + view.png} alt="星球飞书登录二维码" />
        <p className="text-sm">请用飞书 App 扫码并确认，保持本页打开。</p>
      </>}
      {view.phase === 'error' && <p role="alert" className="text-sm text-red-600">{view.message}</p>}
      {['error', 'scan'].includes(view.phase) && <>
        <button onClick={retry} className="btn-primary inline-flex items-center gap-1 text-sm">
          <RefreshCw className="w-4 h-4" />刷新二维码
        </button>
        <div><button onClick={repair} disabled={repairing} className="btn-ghost text-xs">
          {repairing ? '正在修复…' : '从本机 Chrome 已登录会话修复'}
        </button></div>
        {repairMsg && <p role="alert" className="text-xs text-red-600">{repairMsg}</p>}
        <ManualExchange onSuccess={retry} />
      </>}
    </div>
  </div>
}

// 手动兑换：粘贴星球登录页的回调链接（…/login-loading?code=xxx 或平台回调 ?code=xxx）
function ManualExchange({ onSuccess }) {
  const [txt, setTxt] = useState('')
  const [st, setSt] = useState('')
  const submit = async () => {
    setSt('')
    const m = String(txt).match(/[?&]code=([A-Za-z0-9._-]+)/)
    if (!m) return setSt('✗ 链接中未找到 code 参数')
    try {
      // 走回调页同款兑换逻辑
      const r = await apiFetch(`/api/planet/qr/exchange?code=${encodeURIComponent(m[1])}`)
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      if (d.ok) onSuccess()
      else setSt('✗ ' + (d.message || '兑换失败'))
    } catch (e) { setSt('✗ ' + String(e.message || e)) }
  }
  return (
    <details className="text-left">
      <summary className="text-[11px] text-slate-400 cursor-pointer hover:text-slate-600">扫码后没有自动跳转？手动粘贴回调链接 →</summary>
      <div className="mt-2 space-y-2">
        <textarea className="input w-full text-xs" rows={2} placeholder="粘贴浏览器地址栏中含 code= 的完整链接" value={txt} onChange={e => setTxt(e.target.value)} />
        <div className="flex items-center gap-2">
          <button className="btn-primary text-xs" onClick={submit}>提交兑换</button>
          {st && <span className={`text-xs ${st.startsWith('✓') ? 'text-emerald-600' : 'text-red-600'}`}>{st}</span>}
        </div>
      </div>
    </details>
  )
}
