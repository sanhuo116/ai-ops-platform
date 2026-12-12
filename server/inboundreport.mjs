import fs from 'node:fs';import path from 'node:path';import {spawn}from'node:child_process';
import {skillFile,pythonBin,planetScript}from'./skillpaths.mjs';
import {reviewCalls}from'../skills/inbound-inspection-report/scripts/review.mjs';
import {finalize}from'../skills/inbound-inspection-report/scripts/finalize.mjs';
import {refineOther}from'../skills/inbound-inspection-report/scripts/refine.mjs';

export async function runInboundReport(rec,callFile,runDir,outDir,onProgress=()=>{},dependencies={}){
  const bot=String(rec.bot_id||'');if(!/^[1-9]\d*$/.test(bot))throw Error('呼入巡检需要Bot ID，以读取对应提示词和知识库。例如：6090720');
  const work=path.join(runDir,'inbound-evidence');fs.mkdirSync(work,{recursive:true,mode:0o700});
  const logFile=path.join(runDir,'runner.log');
  const log=m=>{fs.appendFileSync(logFile,new Date().toISOString()+' '+m+'\n',{mode:0o600});onProgress(m);};
  async function command(args){
    if(dependencies.command)return dependencies.command(args);
    return new Promise((resolve,reject)=>{const fd=fs.openSync(logFile,'a',0o600);const c=spawn(pythonBin(),['-B',...args],{stdio:['ignore',fd,fd]});let settled=false;const finish=(error)=>{if(settled)return;settled=true;fs.closeSync(fd);error?reject(error):resolve();};c.once('error',e=>finish(e));c.once('close',code=>finish(code===0?null:Error('呼入巡检步骤执行失败（exit='+code+'），请查看执行日志')));});
  }
  const baseline=path.join(work,'baseline-prod'),snapshotFile=path.join(baseline,'snapshot.json');
  if(!fs.existsSync(snapshotFile)){log('读取线上提示词与完整知识库');await command([planetScript(),'export',bot,'--environment','prod','--out',baseline]);}
  const snapshot=JSON.parse(fs.readFileSync(snapshotFile));
  if(String(snapshot.bot_id)!==bot||snapshot.environment!=='prod')throw Error('配置快照与目标Bot不一致');
  const tenant=String(snapshot.robot?.companyId||'');if(!/^[1-9]\d*$/.test(tenant)||rec.tenant_id&&tenant!==String(rec.tenant_id))throw Error('Bot所属租户与填写的租户ID不一致，请核对');
  const evidence=path.join(work,'evidence');
  if(callFile){log('校验上传呼入记录，缺失字段保持未知');await command([skillFile('inbound-inspection-report','scripts/upload.py'),'--file',callFile.abs,'--out',evidence,'--start',rec.period_start,'--end',rec.period_end,'--tenant',tenant,'--bot',bot]);}
  else{log('从呼入实例表和日志表按起止日期全量取数并对账');await command([skillFile('inbound-inspection-report','scripts/extract.py'),'--tenant',tenant,'--bot',bot,'--start',rec.period_start,'--end',rec.period_end,'--out',evidence]);}
  log('逐通分析主要咨询事项及问题，候选案例二次核对完整源文');await (dependencies.review||reviewCalls)(work,{onProgress:log});
  if(!dependencies.review)await refineOther(work,{onProgress:log});
  await (dependencies.finalize||finalize)(work);
  log('生成Word和PDF报告');await command([skillFile('inbound-inspection-report','scripts/report.py'),'--work',work,'--out',outDir,'--title',rec.tenant,'--start',rec.period_start,'--end',rec.period_end]);
  const manifest=JSON.parse(fs.readFileSync(path.join(evidence,'manifest.json')));
  const names=fs.readdirSync(outDir).filter(n=>/呼入巡检报告\.(docx|pdf)$/.test(n));
  if(names.length!==2||!names.some(n=>n.endsWith('.pdf'))||!names.some(n=>n.endsWith('.docx')))throw Error('Word/PDF双报告未完整生成');
  return {outputs:names.map(name=>({name,abs:path.join(outDir,name)})),fetchRows:manifest.instance_count,fetchPath:path.join(evidence,'calls.json'),fetchLog:`呼入；租户${tenant}；Bot ${bot}；${rec.period_start}至${rec.period_end}；${manifest.instance_count}通；${manifest.log_count}条日志；来源${manifest.source||'DLC（实例与日志COUNT对账）'}`};
}
