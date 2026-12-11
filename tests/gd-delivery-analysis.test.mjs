import {test} from 'node:test';
import assert from 'node:assert/strict';
import {effectiveJobs,orderDeliverables,buildGdAnalytics} from '../server/gdartifacts.mjs';
import {validateManualDelivery,safeDeliveryHref} from '../src/gdOperationSpec.js';
const job=(id,kind='prompt',extras={})=>({id,op_id:id,revision:1,kind,status:'done',tasks:[{id:'t_'+id,module:kind==='prompt'?'demo':kind,url:'/example'}],...extras});
const order=(id,jobs=[],extras={})=>({id,created_at:'2026-12-11 02:00:00',receiver:'吉米',type:'话术制作',status:'done',workflow:{plan:{operations:jobs.map(j=>({id:j.op_id}))},jobs,historyJobs:[]},...extras});

test('单流程直达真实交付页，多流程与拆批产物集合展示，不混入失败结果',()=>{
 const one=order('one',[job('a')]),readTask=t=>({status:'done',botId:'6634220',delivery:{id:t.id}});
 const d=orderDeliverables(one,{readTask});assert.equal(d.directUrl,'/demo/tasks/t_a');assert.equal(d.items[0].botId,'6634220');
 const multi=orderDeliverables(order('two',[job('a'),job('b','xj')]),{readTask});assert.equal(multi.directUrl,'');assert.equal(multi.groups.length,2);assert.equal(multi.items[1].url,'/xj/reports?task=t_b');
 const batches=orderDeliverables(order('batch',[job('kw','kw',{tasks:[{id:'k1',module:'kw'},{id:'k2',module:'kw'}]})]),{readTask});assert.equal(batches.groups.length,1);assert.equal(batches.total,2);assert.equal(batches.directUrl,'');
 assert.equal(orderDeliverables(one,{readTask:()=>({status:'failed'})}).total,0);
});
test('人工产物显示Bot、编号、文件，文件路径不外泄；恶意链接不成为可点击交付物',()=>{
 const manual=job('m','flow',{execution_mode:'manual',delivery:{botId:'6634220',detail:'已制作',artifactUrl:'javascript:alert(1)'}});
 const d=orderDeliverables(order('gd',[manual]),{files:[{id:'f1',job_id:'m',name:'话术包.zip',path:'/private/internal',size:25}]});
 assert.equal(d.items[0].mode,'manual');assert.equal(d.items[0].url,'');assert.equal(d.items[0].files[0].url,'/api/gd/orders/gd/delivery-files/f1');assert.doesNotMatch(JSON.stringify(d),/private\/internal/);
 for(const input of ['javascript:alert(1)','//evil.test','/\\evil','https://user:secret@example.test','data:text/html,x'])assert.equal(safeDeliveryHref(input),'');
});
test('不同任务人工交付须提供对应Bot、报告或场景编号；文件可替代链接',()=>{
 assert.throws(()=>validateManualDelivery('prompt',{detail:'完成'}),/Bot ID/);
 assert.throws(()=>validateManualDelivery('flow',{detail:'完成',botId:'非数字'}),/有效数字/);
 for(const kind of ['kw','xs','xj','private'])assert.throws(()=>validateManualDelivery(kind,{detail:'完成'}),/交付文件或产物链接/);
 assert.equal(validateManualDelivery('xj',{detail:'完成'},[{id:'file'}]).detail,'完成');
 assert.throws(()=>validateManualDelivery('zj',{detail:'完成',botId:'123',artifactUrl:'javascript:x'}),/有效的http/);
 assert.throws(()=>validateManualDelivery('lt',{detail:'完成',objectId:'64020'}),/场景ID/);
});
test('工作占比按完成操作计数，拆批不重复、失败不计、混合及历史未知单列',()=>{
 const auto=job('a','kw',{tasks:[{id:'k1',module:'kw'},{id:'k2',module:'kw'}]}),manual=job('m','flow',{execution_mode:'manual'});
 const orders=[order('a',[auto]),order('m',[manual]),order('mixed',[job('a'),manual,job('failed','kw',{status:'failed'})]),order('legacy',[],{workflow:null}),order('pending',[],{status:'processing'})];
 const a=buildGdAnalytics(orders);assert.equal(a.totals.automatic,2);assert.equal(a.totals.manual,2);assert.equal(a.totals.automaticPercent,50);assert.equal(a.totals.unknownCompleted,1);assert.deepEqual(a.modes,{automatic:1,manual:1,mixed:1,unknown:1,pending:1});
 assert.equal(a.byKind.find(k=>k.kind==='kw').automatic,1);assert.match(a.definition,/不代表工时/);
});
test('返工版本沿用完成项，但被新版重做的项和旧失败项不重复纳入',()=>{
 const carried=job('a'),replaced=job('b'),failed=job('c','kw',{status:'failed'}),newB=job('b','prompt',{revision:2,status:'running'});
 const o=order('version',[newB]);o.workflow.plan.operations=[{id:'a'},{id:'b'},{id:'c'}];o.workflow.historyJobs=[carried,replaced,failed];
 assert.deepEqual(effectiveJobs(o).map(j=>[j.op_id,j.status]),[['a','done'],['b','running']]);assert.equal(buildGdAnalytics([o]).totals.automatic,1);assert.equal(orderDeliverables(o).total,1);
});
test('全量分析突破工单库500条展示上限，分页不改变汇总；日期与人员筛选准确',()=>{
 const orders=Array.from({length:650},(_,i)=>order('o'+i,[job('a')]));
 const all=buildGdAnalytics(orders,{page:'2'});assert.equal(all.totals.orders,650);assert.equal(all.totals.automatic,650);assert.equal(all.rows.length,50);assert.equal(all.page,2);
 assert.equal(buildGdAnalytics(orders,{from:'2026-12-12'}).totals.orders,0);assert.equal(buildGdAnalytics(orders,{receiver:'三火'}).totals.orders,0);
 assert.throws(()=>buildGdAnalytics(orders,{from:'2026-02-30'}),/有效日期/);assert.throws(()=>buildGdAnalytics(orders,{from:'2026-12-12',to:'2026-12-01'}),/晚于/);
 const boundary=order('midnight',[],{created_at:'2026-12-10 20:00:00'});assert.equal(buildGdAnalytics([boundary],{from:'2026-12-11',to:'2026-12-11'}).totals.orders,1);
});
test('替换的历史人工交付与文件仍可查看，但不作为当前成果或重复工作',()=>{
 const old=job('old','flow',{op_id:'op',execution_mode:'manual',delivery:{botId:'12345',detail:'旧版流程'}}),current=job('current','flow',{op_id:'op',revision:2,status:'manual'});
 const o=order('history',[current]);o.workflow.historyJobs=[old];const d=orderDeliverables(o,{files:[{id:'old-file',job_id:'old',name:'旧话术.zip'}]});assert.equal(d.total,0);assert.equal(d.history.length,1);assert.equal(d.history[0].files[0].name,'旧话术.zip');assert.equal(buildGdAnalytics([o]).totals.manual,0);
});
test('有明确关联和完成证据的历史自动任务计入自动工作，人工登记优先',()=>{
 const o=order('legacy-auto',[],{workflow:null});assert.equal(buildGdAnalytics([o],{},new Map(),new Map([[o.id,'xj']])).totals.automatic,1);
 const manual=new Map([[o.id,{kind:'xj'}]]),stats=buildGdAnalytics([o],{},manual,new Map([[o.id,'xj']]));assert.equal(stats.totals.manual,1);assert.equal(stats.totals.automatic,0);
});
