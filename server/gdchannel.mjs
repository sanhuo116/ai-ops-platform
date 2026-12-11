// 复用本项目星球登录提醒使用的 AICRM 机器人。每次显式选应用，不修改 lark-cli 全局配置。
import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {parseDelivery,notificationEnv} from './gdnotify.mjs';
const exec=promisify(execFile);
export const GD_NOTIFICATION_APP='cli_aaea1b9ba8619be0';
const SOURCE_APP='cli_a941fd0dc7795bb3';
// 均通过同一人的 union_id / 企业邮箱交叉核对，禁止拿其他应用 open_id 直接发送。
const targets={'三火':'ou_27b9a08bcfa93344db68eba0fdb2ae85','吉米':'ou_d341d90a81086332ece8be47b00bc3a1'};
export function resolveWorkflowReceiver(name){return{openId:targets[String(name||'').trim()]||null};}
async function cli(app,args,options={}){return exec('lark-cli',['--profile',app,...args],{env:notificationEnv(),encoding:'utf8',timeout:25000,maxBuffer:1048576,...options});}
const validId=id=>/^ou_[a-zA-Z0-9]+$/.test(id||'');
const emailKey=value=>String(value||'').trim().toLowerCase();
const emailMatches=(u,email)=>!!emailKey(email)&&[u?.email,u?.enterprise_email].some(e=>emailKey(e)===emailKey(email));
function cliError(error){
 let data;try{data=JSON.parse(error.stderr||error.stdout||'{}');}catch{}
 return {code:data?.error?.code||error.feishuCode||null,type:data?.error?.type||error.feishuType||'',subtype:data?.error?.subtype||'',network:!!error.killed||/ETIMEDOUT|ECONN|ENOTFOUND/.test(String(error.code||''))};
}
async function cliJson(app,args){
 const r=await cli(app,args,{timeout:8000}),j=JSON.parse(r.stdout);
 if(j.ok!==true)throw Object.assign(Error('飞书身份查询未成功'),{feishuCode:j.error?.code,feishuType:j.error?.type});
 return j.data;
}
async function profile(app,id,type='open_id',as='bot'){
 const data=await cliJson(app,['api','GET',`/open-apis/contact/v3/users/${encodeURIComponent(id)}`,'--params',JSON.stringify({user_id_type:type}),'--as',as,'--format','json']);
 return data?.user;
}
function resolutionError(attempts,user){
 const errors=attempts.filter(a=>a.code||a.type||a.network);
 const permission=errors.find(a=>a.type==='authorization'||[99991672,99991679,41050].includes(Number(a.code)));
 const auth=errors.find(a=>a.type==='authentication');
 const cross=errors.some(a=>Number(a.code)===99992361);
 let identityCode='identity_not_found',message='暂未匹配到你的飞书通知账号。请联系管理员核对登录账号绑定和企业邮箱，无需重新提交工单。';
 if(permission){identityCode='identity_permission';message='通知服务缺少通讯录查询权限或可见范围。请管理员检查通知应用权限，工单和方案已保留。';}
 else if(auth){identityCode='identity_auth';message='通知身份查询服务的授权已失效。请管理员恢复服务授权后重试，无需重新提交工单。';}
 else if(errors.some(a=>a.network)){identityCode='identity_network';message='飞书身份查询暂时不可用，请稍后点击“自动识别并恢复通知”，工单和方案已保留。';}
 else if(cross){identityCode='identity_cross_app';message='登录账号的飞书身份属于其他应用，自动转换暂未完成。请管理员核对账号绑定和企业邮箱；无需手动填写技术ID或重新提交工单。';}
 else if(!user?.email&&!user?.unionId&&!user?.notificationOpenId){identityCode='identity_missing';message='当前登录账号未返回可核对的飞书身份。请重新登录后点击“自动识别并恢复通知”；仍失败时请联系管理员。';}
 return Object.assign(Error(message),{identityCode,feishuCode:permission?.code||auth?.code||(cross?99992361:null),identityAttempts:attempts,status:400});
}
// 每条路径独立兜底：一个跨应用 open_id 失败，不能吞掉邮箱或 union_id 的后续查询。
export async function resolveWorkflowIdentityDetailed(user){
 const attempts=[],deadline=Date.now()+20000;
 if(!user)return {openId:null,attempts};
 // 仅历史无账号工单沿用已交叉核对的固定接收人映射；登录用户不只凭同名投递。
 if(!user.id&&!user.email&&!user.unionId&&!user.notificationOpenId){const known=resolveWorkflowReceiver(user.name).openId;return {openId:known||null,method:'legacy_verified',attempts};}
 const attempt=async(stage,fn)=>{if(Date.now()>deadline){attempts.push({stage,network:true});return null;}try{return await fn();}catch(error){attempts.push({stage,...cliError(error)});return null;}};
 const viaUnion=async(unionId)=>{
  if(!unionId)return null;
  const u=await attempt('union_to_notification',()=>profile(GD_NOTIFICATION_APP,unionId,'union_id'));
  return validId(u?.open_id)&&u.union_id===unionId?u.open_id:null;
 };
 let openId=await viaUnion(user.unionId);
 if(openId)return {openId,method:'union_id',attempts};
 if(validId(user.notificationOpenId)){
  const u=await attempt('login_id_notification',()=>profile(GD_NOTIFICATION_APP,user.notificationOpenId));
  // ID 来自已认证登录服务；由当前应用确认同一 ID 即可，不依赖可变显示名。
  if(u?.open_id===user.notificationOpenId)return {openId:u.open_id,method:'login_id',attempts};
  const source=await attempt('login_id_source',()=>profile(SOURCE_APP,user.notificationOpenId,'open_id','user'));
  if(source?.open_id===user.notificationOpenId&&(!user.email||emailMatches(source,user.email))&&(!user.unionId||source.union_id===user.unionId)){
   openId=await viaUnion(source.union_id);if(openId)return {openId,method:'source_id_union',attempts};
  }
 }
 if(emailKey(user.email)){
  // 官方按邮箱查ID接口返回的是 user_id 字段；指定 open_id 类型后它就是本应用 open_id。
  const data=await attempt('notification_email',()=>cliJson(GD_NOTIFICATION_APP,['api','POST','/open-apis/contact/v3/users/batch_get_id','--params',JSON.stringify({user_id_type:'open_id'}),'--data',JSON.stringify({emails:[emailKey(user.email)],include_resigned:false}),'--as','bot','--format','json']));
  const ids=[...new Set((data?.user_list||[]).filter(u=>emailMatches(u,user.email)&&validId(u.user_id)&&!u.status?.is_resigned&&!u.status?.is_frozen).map(u=>u.user_id))];
  if(ids.length===1)return {openId:ids[0],method:'notification_email',attempts};
  // 企业邮箱不一定可被邮箱关键字搜到；姓名仅用于查候选，必须再精确核对邮箱。
  for(const query of [...new Set([user.email,user.name].filter(Boolean))]){
   const data=await attempt('source_email_search',()=>cliJson(SOURCE_APP,['contact','+search-user','--query',query,'--as','user','--format','json']));
   const matches=(data?.users||[]).filter(u=>emailMatches(u,user.email)&&validId(u.open_id));
   const ids=[...new Set(matches.map(u=>u.open_id))];
   if(ids.length!==1)continue;
   const source=await attempt('source_profile',()=>profile(SOURCE_APP,ids[0],'open_id','user'));
   if(!source||source.open_id!==ids[0]||!emailMatches(source,user.email)||user.unionId&&source.union_id!==user.unionId)continue;
   openId=await viaUnion(source.union_id);if(openId)return {openId,method:'email_union',attempts};
  }
 }
 return {openId:null,attempts,error:resolutionError(attempts,user)};
}
export async function resolveWorkflowIdentity(user){return (await resolveWorkflowIdentityDetailed(user)).openId;}
export async function resolveWorkflowIdentityOrThrow(user){const r=await resolveWorkflowIdentityDetailed(user);if(!r.openId)throw r.error||resolutionError(r.attempts,user);return r.openId;}
// 高级手动补录也必须核对账号的稳定凭据，不能只校验ID格式或同名。
export async function verifyWorkflowIdentity(user,openId){
 if(!validId(openId))return false;
 let u;try{u=await profile(GD_NOTIFICATION_APP,openId);}catch(error){throw resolutionError([{stage:'manual_verify',...cliError(error)}],user);}
 return u?.open_id===openId&&((user.unionId&&u.union_id===user.unionId)||emailMatches(u,user.email)||user.notificationOpenId===openId);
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
