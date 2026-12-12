import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom/server.js'

test('关键词合并入口按URL选择单句/批量，表单保留挂载，任务库及互跳保留方式', async () => {
  const dir = fs.mkdtempSync(path.resolve('data/diagnostics/kw-navigation-ssr-'))
  try {
    execFileSync(path.resolve('node_modules/.bin/vite'), ['build', '--ssr', 'pages/KwWorkspace.jsx', '--outDir', dir], { stdio: 'pipe' })
    const { KwSubmit, KwTasks } = await import(pathToFileURL(path.join(dir, 'KwWorkspace.js')))
    const render = (Component, url) => renderToStaticMarkup(React.createElement(StaticRouter, { basename: '/aiops', location: '/aiops' + url }, React.createElement(Component)))
    for (const [mode, label] of [['single', '单句'], ['batch', '批量']]) {
      const form = render(KwSubmit, `/kw/new?mode=${mode}`)
      // 两种表单都保留在树中，仅当前方式可见，切换时不清空草稿/文件。
      assert.equal((form.match(/<div hidden="">/g) || []).length, 1)
      assert.match(form, new RegExp(`^${mode === 'batch' ? '<div hidden="">' : '<div><div'}`))
      assert.match(form, /placeholder="例如：我下载了这个app"/)
      assert.match(form, /type="file" accept=".txt,.csv,.xlsx,.jsonl"/)
      assert.match(form, new RegExp(`aria-current="page"[^>]*href="/aiops/kw/new\\?mode=${mode}"`))
      assert.match(form, new RegExp(`href="/aiops/kw/tasks\\?mode=${mode}"`))
      const library = render(KwTasks, `/kw/tasks?mode=${mode}`)
      assert.match(library, new RegExp(`<h1>任务库 · ${label}</h1>`))
      assert.doesNotMatch(library, new RegExp(`<h1>任务库 · ${mode === 'single' ? '批量' : '单句'}</h1>`))
      assert.match(library, new RegExp(`href="/aiops/kw/new\\?mode=${mode}"`))
      assert.match(library, new RegExp(`aria-current="page"[^>]*href="/aiops/kw/tasks\\?mode=${mode}"`))
    }
    for (const query of ['', '?mode=invalid']) {
      assert.match(render(KwSubmit, '/kw/new' + query), /^<div><div/)
      assert.match(render(KwTasks, '/kw/tasks' + query), /<h1>任务库 · 单句<\/h1>/)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
