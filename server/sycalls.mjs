// sycalls.mjs —— 私有化任务通话记录解析：百应线索导出 zip/xlsx（流式 SAX，支持 80 万行级大文件）
// 格式（黔南参考任务）：线索编号|联系方式|外呼任务模板|通话记录ID|通话状态|通话时长(秒)|拨打轮次|通话开始时间|通话结束时间|标签|通话详情
// 通话详情列 = "AI:...\nME:..." 逐轮文本（\xa 分隔）；统一输出 {id, tpl, turns:[{role,text}]}
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pythonBin } from './skillpaths.mjs';

// 共享字符串落临时文件、工作表流式解析，兼容 Excel/第三方导出的 sharedStrings 和 inlineStr。
export function parseLeadXlsxToJsonl(xlsxPath, jsonlPath, log = () => { }) {
  const script = fileURLToPath(new URL('./sycalls.py', import.meta.url));
  const r = spawnSync(pythonBin(), [script, xlsxPath, jsonlPath], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60 * 1000,
  });
  if (r.status !== 0) {
    const msg = ((r.stderr || '') + (r.stdout || '') + (r.error?.message || '')).slice(-500);
    throw new Error(`通话记录 Excel 解析失败：${msg}`);
  }
  const stat = JSON.parse(r.stdout);
  log(`通话记录解析：${stat.count} 通（数据 ${stat.rows} 行，跳过空白通话文本 ${stat.empty} 行）`);
  return stat.count;
}

// 解包 zip：支持直接包含 .xlsx / .jsonl / .csv（递归一层）
export function extractCallsZip(zipPath, destDir, log = () => { }) {
  fs.mkdirSync(destDir, { recursive: true });
  const files = [];
  if (/\.zip$/i.test(zipPath)) {
    // 解压用 Python zipfile：macOS 自带 unzip 在无 LANG 的进程环境（nohup）下遇 zip 内 UTF-8
    // 中文文件名会报 "Illegal byte sequence" 整体失败；python zipfile 对编码免疫。
    const script = `
import sys, os, zipfile
SRC, DST = sys.argv[1], sys.argv[2]
z = zipfile.ZipFile(SRC)
def fix(info):
    n = info.filename
    if info.flag_bits & 0x800:
        return n
    for enc in ('utf-8', 'gbk'):
        try:
            return n.encode('cp437').decode(enc)
        except Exception:
            pass
    return n
for info in z.infolist():
    name = fix(info)
    if name.startswith('__MACOSX/') or name.endswith('.DS_Store'):
        continue
    target = os.path.join(DST, name)
    if name.endswith('/'):
        os.makedirs(target, exist_ok=True)
        continue
    os.makedirs(os.path.dirname(target) or DST, exist_ok=True)
    with z.open(info) as src, open(target, 'wb') as out:
        while True:
            b = src.read(1 << 20)
            if not b:
                break
            out.write(b)
print('ok')
`;
    const r = spawnSync(pythonBin(), ['-c', script, zipPath, destDir], { encoding: 'utf8', timeout: 20 * 60 * 1000 });
    if (r.status !== 0) {
      // 兜底：unzip + 强制 UTF-8 locale（规避 Illegal byte sequence）
      log(`  Python 解包失败（${String(r.stderr || '').slice(0, 120)}），改用 unzip + UTF-8 locale`);
      execSync(`unzip -o -q ${JSON.stringify(zipPath)} -d ${JSON.stringify(destDir)} -x "__MACOSX/*" "*.DS_Store"`,
        { timeout: 20 * 60 * 1000, env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } });
    }
    const walk = d => {
      for (const f of fs.readdirSync(d)) {
        const p = path.join(d, f);
        if (fs.statSync(p).isDirectory()) walk(p);
        else if (/\.(xlsx|csv|jsonl)$/i.test(f)) files.push(p);
      }
    };
    walk(destDir);
  } else {
    files.push(zipPath);
  }
  log(`解包：${files.length} 个数据文件`);
  return files;
}
