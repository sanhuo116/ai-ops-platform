import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReviewService, registerReviewRoutes } from '../server/optreview.mjs';
import { mutateTree, verifyTree, mutateKb, applyReviewIssues, localAdapter } from '../server/reviewwriter.mjs';
import { atomicJson, proposalPatterns, saasIssues, dialect } from '../server/reviewcatalog.mjs';
import { parseKb, findDeadKb } from '../server/stages/audit.mjs';

const tree = () => ({ decisionItemList:[{knowledge:'请选择需要办理的事项'}], answerKeywordDef:JSON.stringify({'业务':['^旧$'],'其他':['^保留$']}), childrenList:[
  {answerIds:['业务'],keyword:'^旧$',answerKeywordDef:JSON.stringify({'业务':['^旧$']}),childrenList:[]},
  {answerIds:['其他'],keyword:'^保留$',answerKeywordDef:JSON.stringify({'其他':['^保留$']}),childrenList:[]}
] });
const branchOp={type:'branch',bot:'123',node:'入口',path:'(root)',branch:'业务',kind:'modify',oldPat:'^旧$',newPat:'^新$'};
function setup(t,scope='sy'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-review-')),db=new DatabaseSync(':memory:');
 const id='fixture',dir=path.join(root,'data',scope==='sy'?'sy-tasks':'tasks',id);
 const task={id,bot_id:'123',export_bot_id:'123',status:'done',params:JSON.stringify({bundleSource:'upload'})};
 fs.mkdirSync(dir,{recursive:true});
 const write=(p,v)=>atomicJson(path.join(dir,p),v);
 if(scope==='sy'){
  write('full_stat.json',{judged:3});
  write('full_problems.json',[{id:'c1',bot:'123',node:'入口',path:'(root)',text:'新',kind:'分支命中错误',expected:'正确',actual:'错误',hitRe:'业务[↤^旧$]'}]);
  write('full_gaps.json',[{id:'c2',bot:'123',node:'入口',path:'(root)',text:'补',defTarget:'正确',next:'错误'}]);
  write('fix_report.json',[
   {bot:'123',node:'入口',path:'(root)',branch:'业务',kind:'modify',target:'^旧$',dialect:'^新$',keep:true,clusterKind:'分支命中错误'},
   {bot:'123',node:'入口',path:'(root)',branch:'业务',kind:'add',dialect:'^补$',keep:true,clusterKind:'可补样本(未命中)'}
  ]);
  write('bundle/bot_123/dev/scene_node_list.json',{data:[{sceneNodeId:1,sceneNodeName:'入口'}]});
  write('bundle/bot_123/dev/trees/1.json',{code:200,data:{decisionNodeBO:tree()}});
  write('bundle/bot_123/prod/trees/1.json',{code:200,data:{decisionNodeBO:tree()}});
  const entries=[{knowledgeBaseId:2,standardQuestion:'市民咨询能不能报警',keyword:'',actionParam:'{"sceneNodeName":"报案"}'},{knowledgeBaseId:3,standardQuestion:'报警',keyword:'^报警$',actionParam:'{"sceneNodeName":"报案"}'}];
  write('bundle/bot_123/dev/kb_list.json',entries);write('bundle/bot_123/dev/knowledge_complete.json',{complete:true,entries});
  fs.writeFileSync(path.join(dir,'calls.jsonl'),Array.from({length:12},(_,i)=>JSON.stringify({id:'kb'+i,turns:[{role:'AI',text:'请选择需要办理的事项'},{role:'ME',text:'报警'},{role:'AI',text:'请选择需要办理的事项'}]})).join('\n'));
 }
 const deps={db,root,getTask:()=>task,getSyTask:()=>task,getOptimizations:()=>[],updateSyTask:(_id,patch)=>Object.assign(task,patch)};
 const service=createReviewService(deps);
 t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
 return {root,dir,db,task,service,deps,write};
}

