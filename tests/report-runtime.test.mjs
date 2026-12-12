import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { pythonBin, dlcSkillDir } from '../server/skillpaths.mjs';
import { checkPython, checkSkills } from '../server/envcheck.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('内置技能、独立 Python 和 DLC 回退无需原电脑目录', () => {
  assert.deepEqual(checkSkills().filter(s => !s.ok), []);
  assert.equal(checkPython().ok, true, '先按 README 安装 deploy/requirements.txt');
  const dlc = dlcSkillDir();
  assert.ok(dlc);
  const r = spawnSync(pythonBin(), ['-B', path.join(dlc, 'scripts/tencent_query.py'), '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('三类报告真实生成，呼入与余杭共用独立路由，种子导入幂等且业务库不受影响', { timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-report-test-'));
  try {
    fs.mkdirSync(path.join(dir, 'server'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.copyFileSync(path.join(root, 'src/dateRange.js'), path.join(dir, 'src/dateRange.js'));
    fs.copyFileSync(path.join(root, 'src/xjReportSpec.js'), path.join(dir, 'src/xjReportSpec.js'));
    for (const f of ['calldirection.mjs', 'store.mjs', 'xjstore.mjs', 'xjrunner.mjs', 'xjrange.mjs', 'skillpaths.mjs']) {
      fs.copyFileSync(path.join(root, 'server', f), path.join(dir, 'server', f));
    }
    fs.copyFileSync(path.join(root,'tests/fixtures/inbound-runner.mjs'),path.join(dir,'server/inboundreport.mjs'));
    for (const name of ['skills', 'seed']) fs.symlinkSync(path.join(root, name), path.join(dir, name), 'dir');
    const fixtures = spawnSync(pythonBin(), ['-B', path.join(root, 'tests/fixtures/report-inputs.py'), dir], { encoding: 'utf8' });
    assert.equal(fixtures.status, 0, fixtures.stderr);
    const code = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import path from 'node:path';
      import { createRequest, getRequest } from ${JSON.stringify(pathToFileURL(path.join(dir, 'server/xjstore.mjs')).href)};
      import { runRequest, TEMPLATE_EXEC } from ${JSON.stringify(pathToFileURL(path.join(dir, 'server/xjrunner.mjs')).href)};
      import { loadSeedLib, db } from ${JSON.stringify(pathToFileURL(path.join(dir, 'server/store.mjs')).href)};
      const seed = loadSeedLib();
      assert.equal(seed.branches, 327);
      assert.equal(seed.questions, 128);
      assert.equal(loadSeedLib().skipped, true);
      const fixture = JSON.parse(fs.readFileSync('fixtures.json', 'utf8'));
      for (const [templateId, input] of Object.entries(fixture)) {
        const id = 'smoke-' + templateId;
        createRequest(id, {
          callDirection: templateId === 'yuhang-shebao' ? null : templateId === 'voice-inbound' ? 'inbound' : 'outbound', tenant: '适配验证', scenario: '测试', templateId, template: templateId,
          skill: templateId === 'yuhang-shebao' ? 'yuhangshebao-report' : TEMPLATE_EXEC[templateId].skill, taskName: '合成输入验证',
          periodStart: '2026-10-01', periodEnd: '2026-10-31', period: '', remarks: '',
          files: JSON.stringify(input.files), metricsJson: input.metrics ? JSON.stringify(input.metrics) : null,
        });
        await runRequest(id);
        const rec = getRequest(id);
        assert.equal(rec.status, 'success', templateId + ': ' + rec.error + '\\n' + rec.executor_log);
        const outputs = JSON.parse(rec.report_path);
        assert.equal(outputs.length, ['voice-inbound','yuhang-shebao'].includes(templateId)?2:1);
        if(['voice-inbound','yuhang-shebao'].includes(templateId)){assert.equal(rec.call_direction,'inbound');assert.equal(rec.skill,'inbound-inspection-report');assert.doesNotMatch(rec.executor_log,/generate_yuhangshebao_report/);}
        for (const f of outputs) assert.ok(fs.statSync(path.resolve(f)).size > 500);
        console.log(templateId + ': PASS (' + outputs.length + ' outputs)');
      }
      db.close();
    `;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: dir, encoding: 'utf8', timeout: 110000,
      env: { ...process.env, AIOPS_PYTHON: pythonBin(), PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const validate = spawnSync(pythonBin(), ['-B', '-c', `
from pathlib import Path
from zipfile import ZipFile
from docx import Document
from openpyxl import load_workbook
root = Path(${JSON.stringify(dir)})
for f in (root / 'data/xj-reports/output').rglob('*'):
    if f.suffix not in ('.docx', '.xlsx'): continue
    with ZipFile(f) as z: assert z.testzip() is None
    if f.suffix == '.docx': assert Document(f).paragraphs
    else: assert load_workbook(f, read_only=True).active.max_row > 1
`], { encoding: 'utf8' });
    assert.equal(validate.status, 0, validate.stderr);
    console.log(run.stdout.trim());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
