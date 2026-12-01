// SearchBox.jsx —— 列表页通用搜索框 + 全字段匹配工具
// useSearch(rows, extraFields?) 返回过滤后的行：
//   对行内每个字段做 String() 全文包含匹配（大小写不敏感），嵌套对象/数组递归取值。
import { useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'

export function useSearch(rows, { exclude = [] } = {}) {
  const [q, setQ] = useState('')
  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase()
    if (!kw) return rows
    return rows.filter(r => matchValue(r, kw, exclude))
  }, [rows, q, exclude.join('|')])
  return { q, setQ, filtered }
}

function matchValue(v, kw, exclude, depth = 0) {
  if (depth > 4) return false
  if (v == null) return false
  if (Array.isArray(v)) return v.some(x => matchValue(x, kw, exclude, depth + 1))
  if (typeof v === 'object') {
    return Object.entries(v).some(([k, x]) => !exclude.includes(k) && matchValue(x, kw, exclude, depth + 1))
  }
  return String(v).toLowerCase().includes(kw)
}

export default function SearchBox({ value, onChange, placeholder = '搜索全部字段…', className = '' }) {
  return (
    <div className={`relative ${className}`}>
      <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
      <input
        className="input pl-7 pr-7 py-1.5 text-[12px] w-full"
        placeholder={placeholder}
        value={value}
        onChange={e => onChange(e.target.value)}
      />
      {value && (
        <button onClick={() => onChange('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
          <X size={12} />
        </button>
      )}
    </div>
  )
}
