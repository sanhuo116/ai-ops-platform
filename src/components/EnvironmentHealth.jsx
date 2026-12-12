import React, { useEffect, useState } from 'react'
import { NavLink } from 'react-router-dom'
import { apiFetch, appPath } from '../platform.js'

const labels = { skills: '技能包', python: 'Python 依赖', dlc: 'DLC 凭据', llm: 'LLM 凭据', planet: '星球会话', cdp: '浏览器工作进程', reviewEngine: 'Agent 质检规则引擎', pdf: 'Word/PDF 转换器' }

function useHealth() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const load = async () => {
    setLoading(true)
    try {
      const r = await apiFetch('/api/env/check')
      if (!r.ok) throw new Error('环境检查暂不可用，请稍后刷新')
      setData(await r.json()); setError('')
    } catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t) }, [])
  return { data, error, loading, load }
}

export function EnvironmentBadge() {
  const { data, error } = useHealth()
  const ready = data?.summary?.ready
  return <NavLink to="/env" className="block mt-2 hover:underline" aria-label="查看环境健康">
    <span className={`inline-block h-1.5 w-1.5 rounded-full mr-1.5 ${ready ? 'bg-success' : 'bg-warning-strong'}`} />
    {error ? '环境检查异常' : data ? ready ? '运行依赖已就绪' : '运行依赖待补齐' : '正在检查运行依赖'}
  </NavLink>
}

export default function EnvironmentHealth() {
  const { data, error, loading, load } = useHealth()
  const checks = data ? [
    { name: '技能包', ok: data.summary.skillsOk === data.summary.skillsTotal, msg: `${data.summary.skillsOk}/${data.summary.skillsTotal} 完整` },
    ...(data.extraSkills || []).map(s => ({ name: s.role, ok: s.ok, msg: s.ok ? '执行器已安装' : '执行器缺失，请管理员部署项目所需技能包' })),
    { name: '正则种子库', ok: data.seed.ok, msg: `${data.seed.dbCount.libs} 个库 · ${data.seed.dbCount.kws} 条关键词` },
    { name: 'Python 依赖', ...data.python, msg: data.python.ok ? '项目运行时依赖齐全' : `缺少 ${(data.python.missingModules || []).join('、') || '运行环境'}` },
    { name: 'DLC 凭据', ...data.dlc, msg: data.dlc.ok ? '凭据可读取；数据权限需查询时校验' : '请管理员检查本机数据查询凭据' },
    { name: 'LLM 凭据', ...data.llm },
    { name: '星球会话', ...data.planet },
    { name: '浏览器工作进程', ...data.cdp },
    { name: 'Word/PDF 转换器', ...data.pdf },
  ] : []
  return <div className="p-6 lg:p-8 max-w-5xl mx-auto space-y-5">
    <div className="page-header flex items-start justify-between gap-3">
      <div><h1>环境健康</h1><p className="sub">查看各模块的运行依赖和待处理事项。每分钟自动更新。</p></div>
      <button onClick={load} disabled={loading} className="rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-50">{loading ? '检查中…' : '刷新检查'}</button>
    </div>
    {error && <div role="alert" className="text-destructive text-sm">{error}</div>}
    <div className="grid md:grid-cols-2 gap-3">
      {checks.map(c => <div key={c.name} className="card p-4">
        <div className="flex justify-between gap-2 text-sm font-medium"><span>{c.name}</span><span className={c.ok ? 'text-success' : 'text-destructive'}>{c.ok ? '检查通过' : '待处理'}</span></div>
        <p className="text-xs text-muted-foreground mt-2">{c.msg || c.detail || '请管理员检查配置'}</p>
        {c.name === '星球会话' && !c.ok && <a href={appPath('/planet/qr')} className="mt-2 inline-block text-xs underline">扫码验证星球会话 →</a>}
      </div>)}
    </div>
    {data && <div className="card overflow-x-auto">
      <table className="w-full text-sm text-left"><thead><tr className="border-b border-border"><th className="p-3">模块</th><th className="p-3">前置依赖</th><th className="p-3">需补齐</th></tr></thead>
        <tbody>{data.modules.map(m => <tr key={m.id} className="border-b border-border last:border-0"><td className="p-3">{m.name}</td><td className="p-3">{m.ok ? '已具备' : '待补齐'}</td><td className="p-3 text-muted-foreground">{m.missing.map(k => labels[k] || k).join('、') || '—'}</td></tr>)}</tbody>
      </table>
      <p className="p-3 text-xs text-muted-foreground">本页检查运行前置依赖；模型调用、账号业务权限、浏览器登录和数据完整性仍需任务验证。星球未提供可信的会话到期时间，暂不展示剩余天数。</p>
    </div>}
  </div>
}
