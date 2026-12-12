import {test}from'node:test';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import os from'node:os';import{spawnSync}from'node:child_process';
import{pythonBin}from'../server/skillpaths.mjs';import{validateReviews}from'../skills/inbound-inspection-report/scripts/review.mjs';import{validateCase,citationSource,resolveSources,resolveCaseQuotes,validateAudit}from'../skills/inbound-inspection-report/scripts/finalize.mjs';import{runInboundReport}from'../server/inboundreport.mjs';

test('逐通分析拒绝伪造引文、错误角色与重复ID，未知转人工不能冒充优秀',()=>{
 const calls=[{id:'1',metadata:{transfer_status:null},turns:[{role:'用户',text:'几点开门？谢谢，清楚了。'},{role:'AI',text:'九点。'}]}],row={id:'1',topic:'时间',summary:'咨询开放时间',outcome:'resolved',accept_quote:'谢谢，清楚了。',dissatisfied_quote:'',issues:[],reason:'回答与认可明确'};
 assert.equal(validateReviews([{...row}],calls,['时间'])[0].good_candidate,false);calls[0].metadata.transfer_status=0;assert.equal(validateReviews([{...row}],calls,['时间'])[0].good_candidate,true);
 assert.throws(()=>validateReviews([{...row,accept_quote:'谢谢，我清楚了。'}],calls,['时间']),/引文/);assert.throws(()=>validateReviews([{...row,accept_quote:'九点。'}],calls,['时间']),/引文/);
 assert.throws(()=>validateReviews([{...row},{...row}],calls,['时间']),/数量/);
 const source={prompts:[],knowledge:[{id:'k1',answers:['九点开放。']}]},c={id:'1',title:'合成案例',user_quote:'几点开门？',ai_quote:'九点。',accept_quote:'谢谢，清楚了。',finding:'完整解决',action:'保留',sources:[{id:'k1',quote:'九点开放。'}]};assert.equal(validateCase(c,calls,source,'good'),c);assert.equal(resolveCaseQuotes({...c,user_ref:'T0001',ai_ref:'T2',extra_ai_refs:['T2'],accept_ref:'T0001'},calls).extra_ai_quotes[0],'九点。');assert.throws(()=>validateCase({...c,extra_ai_quotes:['编造的补充答复']},calls,source,'good'),/补充AI引文/);assert.throws(()=>resolveCaseQuotes({...c,user_ref:'T0001',ai_ref:'T0001',accept_ref:''},calls),/角色无效/);assert.equal(citationSource(source).references[0].text,'九点开放。');assert.equal(resolveSources({...c,sources:['R1']},source).sources[0].quote,'九点开放。');assert.throws(()=>resolveSources({...c,sources:['R9999']},source),/片段编号/);assert.throws(()=>validateCase({...c,sources:[{id:'k1',quote:'十点开放。'}]},calls,source,'good'),/政策引文/);calls[0].metadata.transfer_status=1;assert.throws(()=>validateCase(c,calls,source,'good'),/优秀案例/);
});

test('自动化依次读取prod、传递明确呼入周期、全量审核并交付两文件，串租户即停止',{timeout:15000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'inbound-flow-'));try{
 const commands=[],stages=[],rec={bot_id:'123',tenant_id:'456',tenant:'合成',period_start:'2026-11-29',period_end:'2026-12-02'};const runDir=path.join(dir,'run'),out=path.join(dir,'out');fs.mkdirSync(runDir);fs.mkdirSync(out);
 const deps={command:async args=>{commands.push(args);if(args.includes('export')){const base=args[args.indexOf('--out')+1];fs.mkdirSync(base,{recursive:true});fs.writeFileSync(path.join(base,'snapshot.json'),JSON.stringify({bot_id:123,environment:'prod',robot:{companyId:456}}));}else if(args[0].endsWith('extract.py')){const e=args[args.indexOf('--out')+1];fs.mkdirSync(e,{recursive:true});fs.writeFileSync(path.join(e,'manifest.json'),JSON.stringify({instance_count:2,log_count:4}));}else if(args[0].endsWith('report.py')){fs.writeFileSync(path.join(out,'合成呼入巡检报告.docx'),'x'.repeat(600));fs.writeFileSync(path.join(out,'合成呼入巡检报告.pdf'),'x'.repeat(600));}},review:async()=>stages.push('review'),finalize:async()=>stages.push('finalize')};
 const r=await runInboundReport(rec,null,runDir,out,()=>{},deps);assert.equal(r.outputs.length,2);assert.equal(r.fetchRows,2);assert.deepEqual(stages,['review','finalize']);assert.ok(commands[0].includes('prod'));const fetch=commands.find(a=>a[0].endsWith('extract.py'));assert.equal(fetch[fetch.indexOf('--tenant')+1],'456');assert.equal(fetch[fetch.indexOf('--bot')+1],'123');assert.equal(fetch[fetch.indexOf('--start')+1],'2026-11-29');assert.equal(fetch[fetch.indexOf('--end')+1],'2026-12-02');
 await assert.rejects(()=>runInboundReport({...rec,tenant_id:'999'},null,runDir,out,()=>{},deps),/所属租户/);await assert.rejects(()=>runInboundReport({...rec,bot_id:''},null,runDir,out,()=>{},deps),/Bot ID/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('呼入取数排序与统计、真实DOCX/PDF导出回归，不使用网络',{timeout:120000},()=>{
 const r=spawnSync(pythonBin(),['-B','tests/test_inbound_report.py'],{encoding:'utf8',timeout:110000});assert.equal(r.status,0,r.stdout+r.stderr);
});

test('独立审核检查报告判断有无证据，待优化案例确有问题也须通过支持度审核',()=>{
 const result={cases:[{id:'1',finding_supported:true,reason:'优秀答复有原文支持'},{id:'2',finding_supported:true,reason:'待优化的算错金额确有原文证明'}]};assert.equal(validateAudit(result,['1','2']).length,2);assert.throws(()=>validateAudit({cases:[{id:'1',finding_supported:false,reason:'引用不同活动'}]},['1']),/引用不同活动/);assert.throws(()=>validateAudit({cases:[result.cases[0],result.cases[0]]},['1','2']),/结构无效/);assert.throws(()=>validateAudit({cases:[]},['1']),/数量不完整/);
});
