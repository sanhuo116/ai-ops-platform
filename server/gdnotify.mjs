// gdnotify.mjs —— 工单飞书通知（工单创建→通知接收人；自动任务完成→通知提交人+接收人）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// 接收人 → 飞书 open_id（已知映射；未知则退回三火并注明原接收人）
const RECEIVER_OPEN_ID = {
  '三火': 'ou_b2854c04f3ebf73a70e3ac0128a3fdb4',
  '吉米': 'ou_198dc914dcac8e6359764521bae0101c',
};
const FALLBACK = 'ou_b2854c04f3ebf73a70e3ac0128a3fdb4';

export function resolveReceiverOpenId(name) {
  const n = String(name || '').trim();
  if (RECEIVER_OPEN_ID[n]) return { openId: RECEIVER_OPEN_ID[n], fallback: false };
  return { openId: FALLBACK, fallback: true };
}

function sendText(openId, text) {
  try {
    const r = spawnSync('lark-cli', ['im', '+messages-send', '--user-id', openId, '--text', String(text).slice(0, 4000)],
      { encoding: 'utf8', timeout: 120000 });
    try { return !!JSON.parse(r.stdout || '{}').ok; } catch { return r.status === 0; }
  } catch { return false; }
}

const TYPE_LABEL = { '话术制作': '话术制作', '话术巡检': '话术巡检', '话术优化': '话术优化' };
// 工单状态：完成 / 制作中 / 已逾期（逾期由期望完成日期推导，见 deriveStatus）
const STATUS_LABEL = { done: '完成', processing: '制作中', overdue: '已逾期' };

// 逾期推导：未完成且期望完成日期已过 → 已逾期；旧状态（submitted/received/rejected 复盘）归一为制作中
export function deriveStatus(order) {
  if (order.status === 'done') return order;
  // 先判逾期（任何未完成状态都可能已逾期）
  const due = String(order.due_date || '').slice(0, 10);
  if (due && /^\d{4}-\d{2}-\d{2}$/.test(due) && due < new Date().toISOString().slice(0, 10)) {
    return { ...order, status: 'overdue' };
  }
  // 旧状态归一为制作中
  if (order.status === 'submitted' || order.status === 'received' || order.status === 'rejected') return { ...order, status: 'processing' };
  return order;
}

export function orderSummary(order) {
  const L = [];
  L.push(`🧾 工单 ${order.id}`);
  L.push(`类型：${TYPE_LABEL[order.type] || order.type}`);
  if (order.media) L.push(`形态：${order.media}`);
  if (order.version) L.push(`版本：${order.version}`);
  if (order.engine) L.push(`引擎：${order.engine}`);
  L.push(`接收人：${order.receiver}`);
  if (order.tenant_id) L.push(`租户ID：${order.tenant_id}`);
  if (order.bot_id) L.push(`botId：${order.bot_id}`);
  if (order.period) L.push(`周期：${order.period}`);
  if (order.due_date) L.push(`期望交付：${order.due_date}`);
  if (order.requirements) L.push(`要点/交付要求：\n${String(order.requirements).slice(0, 800)}`);
  const atts = order.attachments || [];
  if (atts.length) L.push(`提交材料：${atts.length} 个文件（${atts.map(a => a.name).join('、').slice(0, 300)}）`);
  L.push(`提交人：${order.submitter || '（未记录）'}`);
  L.push(`状态：${STATUS_LABEL[order.status] || order.status}${order.status_detail ? ` · ${order.status_detail}` : ''}`);
  L.push(`提交时间：${order.created_at}`);
  return L.join('\n');
}

// 工单创建 → 通知接收人（含全部信息）；若有自动化衔接，也附上一句
export function notifyOrderCreated(order, autoInfo) {
  const { openId, fallback } = resolveReceiverOpenId(order.receiver);
  const head = [
    `📥 新工单待处理`,
    fallback ? `（注意：接收人「${order.receiver}」未配置飞书映射，转发给三火）` : '',
    autoInfo ? `已自动创建任务：${autoInfo}` : '（本工单无自动衔接，需人工处理）',
    '',
  ].filter(Boolean).join('\n');
  const text = head + orderSummary(order);
  const ok = sendText(openId, text);
  // 附件逐个发送（lark-cli --file 不接受绝对路径 → cd 到目录只传文件名）
  for (const a of (order.attachments || []).slice(0, 10)) {
    try {
      if (!a.path || !fs.existsSync(a.path)) continue;
      const r = spawnSync('lark-cli', ['im', '+messages-send', '--user-id', openId, '--file', path.basename(a.path)],
        { cwd: path.dirname(a.path), encoding: 'utf8', timeout: 180000 });
      let sent = false;
      try { sent = !!JSON.parse(r.stdout || '{}').ok; } catch { sent = r.status === 0; }
      if (!sent) sendText(openId, `📎 材料发送失败：${a.name}（可在平台工单详情下载）`);
    } catch { }
  }
  return ok;
}

// 自动任务完成 → 通知提交人 + 接收人
export function notifyOrderDone(order, extra = '') {
  const text = [
    `✅ 工单已完成 ${order.id}`,
    extra,
    '',
    orderSummary(order),
  ].filter(Boolean).join('\n');
  const targets = new Set();
  targets.add(resolveReceiverOpenId(order.receiver).openId);
  if (order.submitter_open_id) targets.add(order.submitter_open_id);
  let ok = false;
  for (const t of targets) ok = sendText(t, text) || ok;
  return ok;
}

export { sendText, STATUS_LABEL, TYPE_LABEL };
