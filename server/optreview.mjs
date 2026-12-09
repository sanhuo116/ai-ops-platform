import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CATEGORIES, digest, makeCatalog, readJson, atomicJson } from './reviewcatalog.mjs';
import { applyReviewIssues, localAdapter, platformAdapter } from './reviewwriter.mjs';

export function createReviewService({ db, getTask, getSyTask, getOptimizations, updateSyTask, root = process.cwd(), openPlatform = platformAdapter }) {
  db.exec(`CREATE TABLE IF NOT EXISTS optimization_choices (
    scope TEXT NOT NULL, task_id TEXT NOT NULL, revision TEXT NOT NULL, issue_id TEXT NOT NULL,
    selected INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'unselected', error TEXT NOT NULL DEFAULT '', updated_at TEXT,
    PRIMARY KEY(scope,task_id,revision,issue_id));
    CREATE TABLE IF NOT EXISTS optimization_submissions (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, task_id TEXT NOT NULL, revision TEXT NOT NULL,
    status TEXT NOT NULL, actor TEXT, selected_ids TEXT, error TEXT, zip TEXT, created_at TEXT, finished_at TEXT);
  `);
  // 中断写入不自动重放；用户重试会先回读，元素级幂等。
  db.prepare("UPDATE optimization_choices SET status='failed',error='服务重启时提交中断，结果需核实；可重新提交以回读确认。' WHERE status='applying'").run();
  db.prepare("UPDATE optimization_submissions SET status='failed',error='服务重启，提交中断；请查看逐条结果后重试。' WHERE status='running'").run();
  const building = new Map(), jobs = new Map();
  const lookup = (scope,id) => {
    if (!['saas','sy'].includes(scope) || !/^[\w-]+$/.test(id)) throw new Error('无效的任务参数。');
    const task = scope === 'sy' ? getSyTask(id) : getTask(id);
    if (!task) throw new Error('任务不存在。');
    if(task.status !== 'done') throw new Error('任务尚未完成，请完成巡检后查看或提交。');
    const dir=path.join(root,'data',scope==='sy'?'sy-tasks':'tasks',id);
    return {task,dir};
  };
  const key = (scope,id) => scope+':'+id;
  const fingerprint = (scope,dir) => digest((scope==='sy'?['full_stat.json','fix_report.json']:['report.json']).map(f=>{
    const p=path.join(dir,f);if(!fs.existsSync(p))return[f,null];const s=fs.statSync(p);return[f,s.size,s.mtimeMs];
  }));
  const catalog = async(scope,id)=>{
    const {task,dir}=lookup(scope,id),file=path.join(dir,'review-catalog.json'),generation=fingerprint(scope,dir);
    const old=readJson(file);
    if(old?.generation===generation && old.schema===1)return old;
    const k=key(scope,id);
    if(!building.has(k)){
      const promise=(async()=>{
        const built=await makeCatalog(scope,dir,task,scope==='saas'?getOptimizations(id,{limit:1_000_000}):[]);
        // 重跑期间生成的快照不能被提交。
        lookup(scope,id);
        if(fingerprint(scope,dir)!==generation)throw new Error('巡检结果已更新，请刷新。');
        const result={...built,schema:1,generation,revision:digest([generation,built.issues]),generatedAt:new Date().toISOString()};
        atomicJson(file,result);return result;
      })().finally(()=>building.delete(k));
      building.set(k,promise);
    }
    return building.get(k);
  };
  const states=(scope,id,revision)=>new Map(db.prepare('SELECT * FROM optimization_choices WHERE scope=? AND task_id=? AND revision=?').all(scope,id,revision).map(r=>[r.issue_id,r]));
  const lastJob=(scope,id)=>db.prepare('SELECT * FROM optimization_submissions WHERE scope=? AND task_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(scope,id) || null;
  const setChoice=db.prepare(`INSERT INTO optimization_choices(scope,task_id,revision,issue_id,selected,status,error,updated_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(scope,task_id,revision,issue_id) DO UPDATE SET selected=excluded.selected,status=excluded.status,error=excluded.error,updated_at=excluded.updated_at`);
  const target=(scope,task)=>{
    let params={};try{params=typeof task.params==='string'?JSON.parse(task.params):task.params || {};}catch{}
    return scope==='sy' && params.bundleSource==='upload'?'bundle':'platform';
  };
  const view=async(scope,id,query={})=>{
    const c=await catalog(scope,id),s=states(scope,id,c.revision),{task}=lookup(scope,id);
    const merged=c.issues.map(row=>{const st=s.get(row.id);return {...row,ops:undefined,selected:!!st?.selected,status:st?.status || 'unselected',error:st?.error || ''};});
    const categories=CATEGORIES.map(([category,label])=>({key:category,label,total:merged.filter(r=>r.category===category).length,pending:merged.filter(r=>r.category===category&&r.selected&&r.status!=='applied').length,applied:merged.filter(r=>r.category===category&&r.status==='applied').length}));
    const category=query.category || '',q=String(query.q || '').toLowerCase();
    let filtered=merged.filter(r=>(!category || r.category===category)&&(!q || [r.question,r.node,r.oldRegex,r.newRegex,r.evidence].join(' ').toLowerCase().includes(q)));
    const size=50,page=Math.max(1,Math.min(Math.ceil(filtered.length/size)||1,Number(query.page)||1));
    const job=lastJob(scope,id), mode=target(scope,task);
    return {revision:c.revision,categories,rows:filtered.slice((page-1)*size,page*size),total:filtered.length,page,size,
      pending:merged.filter(r=>r.selected&&r.status!=='applied').length,
      job:job?{id:job.id,status:job.status,error:job.error,createdAt:job.created_at}:null,
      target:mode,targetLabel:mode==='bundle'?'上传话术包的本地开发态副本':scope==='saas'?`优化副本 bot ${task.export_bot_id || '未创建'}（dev）`:`bot ${task.bot_id} 的开发态话术（dev）`,
      bundleAvailable:!!job?.zip,warnings:c.warnings};
  };
  const select=async(scope,id,{revision,issueId,selected})=>{
    const c=await catalog(scope,id);
    if(c.revision!==revision)throw new Error('巡检结果已更新，请刷新后重新选择。');
    if(lastJob(scope,id)?.status==='running')throw new Error('提交进行中，请完成后再调整选择。');
    if(typeof selected!=='boolean')throw new Error('selected 必须为布尔值。');
    const row=c.issues.find(r=>r.id===issueId);
    if(!row)throw new Error('问题不存在。');
    const old=states(scope,id,revision).get(issueId);
    if(old?.status==='applied')throw new Error('该问题已写入，无需重复选择。');
    if(selected&&!row.writable)throw new Error(row.blockedReason);
    setChoice.run(scope,id,revision,issueId,selected?1:0,selected?'pending':'unselected','',new Date().toISOString());
    return {saved:true};
  };
  const submit=async(scope,id,{revision},actor='')=>{
    const c=await catalog(scope,id),{task,dir}=lookup(scope,id);
    if(c.revision!==revision)throw new Error('巡检结果已更新，请刷新后重新选择。');
    if(lastJob(scope,id)?.status==='running')throw new Error('已有提交正在处理，请勿重复提交。');
    const selections=states(scope,id,revision), chosen=c.issues.filter(r=>selections.get(r.id)?.selected && selections.get(r.id)?.status!=='applied');
    if(!chosen.length)throw new Error('请先选择要写入的问题。');
    if(chosen.some(r=>!r.writable))throw new Error('所选问题中有无效优化建议，请刷新后重新选择。');
    const replacements=new Map();
    for(const row of chosen)for(const op of row.ops){
      if(op.kind!=='modify')continue;
      const location=digest([op.type,op.bot,op.kbId,op.nodeId || op.node,op.path,op.branch,op.oldPat]);
      if(replacements.has(location)&&replacements.get(location)!==op.newPat)throw new Error('所选问题包含对同一正则的不同替换方案，请只保留一个方案后提交。');
      replacements.set(location,op.newPat);
    }
    const mode=target(scope,task);
    if(scope==='saas'&&!task.export_bot_id)throw new Error('缺少优化副本 bot，请重新导出；未写入源 bot。');
    const batchId=`review-${Date.now()}-${crypto.randomUUID().slice(0,8)}`,at=new Date().toISOString(),batchDir=path.join(dir,'review-backups',batchId);
    atomicJson(path.join(batchDir,'submission.json'),{scope,id,revision,actor,at,target:mode,issues:chosen});
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare('INSERT INTO optimization_submissions(id,scope,task_id,revision,status,actor,selected_ids,error,zip,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(batchId,scope,id,revision,'running',actor,JSON.stringify(chosen.map(r=>r.id)),'','',at);
      for(const row of chosen)setChoice.run(scope,id,revision,row.id,1,'applying','',at);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    const work=(async()=>{
      try{
        const adapter=mode==='bundle'?localAdapter(dir):await openPlatform(scope,task);
        const result=await applyReviewIssues(chosen,adapter,batchDir,r=>setChoice.run(scope,id,revision,r.id,r.status==='applied'?0:1,r.status,r.error,new Date().toISOString()));
        if(scope==='sy' && result.zip && updateSyTask){
          const latest=getSyTask(id);
          const params=typeof latest.params==='string'?JSON.parse(latest.params || '{}'):(latest.params || {});
          params.syncState={...(params.syncState || {}),bundle:{at:new Date().toISOString(),zip:result.zip,selectedOnly:true}};
          updateSyTask(id,{params:JSON.stringify(params)});
        }
        const failures=result.results.filter(r=>r.status==='failed').length;
        db.prepare('UPDATE optimization_submissions SET status=?,error=?,zip=?,finished_at=? WHERE id=?').run(failures?'failed':'done',failures?`${failures} 项未写入，请查看逐条原因并重试。`:'',result.zip || '',new Date().toISOString(),batchId);
      }catch(e){
        const error=String(e.message || e).slice(0,800);
        for(const row of chosen){const st=states(scope,id,revision).get(row.id);if(st?.status==='applying')setChoice.run(scope,id,revision,row.id,1,'failed',error,new Date().toISOString());}
        db.prepare("UPDATE optimization_submissions SET status='failed',error=?,finished_at=? WHERE id=?").run(error,new Date().toISOString(),batchId);
      }
    })().finally(()=>jobs.delete(batchId));
    jobs.set(batchId,work);
    return {started:true,batchId};
  };
  const bundle=(scope,id)=>{
    const {dir}=lookup(scope,id);
    const job=db.prepare("SELECT zip FROM optimization_submissions WHERE scope=? AND task_id=? AND zip<>'' ORDER BY created_at DESC,rowid DESC LIMIT 1").get(scope,id);
    if(!job?.zip || path.basename(job.zip)!==job.zip)throw new Error('优化后话术包尚未生成。');
    const file=path.join(dir,job.zip);if(!fs.existsSync(file))throw new Error('优化后话术包文件不存在。');return file;
  };
  return {view,select,submit,bundle,catalog,isRunning:(scope,id)=>lastJob(scope,id)?.status==='running',wait:()=>Promise.all([...jobs.values()])};
}

export function registerReviewRoutes(route,service,{ok,bad}) {
  const scope=m=>m[1]?'sy':'saas';
  const base='^/api/(sy/)?tasks/([\\w-]+)/review';
  route('GET',new RegExp(base+'$'),async(m,_b,q)=>{try{return ok(await service.view(scope(m),m[2],Object.fromEntries(q)));}catch(e){return bad(e.message);}});
  route('PUT',new RegExp(base+'/selection$'),async(m,b)=>{try{return ok(await service.select(scope(m),m[2],b || {}));}catch(e){return bad(e.message);}});
  route('POST',new RegExp(base+'/submit$'),async(m,b,_q,req)=>{try{return ok(await service.submit(scope(m),m[2],b || {},req.user?.name || ''),202);}catch(e){return bad(e.message);}});
  route('GET',new RegExp(base+'/bundle$'),(m,_b,_q,_req,_h,res)=>{
    try{const file=service.bundle(scope(m),m[2]);res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`});fs.createReadStream(file).pipe(res);}catch(e){return bad(e.message);}
  });
}
