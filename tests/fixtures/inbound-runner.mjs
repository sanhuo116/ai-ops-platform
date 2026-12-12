// Offline routing fixture: no Planet, warehouse or LLM calls.
import fs from 'node:fs';import path from 'node:path';import {spawnSync}from'node:child_process';import {pythonBin}from'./skillpaths.mjs';
export async function runInboundReport(rec,callFile,runDir,outDir,onProgress){
 fs.mkdirSync(outDir,{recursive:true});const docx=path.join(outDir,'合成呼入巡检报告.docx'),pdf=path.join(outDir,'合成呼入巡检报告.pdf');
 const script="from docx import Document\nfrom pypdf import PdfWriter\nimport sys\nd=Document();d.add_paragraph('呼入巡检合成测试');d.save(sys.argv[1])\nw=PdfWriter();w.add_blank_page(width=612,height=792);w.add_metadata({'/Title':'offline fixture '*100});w.write(sys.argv[2])";
 const r=spawnSync(pythonBin(),['-c',script,docx,pdf],{encoding:'utf8'});if(r.status)throw Error(r.stderr);
 const dir=path.join(runDir,'inbound-evidence/evidence');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'calls.json'),'[]');fs.writeFileSync(path.join(runDir,'inbound-fixture.json'),JSON.stringify(rec));onProgress('逐通分析完成');
 return {outputs:[{name:path.basename(docx),abs:docx},{name:path.basename(pdf),abs:pdf}],fetchRows:2,fetchPath:path.join(dir,'calls.json'),fetchLog:'呼入 '+rec.period_start+'至'+rec.period_end};
}
