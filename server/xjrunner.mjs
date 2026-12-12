import { XJ_TEMPLATES, isVoiceReport, reportDirection } from '../src/xjReportSpec.js';
import {requireCallDirection,callDirectionLabel,CALL_TABLES} from './calldirection.mjs';
import { reportRange } from './xjrange.mjs';
import { createHash } from 'node:crypto';
// xjrunner.mjs —— 巡检报告执行引擎：调用本地已安装的 skill 生成 DOCX
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getRequest, updateRequest } from './xjstore.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const XJ_DATA_DIR = path.join(__dirname, '..', 'data', 'xj-reports');
const RUNS_DIR = path.join(XJ_DATA_DIR, 'runs');
const OUT_DIR = path.join(XJ_DATA_DIR, 'output');

export function ensureDirs() {
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
}

// 取数并发防护：同任务 id 的进行中取数 Promise（防重复 spawn 与孤儿重跑）
const XJ_FETCH_JOBS = new Map();

// 场景 → 执行器。当前已有真实 skill 的场景走对应生成器；
// 暂无 skill 的场景保留扩展点，登记失败原因后置为 failed。
import { skillFile, pythonBin } from './skillpaths.mjs';
const EXECUTORS = {
  'saas-xunjian-tongyong': {
    kind: 'python',
    script: skillFile('saas-xunjian-tongyong', 'scripts/generate_report.py'),
    titleSuffix: 'AI外呼巡检报告',
  },
  'hangzhoushebao-report': {
    kind: 'python',
    script: skillFile('hangzhoushebao-report', 'scripts/generate_hangzhoushebao_report.py'),
    titleSuffix: '社保数据分析报告',
  },
  'chatbot-xjbg': {
    kind: 'python',
    script: skillFile('chatbot-xjbg', 'scripts/generate_text_project_report.py'),
    titleSuffix: 'AI巡检报告',
  },
};

export const TEMPLATE_EXEC = XJ_TEMPLATES;

export function readFetchCache(dir,tenant,start,end,direction,botId=null){
  try{
    const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
    requireCallDirection(direction);
    const tables=CALL_TABLES[direction].map(t=>t.replace('DataLakeCatalog.',''));
    if(manifest.schema!==2||manifest.completed!==true||manifest.direction!==direction||JSON.stringify(manifest.tables)!==JSON.stringify(tables)||manifest.table!==tables[0]||String(manifest.bot_id||'')!==String(botId||'')||manifest.start!==start||manifest.end!==end)return null;
    const outputs=manifest.outputs?.filter(o=>o.tenant===String(tenant));if(outputs?.length!==1)return null;
    const r=outputs[0];
    if(!['expected','fetched','rows','duplicates'].every(k=>Number.isInteger(r[k])&&r[k]>=0)||r.expected!==r.fetched||r.rows+r.duplicates!==r.fetched)return null;
    if(!r.days||Object.entries(r.days).some(([day,n])=>!/^\d{8}$/.test(day)||day<start||day>end||!Number.isInteger(n)||n<0)||Object.values(r.days).reduce((a,b)=>a+b,0)!==r.expected)return null;
    if(r.rows===0)return !r.file?r:null;
    if(!r.file||path.basename(r.file)!==r.file||!r.file.endsWith('.xlsx')||!/^[a-f0-9]{64}$/.test(r.sha256))return null;
    const actual=createHash('sha256').update(fs.readFileSync(path.join(dir,r.file))).digest('hex');return actual===r.sha256?r:null;
  }catch{return null;}
}

function logTail(runDir) {
  try {
    const raw = fs.readFileSync(path.join(runDir, 'runner.log'), 'utf8');
    return raw.split('\n').slice(-40).join('\n');
  } catch { return ''; }
}

/** 杭州社保/文本项目的指标 JSON 是否已随表单提交（payload.metrics_json 非空即算） */
function hasMetricsInput(rec) {
  const raw = String(rec.metrics_json || '').trim();
  return !!raw && raw !== '{}';
}

