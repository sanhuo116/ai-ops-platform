// 用户提交后的写入原语：严格定位、备份、元素级改动与回读验证。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { atomicJson, readJson, digest } from './reviewcatalog.mjs';
import { gongSession, attach, captureBindToken } from './psync.mjs';

const asObject = v => typeof v === 'string' ? JSON.parse(v || '{}') : (v || {});
const parts = v => Array.isArray(v) ? [...v] : String(v || '').split(',').filter(Boolean);
const sameShape = (old, arr) => Array.isArray(old) ? arr : arr.join(',');
function replaceElement(values, op) {
  if (values.includes(op.newPat) && (!op.oldPat || !values.includes(op.oldPat))) return values;
  if (op.kind === 'modify') {
    if (!op.oldPat || !values.includes(op.oldPat)) throw new Error('原正则已变化或不在该分支中，请重新巡检；未执行模糊替换。');
    return values.map(v => v === op.oldPat ? op.newPat : v);
  }
  return [...new Set([...values, op.newPat])];
}
export function locateStep(root, op) {
  const labels = String(op.path || '(root)').split('/').filter(Boolean);
  if (labels[0] === '(root)') labels.shift();
  let current = root;
  for (const label of labels) {
    const children = (current.childrenList || []).filter(c => (c.answerIds || []).includes(label));
    if (children.length !== 1) throw new Error(`无法唯一定位路径「${op.path}」，未写入。`);
    current = children[0];
  }
  return current;
}
function validateOp(op) {
  if (!/^\d+$/.test(String(op.bot)) || !['kb','branch'].includes(op.type)) throw new Error('写入目标身份无效。');
  if (op.type === 'kb' && !/^\d+$/.test(String(op.kbId))) throw new Error('知识点身份无效。');
  if (!op.newPat || op.newPat.includes(',')) throw new Error('写入式为空或含话术包分隔逗号。');
  new RegExp(op.newPat.replace(/\{(\d+)<>(\d+)\}/g, '{$1,$2}'));
  if (op.kind !== 'add' && op.kind !== 'modify') throw new Error('不支持的改动类型。');
}
export function mutateTree(root, op) {
  validateOp(op);
  const changed = structuredClone(root), step = locateStep(changed, op);
  const children = (step.childrenList || []).filter(c => (c.answerIds || []).includes(op.branch));
  if (children.length !== 1) throw new Error(`无法唯一定位分支「${op.branch}」，未写入。`);
  const child = children[0];
  const parentMap = asObject(step.answerKeywordDef), childMap = asObject(child.answerKeywordDef);
  const own = parts(child.keyword), parent = parts(parentMap[op.branch]), local = parts(childMap[op.branch]);
  // keyword 与 answerKeywordDef 共同保存规则；任何一个已有旧值/新值均可定位，禁止修改共享正则库。
  if (op.kind === 'modify' && ![...own,...parent,...local].includes(op.oldPat) && ![...own,...parent,...local].includes(op.newPat)) throw new Error('目标规则不在该节点的本地词池，可能来自共享库；请人工复核。');
  const effective = own.length ? own : local.length ? local : parent;
  const updated = replaceElement(effective, op);
  child.keyword = sameShape(child.keyword, updated);
  childMap[op.branch] = updated;
  child.answerKeywordDef = typeof child.answerKeywordDef === 'string' ? JSON.stringify(childMap) : childMap;
  if (Object.hasOwn(parentMap, op.branch)) {
    parentMap[op.branch] = replaceElement(parent.length ? parent : effective, op);
    step.answerKeywordDef = typeof step.answerKeywordDef === 'string' ? JSON.stringify(parentMap) : parentMap;
  }
  verifyTree(changed,op);
  return changed;
}
export function verifyTree(root, op) {
  const step = locateStep(root,op);
  const matches = (step.childrenList || []).filter(c => (c.answerIds || []).includes(op.branch));
  if(matches.length!==1)throw new Error('回读分支定位失败。');
  const c=matches[0], cm=asObject(c.answerKeywordDef), pm=asObject(step.answerKeywordDef);
  const sets=[parts(c.keyword),parts(cm[op.branch])];
  if(Object.hasOwn(pm,op.branch))sets.push(parts(pm[op.branch]));
  if(sets.some(a=>!a.includes(op.newPat)||(op.kind==='modify' && op.oldPat!==op.newPat && a.includes(op.oldPat))))throw new Error('回读 keyword / answerKeywordDef 元素校验失败。');
  return true;
}
export function mutateKb(entry, op) {
  validateOp(op);
  const changed=structuredClone(entry);
  changed.keyword=sameShape(entry.keyword,replaceElement(parts(entry.keyword),op));
  return changed;
}
export function verifyKb(entry,op){
  const values=parts(entry.keyword);
  if(!values.includes(op.newPat)||(op.kind==='modify'&&op.oldPat!==op.newPat&&values.includes(op.oldPat)))throw new Error('知识库正则回读校验失败。');
  return true;
}

