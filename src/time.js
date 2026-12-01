// time.js —— 时间显示工具：DB 存 UTC（无时区后缀），展示统一转本地时区
// 兼容三种存储格式：
//   '2026-12-01 01:58:46'   （space 分隔，UTC，tasks/ao/sy 等新表）
//   '2026-12-01T01:58:46'   （ISO 无 Z）
//   '2026-12-01T01:58:46Z'  （ISO 带 Z，按 UTC 解）
export function fmtTime(v, withSeconds = true) {
  if (!v) return '—'
  let d
  if (/[Zz]|[+-]\d{2}:?\d{2}$/.test(v)) {
    d = new Date(v)                                        // 显式时区，按原样解析
  } else {
    d = new Date(v.replace(' ', 'T') + 'Z')                // 无时区后缀 → 视为 UTC
  }
  if (isNaN(d.getTime())) return v                         // 解析失败原样返回
  const p = n => String(n).padStart(2, '0')
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  return withSeconds ? `${base}:${p(d.getSeconds())}` : base
}