/** 周期中文名（2025年1月1日-2025年12月23日 风格） */
function periodZhOf(rec) {
  const [sy, sm, sd] = String(rec.period_start || '').split('-');
  const [ey, em, ed] = String(rec.period_end || '').split('-');
  return (sy && ey) ? `${sy}年${+sm}月${+sd}日-${ey}年${+em}月${+ed}日` : '';
}

/** 从上传文件里按扩展名/名字分拣出各类槽位文件 */
function pickFiles(files) {
  const byExt = (f, exts) => exts.includes(path.extname(f.name).toLowerCase());
  const isImage = f => byExt(f, ['.png', '.jpg', '.jpeg']);
  const isDocx = f => byExt(f, ['.docx']);
  const isJson = f => byExt(f, ['.json']);
  const isXlsx = f => byExt(f, ['.xlsx', '.xls', '.csv']);
  return {
    images: files.filter(isImage),
    docx: files.filter(isDocx),
    json: files.filter(isJson),
    sheets: files.filter(isXlsx),
    others: files.filter(f => !isImage(f) && !isDocx(f) && !isJson(f) && !isXlsx(f)),
  };
}

/** 递归收集任务输出目录下的产物（余杭会写子目录），按名字排序 */
function collectOutputs(outDir) {
  const items = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      const st = fs.statSync(abs);
      if (st.isDirectory()) { walk(abs); continue; }
      if (!/\.(docx|xlsx|pdf)$/i.test(name)) continue;
      if (st.size <= 500) continue;
      items.push({ name, abs, size: st.size });
    }
  };
  walk(outDir);
  items.sort((a, b) => a.name.localeCompare(b.name));
  return items;
}

/**
 * 按模板组装执行命令。语音模板统一使用通话记录；文本模板按各自输入契约：
 * - saas-general / voice-inbound / yuhang-shebao：generate_report.py --calls … --customer-name --output --period
 * - hangzhou-shebao：模板 DOCX + metrics JSON + 恰好 7 图
 * - text-project：metrics JSON（案例截图路径写进 JSON）
 */
