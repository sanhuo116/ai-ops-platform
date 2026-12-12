import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom/server.js'
import { readPeriod, formatPeriod, normalizePeriod, validateDateRange, recentDateRange } from '../src/dateRange.js'
import { callDateRange } from '../server/xjrange.mjs'
import { inheritOperation, GD_OPERATIONS } from '../src/gdOperationSpec.js'

test('日历周期兼容历史格式，保留未选完整的区间，拒绝无效及倒序日期', () => {
  for (const [value, start, end] of [
    ['2026年12月6日至2026年12月9日', '2026-12-06', '2026-12-09'],
    ['2026/11/29~2026/12/2', '2026-11-29', '2026-12-02'],
    ['2024-02', '2024-02-01', '2024-02-29'],
    ['202602', '2026-02-01', '2026-02-28'],
    ['2026-12-09', '2026-12-09', '2026-12-09'],
  ]) {
    assert.deepEqual(readPeriod(value), { start, end })
    assert.equal(normalizePeriod(value), `${start}~${end}`)
  }
  assert.deepEqual(readPeriod(formatPeriod({ start: '2026-12-09', end: '' })), { start: '2026-12-09', end: '' })
  assert.deepEqual(readPeriod(formatPeriod({ start: '', end: '2026-12-09' })), { start: '', end: '2026-12-09' })
  for (const value of ['2026-02-30~2026-03-01', '2026-12-09~2026-12-01', '2026-12-09~', '~2026-12-09', '近一段时间']) assert.throws(() => normalizePeriod(value), /日期/)
  assert.throws(() => validateDateRange('', ''), /日历/)
  assert.deepEqual(recentDateRange(3, new Date('2026-12-08T17:00:00Z')), { start: '2026-12-07', end: '2026-12-09' })
})

test('后台日期优先旧天数，工单参数使用日历字段，历史天数保留回填能力', () => {
  const dates = { periodStart: '2024-02-29', periodEnd: '2024-03-01' }
  for (const days of [0, 999, 'wrong']) assert.deepEqual(callDateRange({ ...dates, days }), { start: dates.periodStart, end: dates.periodEnd })
  for (const p of [{ periodStart: dates.periodStart }, { ...dates, periodEnd: '2024-02-28' }, { days: 0 }]) assert.throws(() => callDateRange(p), /日期|天数/)
  for (const kind of ['zj', 'saas', 'ao']) {
    assert.ok(GD_OPERATIONS[kind].fields.some(f => f.key === 'periodStart' && f.type === 'date'))
    assert.ok(GD_OPERATIONS[kind].fields.some(f => f.key === 'periodEnd' && f.type === 'date'))
    assert.ok(!GD_OPERATIONS[kind].fields.some(f => f.key === 'days'))
    const op = inheritOperation({ kind, params: { days: 3, mode: 'called', callSource: 'fetch' } }, {})
    const range = callDateRange({ days: 3 }, 7, kind !== 'ao')
    assert.equal(op.params.periodStart, range.start)
    assert.equal(op.params.periodEnd, range.end)
  }
})

test('统一日历组件回填历史月份，起止互限；规则优化和质检页面使用真实日历控件', async () => {
  const dir = fs.mkdtempSync(path.resolve('data/diagnostics/calendar-ssr-'))
  try {
    const build = async entry => {
      const out = path.join(dir, path.basename(entry, '.jsx'))
      execFileSync(path.resolve('node_modules/.bin/vite'), ['build', '--ssr', entry, '--outDir', out], { stdio: 'pipe' })
      return import(pathToFileURL(path.join(out, path.basename(entry, '.jsx') + '.js')))
    }
    const { PeriodPicker } = await build('components/DateRangePicker.jsx')
    const html = renderToStaticMarkup(React.createElement(PeriodPicker, { label: '需求周期', value: '2024-02', onChange: () => {}, required: true }))
    assert.equal((html.match(/type="date"/g) || []).length, 2)
    assert.match(html, /max="2024-02-29"[^>]*value="2024-02-01"/)
    assert.match(html, /min="2024-02-01"[^>]*value="2024-02-29"/)
    for (const [entry, exported] of [['pages/Tasks.jsx', 'TaskSubmit'], ['pages/ZjNew.jsx', 'default']]) {
      const component = (await build(entry))[exported]
      const page = renderToStaticMarkup(React.createElement(StaticRouter, null, React.createElement(component)))
      assert.equal((page.match(/type="date"/g) || []).length, 2)
      assert.doesNotMatch(page, /回看天数|取数天数|该Bot近7天/)
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
