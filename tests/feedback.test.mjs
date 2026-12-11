import {test} from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'node:http';import {DatabaseSync} from 'node:sqlite';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {execFileSync} from 'node:child_process';import {pathToFileURL} from 'node:url';import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';
import {authorize,BASE} from '../server/auth.mjs';import {createFeedbackService,registerFeedbackRoutes,FEEDBACK_FEATURES} from '../server/feedback.mjs';

test('反馈HTTP接口须登录，按账号保存及隔离；验证必填、长度、重试去重、分页和重启持久化',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-feedback-')),file=path.join(dir,'platform.db'),db=new DatabaseSync(file),service=createFeedbackService(db),routes=[];
 registerFeedbackRoutes((method,re,fn)=>routes.push({method,re,fn}),service,{ok:(data,code=200)=>({__json:true,code,data})});
 const users={alice:{id:'feedback-alice',name:'提交人甲'},bob:{id:'feedback-bob',name:'提交人乙'}};
 const server=createServer(async(req,res)=>{try{const u=new URL(req.url,'http://local');if(await authorize(req,res,u,async key=>users[key]||null)!==true)return;const p=u.pathname.slice(BASE.length),route=routes.find(r=>r.method===req.method&&r.re.test(p));if(!route){res.writeHead(404);return res.end()};let text='';for await(const b of req)text+=b;const result=await route.fn(p.match(route.re),text?JSON.parse(text):{},u.searchParams,req);res.writeHead(result.code,{'Content-Type':'application/json'});res.end(JSON.stringify(result.data))}catch(e){res.writeHead(500);res.end(e.message)}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 const request=(p,cookie,body)=>fetch(origin+BASE+p,{method:body?'POST':'GET',headers:{...(cookie?{cookie}:{}),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,redirect:'manual'});
 const login=async key=>{const a=await request('/auth/start'),c=a.headers.getSetCookie()[0].split(';')[0],next=new URL(a.headers.get('location'),origin).searchParams.get('next'),r=await fetch(origin+'/ga'+next,{headers:{cookie:c+'; govaide_session='+key},redirect:'manual'});return r.headers.getSetCookie().at(-1).split(';')[0]};
 try{
  for(const p of ['/api/feedback','/api/feedback/features'])assert.equal((await request(p)).status,401);assert.equal((await request('/api/feedback',null,{feature:'reports',detail:'建议'})).status,401);
  const alice=await login('alice'),bob=await login('bob');const catalog=await(await request('/api/feedback/features',alice)).json();assert.ok(catalog.features.some(f=>f.key==='gd-analytics'));assert.ok(catalog.features.some(f=>f.key==='private-optimize'));
  for(const payload of [{feature:'unknown',detail:'建议'},{feature:'reports',detail:'  '},{feature:'reports',detail:'字'.repeat(5001)}])assert.equal((await request('/api/feedback',alice,payload)).status,400);
  const payload={feature:'reports',detail:'  希望报告显示取数进度  ',requestId:'request-fixture-001',submitter_id:'feedback-bob',submitter_name:'伪造姓名'};
  const created=await request('/api/feedback',alice,payload);assert.equal(created.status,200);const first=(await created.json()).feedback;assert.equal(first.detail,'希望报告显示取数进度');assert.equal(first.submitterName,'提交人甲');assert.match(first.createdAt,/Z$/);
  const repeated=(await(await request('/api/feedback',alice,payload)).json()).feedback;assert.equal(repeated.id,first.id);assert.equal(db.prepare('SELECT count(*) n FROM aiops_feedback').get().n,1);
  assert.equal((await request('/api/feedback',alice,{...payload,detail:'新建议'})).status,409);
  assert.equal((await(await request('/api/feedback?submitter_id=feedback-alice',bob)).json()).total,0);
  await request('/api/feedback',bob,payload);assert.equal((await(await request('/api/feedback',bob)).json()).total,1);
  for(let i=0;i<25;i++)service.submit(users.alice,{feature:'other',detail:'建议'+i,requestId:'pagination-'+i});const page=await(await request('/api/feedback?page=2',alice)).json();assert.equal(page.total,26);assert.equal(page.rows.length,6);assert.ok(page.rows.every(r=>r.submitterName==='提交人甲'));
 }finally{await new Promise(r=>server.close(r));db.close()}
 try{const reopened=new DatabaseSync(file),again=createFeedbackService(reopened);assert.equal(again.list(users.alice).total,26);assert.equal(again.list(users.bob).total,1);reopened.close()}finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('反馈页仅需选择功能和填写建议，记录内容安全转义',async()=>{
 const dir=fs.mkdtempSync(path.resolve('data/diagnostics/feedback-ssr-'));try{execFileSync(path.resolve('node_modules/.bin/vite'),['build','--ssr','pages/Feedback.jsx','--outDir',dir],{stdio:'pipe'});const {FeedbackForm,FeedbackRecords}=await import(pathToFileURL(path.join(dir,'Feedback.js')));
 const form=renderToStaticMarkup(React.createElement(FeedbackForm,{features:FEEDBACK_FEATURES,feature:'reports',detail:'取数进度需要优化',busy:false,onFeature:()=>{},onDetail:()=>{},onSubmit:()=>{}}));assert.match(form,/哪一项功能/);assert.match(form,/功能需要优化的地方/);assert.match(form,/巡检报告中心/);assert.equal((form.match(/required=""/g)||[]).length,2);assert.match(form,/5000/);assert.match(form,/提交反馈/);assert.doesNotMatch(form,/type="email"|手机号/);
 const records=renderToStaticMarkup(React.createElement(FeedbackRecords,{data:{rows:[{id:'example',featureLabel:'报告',detail:'<script>alert(1)</script>',createdAt:'2026-12-11T00:00:00Z'}]}}));assert.doesNotMatch(records,/<script>/);assert.match(records,/&lt;script&gt;/);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
