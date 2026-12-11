import React, { useState } from 'react'

export const GD_CHART_COLORS = ['#2563eb', '#d97706', '#7c3aed', '#64748b', '#0d9488', '#db2777', '#dc2626', '#4f46e5', '#65a30d', '#0891b2']
const percent = (value, total) => total ? Math.round(value / total * 1000) / 10 : 0
const count = value => Number.isFinite(value) && value > 0 ? value : 0

// 所有分布图保留零值图例；空数据与单项 100% 都有独立展示。
export function GdDonutChart({ title, items, unit = '单', emptyText = '暂无可统计数据' }) {
  const [selected, setSelected] = useState(null)
  const values = items.map((item, i) => ({ ...item, value: count(item.value), color: item.color || GD_CHART_COLORS[i % GD_CHART_COLORS.length] }))
  const total = values.reduce((sum, item) => sum + item.value, 0)
  const active = values.find(item => item.label === selected)
  const circumference = 2 * Math.PI * 76
  let offset = 0
  return <div className="grid sm:grid-cols-[220px_1fr] gap-4 items-center">
    <svg viewBox="0 0 220 220" className="w-full max-w-[240px] mx-auto" role="img" aria-label={`${title}：${total ? values.map(item => `${item.label} ${item.value}${unit}，${percent(item.value, total)}%`).join('；') : emptyText}`}>
      <circle cx="110" cy="110" r="76" fill="none" stroke="currentColor" strokeWidth="30" className="text-secondary" />
      {values.map(item => {
        const length = total ? item.value / total * circumference : 0
        const start = offset
        offset += length
        return item.value > 0 && <circle key={item.label} cx="110" cy="110" r="76" fill="none" stroke={item.color} strokeWidth={active?.label === item.label ? 36 : 30} strokeDasharray={`${length} ${circumference}`} strokeDashoffset={-start} transform="rotate(-90 110 110)" opacity={!active || active.label === item.label ? 1 : 0.3}>
          <title>{item.label}：{item.value}{unit}（{percent(item.value, total)}%）</title>
        </circle>
      })}
      <text x="110" y="105" textAnchor="middle" fill="currentColor" fontSize="28" fontWeight="600">{active ? `${percent(active.value, total)}%` : total}</text>
      <text x="110" y="132" textAnchor="middle" fill="currentColor" fontSize="12">{active ? active.label : `合计（${unit}）`}</text>
    </svg>
    <div className="space-y-1 min-w-0">
      {values.map(item => <button key={item.label} type="button" aria-pressed={active?.label === item.label} onClick={() => setSelected(selected === item.label ? null : item.label)} className={`w-full flex items-center gap-2 text-sm text-left rounded-lg p-2 hover:bg-secondary focus-visible:outline-2 focus-visible:outline-primary ${active?.label === item.label ? 'bg-secondary' : ''}`}>
        <span className="w-3 h-3 shrink-0 rounded-sm" style={{ backgroundColor: item.color }} />
        <span className="flex-1 break-words">{item.label}</span>
        <span className="font-semibold tabular-nums whitespace-nowrap">{item.value} {unit}</span>
        <span className="text-muted-foreground text-xs tabular-nums w-14 text-right">{percent(item.value, total)}%</span>
      </button>)}
      {!total && <p className="text-sm text-muted-foreground p-2">{emptyText}</p>}
      {!!total && <p className="text-xs text-muted-foreground px-2 pt-2">点击图例查看占比，再次点击恢复总量。</p>}
    </div>
  </div>
}

function labelLines(text) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(text))) return [String(text).slice(0, 4), String(text).slice(5)]
  return String(text).match(/.{1,6}/gu) || ['']
}

export function GdColumnChart({ title, rows, series, unit = '项', emptyText = '暂无可统计数据' }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground py-12 text-center">{emptyText}</p>
  const normalized = series.map((item, i) => ({ ...item, color: item.color || GD_CHART_COLORS[i % GD_CHART_COLORS.length] }))
  const max = Math.max(0, ...rows.flatMap(row => normalized.map(item => count(row[item.key]))))
  // 整数刻度，避免少量工单出现 0.25 张等无意义刻度。
  const roughStep = Math.max(1, Math.ceil(max / 4))
  const magnitude = 10 ** Math.floor(Math.log10(roughStep))
  const step = [1, 2, 5, 10].map(n => n * magnitude).find(n => n >= roughStep)
  const top = Math.max(step, Math.ceil(max / step) * step)
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step)
  const groupWidth = Math.max(108, normalized.length * 42 + 24)
  const width = Math.max(480, rows.length * groupWidth + 60)
  const plotWidth = width - 60
  const slotWidth = plotWidth / rows.length
  const barWidth = Math.min(34, (slotWidth - 24) / normalized.length)
  const height = 290 + Math.max(...rows.map(row => labelLines(row.label).length)) * 16
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs">{normalized.map(item => <span key={item.key} className="inline-flex items-center gap-2"><span className="w-3 h-3 rounded-sm" style={{ backgroundColor: item.color }} />{item.label}（{unit}）</span>)}</div>
    <p className="text-xs text-muted-foreground">纵轴：{unit}；悬停柱体查看数值，内容较多时可横向滚动。</p>
    <div className="overflow-x-auto pb-2" role="region" aria-label={`${title}图表，可横向滚动`} tabIndex={0}>
      <svg viewBox={`0 0 ${width} ${height}`} style={{ minWidth: width }} className="w-full" role="img" aria-label={`${title}：${rows.map(row => `${row.label}，${normalized.map(item => `${item.label}${count(row[item.key])}${unit}`).join('，')}`).join('；')}`}>
        {ticks.map(value => {
          const y = 250 - value / top * 210
          return <g key={value}><line x1="48" x2={width - 12} y1={y} y2={y} stroke="currentColor" opacity="0.12" /><text x="40" y={y + 4} textAnchor="end" fill="currentColor" opacity="0.65" fontSize="11">{value}</text></g>
        })}
        {rows.map((row, i) => {
          const center = 48 + slotWidth * (i + 0.5)
          return <g key={row.label}>
            {normalized.map((item, j) => {
              const value = count(row[item.key])
              const h = value / top * 210
              const x = center + (j - normalized.length / 2) * barWidth
              return <g key={item.key}><rect x={x + 3} y={250 - h} width={barWidth - 6} height={h} rx="3" fill={item.color}><title>{row.label} · {item.label}：{value}{unit}</title></rect><text x={x + barWidth / 2} y={240 - h} textAnchor="middle" fill="currentColor" fontSize="11">{value}</text></g>
            })}
            <text x={center} y="273" textAnchor="middle" fill="currentColor" fontSize="12">{labelLines(row.label).map((line, n) => <tspan key={n} x={center} dy={n ? 16 : 0}>{line}</tspan>)}</text>
          </g>
        })}
      </svg>
    </div>
    {!max && <p className="text-sm text-muted-foreground">{emptyText}</p>}
  </div>
}
