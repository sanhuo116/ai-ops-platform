import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';
import {validateGdSelectors,requiresGdBot} from '../src/gdOrderInput.js';
import {normalizePlan,validatePlan} from '../server/gdplan.mjs';
import {inheritPlan,operationDefaults} from '../src/gdOperationSpec.js';
import {explainGaps} from '../src/gdGuidance.js';

test('制作与呼出巡检无需Bot，呼入巡检及优化必填Bot，三类租户长编号无精度损失',()=>{
 for(const type of ['话术制作','话术巡检','话术优化'])for(const call_direction of ['inbound','outbound']){
  const o={type,tenant_id:'900719925474099333',bot_id:'6090720',call_direction};
  const needBot=type==='话术优化'||type==='话术巡检'&&call_direction==='inbound';
  assert.equal(requiresGdBot(type,call_direction),needBot);
  assert.doesNotThrow(()=>validateGdSelectors(o));
  for(const key of (needBot?['tenant_id','bot_id']:['tenant_id']))for(const value of ['',undefined,'名称（67966）','0','1.2','-3','1e3','NaN'])assert.throws(()=>validateGdSelectors({...o,[key]:value}),/正整数编号/);
  assert.doesNotThrow(()=>validateGdSelectors({...o,call_direction:'outbound'}));
  if(!needBot){assert.doesNotThrow(()=>validateGdSelectors({...o,bot_id:''}));assert.doesNotThrow(()=>validateGdSelectors({...o,bot_id:undefined}));assert.throws(()=>validateGdSelectors({...o,bot_id:'错误编号'}),/正整数编号/);}
  if(type!=='话术制作')for(const value of ['',undefined,'both'])assert.throws(()=>validateGdSelectors({...o,call_direction:value}),/请选择通话方向/);
 }
});

test('结构化租户、Bot和方向优先于模型和旧名称，报告质检优化均继承，方向冲突阻止下发',()=>{
 const order={type:'话术巡检',media:'语音',version:'saas',engine:'agent',receiver:'三火',due_date:'2026-12-31',tenant_id:'67966',tenant_name:'错误租户（999）',bot_id:'6090720',call_direction:'inbound',requirements:'旧备注可能提到外呼，实际按表单选择',period:'2026-12-01~2026-12-03',attachments:[]};
 const raw={operations:[{kind:'prompt',params:{tenantName:'错误租户'}},...['xj','zj','ao','saas'].map(kind=>({kind,params:{tenantId:'999',botId:'999',table:'outbound'}}))]};
 const plan=normalizePlan(raw,order);assert.equal(plan.operations[0].params.tenantId,'67966');assert.equal(plan.operations[0].params.tenantName,undefined);
 for(const op of plan.operations.slice(1)){assert.equal(op.params.table,'inbound');assert.equal(op.params.tenantId,'67966');assert.equal(op.params.botId,'6090720');}
 const after=inheritPlan(plan,{...order,call_direction:'outbound'},order);for(const op of after.operations.slice(1))assert.equal(op.params.table,'outbound');
 for(const kind of ['xj','zj','ao','saas'])assert.equal(operationDefaults(kind,order).table,'inbound');
 const report={operations:[{id:'report',selected:true,kind:'xj',params:{tenantId:'67966',botId:'6090720',table:'outbound',templateId:'saas-general',periodStart:'2026-12-01',periodEnd:'2026-12-03'}}]};
 report.gaps=validatePlan(order,report);assert.ok(report.gaps.some(g=>/方向与工单选择不一致/.test(g)));const issue=explainGaps(report,order).find(g=>g.field==='table');assert.equal(issue.owner,'submitter');assert.match(issue.action,/呼入还是外呼/);
 report.operations[0].params.table='inbound';assert.deepEqual(validatePlan(order,report),[]);
});

test('真实制作和呼出巡检表单隐藏Bot，呼入巡检及优化保留必填Bot',async()=>{
 const dir=fs.mkdtempSync(path.resolve('data/diagnostics/gd-selectors-ssr-'));
 try{
  execFileSync(path.resolve('node_modules/.bin/vite'),['build','--ssr','components/GdOrderSelectors.jsx','--outDir',dir],{stdio:'pipe'});
  const {GdCallDirection,GdTenantBotFields}=await import(pathToFileURL(path.join(dir,'GdOrderSelectors.js')));
  for(const type of ['话术制作','话术巡检','话术优化'])for(const callDirection of ['','inbound','outbound']){
   const html=renderToStaticMarkup(React.createElement(React.Fragment,null,React.createElement(GdCallDirection,{type,value:'',onChange:()=>{}}),React.createElement(GdTenantBotFields,{type,callDirection,tenantId:'67966',botId:'6090720',onTenantChange:()=>{},onBotChange:()=>{}})));
   const needBot=type==='话术优化'||type==='话术巡检'&&callDirection==='inbound';
   assert.match(html,/name="tenant_id"[^>]*required=""/);if(!needBot)assert.doesNotMatch(html,/name="bot_id"|Bot ID/);else assert.match(html,/name="bot_id"[^>]*required=""/);assert.doesNotMatch(html,/租户名称|tenant_name|checked=""/);
   if(type==='话术制作')assert.doesNotMatch(html,/name="call_direction"/);
   else {assert.match(html,/required="" value="inbound"/);assert.match(html,/required="" value="outbound"/);assert.match(html,/呼入（用户打进来）/);assert.match(html,/呼出（机器人主动拨打）/);}
  }
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