test('正则写入严格匹配路径和元素，双字段校验，拒绝漂移/逗号/模糊替换',()=>{
 const original=tree(),changed=mutateTree(original,branchOp);
 assert.equal(original.childrenList[0].keyword,'^旧$');
 assert.equal(changed.childrenList[0].keyword,'^新$');
 assert.equal(changed.childrenList[1].keyword,'^保留$');
 assert.ok(verifyTree(changed,branchOp));
 assert.deepEqual(mutateTree(changed,branchOp),changed,'重复提交幂等');
 for(const op of [{...branchOp,path:'不存在'},{...branchOp,oldPat:'^旧规则前缀$'},{...branchOp,newPat:'^.{0,3}$'}])assert.throws(()=>mutateTree(original,op));
 const bad=structuredClone(changed);bad.childrenList[0].answerKeywordDef='{}';assert.throws(()=>verifyTree(bad,branchOp));
 const deep=tree();deep.childrenList[0].childrenList=tree().childrenList;
 assert.equal(mutateTree(deep,{...branchOp,path:'业务'}).childrenList[0].childrenList[0].keyword,'^新$');
 assert.equal(mutateKb({keyword:'^旧$,^保留$'},branchOp).keyword,'^新$,^保留$');
});

test('合并两种相似问法来源，避免 [] 遮蔽已有问法；不将说明文案误当正则',()=>{
 const raw=parseKb({knowledgeBase:[{standardQuestion:'已有',similarityQuestion:'[]',similarQuestionList:['已有问法'],keyword:''}]});
 assert.deepEqual(raw[0].similars,['已有问法']);assert.equal(findDeadKb(raw).length,0);
 assert.deepEqual(proposalPatterns({action:'add',new_regex:'在相似问法中添加：^报警$（按标准问法「报警」生成，参考正则，人工复核采纳）'}),['^报警$']);
 assert.deepEqual(proposalPatterns({action:'add',new_regex:'覆盖「报警」类话术，人工确认'}),[]);
 assert.deepEqual(proposalPatterns({action:'remove',new_regex:'移除 ^旧$'}),[]);
 for(const input of ['^a[，,]{0,2}b$','^a,b$','^a\\,b$','^a\\{0,2}b$']){
  const converted=dialect(input);assert.ok(!converted.includes(','));const std=converted.replace(/\{(\d+)<>(\d+)\}/g,'{$1,$2}');
  for(const text of ['a,b','a，，b','ab','a{0,2}b'])assert.equal(new RegExp(input).test(text),new RegExp(std).test(text));
 }
});

