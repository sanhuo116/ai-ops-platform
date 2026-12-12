import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pythonBin } from '../server/skillpaths.mjs';

const root = path.resolve(new URL('..', import.meta.url).pathname);
test('副本基线→最小修复→完整回归；质检问题滚动追加不丢原案；审核拒绝不能冻结', { timeout: 30000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-ao-flow-'));
  try {
    fs.cpSync(path.join(root, 'server'), path.join(dir, 'server'), { recursive: true });
    fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true });
    fs.symlinkSync(path.join(root, 'skills'), path.join(dir, 'skills'), 'dir');
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
      import {createAoTask,getAoTask} from './server/aostore.mjs';import {db} from './server/store.mjs';
      import {runAoTask,freezeCases} from './server/aoworkflow.mjs';
      const put=(file,data)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(data));};
      const get=p=>JSON.parse(fs.readFileSync(p));const cmds=[];let applied=false;let personas=0;
      const snapshot={bot_id:1000,environment:'dev',global_config:{},flow_prompts:[{config:{sceneNodeId:10,promptList:[{sortIndex:1,prompt:'景区门票60元，无额外优惠。'}]}}],knowledge:[{knowledgeBaseId:1,standardQuestion:'门票多少钱',knowledgeBaseAnswerList:[{answer:'门票60元'}]}]};
      const cli=async args=>{
        cmds.push(args);const opt=k=>args[args.indexOf(k)+1];
        if(args[0].endsWith('safe_clone.py')){put(opt('--out')+'/clone.json',{sourceBotId:999,targetBotId:1000});return JSON.stringify({sourceBotId:999,targetBotId:1000});}
        if(args[1]==='export'){put(opt('--out')+'/snapshot.json',snapshot);put(opt('--out')+'/manifest.json',{bot_id:1000});return '{}';}
        if(args[1]==='lint')return JSON.stringify({valid:true,casebank_sha256:'test-hash'});
        if(args[1]==='freeze'){put(opt('--out'),{bank:get(opt('--bank')),lint:{casebank_sha256:'test-hash'}});return '{}';}
        if(args[1]==='run'){
          assert.equal(args[2],'1000');const d=opt('--out'),bank=get(opt('--frozen')).bank;
          put(d+'/run-info.json',{bot_id:1000});put(d+'/frozen-bank.json',{bank});put(d+'/config-after/snapshot.json',snapshot);
          for(const c of bank)put(d+'/'+createHash('sha256').update(c.id).digest('hex').slice(0,24)+'.json',{case_id:c.id,output:{bot_id:1000,environment:'dev',turns:c.turns.map(t=>({user:t.user,assistant:applied?'门票60元':'门票免费',complete:true})),events:[]}});
          return '{}';
        }
        if(args[1]==='review')return '{}';
        if(args[1]==='finalize'){const bank=get(opt('--run')+'/frozen-bank.json').bank;const fail=opt('--run').endsWith('run-v0')&&!opt('--run').includes('/rolling/');return JSON.stringify({cases:bank.length,pass:fail?0:bank.length,fail:fail?bank.length:0,blocked:0,resources_stable:true});}
        if(args[1]==='prompt-plan'){assert.equal(args[2],'1000');put(opt('--out'),{bot_id:1000});return '{}';}
        if(args[0].endsWith('iteration.py')){assert.equal(get(opt('--plan')).bot_id,1000);applied=true;put(opt('--out'),{readback_verified:true,formal_publish:false});return '{}';}
        throw Error('unexpected CLI '+args);
      };
      const model=async messages=>{const s=messages[0].content;const input=JSON.parse(messages[1].content);let out;
        if(s.includes('原子业务规则'))out={entries:input.source==='kb:1'?[{subject:'门票',conditions:[],conclusion:'60元',exceptions:[]}]:[]};
        else if(s.includes('设计VoiceAgent边界'))out={cases:[{category:'边界',source_refs:['kb:1'],turns:[{user:'儿童票多少钱',expected:'60元',expected_action:'none'}]}]};
        else if(s.includes('质检问题转成单案复现'))out={cases:[{category:'质检复现',source_refs:[input.qc.id,'kb:1'],turns:[{user:'学生票多少钱',expected:'60元',expected_action:'none'}]}]};
        else if(s.includes('独立用例审核员'))out={reviews:input.cases.map(c=>({caseId:c.id,approved:true,notes:'符合原文'}))};
        else if(s.includes('逐轮审核真实回复'))out={verdict:input.output.turns[0].assistant==='门票免费'?'FAIL':'PASS',rationale:'已核对门票原文与实际回复'};
        else if(s.includes('已确认失败'))out={kind:'prompt',nodeId:10,variant:1,text:'门票60元，严格按知识答案回复',source_refs:['kb:1'],caseIds:input.failures.map(f=>f.caseId),rationale:'修复错误价格'};
        else if(s.includes('独立审核这一项'))out={approved:true,notes:'保留原政策'};
        else throw Error('unexpected model '+s);
        return {text:JSON.stringify(out)};
      };
      const personaImpl=async()=>{personas++;return {personas:[],cases:[{category:'人设-老人',origins:['persona'],source_refs:['kb:1'],turns:[{user:'老人票多少钱',expected:'60元',expected_action:'none'}]}]};};
      createAoTask('base',{botId:'999',mode:'draft',params:{autoOptimize:true,maxRounds:1}});
      await runAoTask('base',getAoTask('base'),{python:cli,chatImpl:model,personaImpl});
      const t=getAoTask('base');assert.equal(t.status,'done',t.error);assert.equal(t.result.accepted,true);assert.equal(t.result.targetBotId,1000);assert.equal(personas,1);assert.equal(t.result.rounds.length,2);
      const runs=cmds.filter(a=>a[1]==='run');assert.equal(runs.length,2);const original=get('data/ao-tasks/base/casebank.json');assert.equal(original.length,3);
      for(const args of runs)assert.equal(get(args[args.indexOf('--frozen')+1]).bank.length,3);
      createAoTask('rolling',{botId:'999',mode:'draft',params:{rolling:true,autoOptimize:false,collectionRoot:'base',collectionVersion:1,bankParentTaskId:'base'}});
      db.prepare('INSERT INTO ao_case_sources VALUES (?,?,?,?,?,?,?,?,?)').run('qc:new','base','zj:fixture','999',1,'R|c|1',JSON.stringify({call:{id:'c',turns:[{role:'ME',text:'学生票多少钱'}]},finding:{detail:'错误报价'}}),'actor','now');
      await runAoTask('rolling',getAoTask('rolling'),{python:cli,chatImpl:model,personaImpl});
      const rolling=getAoTask('rolling');assert.equal(rolling.status,'done',rolling.error);assert.equal(rolling.result.stat.cases,4);assert.equal(personas,1);
      const expanded=get('data/ao-tasks/rolling/casebank.json');assert.ok(original.every(c=>expanded.some(x=>x.id===c.id)));assert.ok(expanded.some(c=>c.origins.includes('quality')));
      let frozen=false;await assert.rejects(()=>freezeCases([{id:'x',category:'bad',source_refs:['kb:1'],turns:[{user:'x',expected:'x'}]}],[{id:'kb:1',text:'门票60元'}],path.resolve('reject'),{python:async args=>{if(args[1]==='freeze')frozen=true;return JSON.stringify({valid:true,casebank_sha256:'h'});},chatImpl:async()=>({text:JSON.stringify({reviews:[{caseId:'x',approved:false,notes:'原文不支持'}]})})}),/语义审核未通过/);assert.equal(frozen,false);
      // Completed baseline is not called optimized unless full latest bank passed.
      assert.equal(cmds.filter(a=>a[0].endsWith('iteration.py')).length,1);
      applied=false;let crashed=false;
      const crashCli=async args=>{if(args[1]==='run'&&args.includes(path.resolve('data/ao-tasks/crash/run-v1'))&&!crashed){crashed=true;throw Error('fixture crash after applied');}return cli(args);};
      createAoTask('crash',{botId:'999',mode:'draft',params:{autoOptimize:true,maxRounds:1}});
      await runAoTask('crash',getAoTask('crash'),{python:crashCli,chatImpl:model,personaImpl});assert.equal(getAoTask('crash').status,'failed');
      assert.ok(fs.existsSync('data/ao-tasks/crash/apply-v1.json'));
      await runAoTask('crash',getAoTask('crash'),{python:crashCli,chatImpl:model,personaImpl});
      assert.equal(getAoTask('crash').status,'done',getAoTask('crash').error);
      assert.equal(cmds.filter(a=>a[0].endsWith('iteration.py')).length,2);
      assert.equal(cmds.filter(a=>a[1]==='run'&&a.includes(path.resolve('data/ao-tasks/crash/run-v0'))).length,1);
      db.close();console.log('full workflow verified');
    `], { cwd: dir, encoding: 'utf8', timeout: 25000, env: { ...process.env, AIOPS_PYTHON: pythonBin() } });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
