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
const SKILLS_HOME = path.join(process.env.HOME || '', '.codex/skills');
const EXECUTORS = {
  'saas-xunjian-tongyong': {
    kind: 'python',
    script: path.join(SKILLS_HOME, 'saas-xunjian-tongyong/scripts/generate_report.py'),
    titleSuffix: 'AI外呼巡检报告',
  },
  'hangzhoushebao-report': {
    kind: 'python',
    script: path.join(SKILLS_HOME, 'hangzhoushebao-report/scripts/generate_hangzhoushebao_report.py'),
    titleSuffix: '社保数据分析报告',
  },
  'yuhangshebao-report': {
    kind: 'python',
    script: path.join(SKILLS_HOME, 'yuhangshebao-report/scripts/generate_yuhangshebao_report.py'),
    titleSuffix: '社保呼入巡检报告',
  },
  'chatbot-xjbg': {
    kind: 'python',
    script: path.join(SKILLS_HOME, 'chatbot-xjbg/scripts/generate_text_project_report.py'),
    titleSuffix: 'AI巡检报告',
  },
};

// 各模板的输入契约与执行参数（与 codex 版 templateCatalog 对齐）
// inputs.files: 期望的上传文件槽位（key → 说明）；amount: 最少需要几份
export const TEMPLATE_EXEC = {
  'saas-general': {
    skill: 'saas-xunjian-tongyong', taskName: '语音saas巡检', ready: true,
    inputs: { kind: 'calls', label: '通话记录', min: 1, desc: '百应外呼通话记录 Excel/CSV' },
  },
  'hangzhou-shebao': {
    skill: 'hangzhoushebao-report', taskName: '杭州社保巡检', ready: true,
    inputs: { kind: 'metrics-json+images', label: '指标JSON + 7张截图', min: 2,
      desc: 'metrics JSON（表单字段自动生成）+ 上月报告 DOCX 模板 + 7 张图表截图（顺序：总览/轮次/日接待/日咨询/环图/周分布/时段）',
      needsTemplate: true, imageCount: 7 },
  },
  'text-project': {
    skill: 'chatbot-xjbg', taskName: '文本项目巡检', ready: true,
    inputs: { kind: 'metrics-json+cases', label: '指标JSON + 案例截图(可选)', min: 1,
      desc: '巡检指标 JSON（表单字段自动生成）+ 待优化/优秀案例截图（可选）' },
  },
  'yuhang-shebao': {
    skill: 'yuhangshebao-report', taskName: '余杭社保巡检', ready: true,
    inputs: { kind: 'calls+knowledge', label: '通话记录 + 知识库命中', min: 2,
      desc: '通话记录 Excel（含线路名称、请求人机切换列）+ 知识库命中 Excel（知识库名称、命中次数）' },
  },
};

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
 * 按模板组装执行命令。四种模板四种契约：
 * - saas-general：generate_report.py --calls … --customer-name --output --period
 * - hangzhou-shebao：模板 DOCX + metrics JSON + 恰好 7 图
 * - text-project：metrics JSON（案例截图路径写进 JSON）
 * - yuhang-shebao：--calls 通话记录 --knowledge 知识库命中 --year --month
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
    case 'saas-general': {
      const outPath = path.join(outDir, `${rec.tenant}巡检报告.docx`);
      const args = [cfg.script, '--calls', callFile.abs, '--customer-name', rec.tenant, '--output', outPath];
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
    case 'yuhang-shebao': {
      // 双 Excel：通话记录（含线路名称/请求人机切换列）+ 知识库命中
      const callsFile = callFile || picked.sheets[0];
      const kbFile = picked.sheets.find(f => f.abs !== callsFile?.abs);
      if (!callsFile) throw new Error('余杭社保模板需要上传通话记录 Excel');
      if (!kbFile) throw new Error('余杭社保模板需要同时上传知识库命中 Excel（第二份表格文件）');
      const outDirYh = path.join(outDir, 'yuhang');
      return [cfg.script, '--calls', callsFile.abs, '--knowledge', kbFile.abs,
        '--year', String(year), '--month', String(month), '--output-dir', outDirYh];
    }
    default:
      throw new Error(`模板 ${rec.template_id} 没有对应的执行组装逻辑`);
  }
}

/**
 * 单个请求的完整执行流程（qushu-xunjian 取数版）：
 * 1. 若有租户号+月份：qushu-xunjian 按 dt 分片取数（对账严格）→ 产出 Excel
 *    2. 无上传文件时以取数 Excel 作为 --calls 输入
 *    3. 组装命令 → spawn 生成器 → 4. 校验产物 → 5. 落库
 */
