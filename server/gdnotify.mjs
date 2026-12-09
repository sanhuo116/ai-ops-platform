// 工单飞书通知：固定机器人身份，保留发送回执与错误。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const run = promisify(execFile);
export const NOTIFICATION_APP_ID = 'cli_a941fd0dc7795bb3';
// open_id 按飞书应用隔离；以下映射属于当前 lark-cli 应用 cli_a941fd0dc7795bb3。
const RECEIVER_OPEN_ID = {
  '三火': 'ou_2211a3ea6935641be0780f7d109a86ef',
  '吉米': 'ou_c20dcd86bb123fb8c2dfd85856b80033',
};
export function resolveReceiverOpenId(name) {
  return { openId: RECEIVER_OPEN_ID[String(name || '').trim()] || null, fallback: false };
}

export function parseDelivery(stdout, stderr, exitCode = 0) {
  let payload;
  try { payload = JSON.parse(exitCode === 0 ? stdout : stderr); } catch { }
  const messageId = payload?.data?.message_id || payload?.data?.message?.message_id;
  if (exitCode === 0 && payload?.ok === true && messageId) {
    return { ok: true, messageId, sentAt: new Date().toISOString() };
  }
  const code = payload?.error?.code || null;
  const reason = String(payload?.error?.message || '飞书未返回成功发送回执').slice(0, 500);
  const messages = {
    230013: '飞书机器人对接收人不可用，请在应用后台将接收人加入可用范围并发布应用',
    99992361: '接收人的飞书身份与当前应用不匹配，请更新身份配置',
  };
  return { ok: false, error: messages[code] || reason, code, reason };
}

async function send(args, options = {}) {
  try {
    const r = await run('lark-cli', ['im', '+messages-send', '--as', 'bot', '--format', 'json', ...args], {
      encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024,
      env: notificationEnv(), ...options,
    });
    return parseDelivery(r.stdout, r.stderr);
  } catch (e) {
    const result = parseDelivery(e.stdout, e.stderr, e.code || 1);
    if (!result.code && !e.stderr) result.error = e.killed ? '飞书发送超时，请检查通知状态后重试' : '飞书命令执行失败，请检查 lark-cli 配置';
    return result;
  }
}

export function notificationEnv() {
  const proxy = process.env.AIOPS_FEISHU_PROXY || process.env.HTTPS_PROXY || 'http://127.0.0.1:7897';
  return { ...process.env, HTTPS_PROXY: proxy, HTTP_PROXY: proxy, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' };
}

export function sendText(openId, text, key) {
  return send(['--user-id', openId, '--text', String(text).slice(0, 4000), ...(key ? ['--idempotency-key', key] : [])]);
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
  const L = [`🧾 工单 ${order.id}`, `类型：${TYPE_LABEL[order.type] || order.type}`];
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
  L.push(`查看工单：http://spagent.indata.cc:5173/aiops/gd/orders?order=${encodeURIComponent(order.id)}`);
  return L.join('\n');
}

export async function notifyOrderCreated(order, autoInfo, sender = sendText, resolver = resolveReceiverOpenId) {
  const { openId } = resolver(order.receiver);
  if (!openId) return { ok: false, error: `接收人「${order.receiver}」尚未配置飞书身份，请联系管理员` };
  const head = ['📥 新工单待处理', autoInfo ? `自动任务：${autoInfo}` : '本工单需人工处理', ''].join('\n');
  return { ...await sender(openId, head + orderSummary(order), `gd-new-${order.id}`), receiver: order.receiver, openId };
}

// 主通知成功后异步发送附件；附件失败可通过工单链接下载。
export async function notifyOrderAttachments(order, resolver = resolveReceiverOpenId, channel = send) {
  const { openId } = resolver(order.receiver);
  if (!openId) return;
  for (const [i, a] of (order.attachments || []).slice(0, 10).entries()) {
    if (!a.path || !fs.existsSync(a.path)) continue;
    const r = await channel(['--user-id', openId, '--file', path.basename(a.path), '--idempotency-key', `gd-file-${order.id}-${i}`], { cwd: path.dirname(a.path), timeout: 60000 });
    if (!r.ok) console.error(`[gdnotify] ${order.id} attachment ${i}: ${r.error}`);
  }
}

export async function notifyOrderDone(order, extra = '') {
  const { openId } = resolveReceiverOpenId(order.receiver);
  if (!openId) return false;
  const text = ['✅ 工单已完成 ' + order.id, extra, '', orderSummary(order)].filter(Boolean).join('\n');
  const targets = new Set([openId, order.submitter_open_id].filter(Boolean));
  const results = await Promise.all([...targets].map(t => sendText(t, text)));
  return results.every(r => r.ok);
}
export { STATUS_LABEL, TYPE_LABEL };