export function localAdapter(dir) {
  const bundleDir=path.join(dir,'bundle');
  return {
    async read(op){
      if(op.type==='kb'){
        const env=path.join(bundleDir,`bot_${op.bot}`,'dev');
        const complete=path.join(env,'knowledge_complete.json'), native=path.join(env,'kb_list.json');
        const file=fs.existsSync(native)?native:complete;
        const raw=readJson(file);
        const arr=Array.isArray(raw)?raw:(raw?.entries || (Array.isArray(raw?.data)?raw.data:raw?.data?.list));
        if(!Array.isArray(arr))throw new Error('本地包缺少完整知识库，未写入。');
        const matches=arr.map((k,index)=>({k,index})).filter(x=>String(x.k.knowledgeBaseId)===String(op.kbId));
        if(matches.length!==1)throw new Error('本地知识点无法唯一定位。');
        const {k,index}=matches[0];
        return {value:k,key:file,raw,index,array:arr};
      }
      const env=path.join(bundleDir,`bot_${op.bot}`,'dev');
      const list=readJson(path.join(env,'scene_node_list.json'),{});
      const nodes=Array.isArray(list)?list:list.data || [];
      const matches=nodes.filter(n=>op.nodeId?String(n.sceneNodeId)===op.nodeId:n.sceneNodeName===op.node);
      if(matches.length!==1)throw new Error('本地话术节点无法唯一定位。');
      const file=path.join(env,'trees',`${matches[0].sceneNodeId}.json`),raw=readJson(file);
      if(!raw?.data?.decisionNodeBO)throw new Error('本地决策树为空。');
      return {value:raw.data.decisionNodeBO,key:file,raw};
    },
    async write(snapshot,value){
      if(snapshot.array){snapshot.array[snapshot.index]=value;}
      else snapshot.raw.data.decisionNodeBO=value;
      atomicJson(snapshot.key,snapshot.raw);
    },
    async finish(batchDir){
      const zip=path.join(dir,`优化后话术包_${path.basename(batchDir)}.zip`);
      execFileSync('zip',['-r','-q',zip,'.','-x','__MACOSX/*','*.DS_Store'],{cwd:bundleDir,timeout:300000});
      return {zip:path.basename(zip)};
    },
    close(){}
  };
}
const good = j => j && (j.code===200 || j.code===0);
export async function platformAdapter(scope,task) {
  let page,origin,bindToken='';
  if(scope==='saas'){
    if(!/^\d+$/.test(String(task.export_bot_id || '')))throw new Error('任务没有优化副本 bot，请重跑导出后提交。');
    const session=await gongSession();page=session.page;origin=`https://${session.dom}`;
    bindToken=await captureBindToken(page,session.dom,String(task.export_bot_id));
  }else{
    const tabs=await(await fetch('http://localhost:9222/json/list')).json();
    page=tabs.find(t=>t.type==='page' && (t.url || '').startsWith('https://sh.planet.byai.com/'));
    if(!page)throw new Error('请先登录百应工作台后再提交。');
    origin='https://sh.planet.byai.com';
  }
  const p=await attach(page), deployments=new Map();
  const request=async(url,method='GET',body=null,bot='')=>{
    const headers={'Accept':'application/json','Content-Type':'application/json',...(bot?{'x-bind-robot':`7_${bot}`} : {}),...(bindToken?{'x-bind-token':bindToken}:{})};
    const result=await p.ev(`const r=await fetch(${JSON.stringify(origin+'/bygw'+url)},{method:${JSON.stringify(method)},credentials:'include',headers:${JSON.stringify(headers)}${body?`,body:${JSON.stringify(JSON.stringify(body))}`:''}});return {status:r.status,body:await r.text()};`);
    let j;try{j=JSON.parse(result.body);}catch{throw new Error(`平台返回非 JSON（HTTP ${result?.status}），请检查登录。`);}
    if(result.status!==200 || !good(j))throw new Error(`平台接口失败：HTTP ${result.status}，code=${j.code}，${j.resultMsg || j.message || ''}`);
    return j;
  };
  const deploy=async bot=>{
    if(!deployments.has(bot)){
      const d=(await request(`/decision/api/sceneDeploy/info?robotDefId=${bot}`,'GET',null,bot)).data;
      if(!d?.sceneDefId)throw new Error('缺少话术部署信息。');
      const nodes=[];
      for(const decisionType of [0,1])nodes.push(...((await request(`/decision/api/sceneNode/list?decisionType=${decisionType}&environment=dev&sceneDefId=${d.sceneDefId}`,'GET',null,bot)).data || []));
      deployments.set(bot,{...d,nodes});
    }return deployments.get(bot);
  };
  return {
    async read(op){
      if(scope==='saas' && op.bot!==String(task.export_bot_id))throw new Error('写入目标与任务副本 bot 不一致。');
      if(op.type==='kb'){
        const url=`/decision/api/knowledgeBase/info?environment=dev&knowledgeBaseId=${encodeURIComponent(op.kbId)}&robotDefId=${op.bot}`;
        const raw=await request(url,'GET',null,op.bot);
        if(!raw.data || String(raw.data.knowledgeBaseId)!==String(op.kbId))throw new Error('平台知识点身份不一致。');
        return {value:raw.data,raw,key:url,bot:op.bot,kb:true};
      }
      const d=await deploy(op.bot);
      const matches=[...new Map(d.nodes.filter(n=>op.nodeId?String(n.sceneNodeId)===op.nodeId:n.sceneNodeName===op.node).map(n=>[n.sceneNodeId,n])).values()];
      if(matches.length!==1)throw new Error('平台节点无法唯一定位。');
      const node=matches[0],url=`/decision/api/devDecision/decisionTree?environment=dev&sceneDefId=${d.sceneDefId}&sceneNodeId=${node.sceneNodeId}${d.sceneRecordId?`&sceneRecordId=${d.sceneRecordId}`:''}`;
      const raw=await request(url,'GET',null,op.bot);
      if(!raw.data?.decisionNodeBO)throw new Error('平台决策树为空。');
      return {value:raw.data.decisionNodeBO,raw,key:url,bot:op.bot,sceneDefId:d.sceneDefId,sceneNodeId:node.sceneNodeId};
    },
    async write(snapshot,value){
      if(snapshot.kb){
        const body={...value,environment:'dev'};
        for(const k of ['gmtModified','extendFieldObj','isExistScene','abTestConfig','multiLanguageSmsTemplates','sceneNodeName'])delete body[k];
        await request('/decision/api/knowledgeBase/update','POST',body,snapshot.bot);
      }else await request('/decision/api/devDecision/updateTree','POST',{decisionNodeVO:value,sceneDefId:snapshot.sceneDefId,sceneNodeId:snapshot.sceneNodeId,unrelationDecisionList:[],hasProhibitedWords:0},snapshot.bot);
    },
    close(){p.close();}
  };
}

