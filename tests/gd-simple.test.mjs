import {test} from 'node:test';import assert from 'node:assert/strict';
import {resolveAttachmentRefs,inheritPlan} from '../src/gdOperationSpec.js';
import {explainGaps} from '../src/gdGuidance.js';
import {normalizePlan,validatePlan,fileIndexes} from '../server/gdplan.mjs';
const attachments=[{name:'警务类知识库内容.xlsx'},{name:'户口迁移.xmind'}];
const order={type:'话术制作',version:'saas',engine:'agent',receiver:'三火',due_date:'2026-12-15',tenant_id:'67966',requirements:'根据材料制作Agent供客户体验',attachments};
const op=(kind,params={},id='op1')=>({id,kind,selected:true,dependsOn:[],params});

test('附件引用修复两种线上异常，兼容JSON/对象/文件名，编号名称错配与歧义不能误匹配',()=>{
 for(const value of ['0-警务类知识库内容.xlsx,1-户口迁移.xmind（未解析，需补充文字说明）','[0,1]',[0,1],[{index:0,name:attachments[0].name},{index:1}],attachments.map(a=>a.name)])assert.deepEqual(resolveAttachmentRefs(value,attachments),{indexes:[0,1],invalid:[]});
 assert.deepEqual(resolveAttachmentRefs('NaN,0',[{name:'知识库.xls'}]),{indexes:[0],invalid:[]});assert.deepEqual(resolveAttachmentRefs('NaN,0',attachments).invalid,['NaN']);
 for(const value of ['0-户口迁移.xmind','-1','1.5','false','NaN','99','知识库.xlsx'])assert.ok(resolveAttachmentRefs(value,attachments).invalid.length,value);
 assert.ok(resolveAttachmentRefs('同名.xlsx',[{name:'同名.xlsx'},{name:'同名.xlsx'}]).invalid.length);
 assert.deepEqual(resolveAttachmentRefs('0-业务,材料.xlsx',[{name:'业务,材料.xlsx'}]),{indexes:[0],invalid:[]});
 assert.throws(()=>fileIndexes('NaN,0'),/附件关联信息异常/);assert.deepEqual(fileIndexes('NaN,0',[{name:'知识库.xls'}]),[0]);
});
test('附件自动修复后小型知识库工单可确认；超限大文件仍明确阻断，不悄悄丢材料',()=>{
 const small={...order,attachments:[{name:'知识库.xls'}]};const plan=normalizePlan({operations:[op('prompt',{materialFiles:'NaN,0'})]},small,[{index:0,name:'知识库.xls',text:'完整小型知识库',kb:[],error:''}]);plan.gaps=validatePlan(small,plan);assert.equal(plan.operations[0].params.materialFiles,'0');assert.deepEqual(plan.gaps,[]);
 const large=normalizePlan({operations:[op('prompt',{materialFiles:'0-警务类知识库内容.xlsx,1-户口迁移.xmind（未解析，需补充文字说明）'})]},order,[{index:0,name:attachments[0].name,text:'规则'.repeat(50000),kb:[],error:'材料文字超出本次自动分析容量'},{index:1,name:attachments[1].name,text:'迁移条件',kb:[],error:''}]);large.gaps=validatePlan(order,large);assert.equal(large.operations[0].params.materialFiles,'0,1');assert.ok(large.gaps.some(g=>g.includes('11000')));assert.ok(large.gaps.every(g=>!g.includes('NaN')));const issues=explainGaps(large,order);assert.equal(issues.length,1);assert.match(issues[0].action,/摘要/);assert.match(issues[0].example,/典型问答/);
});
test('同一工单的唯一新Agent自动关联下游，多个候选不猜测，明确已有bot不覆盖',()=>{
 let p=inheritPlan({operations:[op('prompt',{},'demo'),op('ao',{mode:'draft'},'next'),op('zj',{botId:'123'},'existing')]},order);assert.equal(p.operations[1].params.botId,'@demo.botId');assert.deepEqual(p.operations[1].dependsOn,['demo']);assert.equal(p.operations[2].params.botId,'123');
 p=inheritPlan({operations:[op('prompt',{},'a'),op('prompt',{},'b'),op('ao',{},'next')]},order);assert.equal(p.operations[2].params.botId,undefined);
 p=inheritPlan({operations:[op('saas',{tenantId:'279220',days:3}),op('xs',{},'xs')]},order);assert.equal(p.operations[0].params.callSource,'fetch');assert.equal(p.operations[1].params.perKb,5);
});
test('全部操作的必填校验有直白处理方法、示例和实际字段定位，不要求用户填写JSON或附件编号',()=>{
 const source={...order,receiver:'',due_date:'',tenant_id:'',version:'',engine:''};
 const plan={operations:['prompt','flow','kw','xs','xj','zj','ao','saas','private','lt'].map((kind,i)=>op(kind,{callSource:'fetch',mode:'called'},'op'+i))};plan.gaps=validatePlan(source,plan);
 const issues=explainGaps(plan,source);assert.ok(issues.length>25);for(const issue of issues){assert.equal(issue.owner,'submitter',issue.title);assert.ok(issue.action.length>5);assert.ok(issue.example.length>5);assert.ok(issue.target);assert.doesNotMatch(issue.title+issue.reason+issue.action+issue.example,/JSON数组|fetch或upload|附件NaN/);}
 const two={operations:[op('saas',{callSource:'fetch',tenantId:'1',days:0,botId:'2',table:'outbound'},'a'),op('saas',{callSource:'fetch',tenantId:'1',days:0,botId:'2',table:'outbound'},'b')]};two.gaps=validatePlan(order,two);const days=explainGaps(two,order).filter(i=>i.field==='periodStart');assert.deepEqual(days.map(i=>i.target),['gd-a-periodStart','gd-b-periodStart']);assert.match(days[0].example,/日历|2026-11-28/);
});
test('系统参数异常单独展示，不让提交人补技术参数；唯一指标附件自动带入',()=>{
 const plan={operations:[op('ao',{botId:'@missing.botId',mode:'draft',requirementBrief:'目标'})]};plan.gaps=validatePlan(order,plan);const issues=explainGaps(plan,order);assert.ok(issues.some(i=>i.owner==='system'));assert.ok(issues.filter(i=>i.owner==='system').every(i=>!i.target&&/无需重复上传/.test(i.action)));
 const p=normalizePlan({operations:[op('xj')]},order,[{index:0,name:'指标.json',text:'{"calls":1234}',error:''}]);assert.equal(JSON.parse(p.operations[0].params.metricsJson).calls,1234);
});

