import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(new URL('..', import.meta.url).pathname);

test('完整服务重启保留失败终态，历史超限任务停止，匿名 API 仍受保护', { timeout: 15000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-startup-test-'));
  let child;
  try {
    fs.cpSync(path.join(root, 'server'), path.join(dir, 'server'), { recursive: true });
    fs.mkdirSync(path.join(dir,'src'));fs.copyFileSync(path.join(root,'src/dateRange.js'),path.join(dir,'src/dateRange.js'));fs.copyFileSync(path.join(root,'src/xjReportSpec.js'),path.join(dir,'src/xjReportSpec.js'));fs.copyFileSync(path.join(root,'src/gdOperationSpec.js'),path.join(dir,'src/gdOperationSpec.js'));fs.copyFileSync(path.join(root,'src/gdGuidance.js'),path.join(dir,'src/gdGuidance.js'));fs.copyFileSync(path.join(root,'src/gdOrderInput.js'),path.join(dir,'src/gdOrderInput.js'));
    for (const name of ['skills', 'seed']) fs.symlinkSync(path.join(root, name), path.join(dir, name), 'dir');
    const fixture = spawnSync(process.execPath, ['--input-type=module', '-e', `
import {createKwTask,updateKwTask,db} from './server/store.mjs';
createKwTask('terminal',{question:'合成测试'});updateKwTask('terminal',{status:'failed',error:'do-not-revive',result:{attempts:2}});
createKwTask('capped',{question:'合成测试'});updateKwTask('capped',{status:'running',result:{attempts:1105,lastDiagnosis:'历史未收敛'}});db.close();
`], { cwd: dir, encoding: 'utf8' });
    assert.equal(fixture.status, 0, fixture.stderr);
    const sock = net.createServer();await new Promise(r => sock.listen(0, '127.0.0.1', r));
    const port = sock.address().port;await new Promise(r => sock.close(r));
    let logs = '';
    child = spawn(process.execPath, ['server/index.js'], { cwd: dir, env: { ...process.env, PORT: String(port), KW_MAX_ATTEMPTS: '6', AIOPS_BROWSER_WORKER: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', b => { logs += b; });child.stderr.on('data', b => { logs += b; });
    let ready = false;
    for (let i = 0; i < 70; i++) {
      if (child.exitCode !== null) throw new Error(logs);
      try { ready = (await fetch(`http://127.0.0.1:${port}/aiops/api/env/check`)).status === 401; } catch { }
      if (ready && logs.includes('[aiops]')) break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(ready, true, logs);
    await new Promise(r => setTimeout(r, 400));
    const db = new DatabaseSync(path.join(dir, 'data/platform.db'), { readOnly: true });
    const terminal = db.prepare('SELECT status,error FROM kw_tasks WHERE id=?').get('terminal');
    assert.equal(terminal.status, 'failed');assert.equal(terminal.error, 'do-not-revive');
    const capped = db.prepare('SELECT status,result FROM kw_tasks WHERE id=?').get('capped');
    assert.equal(capped.status, 'failed', logs);assert.equal(JSON.parse(capped.result).attempts, 1105);db.close();
    assert.equal((await fetch(`http://127.0.0.1:${port}/aiops/login`)).status, 200);
  } finally {
    if (child && child.exitCode === null) { const done = once(child, 'exit');child.kill('SIGTERM');await done; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
