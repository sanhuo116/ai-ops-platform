import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom/server.js'
import { reportDirection, XJ_TEMPLATES } from '../src/xjReportSpec.js'
import { operationDefaults } from '../src/gdOperationSpec.js'
import { validatePlan } from '../server/gdplan.mjs'

test('呼入与余杭统一执行契约，禁止外呼错配，工单继承正确模板', () => {
  for (const id of ['voice-inbound', 'yuhang-shebao']) {
    assert.equal(reportDirection(id, ''), 'inbound')
    assert.equal(reportDirection(id, 'inbound'), 'inbound')
    assert.throws(() => reportDirection(id, 'outbound'), /仅支持呼入/)
    assert.equal(XJ_TEMPLATES[id].skill, 'inbound-inspection-report')
    assert.equal(XJ_TEMPLATES[id].inputs.kind, 'calls')
  }
  assert.throws(() => reportDirection('saas-general', ''), /请选择通话方向/)
  assert.equal(reportDirection('saas-general', 'inbound'), 'inbound') // 历史兼容
  const base = { receiver: '三火', due_date: '2026-12-31', version: 'saas', engine: 'agent', media: '语音', call_direction: 'inbound', tenant_id: '67966', attachments: [] }
  assert.equal(operationDefaults('xj', base).templateId, 'voice-inbound')
  assert.equal(operationDefaults('xj', { ...base, requirements: '余杭社保巡检' }).templateId, 'yuhang-shebao')
  assert.equal(operationDefaults('xj', { ...base, call_direction: 'outbound' }).templateId, 'saas-general')
  const op = { id: 'report', kind: 'xj', selected: true, params: { tenantId: '67966', templateId: 'yuhang-shebao', table: 'inbound', periodStart: '2026-11-30', periodEnd: '2026-12-02' } }
  assert.deepEqual(validatePlan(base, { operations: [op] }), []) // 不再索取第二份表格
  op.params.table = 'outbound'
  assert.ok(validatePlan(base, { operations: [op] }).some(x => /仅支持呼入/.test(x)))
})

test('巡检表单只展示当前场景所需字段，余杭属于呼入，页面无执行器说明', async () => {
  const dir = fs.mkdtempSync(path.resolve('data/diagnostics/xj-form-ssr-'))
  try {
    execFileSync(path.resolve('node_modules/.bin/vite'), ['build', '--ssr', 'pages/XjSubmit.jsx', '--outDir', dir], { stdio: 'pipe' })
    const { default: Form } = await import(pathToFileURL(path.join(dir, 'XjSubmit.js')))
    const render = scene => renderToStaticMarkup(React.createElement(StaticRouter, { location: '/xj/submit' + (scene ? '?scene=' + scene : '') }, React.createElement(Form)))
    const initial = render('')
    assert.doesNotMatch(initial, /checked=""/)
    for (const scene of ['inbound', 'outbound', 'text']) {
      const html = render(scene)
      assert.match(html, new RegExp(`name="scene"[^>]*checked=""[^>]*value="${scene}"`))
      assert.doesNotMatch(html, /skill|执行说明|DLC|知识库命中|3 STEPS/)
      assert.match(html, /aria-label="开始日期"/)
      assert.match(html, /aria-label="结束日期"/)
      if (scene === 'text') {
        assert.match(html, /指标数据（JSON）/)
        assert.doesNotMatch(html, /Bot ID|自动取数|value="yuhang-shebao"/)
      } else {
        assert.match(html, /租户ID/)
        assert.match(html, scene==='inbound'?/Bot ID \*/:/Bot ID（选填）/)
        assert.doesNotMatch(html, /指标数据（JSON）/)
        if (scene === 'inbound') assert.match(html, /value="yuhang-shebao"/)
        else assert.doesNotMatch(html, /value="yuhang-shebao"/)
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
