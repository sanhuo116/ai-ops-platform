// Agent优化的历史证据复用巡检取数器：同一方向、租户、Bot、日期范围才可复用。
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pythonBin,skillFile} from './skillpaths.mjs';
import {requireCallDirection,callDirectionLabel} from './calldirection.mjs';
import {readFetchCache} from './xjrunner.mjs';
import {reportRange} from './xjrange.mjs';
import {parseCallFile} from './callfile.mjs';

export async function fetchCallEvidence(task,dir,{log=()=>{}}={}) {
  const direction=requireCallDirection(task.params?.table),days=Number(task.params?.days??7);
  if(!/^\d+$/.test(task.tenant_id)||!/^\d+$/.test(task.bot_id)||!Number.isInteger(days)||days<1||days>366)throw Error('历史通话取数需要有效租户ID、BotID与1—366天的周期');
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const range=task.params?.periodStart||task.params?.periodEnd?reportRange(task.params.periodStart,task.params.periodEnd):{start:new Date(Date.parse(today+'T00:00:00Z')-(days-1)*86400000).toISOString().slice(0,10),end:today};
  const {start,end}=range;
  const startDt=start.replaceAll('-',''),endDt=end.replaceAll('-','');
  const out=path.join(dir,`calls-${direction}-${task.tenant_id}-${task.bot_id}-${startDt}-${endDt}`);fs.mkdirSync(out,{recursive:true});
  let cached=readFetchCache(out,task.tenant_id,startDt,endDt,direction,task.bot_id);
  if(!cached){
    const script=process.env.QUSHU_XUNJIAN_SCRIPT||skillFile('qushu-xunjian','scripts/fetch_outbound.py');
    const args=[script,'--tenants',task.tenant_id,'--bot-id',task.bot_id,'--direction',direction,'--start-date',start,'--end-date',end,'--out-dir',out];
    await new Promise((resolve,reject)=>{
      const fd=fs.openSync(path.join(out,'fetch.log'),'a'),child=spawn(pythonBin(),args,{stdio:['ignore',fd,fd]});
      let settled=false;const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);fs.closeSync(fd);error?reject(error):resolve();};
      const timer=setTimeout(()=>{child.kill('SIGTERM');finish(Error('历史通话取数超时，请检查取数日志后重试'));},30*60*1000);
      child.on('error',finish);child.on('close',code=>finish(code===0?null:Error('历史通话取数失败，请检查证据目录中的fetch.log')));
    });
    cached=readFetchCache(out,task.tenant_id,startDt,endDt,direction,task.bot_id);
  }
  if(!cached)throw Error('历史通话对账或方向校验未通过，停止优化');
  if(!cached.file||!cached.rows)throw Error(`${start}至${end}未查到该Bot的${callDirectionLabel(direction)}通话；请核对所选方向、租户与周期`);
  const calls=parseCallFile(path.join(out,cached.file));
  if(calls.length>cached.rows)throw Error('历史通话解析数量超过对账清单，停止优化');
  if(!calls.length)throw Error(`所选方向有${cached.rows}通历史记录，但没有可读取的转写，请调整周期或补充通话材料`);
  const samples=calls.filter(c=>c.turns?.length).slice(0,6);
  const evidence={direction,tenantId:task.tenant_id,botId:task.bot_id,start,end,total:cached.rows,transcriptCalls:calls.length,sampleCount:samples.length,sampling:'前6通有转写通话，仅供生成回归用例；全量原始明细保留',samples};
  fs.writeFileSync(path.join(dir,'call-evidence.json'),JSON.stringify(evidence,null,2));
  log(`历史证据：${callDirectionLabel(direction)} ${start}至${end}，共${cached.rows}通，${calls.length}通有转写，回归设计参考${samples.length}通；原始明细完整保留`);
  return evidence;
}