export async function applyReviewIssues(issues,adapter,batchDir,onResult=()=>{}) {
  fs.mkdirSync(batchDir,{recursive:true});
  const results=[],done=new Map();
  try{
    for(const item of issues){
      let error='';
      for(const op of item.ops){
        const opKey=digest(op);
        if(done.has(opKey)){if(done.get(opKey))error=done.get(opKey);continue;}
        try{
          validateOp(op);
          const snapshot=await adapter.read(op);
          const backupFile=path.join(batchDir,`${digest(snapshot.key)}.json`);
          if(!fs.existsSync(backupFile))atomicJson(backupFile,{key:snapshot.key,original:snapshot.raw});
          const changed=op.type==='kb'?mutateKb(snapshot.value,op):mutateTree(snapshot.value,op);
          if(JSON.stringify(changed)!==JSON.stringify(snapshot.value))await adapter.write(snapshot,changed);
          const after=await adapter.read(op);
          if(op.type==='kb')verifyKb(after.value,op);else verifyTree(after.value,op);
          done.set(opKey,'');
        }catch(e){error=String(e.message || e);done.set(opKey,error);}
      }
      const result={id:item.id,status:error?'failed':'applied',error};results.push(result);await onResult(result);
    }
    let extra={};
    try { if(adapter.finish)extra=await adapter.finish(batchDir); }
    catch(e){
      // 已写入的元素可幂等重试；打包失败不能伪装成完整交付。
      for(const result of results){
        result.status='failed';
        result.error=[result.error,`话术包打包失败：${e.message || e}；已写入的正则会在重试时回读确认，不重复追加。`].filter(Boolean).join('；');
        await onResult(result);
      }
    }
    atomicJson(path.join(batchDir,'results.json'),{results,...extra});
    return {results,...extra};
  }finally{await adapter.close();}
}