test('私有化四类在线清单，持久化选择后只写已选项，备份/打包/回读且不改 prod',async t=>{
 const {service,dir,task,deps}=setup(t);
 let v=await service.view('sy',task.id);
 assert.deepEqual(v.categories.map(c=>c.key),['kb-miss','kb-wrong','branch-miss','branch-wrong']);
 assert.ok(v.categories.every(c=>c.total>0),JSON.stringify(v.categories));
 const wrong=v.rows.find(r=>r.category==='branch-wrong'),miss=v.rows.find(r=>r.category==='branch-miss');
 const kb=v.rows.find(r=>r.category==='kb-miss');assert.ok(kb.writable);
 await service.select('sy',task.id,{revision:v.revision,issueId:wrong.id,selected:true});
 await service.select('sy',task.id,{revision:v.revision,issueId:kb.id,selected:true});
 const reloaded=createReviewService(deps);
 v=await reloaded.view('sy',task.id,{category:'branch-miss'});
 assert.equal(v.pending,2);assert.equal(v.rows[0].id,miss.id);
 const beforeProd=fs.readFileSync(path.join(dir,'bundle/bot_123/prod/trees/1.json'),'utf8');
 await reloaded.submit('sy',task.id,{revision:v.revision},'测试登录用户');await reloaded.wait();
 v=await reloaded.view('sy',task.id);
 assert.equal(v.job.status,'done',JSON.stringify(v.rows.map(r=>[r.category,r.status,r.error])));assert.equal(v.pending,0);assert.ok(v.bundleAvailable);
 const changed=JSON.parse(fs.readFileSync(path.join(dir,'bundle/bot_123/dev/trees/1.json'))).data.decisionNodeBO;
 assert.equal(changed.childrenList[0].keyword,'^新$');assert.ok(!changed.childrenList[0].keyword.includes('^补$'));
 assert.equal(fs.readFileSync(path.join(dir,'bundle/bot_123/prod/trees/1.json'),'utf8'),beforeProd);
 assert.ok(JSON.parse(fs.readFileSync(path.join(dir,'bundle/bot_123/dev/kb_list.json')))[0].keyword);
 const batches=fs.readdirSync(path.join(dir,'review-backups'));assert.equal(batches.length,1);
 const backup=path.join(dir,'review-backups',batches[0]);assert.ok(fs.readdirSync(backup).length>=4);
 assert.equal(JSON.parse(fs.readFileSync(path.join(backup,'submission.json'))).actor,'测试登录用户');
 assert.ok(fs.statSync(reloaded.bundle('sy',task.id)).size>0);
 assert.equal(JSON.parse(task.params).syncState.bundle.zip,path.basename(reloaded.bundle('sy',task.id)),'兼容交付清单优化包卡片');
 assert.equal(v.rows.find(r=>r.id===wrong.id).status,'applied');assert.equal(v.rows.find(r=>r.id===miss.id).status,'unselected');
 await assert.rejects(()=>reloaded.submit('sy',task.id,{revision:v.revision}),/先选择/);
});

test('过期版本、无方案、空提交均拦截；提交期间防重入，失败保留选择',async t=>{
 const {task,dir,deps}=setup(t);task.params='{}';
 let release;const gate=new Promise(r=>release=r);
 const service=createReviewService({...deps,openPlatform:async()=>{await gate;return localAdapter(dir);}});
 let v=await service.view('sy',task.id);
 await assert.rejects(()=>service.select('sy',task.id,{revision:'stale',issueId:v.rows[0].id,selected:true}),/已更新/);
 await assert.rejects(()=>service.submit('sy',task.id,{revision:v.revision}),/先选择/);
 const row=v.rows.find(r=>r.category==='branch-wrong');
 await service.select('sy',task.id,{revision:v.revision,issueId:row.id,selected:true});
 const file=path.join(dir,'bundle/bot_123/dev/trees/1.json'),raw=JSON.parse(fs.readFileSync(file));
 raw.data.decisionNodeBO.childrenList[0].keyword='^人工改动$';raw.data.decisionNodeBO.childrenList[0].answerKeywordDef='{}';raw.data.decisionNodeBO.answerKeywordDef='{}';atomicJson(file,raw);
 await service.submit('sy',task.id,{revision:v.revision});
 await assert.rejects(()=>service.submit('sy',task.id,{revision:v.revision}),/正在处理/);
 await assert.rejects(()=>service.select('sy',task.id,{revision:v.revision,issueId:row.id,selected:false}),/进行中/);
 release();await service.wait();v=await service.view('sy',task.id);
 assert.equal(v.job.status,'failed');assert.equal(v.pending,1);assert.equal(v.rows.find(r=>r.id===row.id).status,'failed');
 assert.equal(JSON.parse(fs.readFileSync(file)).data.decisionNodeBO.childrenList[0].keyword,'^人工改动$');
});

