import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pythonBin } from '../server/skillpaths.mjs';
import { parseLeadXlsxToJsonl } from '../server/sycalls.mjs';
import { importSyCalls } from '../server/syimport.mjs';

const xml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-sy-import-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function zip(file, entries) {
  execFileSync(pythonBin(), ['-c', 'import sys,json,zipfile,base64\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n for n,v in json.load(sys.stdin).items(): z.writestr(n,base64.b64decode(v))', file], {
    input: JSON.stringify(Object.fromEntries(Object.entries(entries).map(([n,v]) => [n, Buffer.from(v).toString('base64')]))),
  });
}
function workbook(file, rows, strings) {
  const entries = {'xl/worksheets/sheet1.xml': `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`};
  if (strings) entries['xl/sharedStrings.xml'] = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map(s => `<si>${typeof s === 'string' ? `<t xml:space="preserve">${xml(s)}</t>` : s.rich}</si>`).join('')}</sst>`;
  zip(file, entries);
}
const cell = (ref, value) => `<c r="${ref}" t="inlineStr"><is><t>${xml(value)}</t></is></c>`;
const shared = (ref, index) => `<c r="${ref}" t="s"><v>${index}</v></c>`;
const row = (n, cells) => `<row r="${n}">${cells}</row>`;
const inlineRows = text => row(1, cell('A1','通话记录id') + cell('D1','通话详情')) + row(2,cell('A2','1001') + cell('D2',text));
const readCalls = file => fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));

test('Excel 共享字符串、富文本及稀疏列按真实表头解析，并统计空白通话', t => {
  const dir = temp(t), input = path.join(dir,'calls.xlsx'), output = path.join(dir,'calls.jsonl'), logs=[];
  const strings = ['通话记录id', {rich:'<r><t>通话</t></r><r><t>记录</t></r>'}, 'Bot名称', '1001',
    {rich:'<r><t>AI:您好\n</t></r><r><t>ME:我要咨询社保</t></r><rPh sb="0" eb="1"><t>不应当作正文</t></rPh>'},
    '社保咨询', '1002', '', '1003', '["0001:AI:还有什么需要帮助","0002:ME:谢谢"]'];
  workbook(input, row(1,shared('A1',0)+shared('D1',1)+shared('G1',2)) +
    row(2,shared('A2',3)+shared('D2',4)+shared('G2',5)) +
    row(3,shared('A3',6)+shared('D3',7)) + row(4,shared('A4',8)+shared('D4',9)), strings);
  assert.equal(parseLeadXlsxToJsonl(input,output,m=>logs.push(m)),2);
  assert.deepEqual(readCalls(output), [
    {id:'1001',tpl:'社保咨询',turns:[{role:'AI',text:'您好'},{role:'ME',text:'我要咨询社保'}]},
    {id:'1003',tpl:'',turns:[{role:'AI',text:'还有什么需要帮助'},{role:'ME',text:'谢谢'}]},
  ]);
  assert.match(logs[0], /数据 3 行，跳过空白通话文本 1 行/);
});

test('旧 inlineStr 导出兼容，数值/公式缓存 ID 不混入公式文本', t => {
  const dir=temp(t), input=path.join(dir,'old.xlsx'), output=path.join(dir,'out.jsonl');
  workbook(input,row(1,cell('A1','通话记录ID')+cell('F1','通话详情')) +
    row(2,'<c r="A2"><f>40+4</f><v>44</v></c>'+cell('F2','机器人：您好\n用户：查询办理进度')));
  assert.equal(parseLeadXlsxToJsonl(input,output),1);
  assert.deepEqual(readCalls(output),[{id:'44',tpl:'',turns:[{role:'AI',text:'您好'},{role:'ME',text:'查询办理进度'}]}]);
});

test('缺少通话文本列时明确说明所需表头', t => {
  const dir=temp(t), input=path.join(dir,'wrong.xlsx');
  workbook(input,row(1,cell('A1','通话时长'))+row(2,cell('A2','60')));
  assert.throws(()=>parseLeadXlsxToJsonl(input,path.join(dir,'out.jsonl')),/未识别到通话文本列.*通话记录.*通话详情/);
});

test('失败只留下空缓存也会重新解析，部分失败不成为可复用通话缓存', async t => {
  const dir=temp(t), raw=path.join(dir,'raw_upload.xlsx'), cache=path.join(dir,'calls.jsonl');
  fs.writeFileSync(cache,'');
  const strings=['通话记录id','通话记录','1001','AI:您好\nME:咨询'];
  const first=row(1,shared('A1',0)+shared('D1',1))+row(2,shared('A2',2)+shared('D2',3));
  workbook(raw,first+row(3,shared('A3',2)+shared('D3',999)),strings);
  await assert.rejects(()=>importSyCalls(dir),/共享字符串索引无效/);
  assert.equal(fs.statSync(cache).size,0,'首通已输出但整次失败，不得缓存半成品');
  assert.ok(!fs.readdirSync(dir).some(name=>name.endsWith('.tmp')));
  workbook(raw,first,strings);
  assert.equal(await importSyCalls(dir),cache);
  assert.equal(readCalls(cache).length,1);
  fs.unlinkSync(raw);
  assert.equal(await importSyCalls(dir),cache,'成功导入的完整缓存可复用');
});

test('确实没有通话文本时给出可读原因，不提示重复上传相同文件', async t => {
  const dir=temp(t);
  workbook(path.join(dir,'raw_upload.xlsx'),inlineRows(''));
  await assert.rejects(()=>importSyCalls(dir),/未解析到有效通话文本.*通话记录.*通话详情/);
  assert.ok(!fs.existsSync(path.join(dir,'calls.jsonl')));
});

test('ZIP 中旧格式与共享字符串格式共同导入，不互相覆盖', async t => {
  const dir=temp(t), fixtures=temp(t), one=path.join(fixtures,'one.xlsx'), two=path.join(fixtures,'two.xlsx');
  workbook(one,inlineRows('AI:您好\nME:查进度'));
  workbook(two,row(1,shared('A1',0)+shared('D1',1))+row(2,shared('A2',2)+shared('D2',3)),['通话记录ID','通话记录','2002','AI:您好\nME:查政策']);
  zip(path.join(dir,'raw_upload.zip'),{'一.xlsx':fs.readFileSync(one),'子目录/二.xlsx':fs.readFileSync(two)});
  const calls=readCalls(await importSyCalls(dir));
  assert.equal(calls.length,2);assert.deepEqual(calls.map(c=>c.id).sort(),['1001','2002']);
});
