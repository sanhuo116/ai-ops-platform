import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('关键词真实队列：有限重试、跨轮累计、失败不复活、恢复中断、手动重置、串行与去重', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-keyword-test-'));
  try {
    fs.mkdirSync(path.join(dir, 'server'));
    for (const name of ['kwrunner.mjs', 'store.mjs']) fs.copyFileSync(new URL('../server/' + name, import.meta.url), path.join(dir, 'server', name));
    fs.writeFileSync(path.join(dir, 'server/llm.mjs'), `export let available=true;export const getKey=()=>available?'fixture-key':null;export const setKey=v=>available=v;`);
    fs.writeFileSync(path.join(dir, 'server/gen.mjs'), `
export const stats={calls:[],adapt:0,active:0,maxActive:0};
export async function generateOne(q){
 stats.calls.push(q);stats.active++;stats.maxActive=Math.max(stats.maxActive,stats.active);
 try{await new Promise(r=>setTimeout(r,5));if(q==='fatal')throw Object.assign(new Error('LLM HTTP 401'),{noRetry:true});
 return {verified:{ok:true,general:[{text:q,hit:true}],negatives:[]},general:[q],negatives:['反例'],regex:'正则',source:'fixture'};
 }finally{stats.active--;}
}
export async function adaptToUserLists(q,g,n){stats.adapt++;return {ok:g[0]==='pass',reason:'泛化未中1',regex:'保留正则',verified:{ok:false},rounds:1};}
`);
    const source = `
import assert from 'node:assert/strict';
const realTimeout=globalThis.setTimeout;globalThis.setTimeout=(fn,ms,...args)=>realTimeout(fn,Math.min(ms,1),...args);
const {createKwTask,updateKwTask,getKwTask,createKwBatch,getKwBatch,db}=await import('./server/store.mjs');
const {stats}=await import('./server/gen.mjs');const {setKey}=await import('./server/llm.mjs');
const {enqueue,enqueueAdapt,resumeAll,resetKwTask,retryBatchFailed,MAX_ATTEMPTS}=await import('./server/kwrunner.mjs');
assert.equal(MAX_ATTEMPTS,6);
const add=(id,status='queued',result={})=>{createKwTask(id,{question:id,mode:'single'});updateKwTask(id,{status,result});};
add('capped','queued',{attempts:1105,lastDiagnosis:'历史诊断'});await enqueue('capped');
assert.equal(getKwTask('capped').status,'failed');assert.equal(stats.calls.length,0);assert.equal(getKwTask('capped').result.attempts,1105);
add('terminal','failed',{attempts:2});await enqueue('terminal');assert.equal(stats.calls.length,0);
add('one');add('two');await Promise.all([enqueue('one'),enqueue('one'),enqueue('two')]);
assert.equal(stats.maxActive,1);assert.equal(stats.calls.filter(x=>x==='one').length,1);
add('adapt');await enqueueAdapt('adapt',['no'],['n'],'old');assert.equal(getKwTask('adapt').status,'queued');assert.equal(getKwTask('adapt').result.attempts,5);
await enqueueAdapt('adapt',['no'],['n'],'old');assert.equal(getKwTask('adapt').status,'failed');assert.equal(getKwTask('adapt').result.attempts,6);assert.equal(stats.adapt,6);
assert.equal(getKwTask('adapt').result.regex,'保留正则');
setKey(false);add('missing');const before=stats.calls.length;await enqueue('missing');assert.equal(getKwTask('missing').status,'failed');assert.equal(stats.calls.length,before);
add('manual');await enqueueAdapt('manual',['pass'],['n'],'old');assert.equal(getKwTask('manual').status,'done');
setKey(true);assert.equal(resetKwTask('terminal'),true);assert.equal(getKwTask('terminal').result.attempts,0);await enqueue('terminal');assert.equal(getKwTask('terminal').status,'done');
add('fatal');await enqueue('fatal');assert.equal(getKwTask('fatal').status,'failed');assert.equal(getKwTask('fatal').result.attempts,1);
createKwBatch('batch',{name:'fixture',total:1});createKwTask('batch-task',{question:'batch',mode:'batch',batchId:'batch',seq:1});
updateKwTask('batch-task',{status:'failed',result:{attempts:6,intent:'保留信息',regex:'旧正则',pendingAdapt:{general:['pass'],negatives:['n'],prevRegex:'旧正则'}}});
await retryBatchFailed('batch');assert.equal(getKwTask('batch-task').result.intent,'保留信息');assert.equal(getKwTask('batch-task').status,'done');assert.equal(getKwBatch('batch').status,'done');
add('interrupted','running');const failuresBefore=getKwTask('capped').result.attempts;
assert.equal(resumeAll(),1);await new Promise(r=>realTimeout(r,40));assert.equal(getKwTask('interrupted').status,'done');
assert.equal(getKwTask('capped').status,'failed');assert.equal(getKwTask('capped').result.attempts,failuresBefore);assert.equal(getKwTask('fatal').status,'failed');
db.close();
`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', source], { cwd: dir, env: { ...process.env, KW_MAX_ATTEMPTS: '6' }, encoding: 'utf8', timeout: 10000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    fs.rmSync(path.join(dir, 'data'), { recursive: true, force: true });
    const invalid = spawnSync(process.execPath, ['--input-type=module', '-e', `import {MAX_ATTEMPTS} from './server/kwrunner.mjs';if(MAX_ATTEMPTS!==60)process.exit(1);`], { cwd: dir, env: { ...process.env, KW_MAX_ATTEMPTS: 'Infinity' }, encoding: 'utf8', timeout: 5000 });
    assert.equal(invalid.status, 0, invalid.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
