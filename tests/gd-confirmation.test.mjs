import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {normalizePlan,validatePlan} from '../server/gdplan.mjs';
import {understandingPoints,selectOperation,confirmProposedPlan} from '../src/gdConfirmation.js';
const order={id:'example',receiver:'三火',due_date:'2026-12-10',type:'话术制作',media:'语音',version:'saas',engine:'agent',tenant_id:'67966',tenant_name:'公安saas测试账号',requirements:'根据材料制作一个agent给客户体验',attachments:[{name:'资料.xlsx'}]};

test('分析兼容中文操作名和模块名，建议不再被静默丢弃，保留依赖与新bot引用',()=>{
 const plan=normalizePlan({summary:'制作后优化',operations:[{id:'demo',kind:'prompt制作',params:{}},{id:'improve',kind:'Agent自动优化',selected:false,dependsOn:['demo'],params:{botId:'@demo.botId',mode:'draft'}}]},order);
 assert.equal(plan.operations.length,2);assert.equal(plan.operations[0].kind,'prompt');assert.equal(plan.operations[0].selected,true);assert.equal(plan.operations[0].params.tenantId,order.tenant_id);assert.equal(plan.operations[0].params.materialFiles,'0');assert.equal(plan.operations[1].selected,false);assert.deepEqual(plan.operations[1].dependsOn,['op1']);assert.equal(plan.operations[1].params.botId,'@op1.botId');
 for(const operations of [[],[{kind:'未知能力'}],[{kind:'prompt',selected:'false'}],[{kind:'prompt',id:'dup'},{kind:'kw',id:'dup'}]])assert.throws(()=>normalizePlan({operations},order),/重新分析/);
});
test('大型材料仍显示建议操作，但生成器容量和解析问题提前列入待补充项',()=>{
 const plan=normalizePlan({operations:[{kind:'prompt',params:{}}]},order,[{index:0,name:'资料.xlsx',text:'规则'.repeat(8000),kb:[],error:'请提供重点摘要'}]);plan.gaps=validatePlan(order,plan);
 assert.ok(plan.gaps.some(g=>g.includes('11000字')));assert.ok(plan.gaps.some(g=>g.includes('请提供重点摘要')));
 const points=understandingPoints(plan,order);assert.deepEqual(points.map(p=>p.number),['一','二','三','四','五']);assert.match(points[1].text,/prompt制作/);assert.equal(points[3].warning,true);assert.match(points[4].text,/先由接收人检查/);
});
test('确认一次即保存并下发服务端最新版本；缺料、保存失败或版本冲突时不下发',async()=>{
 const calls=[],current={...order,workflow:{revision:7,plan:{operations:[{selected:true}],gaps:[]}}};
 const result=await confirmProposedPlan({dirty:true,order:current,save:async()=>{calls.push('save');return{...current,workflow:{...current.workflow,revision:8}}},confirm:async revision=>{calls.push(revision);return'processing'}});assert.equal(result,'processing');assert.deepEqual(calls,['save',8]);
 let dispatched=0;const confirm=async()=>{dispatched++};
 await assert.rejects(confirmProposedPlan({dirty:true,order:current,save:async()=>({...current,workflow:{...current.workflow,plan:{...current.workflow.plan,gaps:['请补充期望交付日期']}}}),confirm}),/期望交付日期/);
 await assert.rejects(confirmProposedPlan({dirty:true,order:current,save:async()=>{throw Error('方案已更新')},confirm}),/方案已更新/);assert.equal(dispatched,0);
 await assert.rejects(confirmProposedPlan({dirty:false,order:current,confirm:async()=>{throw Error('方案已更新，请重新核对')}}),/重新核对/);
});
test('操作依赖自动跟随确认与跳过，独立操作不受影响，循环依赖不会死循环',()=>{
 const ops=[{id:'a',selected:false},{id:'b',selected:false,dependsOn:['a']},{id:'c',selected:false,dependsOn:['b']},{id:'independent',selected:true}];
 const selected=selectOperation(ops,'c',true);assert.ok(selected.every(o=>o.selected));
 const skipped=selectOperation(selected,'a',false);assert.deepEqual(skipped.map(o=>o.selected),[false,false,false,true]);
 assert.ok(selectOperation([{id:'a',dependsOn:['b']},{id:'b',dependsOn:['a']}],'a',true).every(o=>o.selected));
});
test('工单页面五点理解与操作清单同区，移除手工选类型入口并安全高亮用户内容',async()=>{
 const dir=fs.mkdtempSync(path.resolve('data/diagnostics/gd-confirmation-ssr-'));
 try{
 execFileSync(path.resolve('node_modules/.bin/vite'),['build','--ssr','components/GdWorkflow.jsx','--outDir',dir],{stdio:'pipe'});
 const {default:GdWorkflow,HighlightedText,GuidancePanel}=await import(pathToFileURL(path.join(dir,'GdWorkflow.js')));
 const plan=normalizePlan({summary:'制作体验Agent',operations:[{kind:'prompt',reason:'需要创建供客户体验的新Agent',params:{}}]},order);plan.gaps=validatePlan(order,plan);
 const html=renderToStaticMarkup(React.createElement(GdWorkflow,{order:{...order,status:'awaiting_scope',workflow:{revision:1,submitter_id:'account:owner',plan,jobs:[],notifications:[]}},user:{id:'owner'},onChange:()=>{}}));
 assert.ok(html.indexOf('工单信息')<html.indexOf('需求理解与操作确认'));assert.match(html,/一、需求目标/);assert.match(html,/五、交付与确认流程/);assert.match(html,/系统建议操作/);assert.match(html,/确认操作并下发工单/);assert.doesNotMatch(html,/添加其他操作|添加操作类型|aria-label="需求理解"/);assert.match(html,/<strong[^>]*>67966<\/strong>/);
 const {explainGaps}=await import('../src/gdGuidance.js');const needs={...plan,operations:[{id:'op1',kind:'saas',selected:true,params:{botId:'6090720',tenantId:'279220',callSource:'fetch',days:0,table:'outbound'},dependsOn:[]}]};needs.gaps=validatePlan(order,needs);const issueHtml=renderToStaticMarkup(React.createElement(GuidancePanel,{issues:explainGaps(needs,order)}));assert.match(issueHtml,/怎么处理：/);assert.match(issueHtml,/举个例子：/);assert.match(issueHtml,/日历|2026-11-28/);assert.match(issueHtml,/href="#gd-op1-periodStart"/);assert.doesNotMatch(issueHtml,/NaN/);
 const needsHtml=renderToStaticMarkup(React.createElement(GdWorkflow,{order:{...order,status:'needs_info',workflow:{revision:2,submitter_id:'account:owner',plan:needs,jobs:[],notifications:[]}},user:{id:'owner'},onChange:()=>{}}));assert.match(needsHtml,/id="gd-op1-periodStart"/);assert.match(needsHtml,/保存草稿（可选）/);assert.match(needsHtml,/已带入的信息与其他参数/);
 const escaped=renderToStaticMarkup(React.createElement(HighlightedText,{order:{tenant_name:'A+[公司](测试)'},text:'A+[公司](测试) <script>alert(1)</script>'}));assert.match(escaped,/<strong[^>]*>A\+\[公司\]\(测试\)<\/strong>/);assert.doesNotMatch(escaped,/<script>/);assert.match(escaped,/&lt;script&gt;/);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
