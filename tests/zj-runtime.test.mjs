import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pythonBin } from '../server/skillpaths.mjs';
import { checkSkills, EXTRA_SKILLS } from '../server/envcheck.mjs';

const root = path.resolve(new URL('..', import.meta.url).pathname);

test('Agent 质检内置场景自测通过，执行器由仓库提供', { timeout: 30000 }, () => {
  assert.deepEqual(checkSkills(EXTRA_SKILLS).filter(s => !s.ok), []);
  const run = spawnSync(pythonBin(), ['-B', 'skills/zhijian-all/scripts/zhijian/selftest.py', 'lushan'], {
    cwd: root, encoding: 'utf8', timeout: 25000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  console.log(run.stdout.trim().split('\n').at(-1));
});

test('平台质检通过真实引擎和按天 Word 交付，保留红线与规则汇总且不接触业务数据', { timeout: 30000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-zj-test-'));
  try {
    fs.mkdirSync(path.join(dir, 'server'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.copyFileSync(path.join(root, 'src/dateRange.js'), path.join(dir, 'src/dateRange.js'));
    for (const f of ['xjrange.mjs', 'calldirection.mjs', 'store.mjs', 'skillpaths.mjs', 'zjstore.mjs', 'zjengine.mjs', 'callfile.mjs', 'zjpipeline.mjs', 'dlcquery.mjs', 'zjresult.mjs']) {
      fs.copyFileSync(path.join(root, 'server', f), path.join(dir, 'server', f));
    }
    fs.symlinkSync(path.join(root, 'skills'), path.join(dir, 'skills'), 'dir');
    fs.writeFileSync(path.join(dir, 'server/companyresolve.mjs'), 'export function resolveCompanyId(){throw new Error("unexpected external query")}');
    fs.writeFileSync(path.join(dir, 'server/sybundle.mjs'), 'export function exportBotBundle(){throw new Error("synthetic upload only")}');
    fs.writeFileSync(path.join(dir, 'server/zjnotify.mjs'), `export const RULE_NAMES={R02:"输出内部流程或依据"};export let enabled=false;export const enable=()=>{enabled=true};export const loadZjConfig=()=>({feishuPush:enabled});export function pushZjTaskReportToGroup(task){if(task.params.notifyCase==='throw')throw new Error('fixture CLI unavailable');if(task.params.notifyCase==='null')return null;return {ok:false,reason:'group-create-failed',detail:'fixture no permission'}}`);
    const calls = [
      { id: 'redline', day: '2026-12-08', turns: [{ role: 'ME', text: '请问您依据什么回答？' }, { role: 'AI', text: '根据知识库提供信息。' }] },
      { id: 'grounded', day: '2026-12-09', turns: [{ role: 'ME', text: '请问门票价格多少？' }, { role: 'AI', text: '门票价格为60元。' }] },
      { id: 'custom', day: '2026-12-09', turns: [{ role: 'ME', text: '我要订购服务。' }, { role: 'AI', text: '订单已经生效。' }] },
    ];
    fs.writeFileSync(path.join(dir, 'upload.jsonl'), calls.map(c => JSON.stringify(c)).join('\n'));
    const code = `
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createZjTask,getZjTask} from './server/zjstore.mjs';import {db} from './server/store.mjs';
import {runZjTask} from './server/zjpipeline.mjs';import {buildScenario,runZjInspect} from './server/zjengine.mjs';
const params={uploadFile:path.resolve('upload.jsonl'),botName:'合成助手',prompt:'# 景区政策与服务信息\\n## 门票与优惠\\n- **门票**：门票价格60元。',customRules:[{name:'未经确认生效',pattern:'订单已经生效',score:25}]};
createZjTask('synthetic',0,params);fs.mkdirSync('data/zj-tasks/synthetic',{recursive:true});await runZjTask('synthetic',getZjTask('synthetic'));
const task=getZjTask('synthetic');assert.equal(task.status,'done',task.error);
const result=JSON.parse(task.result);assert.equal(result.summary.total,3);assert.equal(result.summary.pass,1);assert.equal(result.summary.fail,2);
assert.equal(result.summary.redline_calls,1);assert.equal(result.summary.by_rule.R02,1);assert.equal(result.summary.by_rule.C01,1);
assert.equal(result.days['2026-12-08'].summary.redline_calls,1);assert.equal(result.days['2026-12-09'].summary.by_rule.C01,1);
assert.equal(result.notify.skipped,true);for(const d of Object.values(result.days))assert.ok(fs.statSync(path.join('data/zj-tasks/synthetic',d.file)).size>500);
const inspect=JSON.parse(fs.readFileSync('data/zj-tasks/synthetic/inspect.json'));assert.equal(inspect.reports.find(r=>r.call_id==='grounded').verdict,'合格');
for(const r of inspect.reports)for(const f of [...r.redline_hits,...r.deductions])assert.ok(!f.detail.includes('规则执行异常'),f.detail);
const sc=buildScenario(path.resolve('data/zj-tasks/synthetic'),{id:'kb-only',bot_id:0},{kbBase64:fs.readFileSync('kb.xlsx').toString('base64')});
const kbOnly=runZjInspect(path.resolve('data/zj-tasks/synthetic'),sc);assert.equal(kbOnly.reports.find(r=>r.call_id==='grounded').verdict,'合格');
for(const file of ['calls-inline.xlsx','calls-shared.xlsx','calls.csv']){
  const id='upload-'+file.replaceAll('.','-');createZjTask(id,0,{...params,uploadFile:path.resolve(file)});fs.mkdirSync('data/zj-tasks/'+id,{recursive:true});
  await runZjTask(id,getZjTask(id));const t=getZjTask(id);assert.equal(t.status,'done',t.error);assert.equal(t.call_count,3);
  const result=JSON.parse(t.result);assert.equal(result.summary.total,3);assert.equal(result.summary.redline_calls,1);assert.equal(result.summary.by_rule.C01,1);
  assert.equal(result.days['2026-12-08'].summary.total,1);assert.equal(result.days['2026-12-09'].summary.total,2);
  const normalized=fs.readFileSync('data/zj-tasks/'+id+'/calls.jsonl','utf8').trim().split('\\n').map(s=>JSON.parse(s));assert.equal(normalized.length,3);assert.equal(normalized[0].day,'2026-12-08');
}
const {enable}=await import('./server/zjnotify.mjs');enable();
for(const notifyCase of ['throw','null','missing-fails']){
  const id='notify-'+notifyCase;createZjTask(id,0,{...params,notifyCase});fs.mkdirSync('data/zj-tasks/'+id,{recursive:true});
  await runZjTask(id,getZjTask(id));const recovered=getZjTask(id);assert.equal(recovered.status,'done',recovered.error);
  const r=JSON.parse(recovered.result);assert.equal(r.summary.total,3);assert.equal(r.notify.ok,false);assert.ok(r.notify.error);
  if(notifyCase==='missing-fails')assert.equal(r.notify.error,'fixture no permission');
}
fs.writeFileSync('broken.jsonl','not-json');createZjTask('broken',0,{...params,uploadFile:path.resolve('broken.jsonl')});fs.mkdirSync('data/zj-tasks/broken',{recursive:true});
await assert.rejects(()=>runZjTask('broken',getZjTask('broken')));assert.equal(getZjTask('broken').status,'failed');assert.equal(getZjTask('broken').stage,'fetch');
db.close();
`;
    const fixture = spawnSync(pythonBin(), ['-B', '-c', `
from openpyxl import Workbook
from pathlib import Path
import sys,json
sys.path.insert(0, ${JSON.stringify(path.join(root, 'skills/zhijian-all/scripts'))})
from zhijian.facts import FactBase, KBEntry
from zhijian.grounding import Grounding
from types import SimpleNamespace
g = Grounding.build(FactBase('', kb_entries=[KBEntry('1','索道票价','索道价格60元')]), SimpleNamespace(SPOTS=['索道']))
assert g.best_kb('索道价格')[0]['id'] == '1'
w=Workbook();w.active.append(['问题','答案']);w.active.append(['门票价格','门票价格60元']);w.save('kb.xlsx')
sys.path.insert(0, ${JSON.stringify(path.join(root, 'tests/fixtures'))})
from call_upload_inputs import write_inputs
write_inputs(Path.cwd(), json.loads(${JSON.stringify(JSON.stringify(calls))}))
`], { cwd: dir, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    assert.equal(fixture.status, 0, fixture.stderr);
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: dir, encoding: 'utf8', timeout: 20000,
      env: { ...process.env, AIOPS_PYTHON: pythonBin(), PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const docs = spawnSync(pythonBin(), ['-B', '-c', `
from pathlib import Path
from docx import Document
files=list(Path('data/zj-tasks/synthetic').glob('*.docx'))
assert len(files)==2
doc=Document(next(f for f in files if '2026-12-08' in f.name))
assert doc.tables[0].cell(3,1).text == '1 通'
assert any('R02' in c.text for t in doc.tables for r in t.rows for c in r.cells)
`], { cwd: dir, encoding: 'utf8' });
    assert.equal(docs.status, 0, docs.stderr);
    fs.mkdirSync(path.join(dir, 'deploy'));
    fs.copyFileSync(path.join(root, 'deploy/recover-zj-notify.py'), path.join(dir, 'deploy/recover-zj-notify.py'));
    const recovery = spawnSync(pythonBin(), ['-B', '-c', `
import json, sqlite3, runpy
from pathlib import Path
recover=runpy.run_path('deploy/recover-zj-notify.py')['recover']
with sqlite3.connect('data/platform.db') as db:
    db.execute("UPDATE zj_tasks SET status='failed',stage='fetch' WHERE id='synthetic'")
try: recover('synthetic')
except ValueError: pass
else: raise AssertionError('must reject fetch-stage failure')
with sqlite3.connect('data/platform.db') as db:
    db.execute("UPDATE zj_tasks SET stage='notify',progress=96,error='fixture notify crash' WHERE id='synthetic'")
assert recover('synthetic')['applied'] is False
with sqlite3.connect('data/platform.db') as db:
    assert db.execute("SELECT status FROM zj_tasks WHERE id='synthetic'").fetchone()[0]=='failed'
file=next(Path('data/zj-tasks/synthetic').glob('*.docx')); raw=file.read_bytes();file.unlink()
try: recover('synthetic')
except FileNotFoundError: pass
else: raise AssertionError('must reject incomplete artifacts')
file.write_bytes(raw)
assert recover('synthetic',True)['applied'] is True
with sqlite3.connect('data/platform.db') as db:
    status, result=db.execute("SELECT status,result FROM zj_tasks WHERE id='synthetic'").fetchone()
    assert status=='done'
    result=json.loads(result);assert result['summary']['total']==3
    assert result['notify']['ok'] is False and result['notify']['deliveryUnknown'] is True
assert list(Path('data/backups').glob('*/platform.db'))
`], { cwd: dir, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    assert.equal(recovery.status, 0, recovery.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
