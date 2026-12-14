// 全平台通话记录上传入口，共用 Python 单元格、列名和对话格式契约。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pythonBin } from './skillpaths.mjs';

const script = fileURLToPath(new URL('../skills/_shared/call_records.py', import.meta.url));
function parse(args, input) {
  const result = spawnSync(pythonBin(), ['-B', script, ...args], {
    input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30 * 60 * 1000,
  });
  if (result.status !== 0) {
    const message = (result.stderr || result.stdout || result.error?.message || '解析器未正常退出').trim().split('\n').at(-1);
    throw new Error(`通话记录解析失败：${message.slice(-500)}`);
  }
  return JSON.parse(result.stdout);
}

export function parseCallRows(header, rows) {
  return parse([], JSON.stringify({ header, rows }));
}

export function parseCallFile(filePath) {
  return parse([filePath]);
}
