// 直接 CDP 开免登 URL，看会话是否建立
const CDP = 'http://localhost:9222';
const token = process.argv[2];
const pg = await (await fetch(`${CDP}/json/new?${encodeURIComponent(`https://33023920.cos.byai.com/?tabTokenCode=${token}`)}`, { method: 'PUT' })).json();
console.log('新开:', pg.id);
await new Promise(r => setTimeout(r, 9000));
const ws = new WebSocket(pg.webSocketDebuggerUrl);
let id = 0; const pend = new Map();
const send = (m, p = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
await new Promise((r,j) => { ws.onopen = r; ws.onerror = j; });
ws.onmessage = e => { const d = JSON.parse(e.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const ev = async js => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}})()`, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
console.log('落点:', await ev('return location.href'));
const probe = await ev(`
  try {
    const r = await fetch('https://33023920.cos.byai.com/bygw/decision/api/robot/list?pageNum=1&pageSize=50', { credentials: 'include', headers: {'Accept':'application/json'} });
    const j = await r.json();
    return JSON.stringify({ code: j.code, total: j.data?.total ?? (j.data?.records||j.data?.list||[]).length });
  } catch (e) { return JSON.stringify({ err: String(e).slice(0,80) }); }
`);
console.log('robot/list:', probe.slice(0, 200));
ws.close(); process.exit(0);
