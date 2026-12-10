import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {extractMaterials} from '../server/gdplan.mjs';import {pythonBin} from '../server/skillpaths.mjs';import {buildMaterialLedger} from '../server/gdmaterialledger.mjs';
test('需求附件抽取真实DOCX段落与知识库表格，保留行数与末尾业务条件，图片不虚构文字',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-gd-materials-'));try{
 fs.writeFileSync(path.join(dir,'kb.csv'),'标准问,答案,分组\n如何办理,需本人办理,办理\n何时截止,月底最后一天,时间\n');fs.writeFileSync(path.join(dir,'screenshot.png'),'not a real image');
 const r=spawnSync(pythonBin(),['-c',"import zipfile,sys\nwith zipfile.ZipFile(sys.argv[1],'w') as z:z.writestr('word/document.xml','<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>必须本人办理</w:t></w:r></w:p><w:p><w:r><w:t>最后一项例外：监护人可代办</w:t></w:r></w:p></w:body></w:document>')",path.join(dir,'need.docx')],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
 const result=await extractMaterials({attachments:['kb.csv','need.docx','screenshot.png'].map(name=>({name,path:path.join(dir,name)}))});assert.equal(result[0].kb.length,2);assert.equal(result[0].kb[1].answer,'月底最后一天');assert.match(result[1].text,/最后一项例外：监护人可代办/);assert.ok(result[2].error);assert.equal(result[2].text,'');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('Agent优化工单材料逐段进入台账，末段不丢失，解析失败不能悄悄忽略材料',async()=>{
 const messages=[];const text='业务规则'.repeat(1600)+'末尾特殊例外';
 const entries=await buildMaterialLedger([{name:'业务资料',text}],{chatImpl:async m=>{messages.push(m[1].content);return{text:JSON.stringify({entries:[{subject:'条件',conditions:['本人'],conclusion:'按材料',source:'原文'}]})}}});assert.equal(messages.length,3);assert.match(messages.at(-1),/末尾特殊例外/);assert.equal(entries.length,3);assert.match(entries[2].source,/段3/);
 await assert.rejects(buildMaterialLedger([{name:'资料',text:'条件'}],{chatImpl:async()=>({text:'invalid'})}),/台账提取失败/);
});
test('知识库CSV标准化为真实XLSX，保持问答字段供质检引擎读取',()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-gd-kb-'));try{const input=path.join(dir,'kb.csv'),output=path.join(dir,'knowledge.xlsx');fs.writeFileSync(input,'标准问,答案\n如何办理,须本人办理\n');const r=spawnSync(pythonBin(),[path.resolve('server/gdmaterials.py'),'--kb-xlsx',output],{input:JSON.stringify([{index:0,name:'kb.csv',path:input}]),encoding:'utf8'});assert.equal(r.status,0,r.stderr);const check=spawnSync(pythonBin(),['-c',"from openpyxl import load_workbook\nimport sys\nw=load_workbook(sys.argv[1]);assert w.active.cell(2,1).value=='如何办理';assert w.active.cell(2,2).value=='须本人办理'",output],{encoding:'utf8'});assert.equal(check.status,0,check.stderr);}finally{fs.rmSync(dir,{recursive:true,force:true});}});

test('XMind新旧格式完整读取主题和备注，免去用户转换与重复上传',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aiops-gd-xmind-'));try{
 const create=spawnSync(pythonBin(),['-c',`import zipfile,json,sys,os
root=sys.argv[1]
with zipfile.ZipFile(os.path.join(root,'流程.xmind'),'w') as z:z.writestr('content.json',json.dumps([{'title':'迁移流程','rootTopic':{'title':'办理条件','children':{'attached':[{'title':'本人申请','notes':{'plain':{'content':'末尾例外：监护人可代办'}}}]}}}],ensure_ascii=False))
with zipfile.ZipFile(os.path.join(root,'旧版.xmind'),'w') as z:z.writestr('content.xml','<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0"><sheet><title>迁移流程</title><topic><title>必须核实材料</title><notes><plain>最后一条例外：异地不适用</plain></notes></topic></sheet></xmap-content>')`,dir],{encoding:'utf8'});assert.equal(create.status,0,create.stderr);
 const materials=await extractMaterials({attachments:['流程.xmind','旧版.xmind'].map(name=>({name,path:path.join(dir,name)}))});assert.equal(materials[0].error,'');assert.match(materials[0].text,/本人申请/);assert.match(materials[0].text,/末尾例外：监护人可代办/);assert.equal(materials[1].error,'');assert.match(materials[1].text,/最后一条例外：异地不适用/);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
