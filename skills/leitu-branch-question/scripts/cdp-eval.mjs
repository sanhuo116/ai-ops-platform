// 在指定页面执行任意 JS，结果直接打到 stdout（绕过 MCP 工具的输出过滤）
// 用法: node cdp-eval.mjs <url-substring> <js-file-or-inline>
import fs from 'node:fs';

const [match, codeArg] = process.argv.slice(2);
const PORT = process.env.CDP_PORT || 9222;
const code = fs.existsSync(codeArg) ? fs.readFileSync(codeArg, 'utf8') : codeArg;

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.filter(t => t.type === 'page').find(t => (t.url || '').includes(match));
if (!page) { console.error('no page matching:', match); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pend = new Map();
const send = (m, p = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
await new Promise(r => ws.onopen = r);
ws.onmessage = e => { const d = JSON.parse(e.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };

await send('Runtime.enable');
const r = await send('Runtime.evaluate', {
  expression: `(async () => { ${code} })()`,
  returnByValue: true, awaitPromise: true, userGesture: true,
});
if (r.result?.exceptionDetails) {
  console.error('EXCEPTION:', r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  process.exit(2);
}
const v = r.result?.result?.value;
console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
ws.close();
