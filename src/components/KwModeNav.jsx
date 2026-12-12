import React from 'react'
import { Link, useSearchParams } from 'react-router-dom'

export default function KwModeNav({ tasks = false }) {
  const [params] = useSearchParams()
  const mode = params.get('mode') === 'batch' ? 'batch' : 'single'
  const target = tasks ? '/kw/tasks' : '/kw/new'
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <nav aria-label="关键词生成方式" className="inline-flex rounded-xl border border-border bg-secondary/40 p-1 gap-1">
        {[['single', '单句'], ['batch', '批量']].map(([value, label]) => (
          <Link key={value} to={`${target}?mode=${value}`} aria-current={mode === value ? 'page' : undefined}
            className={`rounded-lg px-5 py-2 text-sm font-medium transition ${mode === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-background hover:text-foreground'}`}>
            {label}
          </Link>
        ))}
      </nav>
      <Link to={`${tasks ? '/kw/new' : '/kw/tasks'}?mode=${mode}`} className="text-sm text-primary hover:underline">
        {tasks ? `提交${mode === 'batch' ? '批量' : '单句'}任务` : `查看${mode === 'batch' ? '批量' : '单句'}任务库`}
      </Link>
    </div>
  )
}