test('SaaS 按选项提交到副本，跨分类分页选择保留，缺少副本时不触碰源 bot',async t=>{
 const f=setup(t,'saas');
 const bundle={flow:{nodes:[{sceneNodeId:1,sceneNodeName:'入口'}],trees:[{node:{sceneNodeId:1,sceneNodeName:'入口'},tree:{decisionNodeBO:tree()}}]},multi:{nodes:[],trees:[]},knowledgeBase:[{knowledgeBaseId:2,standardQuestion:'报警',keyword:''}]};
 f.write('bundle.json',bundle);f.write('report.json',{stat:{}});
 const rows=[...Array.from({length:55},(_,i)=>({seq:i+1,source:'kb',question:'报警',old_regex:'',new_regex:`在相似问法中添加：^报警${i}$（按标准问法生成）`,action:'add',problem_type:'知识库死条目',evidence:'样本'+i})),{seq:56,source:'branch',question:'入口问题',node:'入口',branch:'业务',old_regex:'^旧$',new_regex:'^新$',action:'modify',problem_type:'1-命中分支却走错'}];
 let liveTree=tree(),liveKb={knowledgeBaseId:2,keyword:''},writes=0;
 const service=createReviewService({...f.deps,getOptimizations:()=>rows,openPlatform:async(scope,task)=>{
  assert.equal(scope,'saas');assert.equal(task.export_bot_id,'123');
  return {read:async op=>({value:structuredClone(op.type==='kb'?liveKb:liveTree),raw:{},key:op.type}),write:async(s,value)=>{writes++;if(s.key==='kb')liveKb=value;else liveTree=value;},close(){}};
 }});
 let v=await service.view('saas',f.task.id);assert.equal(v.total,56);
 await service.select('saas',f.task.id,{revision:v.revision,issueId:v.rows[0].id,selected:true});
 v=await service.view('saas',f.task.id,{page:2});
 await service.select('saas',f.task.id,{revision:v.revision,issueId:v.rows.find(r=>r.category==='branch-wrong').id,selected:true});
 assert.equal((await service.view('saas',f.task.id,{q:'不存在'})).pending,2);
 await service.submit('saas',f.task.id,{revision:v.revision});await service.wait();
 assert.equal(writes,2);assert.equal(liveTree.childrenList[0].keyword,'^新$');assert.equal(liveKb.keyword,'^报警0$');
 v=await service.view('saas',f.task.id);assert.equal(v.pending,0);
 await service.select('saas',f.task.id,{revision:v.revision,issueId:v.rows[1].id,selected:true});
 f.task.export_bot_id='';await assert.rejects(()=>service.submit('saas',f.task.id,{revision:v.revision}),/缺少优化副本/);assert.equal(writes,2);
});

test('同一改动被多个问题引用只写一次，接口回执成功仍需回读；错误逐项保留',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-review-write-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let current=tree(),writes=0;
 const adapter={read:async()=>({value:current,raw:current,key:'tree'}),write:async(_s,value)=>{writes++;current=value;},close(){}};
 const out=await applyReviewIssues([{id:'a',ops:[branchOp]},{id:'b',ops:[branchOp]}],adapter,dir);
 assert.equal(writes,1);assert.ok(out.results.every(r=>r.status==='applied'));
 const failed=await applyReviewIssues([{id:'c',ops:[{...branchOp,oldPat:'^新$',newPat:'^再次$'}]}],{...adapter,write:async()=>{}},path.join(dir,'next'));
 assert.equal(failed.results[0].status,'failed');assert.match(failed.results[0].error,/回读/);
});

test('路由覆盖两套任务且前端不传可执行正则，只提交服务端已保存的选择',async()=>{
 const registered=[];const calls=[];
 registerReviewRoutes((method,re,fn)=>registered.push({method,re,fn}),{view:async(...args)=>{calls.push(args);return{};},select:async()=>({}),submit:async()=>({})},{ok:x=>x,bad:error=>({error})});
 for(const url of ['/api/tasks/task1/review','/api/sy/tasks/task2/review']){
  const r=registered.find(r=>r.method==='GET'&&r.re.test(url));assert.ok(r);await r.fn(url.match(r.re),null,new URLSearchParams());
 }
 assert.deepEqual(calls.map(c=>c.slice(0,2)),[['saas','task1'],['sy','task2']]);
});