async function buildExecutorArgs(rec, exec, cfg, files, callFile, runDir) {
  const id = rec.id;
  const outDir = path.join(OUT_DIR, id);
  fs.mkdirSync(outDir, { recursive: true });
  const picked = pickFiles(files);
  const [sy, sm] = String(rec.period_start || '').split('-');
  const year = Number(sy), month = Number(sm);
  const periodZh = periodZhOf(rec);

  switch (rec.template_id) {
    case 'saas-general':
    case 'voice-inbound':
    case 'yuhang-shebao': {
      const outPath = path.join(outDir, `${rec.tenant}巡检报告.docx`);
      const args = [cfg.script, '--calls', callFile.abs, '--customer-name', rec.tenant, '--output', outPath, '--call-direction', requireCallDirection(rec.call_direction)];
      if (periodZh) args.push('--period', periodZh);
      return args;
    }
    case 'hangzhou-shebao': {
      // 必备：模板 DOCX（上月报告）；metrics JSON 优先取表单提交值，其次取上传 JSON
      const templateFile = picked.docx[0];
      if (!templateFile) throw new Error('杭州社保模板需要上传上月报告 DOCX 作为模板');
      let metrics = {};
      const rawJson = String(rec.metrics_json || '').trim();
      if (rawJson) {
        try { metrics = JSON.parse(rawJson); } catch { throw new Error('指标 JSON 解析失败'); }
      } else if (picked.json[0]) {
        metrics = JSON.parse(fs.readFileSync(picked.json[0].abs, 'utf8'));
      } else {
        throw new Error('杭州社保模板需要指标 JSON（表单填写或上传 .json 文件）');
      }
      const images = picked.images;
      const need = 7;
      if (images.length !== need) {
        throw new Error(`杭州社保模板需要恰好 ${need} 张图表截图，收到 ${images.length} 张`);
      }
      if (!metrics.year) metrics.year = year;
      if (!metrics.month) metrics.month = month;
      const dataPath = path.join(runDir, 'metrics.json');
      fs.writeFileSync(dataPath, JSON.stringify(metrics, null, 2));
      const outPath = path.join(outDir, `杭州社保${month}月份数据报告.docx`);
      const args = [cfg.script, '--template', templateFile.abs, '--output', outPath, '--data', dataPath];
      for (const img of images) args.push('--image', img.abs);
      return args;
    }
    case 'text-project': {
      let metrics = {};
      const rawJson = String(rec.metrics_json || '').trim();
      if (rawJson) {
        try { metrics = JSON.parse(rawJson); } catch { throw new Error('指标 JSON 解析失败'); }
      } else if (picked.json[0]) {
        metrics = JSON.parse(fs.readFileSync(picked.json[0].abs, 'utf8'));
      } else {
        throw new Error('文本项目模板需要巡检指标 JSON（表单填写或上传 .json 文件）');
      }
      // 案例截图写为绝对路径注入 JSON（缺图时生成器写「本期无截图」）
      const caseImages = picked.images;
      const injectCase = (c, i) => ({ ...c, image: caseImages[i]?.abs || c.image || '' });
      metrics.issue_cases = (metrics.issue_cases || []).map(injectCase);
      metrics.good_cases = (metrics.good_cases || []).map(injectCase);
      if (!metrics.period_label) metrics.period_label = periodZh || `${year}年${month}月`;
      const dataPath = path.join(runDir, 'metrics.json');
      fs.writeFileSync(dataPath, JSON.stringify(metrics, null, 2));
      const outPath = path.join(outDir, `${rec.tenant}AI巡检报告.docx`);
      return [cfg.script, '--data', dataPath, '--output', outPath];
    }
    default:
      throw new Error(`模板 ${rec.template_id} 没有对应的执行组装逻辑`);
  }
}

/**
 * 单个请求的完整执行流程（qushu-xunjian 取数版）：
 * 1. 若有租户号+报告起止日期：qushu-xunjian 按 dt 分片取数（对账严格）→ 产出 Excel
 *    2. 无上传文件时以取数 Excel 作为 --calls 输入
 *    3. 组装命令 → spawn 生成器 → 4. 校验产物 → 5. 落库
 */
