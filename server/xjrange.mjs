// 报告显示周期和数仓分区过滤共用同一日期范围，旧月份参数仅作兼容回退。
import { validDate, recentDateRange } from '../src/dateRange.js';
export function reportRange(start, end, periodYm = '') {
  const from = String(start || '').trim(), to = String(end || '').trim();
  if (from || to) {
    if (!validDate(from) || !validDate(to)) throw Error('报告起止日期无效，请使用YYYY-MM-DD真实日期');
    if (from > to) throw Error('报告开始日期不能晚于结束日期');
    return { start: from, end: to };
  }
  if (!/^\d{4}(0[1-9]|1[0-2])$/.test(periodYm)) throw Error('请填写报告起止日期');
  const startDate = `${periodYm.slice(0,4)}-${periodYm.slice(4)}-01`;
  if (!validDate(startDate)) throw Error('报告月份无效');
  const last = new Date(`${startDate}T00:00:00Z`);last.setUTCMonth(last.getUTCMonth()+1);last.setUTCDate(0);
  return { start: startDate, end: last.toISOString().slice(0,10) };
}

// 新任务优先使用明确的日历区间。历史天数仅在没有日期时回退，重试不改变旧口径。
export function callDateRange(params = {}, defaultDays = 7, legacyExtraDay = false) {
  if (params.periodStart || params.periodEnd) return reportRange(params.periodStart, params.periodEnd);
  const days = Number(params.days ?? defaultDays);
  if (!Number.isInteger(days) || days < 1 || days > 366) throw Error('历史取数天数须为1至366，或选择明确起止日期');
  return recentDateRange(days + (legacyExtraDay ? 1 : 0));
}