test('打包失败保留所选问题以重试，服务重启后的中断与过期选择不自动重放',async t=>{
 const f=setup(t);let v=await f.service.view('sy',f.task.id);const row=v.rows.find(r=>r.category==='branch-wrong');
 await f.service.select('sy',f.task.id,{revision:v.revision,issueId:row.id,selected:true});
 f.db.prepare("UPDATE optimization_choices SET status='applying'").run();
 f.db.prepare("INSERT INTO optimization_submissions(id,scope,task_id,revision,status,created_at) VALUES('interrupted','sy',?,?, 'running',?)").run(f.task.id,v.revision,new Date().toISOString());
 const restarted=createReviewService(f.deps);v=await restarted.view('sy',f.task.id);
 assert.equal(v.pending,1);assert.equal(v.job.status,'failed');assert.match(v.rows.find(r=>r.id===row.id).error,/服务重启/);
 f.write('full_stat.json',{judged:999});
 await assert.rejects(()=>restarted.submit('sy',f.task.id,{revision:v.revision}),/已更新/);
 assert.equal((await restarted.view('sy',f.task.id)).pending,0);
 const out=await applyReviewIssues([{id:'pack',ops:[branchOp]}],{read:async()=>({value:mutateTree(tree(),branchOp),raw:{},key:'tree'}),write:async()=>{},finish:async()=>{throw new Error('磁盘空间不足');},close(){}},path.join(f.dir,'failed-pack'));
 assert.equal(out.results[0].status,'failed');assert.match(out.results[0].error,/打包失败.*磁盘空间不足/);
});

test('历史知识库误判不会产生可写建议，同名流程节点不作猜测定位',()=>{
 const bundle={flow:{nodes:[{sceneNodeId:1,sceneNodeName:'入口'}],trees:[{node:{sceneNodeId:1,sceneNodeName:'入口'},tree:{decisionNodeBO:tree()}}]},multi:{nodes:[],trees:[]},knowledgeBase:[{knowledgeBaseId:2,standardQuestion:'已有',similarityQuestion:'[]',similarQuestionList:['已经存在的问法']}]};
 assert.equal(saasIssues([{source:'kb',question:'已有',problem_type:'知识库死条目',new_regex:'^已有$',action:'add'}],bundle,{export_bot_id:'123'}).length,0);
 bundle.multi=bundle.flow;
 const [row]=saasIssues([{source:'branch',node:'入口',branch:'业务',question:'入口',new_regex:'^新$',old_regex:'^旧$',action:'modify',problem_type:'1-命中错误'}],bundle,{export_bot_id:'123'});
 assert.equal(row.writable,false);assert.match(row.blockedReason,/同名/);
});

test('同一目标的相互冲突替换在提交前拒绝，不调用平台',async t=>{
 const f=setup(t,'saas');
 f.write('report.json',{});f.write('bundle.json',{flow:{nodes:[{sceneNodeId:1,sceneNodeName:'入口'}],trees:[{node:{sceneNodeId:1,sceneNodeName:'入口'},tree:{decisionNodeBO:tree()}}]},knowledgeBase:[]});
 const rows=['^新方案一$','^新方案二$'].map((p,i)=>({seq:i,source:'branch',node:'入口',branch:'业务',question:'业务问题',action:'modify',old_regex:'^旧$',new_regex:p,problem_type:'1-命中错误'}));
 let opened=0;
 const service=createReviewService({...f.deps,getOptimizations:()=>rows,openPlatform:()=>{opened++;throw new Error('不可调用');}});
 const view=await service.view('saas',f.task.id);
 for(const row of view.rows)await service.select('saas',f.task.id,{revision:view.revision,issueId:row.id,selected:true});
 await assert.rejects(()=>service.submit('saas',f.task.id,{revision:view.revision}),/不同替换方案/);assert.equal(opened,0);
});