export async function runRequest(id, log = () => { }, options = {}) {
  const rec = getRequest(id);
  if (!rec) return;
  ensureDirs();
  const runDir = path.join(RUNS_DIR, id);
  fs.mkdirSync(runDir, { recursive: true });
  updateRequest(id, { stage: 'generating' });

  try {
    const exec = TEMPLATE_EXEC[rec.template_id];
    if (!exec || (exec.skill !== 'inbound-inspection-report' && !EXECUTORS[exec.skill]?.script)) {
      throw new Error(`模板 ${rec.template_id}（${rec.skill}）尚未接入执行器，暂时无法生成报告`);
    }

    if (isVoiceReport(rec.template_id)) {
      rec.call_direction = reportDirection(rec.template_id, rec.template_id === 'yuhang-shebao' ? 'inbound' : rec.call_direction);
      updateRequest(id, { call_direction: rec.call_direction, skill: exec.skill });
    }

    // 收集上传文件（xj_uploads/<id>/ 下；取数模式下可为空）
    const files = JSON.parse(rec.files || '[]');
    const tenantId = String(rec.tenant_id || '').trim();
    const range=reportRange(rec.period_start,rec.period_end,String(rec.period_ym||''));
    rec.period_start=range.start;rec.period_end=range.end;
    const sheets = files.filter(f => /\.(xlsx?|csv)$/i.test(f.name));
    let callFile = (isVoiceReport(rec.template_id) ? sheets.find(f => /通话|calls/i.test(f.name)) || sheets[0] : files[0]) || null;

    if (isVoiceReport(rec.template_id) && rec.call_direction === 'inbound') {
      updateRequest(id, { skill: 'inbound-inspection-report', stage: 'fetching' });
      const outDir = path.join(OUT_DIR, id); fs.mkdirSync(outDir, { recursive: true });
      const runner = options.inboundRunner || (await import('./inboundreport.mjs')).runInboundReport;
      const result = await runner(rec, callFile, runDir, outDir, m => { updateRequest(id, { stage: /逐通|候选/.test(m) ? 'reviewing' : /生成Word/.test(m) ? 'generating' : 'fetching' }); log('[xj '+id+'] '+m); });
      for (const file of result.outputs) if (!fs.existsSync(file.abs) || fs.statSync(file.abs).size <= 500) throw Error('呼入报告产物校验失败');
      updateRequest(id, { status: 'success', stage: 'done', error: null,
        fetch_rows: result.fetchRows, fetch_path: path.relative(path.join(__dirname, '..'), result.fetchPath), fetch_log: result.fetchLog,
        report_path: JSON.stringify(result.outputs.map(p => path.relative(path.join(__dirname, '..'), p.abs))),
        report_name: JSON.stringify(result.outputs.map(p => p.name)), executor_log: logTail(runDir) });
      log('[xj '+id+'] 呼入语义巡检Word/PDF生成成功'); return;
    }

    // 日期完整传给执行器。日期专属目录和对账清单防止复用旧整月/其他范围文件。
    if (!callFile && tenantId && isVoiceReport(rec.template_id)) {
      if(!/^\d+$/.test(tenantId))throw Error('取数租户号须为数字');
      updateRequest(id, { stage: 'fetching' });
      const qushuScript = process.env.QUSHU_XUNJIAN_SCRIPT || skillFile('qushu-xunjian', 'scripts/fetch_outbound.py');
      if (!qushuScript || !fs.existsSync(qushuScript)) throw new Error('巡检取数执行器缺失，请部署 skills/qushu-xunjian');
      const direction=requireCallDirection(rec.call_direction);
      const start=range.start.replaceAll('-',''),end=range.end.replaceAll('-','');
      const outDir=path.join(XJ_DATA_DIR,'fetch',id,tenantId+'_'+start+'-'+end+'_'+direction+'_'+(rec.bot_id||'all'));
      fs.mkdirSync(outDir,{recursive:true});
      let cached=readFetchCache(outDir,tenantId,start,end,direction,rec.bot_id);
      if(cached?.file){
        log('[xj '+id+'] 复用已核对日期与SHA256的取数产物 '+cached.file);
      }else{
        if(!XJ_FETCH_JOBS.has(id)){
          XJ_FETCH_JOBS.set(id,new Promise(resolve=>{
            const logFd0=fs.openSync(path.join(runDir,'runner.log'),'a');
            const args=[qushuScript,'--tenants',tenantId,'--start-date',range.start,'--end-date',range.end,'--direction',direction,'--out-dir',outDir];
            if(rec.bot_id)args.push('--bot-id',String(rec.bot_id));
            fs.writeSync(logFd0,'[fetch] '+pythonBin()+' '+args.join(' ')+'\n');
            const child=spawn(pythonBin(),args,{stdio:['ignore',logFd0,logFd0]});
            let settled=false;const finish=code=>{if(settled)return;settled=true;fs.closeSync(logFd0);resolve(code);};
            child.on('error',e=>{fs.writeSync(logFd0,'[fetch-spawn-error] '+e.message+'\n');finish(-1);});
            child.on('close',code=>finish(code??-1));
          }).finally(()=>XJ_FETCH_JOBS.delete(id)));
        }
        const code=await XJ_FETCH_JOBS.get(id);
        if(code!==0)throw Error('通话记录取数失败（qushu-xunjian exit='+code+'），详见执行日志');
        cached=readFetchCache(outDir,tenantId,start,end,direction,rec.bot_id);
        if(!cached)throw Error('取数对账清单缺失、日期不匹配或文件校验失败，停止生成报告');
      }
      const logPath=path.join(runDir,'runner.log'),logTxt=fs.existsSync(logPath)?fs.readFileSync(logPath,'utf8'):'';
      updateRequest(id,{fetch_path:cached.file?path.relative(path.join(__dirname,'..'),path.join(outDir,cached.file)):null,
        fetch_rows:cached.rows,fetch_log:('通话方向：'+callDirectionLabel(direction)+'；数据表：'+CALL_TABLES[direction].join(' + ')+'；Bot：'+(rec.bot_id||'整个租户')+'\n取数周期：'+range.start+'至'+range.end+'（含首尾两天）\n'+logTxt.split('\n').filter(l=>/预期|实取|完成：|去重/.test(l)).slice(-14).join('\n'))});
      if(!cached.file||!cached.rows)throw Error('所选周期 '+range.start+'至'+range.end+' 无'+callDirectionLabel(direction)+'通话记录；请核对租户、Bot和周期，如需另一方向请明确调整后重新提交');
      const fetchPath=path.join(outDir,cached.file);
      callFile={name:cached.file,size:fs.statSync(fetchPath).size,abs:fetchPath};
      log('[xj '+id+'] 取数完成：'+cached.file+'（'+cached.rows+' 行）');
    }

    if (!callFile && !hasMetricsInput(rec)) throw new Error('没有可用的通话记录来源（上传文件或租户号取数）');

    const cfg = EXECUTORS[exec.skill];
    const runArgs = await buildExecutorArgs(rec, exec, cfg, files, callFile, runDir);

    const logFd = fs.openSync(path.join(runDir, 'runner.log'), 'a');
    const writeLog = (m) => fs.writeSync(logFd, `${m}\n`);
    writeLog(`[start] ${new Date().toISOString()} template=${rec.template_id} skill=${exec.skill}`);
    writeLog(`[cmd] python3 ${runArgs.join(' ')}`);

    const code = await new Promise((resolve) => {
      const child = spawn(pythonBin(), runArgs, { stdio: ['ignore', logFd, logFd] });
      child.on('error', (e) => { writeLog(`[spawn-error] ${e.message}`); resolve(-1); });
      child.on('close', (c) => resolve(c ?? -1));
    });

    writeLog(`[exit] ${code}`);
    fs.closeSync(logFd);

    // 收集产物：output 目录下本次任务新增的文件（支持多产物）
    const produced = collectOutputs(path.join(OUT_DIR, id)).filter(p => !isVoiceReport(rec.template_id) || p.abs === path.join(OUT_DIR, id, `${rec.tenant}巡检报告.docx`));
    if (code !== 0 || !produced.length) {
      throw new Error(`报告生成失败（exit=${code}），详见执行日志`);
    }

    updateRequest(id, {
      status: 'success',
      stage: 'done',
      report_path: JSON.stringify(produced.map(p => path.relative(path.join(__dirname, '..'), p.abs))),
      report_name: JSON.stringify(produced.map(p => p.name)),
      executor_log: logTail(runDir),
    });
    log(`[xj ${id}] 报告生成成功：${produced.map(p => p.name).join('、')}`);
  } catch (e) {
    updateRequest(id, {
      status: 'failed',
      stage: 'done',
      error: e.message,
      executor_log: logTail(runDir),
    });
    log(`[xj ${id}] 失败: ${e.message}`);
  }
}

/** 重新执行失败的请求 */
export function retryRequest(id) {
  const rec = getRequest(id);
  if (!rec) return false;
  updateRequest(id, { status: 'processing', stage: 'queued', error: null });
  setTimeout(() => runRequest(id, m => console.log(`[xj ${id}]`, m)), 50);
  return true;
}
