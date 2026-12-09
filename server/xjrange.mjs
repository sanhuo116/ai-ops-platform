// 报告显示周期和数仓分区过滤共用同一日期范围，旧月份参数仅作兼容回退。
const validDate = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
};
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
