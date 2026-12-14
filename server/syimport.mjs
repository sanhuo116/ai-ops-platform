// 私有化通话导入：完整解析成功才替换缓存，空结果可重试。
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

export async function importSyCalls(dir, log = () => {}) {
  let callsJsonl = path.join(dir, 'calls.jsonl');
  // 任务目录里的 raw_upload*（上传路由只落盘原始文件，解析在这里进行——全程日志可见）
  const rawFile = fs.readdirSync(dir).find(f => f.startsWith('raw_upload'));
  if (fs.existsSync(callsJsonl) && fs.statSync(callsJsonl).size) return callsJsonl;
  if (!rawFile) throw new Error('未找到已上传的通话记录文件，请重新上传 zip/xlsx/csv/jsonl');
  const finalPath = callsJsonl;
  callsJsonl = path.join(dir, `.calls-${process.pid}-${Date.now()}.tmp`);
  try {
    const raw = path.join(dir, rawFile);
    const ext = path.extname(raw).toLowerCase();
    const { parseLeadXlsxToJsonl, extractCallsZip } = await import('./sycalls.mjs');
    const { parseCallFile } = await import('./callfile.mjs');
    const appendCall = obj => fs.appendFileSync(callsJsonl, JSON.stringify(obj) + '\n');
    if (ext === '.zip') {
      const exDir = path.join(dir, 'extract');
      const files = extractCallsZip(raw, exDir, log);
      for (const f of files) {
        log(`解析 ${path.basename(f)}`);
        if (/\.jsonl$/i.test(f)) {
          const rli = readline.createInterface({ input: fs.createReadStream(f), crlfDelay: Infinity });
          for await (const l of rli) {
            if (!l.trim()) continue;
            try {
              const d = JSON.parse(l);
              if (Array.isArray(d.turns)) appendCall({ id: String(d.id), tpl: d.tpl || '', turns: d.turns });
              else if (d.text) appendCall({ id: String(d.id), tpl: d.tpl || '', turns: [{ role: d.role === 'AI' ? 'AI' : 'ME', text: d.text || '' }] });
            } catch { }
          }
        } else if (/\.(xlsx|xls)$/i.test(f)) {
          // 每个 xlsx 独立 part（parseLeadXlsxToJsonl 以 'w' 截断打开，多文件避免互相覆盖）
          const pi = files.indexOf(f);
          const part = path.join(dir, `.part_${pi}.jsonl`);
          const k = parseLeadXlsxToJsonl(f, part, log);
          fs.appendFileSync(callsJsonl, fs.readFileSync(part, 'utf8'));
          try { fs.unlinkSync(part); } catch { }
          log(`  → ${k} 通`);
        } else {
          const calls = parseCallFile(f);
          for (const c of calls) appendCall({ id: String(c.id), tpl: '', turns: c.turns });
          log(`  → ${calls.length} 通`);
        }
      }
      fs.rmSync(exDir, { recursive: true, force: true });
    } else if (/\.(xlsx|xls)$/i.test(ext)) {
      parseLeadXlsxToJsonl(raw, callsJsonl, log);
    } else if (ext === '.jsonl') {
      fs.copyFileSync(raw, callsJsonl);
    } else {
      const calls = parseCallFile(raw);
      for (const c of calls) appendCall({ id: String(c.id), tpl: '', turns: c.turns });
    }
    if (!fs.existsSync(callsJsonl) || !fs.statSync(callsJsonl).size) throw new Error('未解析到有效通话文本：请检查文件中的「通话记录」或「通话详情」列是否有内容；无需重复上传同一个文件');
    fs.renameSync(callsJsonl, finalPath);
    return finalPath;
  } finally {
    fs.rmSync(callsJsonl, { force: true });
  }
}
