import {test} from 'node:test';import assert from 'node:assert/strict';
import {operationDefaults,inheritOperation,inheritPlan,orderPeriodDates} from '../src/gdOperationSpec.js';
import {normalizePlan,validatePlan} from '../server/gdplan.mjs';
const order={type:'话术巡检',media:'语音',version:'saas',engine:'agent',receiver:'三火',due_date:'2026-12-09',tenant_id:'279220',bot_id:'6090720',period:'2026-12-6至2026-12-9',requirements:'巡检近3天通话，出一个巡检报告',remarks:'保留问题明细',attachments:[]};
test('截图工单新增报告操作自动带入租户、实际日期、适配模板和全部需求备注',()=>{
 const op=inheritOperation({id:'report',kind:'xj',selected:true,params:{}},order);
 assert.equal(op.params.tenantId,'279220');assert.equal(op.params.tenantName,undefined);assert.equal(op.params.templateId,'saas-general');assert.equal(op.params.periodStart,'2026-12-06');assert.equal(op.params.periodEnd,'2026-12-09');assert.match(op.params.remarks,/巡检近3天/);assert.match(op.params.remarks,/保留问题明细/);assert.equal(op.params.periodYm,undefined);
 const gaps=validatePlan(order,{operations:[op]});assert.ok(!gaps.some(g=>/缺少租户|缺少开始|缺少结束|缺少报告模板/.test(g)));assert.deepEqual(gaps,['巡检报告产出：缺少呼入或外呼']);
});
test('自动分析与手工添加使用同一映射；不覆盖自填参数、0、附件0及上游bot引用',()=>{
 const plan=normalizePlan({operations:[{id:'a',kind:'saas',selected:true,params:{}}]},order);const p=plan.operations[0].params;assert.equal(p.botId,'6090720');assert.equal(p.tenantId,'279220');assert.equal(p.days,undefined);assert.equal(p.periodStart,'2026-12-06');assert.equal(p.periodEnd,'2026-12-09');assert.equal(p.callSource,'fetch');assert.equal(p.table,undefined);
 const manual={kind:'zj',params:{botId:'@demo.botId',tenantId:'123',days:8,callFile:0,callSource:'upload',customRules:'[]'}};
 const fixed=inheritOperation(manual,order);assert.deepEqual(fixed.params,manual.params);
 assert.equal(inheritOperation({kind:'saas',params:{minDuration:0}},order).params.minDuration,0);
});
test('基础信息变更同步继承值，各操作明确覆盖保留；不将绝对周期变成滚动取数天数',()=>{
 const before=inheritOperation({kind:'xj',params:{}},order),next={...order,tenant_id:'987',period:'2026/11/1至2026/11/30'};
 const op=inheritOperation(before,next,order);assert.equal(op.params.tenantId,'987');assert.equal(op.params.periodStart,'2026-11-01');assert.equal(op.params.periodYm,undefined);assert.equal(inheritOperation(op,order,next).params.periodYm,undefined);
 const custom=inheritOperation({...before,params:{...before.params,tenantId:'111',periodStart:'2026-10-01'}},next,order);assert.equal(custom.params.tenantId,'111');assert.equal(custom.params.periodStart,'2026-10-01');
 assert.equal(operationDefaults('saas',{...order,requirements:'巡检指定周期',remarks:''}).days,undefined);
 assert.deepEqual(orderPeriodDates('2026-02-30至2026-03-02'),[]);assert.deepEqual(orderPeriodDates('2026年12月6日至2026年12月9日'),['2026-12-06','2026-12-09']);
});
test('材料选择只引用明确且唯一的来源，多个通话文件不擅自选取',()=>{
 const files=[{name:'需求.docx'},{name:'通话记录.csv'},{name:'知识库.xlsx'},{name:'话术包.zip'}];const source={...order,attachments:files};assert.equal(operationDefaults('zj',source).callFile,1);assert.equal(operationDefaults('zj',source).kbFile,2);assert.equal(operationDefaults('private',source).bundleFile,3);assert.equal(operationDefaults('prompt',source).materialFiles,'0,1,2');
 assert.equal(operationDefaults('zj',{...source,attachments:[...files,{name:'calls.xlsx'}]}).callFile,undefined);
 assert.equal(inheritPlan({operations:[{kind:'ao',params:{}}]},source).operations[0].params.requirementBrief.includes('保留问题明细'),true);
});

test('呼入、呼出从需求继承到报告与优化；未明确和两方向需求保留待确认',()=>{
 assert.equal(operationDefaults('ao',order).periodStart,'2026-12-06');
 for(const [text,table] of [['巡检呼入近3天','inbound'],['检查来电记录','inbound'],['优化呼出记录','outbound'],['外呼话术巡检','outbound']])for(const kind of ['xj','zj','saas','ao'])assert.equal(operationDefaults(kind,{...order,requirements:text,remarks:''}).table,table);
 for(const text of ['巡检所有电话','检查呼入和呼出'])assert.equal(operationDefaults('xj',{...order,requirements:text,remarks:''}).table,undefined);
 const p=inheritPlan({operations:[{id:'qc',kind:'zj',selected:true,params:{table:'inbound'}},{id:'ao',kind:'ao',selected:true,dependsOn:['qc'],params:{}}]},order);assert.equal(p.operations[1].params.table,'inbound');
 p.operations[1].params.table='outbound';assert.ok(validatePlan(order,p).some(g=>/同一通话方向/.test(g)));
});
