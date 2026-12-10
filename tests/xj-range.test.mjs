import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {spawn,spawnSync} from 'node:child_process';import {once} from 'node:events';import net from 'node:net';
import {pythonBin} from '../server/skillpaths.mjs';import {reportRange} from '../server/xjrange.mjs';
const root=path.resolve(new URL('..',import.meta.url).pathname);
test('日期校验接受单日、跨月、跨年，显式日期优先旧月份且拒绝无效日期',()=>{
 for(const [start,end] of [['2026-12-06','2026-12-09'],['2026-11-29','2026-12-02'],['2026-12-31','2027-01-01'],['2024-02-29','2024-02-29']])assert.deepEqual(reportRange(start,end,'202601'),{start,end});
 assert.deepEqual(reportRange('','','202402'),{start:'2024-02-01',end:'2024-02-29'});
 for(const [start,end] of [['2026-02-30','2026-03-01'],['2026-12-09','2026-12-06'],['2026-12-01','']])assert.throws(()=>reportRange(start,end),/日期/);
});
test('Python真实分片器覆盖7组日期/分片/对账/空数据回归，无真实取数',()=>{const r=spawnSync(pythonBin(),['-B',path.join(root,'tests/test_xj_range.py')],{encoding:'utf8',timeout:15000});assert.equal(r.status,0,r.stderr+r.stdout);});
test('HTTP提交任意周期→真实取数脚本（模拟DLC）→真实Word；缓存校验、旧月份兼容、无数据均正确', {timeout:45000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-xj-range-'));let child;
 try{
  fs.cpSync(path.join(root,'server'),path.join(dir,'server'),{recursive:true});fs.mkdirSync(path.join(dir,'src'));fs.copyFileSync(path.join(root,'src/gdOperationSpec.js'),path.join(dir,'src/gdOperationSpec.js'));fs.copyFileSync(path.join(root,'src/gdGuidance.js'),path.join(dir,'src/gdGuidance.js'));
  for(const name of ['skills','seed'])fs.symlinkSync(path.join(root,name),path.join(dir,name),'dir');
  const stub=path.join(dir,'fetch-fixture.py');fs.writeFileSync(stub,`
import importlib.util,json,re,sys,pathlib
spec=importlib.util.spec_from_file_location('real_fetch',${JSON.stringify(path.join(root,'skills/qushu-xunjian/scripts/fetch_outbound.py'))})
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
with open('fetch-args.ndjson','a') as out:out.write(json.dumps(sys.argv[1:])+'\\n')
f.build_client=lambda:(None,{})
def run_sql(client,config,sql,max_rows=4500):
    with open('sql.ndjson','a') as out:out.write(json.dumps(sql)+'\\n')
    if 'GROUP BY' in sql:
        a,b=re.search("dt >= '(\\d+)' AND dt <= '(\\d+)'",sql).groups()
        return {'rows':[] if 'IN (999)' in sql else [{'company_id':279220,'dt':d,'cnt':1} for d in dict.fromkeys([a,b])]}
    day=re.search("dt = '(\\d+)'",sql).group(1);date=day[:4]+'-'+day[4:6]+'-'+day[6:]
    return {'rows':[{'call_instance_id':day,'robot_name':'合成测试','finish_status':0,'duration':20,'call_tags':'正常','content':'AI：您好，这是服务回访。用户：好的。AI：再见。','start_time':date+' 09:00:00','end_time':date+' 09:00:20'}]}
f.run_sql=run_sql
f.main()
`);
  const sock=net.createServer();await new Promise(r=>sock.listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r));let logs='';child=spawn(process.execPath,['server/index.js'],{cwd:dir,env:{...process.env,PORT:String(port),AIOPS_BROWSER_WORKER:'0',AIOPS_NO_AUTH:'1',AIOPS_PYTHON:pythonBin(),QUSHU_XUNJIAN_SCRIPT:stub,PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
  const origin=`http://127.0.0.1:${port}/aiops`;let ready=false;for(let i=0;i<90;i++){if(child.exitCode!==null)throw Error(logs);try{ready=(await fetch(origin+'/api/xj/requests')).status===200;}catch{}if(ready)break;await new Promise(r=>setTimeout(r,40));}assert.ok(ready,logs);
  const submit=payload=>{const fd=new FormData();fd.append('payload',JSON.stringify({tenant:'隔离日期验证',tenantId:'279220',templateId:'saas-general',...payload}));return fetch(origin+'/api/xj/requests',{method:'POST',body:fd});};
  const wait=async id=>{for(let i=0;i<150;i++){const r=await(await fetch(origin+'/api/xj/requests/'+id)).json();if(r.status!=='processing')return r;await new Promise(r=>setTimeout(r,50));}throw Error('任务超时'+logs);};
  assert.equal((await submit({periodStart:'2026-02-30',periodEnd:'2026-03-01'})).status,400);
  let first;
  for(const [start,end] of [['2026-12-06','2026-12-09'],['2026-11-29','2026-12-02'],['2026-12-31','2027-01-01']]){
   const response=await submit({periodStart:start,periodEnd:end,periodYm:'202601'});assert.equal(response.status,201);const id=(await response.json()).id;const record=await wait(id);assert.equal(record.status,'success',record.error+'\n'+logs);assert.equal(record.fetch_rows,2);assert.ok(record.fetch_path.includes(start.replaceAll('-','')+'-'+end.replaceAll('-','')));assert.ok(record.fetch_log.includes(start+'至'+end));
   const args=fs.readFileSync(path.join(dir,'fetch-args.ndjson'),'utf8').trim().split('\n').map(x=>JSON.parse(x)).at(-1);assert.equal(args[args.indexOf('--start-date')+1],start);assert.equal(args[args.indexOf('--end-date')+1],end);assert.ok(!args.includes('--period'));
   const output=JSON.parse(record.report_path)[0];assert.ok(fs.statSync(path.join(dir,output)).size>500);
   const verify=spawnSync(pythonBin(),['-B','-c',"from zipfile import ZipFile\nimport sys\nwith ZipFile(sys.argv[1]) as z:\n s=z.read('word/document.xml').decode();assert sys.argv[2] in s and sys.argv[3] in s",path.join(dir,output),start.replace(/-(0?)(\d+)-(0?)(\d+)/,'年$2月$4日'),end.replace(/-(0?)(\d+)-(0?)(\d+)/,'年$2月$4日')],{encoding:'utf8'});assert.equal(verify.status,0,verify.stderr);first??=record;
  }
  const count=()=>fs.readFileSync(path.join(dir,'fetch-args.ndjson'),'utf8').trim().split('\n').length;
  const before=count();await fetch(origin+'/api/xj/requests/'+first.id+'/retry',{method:'POST'});assert.equal((await wait(first.id)).status,'success');assert.equal(count(),before,'完整且范围匹配的缓存应复用');
  const manifest=path.join(dir,path.dirname(first.fetch_path),'manifest.json');let m=JSON.parse(fs.readFileSync(manifest,'utf8'));m.start='20260101';fs.writeFileSync(manifest,JSON.stringify(m));await fetch(origin+'/api/xj/requests/'+first.id+'/retry',{method:'POST'});assert.equal((await wait(first.id)).status,'success');assert.equal(count(),before+1,'旧月份清单不得复用');
  fs.appendFileSync(path.join(dir,first.fetch_path),'tampered');await fetch(origin+'/api/xj/requests/'+first.id+'/retry',{method:'POST'});assert.equal((await wait(first.id)).status,'success');assert.equal(count(),before+2,'损坏Excel必须重新取数');
  const legacy=await submit({periodYm:'202402'});assert.equal(legacy.status,201);const lr=await wait((await legacy.json()).id);assert.equal(lr.period_start,'2024-02-01');assert.equal(lr.period_end,'2024-02-29');assert.equal(lr.status,'success',lr.error);
  const empty=await submit({tenantId:'999',periodStart:'2026-12-06',periodEnd:'2026-12-09'});const er=await wait((await empty.json()).id);assert.equal(er.status,'failed');assert.equal(er.fetch_rows,0);assert.match(er.error,/所选周期.*无外呼/);
 }finally{if(child&&child.exitCode===null){const done=once(child,'exit');child.kill('SIGTERM');await done;}fs.rmSync(dir,{recursive:true,force:true});}
});
