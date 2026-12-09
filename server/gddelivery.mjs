import { getGdOrder, updateGdOrder } from './store.mjs';
import { notifyOrderCreated, notifyOrderAttachments } from './gdnotify.mjs';
import { sendWorkflowText, resolveWorkflowReceiver, sendWorkflowFile } from './gdchannel.mjs';

const active = new Map();
export function deliverOrderCreated(id) {
  if (active.has(id)) return active.get(id);
  const order = getGdOrder(id);
  if (!order) throw new Error('工单不存在');
  if (order.notification?.status === 'sent') return Promise.resolve(order.notification);
  const job = (async () => {
    const attempts = (order.notification?.attempts || 0) + 1;
    updateGdOrder(id, { notification: { status: 'sending', attempts, updatedAt: new Date().toISOString() } });
    let result;
    try {
      const auto = order.auto_task;
      const autoInfo = auto ? `${auto.module}${auto.taskId ? ` · ${auto.taskId}` : `（${auto.message || '需人工补充'}）`}` : '';
      result = await notifyOrderCreated(order, autoInfo, sendWorkflowText, resolveWorkflowReceiver);
    } catch {
      result = { ok: false, error: '通知执行失败，请检查飞书配置后重试' };
    }
    const notification = { ...result, status: result.ok ? 'sent' : 'failed', attempts, updatedAt: new Date().toISOString() };
    updateGdOrder(id, { notification });
    if (result.ok) {
      void notifyOrderAttachments(order, resolveWorkflowReceiver, sendWorkflowFile).catch(e => console.error(`[gdnotify] ${id} attachments: ${e.message}`));
    } else {
      console.error(`[gdnotify] ${id}: ${result.error}`);
    }
    return notification;
  })();
  active.set(id, job);
  void job.finally(() => active.delete(id)).catch(() => {});
  return job;
}