export async function runRequest(id, log = () => { }) {
  const rec = getRequest(id);
  if (!rec) return;
  ensureDirs();
  const runDir = path.join(RUNS_DIR, id);
  fs.mkdirSync(runDir, { recursive: true });
  updateRequest(id, { stage: 'generating' });

  try {
    const exec = TEMPLATE_EXEC[rec.template_id];
    if (!exec || !EXECUTORS[exec.skill]) {
      throw new Error(`模板 ${rec.template_id}（${rec.skill}）尚未接入执行器，暂时无法生成报告`);
    }

    // 收集上传文件（xj_uploads/<id>/ 下；取数模式下可为空）
    const files = JSON.parse(rec.files || '[]');
    const tenantId = String(rec.tenant_id || '').trim();
    const periodYm = String(rec.period_ym || '').trim();

    let callFile = files[0] || null;

    // ① qushu-xunjian 取数（租户号+月份模式）：Excel 直接作为报告输入
    if (!callFile && tenantId && periodYm) {
      updateRequest(id, { stage: 'fetching' });
      const qushuScript = process.env.QUSHU_XUNJIAN_SCRIPT
        || path.join(process.env.HOME || '', '.agents/skills/qushu-xunjian/scripts/fetch_outbound.py');
      if (!fs.existsSync(qushuScript)) throw new Error(`取数脚本不存在：${qushuScript}`);
      const outDir = path.join(XJ_DATA_DIR, 'fetch', id);
      fs.mkdirSync(outDir, { recursive: true });
      const existed = fs.readdirSync(outDir).filter(f => f.endsWith('.xlsx'));

      // 产物复用：fetch_outbound.py 仅在逐日对账全部通过后写 Excel，文件存在即完整数据
      if (existed.length) {
        log(`[xj ${id}] 复用已有取数产物 ${existed[0]}（跳过重复取数）`);
      } else {
        // 并发防护：同一任务已有取数在跑则等待其完成，不重复 spawn
        if (!XJ_FETCH_JOBS.has(id)) {
          XJ_FETCH_JOBS.set(id, new Promise((resolve) => {
            const logFd0 = fs.openSync(path.join(runDir, 'runner.log'), 'a');
            fs.writeSync(logFd0, `[fetch] python3 ${qushuScript} --tenants ${tenantId} --period ${periodYm}\n`);
            const child = spawn('python3', [qushuScript, '--tenants', tenantId, '--period', periodYm, '--out-dir', outDir],
              { stdio: ['ignore', logFd0, logFd0] });
            child.on('error', (e) => { fs.writeSync(logFd0, `[fetch-spawn-error] ${e.message}\n`); resolve(-1); });
            child.on('close', (c) => { fs.closeSync(logFd0); resolve(c ?? -1); });
          }).finally(() => XJ_FETCH_JOBS.delete(id)));
        }
        const code = await XJ_FETCH_JOBS.get(id);
        if (code !== 0) throw new Error(`通话记录取数失败（qushu-xunjian exit=${code}），详见执行日志`);
      }
      const produced = fs.readdirSync(outDir).filter(f => f.endsWith('.xlsx'));
      if (!produced.length) throw new Error('取数完成但未产出 Excel（对账可能失败）');
      const fetchPath = path.join(outDir, produced[0]);
      // 对账行数：从 runner.log 的「完成：N 个租户，共 X 行」提取
      const logTxt = (() => { try { return fs.readFileSync(path.join(runDir, 'runner.log'), 'utf8'); } catch { return ''; } })();
      const doneM = [...logTxt.matchAll(/完成：\s*\d+\s*个租户，共\s*(\d+)\s*行/g)].pop();
      updateRequest(id, {
        fetch_path: path.relative(path.join(__dirname, '..'), fetchPath),
        fetch_rows: doneM ? Number(doneM[1]) : null,
        fetch_log: logTxt.split('\n').filter(l => /预期|实取|完成：|去重/.test(l)).slice(-14).join('\n'),
      });
      callFile = { name: produced[0], size: fs.statSync(fetchPath).size, abs: fetchPath };
      log(`[xj ${id}] 取数完成：${produced[0]}（${doneM ? doneM[1] + ' 行' : '行数见日志'}）`);
    }

    if (!callFile && !hasMetricsInput(rec)) throw new Error('没有可用的通话记录来源（上传文件或租户号取数）');

    const cfg = EXECUTORS[exec.skill];
    const runArgs = await buildExecutorArgs(rec, exec, cfg, files, callFile, runDir);

    const logFd = fs.openSync(path.join(runDir, 'runner.log'), 'a');
    const writeLog = (m) => fs.writeSync(logFd, `${m}\n`);
    writeLog(`[start] ${new Date().toISOString()} template=${rec.template_id} skill=${exec.skill}`);
    writeLog(`[cmd] python3 ${runArgs.join(' ')}`);

    const code = await new Promise((resolve) => {
      const child = spawn('python3', runArgs, { stdio: ['ignore', logFd, logFd] });
      child.on('error', (e) => { writeLog(`[spawn-error] ${e.message}`); resolve(-1); });
      child.on('close', (c) => resolve(c ?? -1));
    });

    writeLog(`[exit] ${code}`);
    fs.closeSync(logFd);

    // 收集产物：output 目录下本次任务新增的文件（支持多产物）
    const produced = collectOutputs(path.join(OUT_DIR, id));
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