test('日期缺失只提示实际缺项，结束日期错误准确定位结束日期，不要求重填开始日期',()=>{
 const p={operations:[op('xj',{tenantName:'测试',tenantId:'1',templateId:'saas-general',table:'outbound',periodStart:'2026-12-01',periodEnd:''})]};p.gaps=validatePlan(order,p);let issues=explainGaps(p,order);assert.equal(issues.length,1);assert.equal(issues[0].field,'periodEnd');
 p.operations[0].params.periodEnd='2026-02-30';p.gaps=validatePlan(order,p);issues=explainGaps(p,order);assert.equal(issues.length,1);assert.equal(issues[0].target,'gd-op1-periodEnd');
});

test('多操作共用的缺失租户信息只提示填写一次，填入后自动流入所有操作',()=>{
 const source={...order,tenant_id:'',attachments:[]};const p={operations:[op('zj',{botId:'1',prompt:'依据',callSource:'fetch',days:3,table:'outbound'},'a'),op('saas',{botId:'2',callSource:'fetch',days:3,table:'outbound'},'b')]};p.gaps=validatePlan(source,p);const issues=explainGaps(p,source);assert.equal(issues.filter(i=>i.target==='gd-base-tenant_id').length,1);assert.match(issues[0].title,/填写一次/);
 const updated=inheritPlan(p,{...source,tenant_id:'279220'},source);updated.gaps=validatePlan({...source,tenant_id:'279220'},updated);assert.deepEqual(updated.gaps,[]);assert.ok(updated.operations.every(o=>o.params.tenantId==='279220'));
});
