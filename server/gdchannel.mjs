// 复用本项目星球登录提醒使用的 AICRM 机器人。每次显式选应用，不修改 lark-cli 全局配置。
import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {parseDelivery,notificationEnv} from './gdnotify.mjs';
const exec=promisify(execFile);
export const GD_NOTIFICATION_APP='cli_aaea1b9ba8619be0';
const SOURCE_APP='cli_a941fd0dc7795bb3';
// 均通过同一人的 union_id / 企业邮箱交叉核对，禁止拿其他应用 open_id 直接发送。
const targets={'三火':'ou_27b9a08bcfa93344db68eba0fdb2ae85','吉米':'ou_d341d90a81086332ece8be47b00bc3a1'};
export function resolveWorkflowReceiver(name){return{openId:targets[String(name||'').trim()]||null};}
async function cli(app,args){return exec('lark-cli',['--profile',app,...args],{env:notificationEnv(),encoding:'utf8',timeout:25000,maxBuffer:1048576});}
async function profile(app,id,type='open_id',as='bot'){
 const r=await cli(app,['api','GET',`/open-apis/contact/v3/users/${encodeURIComponent(id)}`,'--params',JSON.stringify({user_id_type:type}),'--as',as,'--format','json']);const j=JSON.parse(r.stdout);if(!j.ok)throw Error('飞书身份查询失败');return j.data?.user;
}
export async function resolveWorkflowIdentity(user){
 if(!user)return null;
 const known=resolveWorkflowReceiver(user.name).openId;if(known)return known;
 try{
  if(user.notificationOpenId){const u=await profile(GD_NOTIFICATION_APP,user.notificationOpenId);if(u?.name===user.name&&u.open_id)return u.open_id;}
  let unionId=user.unionId;
  if(!unionId&&user.email){
   const r=await cli(SOURCE_APP,['contact','+search-user','--query',user.email,'--as','user','--format','json']);const j=JSON.parse(r.stdout);const matches=(j.data?.users||[]).filter(u=>[u.email,u.enterprise_email].some(e=>e?.toLowerCase()===user.email.toLowerCase()));
   if(j.ok&&matches.length===1){const u=await profile(SOURCE_APP,matches[0].open_id,'open_id','user');unionId=u?.union_id;}
  }
  if(unionId){const u=await profile(GD_NOTIFICATION_APP,unionId,'union_id');if(u?.open_id)return u.open_id;}
 }catch{/* 身份未解析时留待补充及重试，不投递到其他人。 */}
 return null;
}
export async function sendWorkflowText(openId,text,key){
 try{const r=await cli(GD_NOTIFICATION_APP,['im','+messages-send','--as','bot','--format','json','--user-id',openId,'--text',String(text).slice(0,4000),'--idempotency-key',key]);return{...parseDelivery(r.stdout,r.stderr),appId:GD_NOTIFICATION_APP};}
 catch(e){return{...parseDelivery(e.stdout,e.stderr,e.code||1),appId:GD_NOTIFICATION_APP};}
}
export async function sendWorkflowFile(args,options={}){
 try{const r=await exec('lark-cli',['--profile',GD_NOTIFICATION_APP,'im','+messages-send','--as','bot','--format','json',...args],{env:notificationEnv(),encoding:'utf8',timeout:60000,maxBuffer:1048576,...options});return{...parseDelivery(r.stdout,r.stderr),appId:GD_NOTIFICATION_APP};}
 catch(e){return{...parseDelivery(e.stdout,e.stderr,e.code||1),appId:GD_NOTIFICATION_APP};}
}
export async function notifyLegacyOrderDone(order,extra=''){
 const receiver=resolveWorkflowReceiver(order.receiver).openId,submitter=await resolveWorkflowIdentity({name:order.submitter});
 const recipients=[...new Set([receiver,submitter].filter(Boolean))];if(!recipients.length)return false;
 const results=await Promise.all(recipients.map(id=>sendWorkflowText(id,`✅ 工单已完成：${order.id}\n${extra}\n查看交付：http://spagent.indata.cc:5173/aiops/gd/orders?order=${encodeURIComponent(order.id)}`,`gd-legacy-done-${order.id}-${id}`.slice(0,50))));return results.every(r=>r.ok);
}
