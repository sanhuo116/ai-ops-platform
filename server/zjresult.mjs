export function normalizeZjNotification(value) {
  const r = value && typeof value === 'object' ? value : {};
  const fails = Array.isArray(r.fails) ? r.fails.map(String) : [];
  const skipped = r.skipped === true;
  const ok = r.ok === true && fails.length === 0;
  const error = ok || skipped ? '' : String(r.error || r.detail || r.reason || '通知未完成，未取得成功回执').slice(0, 600);
  return { ok, sent: Number.isSafeInteger(r.sent) && r.sent >= 0 ? r.sent : 0, fails,
    skipped, chatId: r.chatId, groupName: r.groupName, groupCreated: r.groupCreated === true,
    reason: r.reason || '', error, deliveryUnknown: r.deliveryUnknown === true };
}
