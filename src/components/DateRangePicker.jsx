import React from 'react'
import { readPeriod, formatPeriod } from '../dateRange.js'

export default function DateRangePicker({ label = '时间区间', start = '', end = '', onChange, required = false, disabled = false, className = '', startLabel = '开始日期', endLabel = '结束日期' }) {
  const inputClass = 'w-full min-w-0 rounded-lg border border-input bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring disabled:opacity-60'
  return <fieldset disabled={disabled} className={`min-w-0 space-y-2 ${className}`}>
    <legend className="text-sm font-medium">{label}{required && <span className="ml-1 text-destructive">*</span>}</legend>
    <div className="flex items-center gap-2">
      <input aria-label={startLabel} type="date" value={start} max={end || undefined} required={required} onChange={e => onChange({ start: e.target.value, end })} className={inputClass} />
      <span className="shrink-0 text-sm text-muted-foreground">至</span>
      <input aria-label={endLabel} type="date" value={end} min={start || undefined} required={required} onChange={e => onChange({ start, end: e.target.value })} className={inputClass} />
    </div>
  </fieldset>
}

export function PeriodPicker({ value, onChange, ...props }) {
  const range = readPeriod(value)
  return <div className="min-w-0 space-y-1">
    <DateRangePicker {...props} {...range} onChange={next => onChange(formatPeriod(next))} />
    {value && !range.start && !range.end && <p className="text-xs text-warning-strong">原周期：{value}。请用日历重新选择。</p>}
  </div>
}
