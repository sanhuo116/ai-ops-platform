const DAY = 86400000
export const validDate = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
export function validateDateRange(start, end) {
  if (!validDate(start) || !validDate(end)) throw Error('请通过日历选择完整、有效的开始和结束日期')
  if (start > end) throw Error('开始日期不能晚于结束日期')
  return { start, end }
}
export function recentDateRange(days, now = new Date()) {
  const end = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  return { start: new Date(Date.parse(end + 'T00:00:00Z') - (days - 1) * DAY).toISOString().slice(0, 10), end }
}
export const formatPeriod = ({ start = '', end = '' }) => start || end ? `${start}~${end}` : ''
// 历史工单的中文/斜线日期、单月与单日均可回填；新输入始终由两个日历产生。
export function readPeriod(value) {
  const text = String(value || '').trim()
  if (/^\d{4}-\d{2}-\d{2}~$/.test(text)) return { start: text.slice(0, -1), end: '' }
  if (/^~\d{4}-\d{2}-\d{2}$/.test(text)) return { start: '', end: text.slice(1) }
  const dates = (text.match(/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/g) || []).map(part => {
    const [y, m, d] = part.match(/\d+/g)
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
  })
  if (dates.length && dates.length <= 2 && dates.every(validDate)) return { start: dates[0], end: dates[1] || dates[0] }
  const month = text.match(/^(\d{4})[-/.年]?(0?[1-9]|1[0-2])月?$/)
  if (month) {
    const start = `${month[1]}-${month[2].padStart(2, '0')}-01`
    if (validDate(start)) { const last = new Date(start + 'T00:00:00Z'); last.setUTCMonth(last.getUTCMonth() + 1); last.setUTCDate(0); return { start, end: last.toISOString().slice(0, 10) } }
  }
  return { start: '', end: '' }
}

export function normalizePeriod(value) {
  if (!String(value || '').trim()) return ''
  const range = readPeriod(value)
  validateDateRange(range.start, range.end)
  return formatPeriod(range)
}
