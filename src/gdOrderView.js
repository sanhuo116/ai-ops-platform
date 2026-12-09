// 截止日期按本机日历日计算，当天结束前不算逾期；完成、驳回保留原状态。
export function gdOrderStatus(order, now = new Date()) {
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return ['submitted', 'received', 'processing', 'dispatching', 'task_failed', 'awaiting_receiver', 'awaiting_acceptance', 'rework'].includes(order.status)
    && /^\d{4}-\d{2}-\d{2}$/.test(order.due_date || '') && order.due_date < today
    ? 'overdue' : order.status
}

export function gdCreatedAt(value) {
  if (!value) return '—'
  // SQLite 中 created_at 是去掉时区标记的 UTC 时间。
  const normalized = value.replace(' ', 'T')
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + 'Z')
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}
