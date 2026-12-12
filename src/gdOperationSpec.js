import { readPeriod, validateDateRange, recentDateRange } from './dateRange.js'
// 工单与自动化共用的参数目录，必填规则由服务端再次校验。
const f = (key, label, type = 'text', options) => ({ key, label, type, options })
const bot = f('botId', '目标botID')
const tenant = f('tenantId', '数据租户ID')
const periodFields = [f('periodStart', '取数开始日期', 'date'), f('periodEnd', '取数结束日期', 'date')]
const source = f('callSource', '通话来源', 'select', ['fetch', 'upload'])
const calls = f('callFile', '通话记录', 'file')
const direction = f('table', '通话方向', 'select', ['outbound', 'inbound'])
export const GD_OPERATIONS = {
  prompt: { label: 'prompt制作', module: 'Agent-demo生成', fields: [tenant, f('needNote', '制作需求及业务规则', 'textarea'), f('materialFiles', '需求资料（可多选）'), f('templateBotId', '模板botID（默认6411520）')] },
  flow: { label: '规则版话术流程制作', module: '人工制作', manual: true, fields: [f('brief', '节点、分支、转接与交付要求', 'textarea')] },
  kw: { label: '规则版知识库制作', module: '批量关键词生成', fields: [f('questions', '标准问清单（每行一条；答案编写与导入由接收人审核）', 'textarea')] },
  xs: { label: '相似问版知识库制作', module: '批量相似问生成', fields: [tenant, bot, f('scene', '场景', 'select', ['wenlv','ranqi','yiyuan','shebao','fanzha','yibao','xinfang','yunyingshang','yinhang','other']), f('perKb', '每条生成数量', 'number'), f('kb', '知识库条目', 'textarea')] },
  xj: { label: '巡检报告产出', module: '巡检报告中心', fields: [f('templateId', '模板', 'select', ['voice-inbound','saas-general','yuhang-shebao','text-project','hangzhou-shebao']), f('periodStart', '报告开始日期', 'date'), f('periodEnd', '报告结束日期', 'date'), direction, bot, tenant, f('reportFiles', '报告材料（按选择顺序）'), f('metricsJson', '指标JSON', 'textarea'), f('remarks', '报告要求', 'textarea')] },
  zj: { label: 'prompt质检', module: 'Agent质检', fields: [bot, tenant, f('prompt', '提示词全文（或选择知识库附件）', 'textarea'), f('kbFile', '质检依据知识库', 'file'), source, ...periodFields, direction, calls, f('customRules', '自定义质检规则', 'textarea')] },
  ao: { label: 'agent优化', module: 'Agent自动优化', fields: [bot, f('mode', '是否已有通话', 'select', ['called','draft']), direction, ...periodFields, tenant, f('requirementBrief', '优化目标与验收标准', 'textarea'), f('materialFiles', '需求资料（可多选）')] },
  saas: { label: 'saas规则版话术优化', module: 'SaaS规则版话术优化', fields: [bot, tenant, source, ...periodFields, direction, f('minDuration', '最短通话秒数（0不限制）', 'number'), calls] },
  private: { label: '私有化规则版话术优化', module: '私有化规则版话术优化', fields: [bot, calls, f('bundleFile', '话术包ZIP（与botID二选一）', 'file')] },
  lt: { label: '垒土创建', module: '垒土创建', fields: [f('kind', '类型', 'select', ['branch','question']), f('name', '分支或知识库名称'), f('sceneId', '目标场景ID', 'number'), f('question', '用户问句'), f('regex', '正则'), f('remark', '说明', 'textarea')] },
}
export const GD_STATUS_LABELS = { analyzing:'需求分析中', needs_info:'待补充材料', awaiting_scope:'待提交人确认', dispatching:'派发中', processing:'执行中', task_failed:'部分任务失败', awaiting_receiver:'待接收人确认', awaiting_acceptance:'待提交人验收', rework:'待返工', done:'完成', cancelled:'已取消', submitted:'已提交', received:'已接收', rejected:'已驳回' }

const empty = value => value === undefined || value === null || String(value).trim() === ''

// 兼容模型输出的编号、JSON数组、文件名及“编号-文件名”。不猜测有歧义的附件。
export function resolveAttachmentRefs(value, attachments = []) {
  let input = value
  if (typeof input === 'string') {
    try { if (/^\s*[\[{]/.test(input)) input = JSON.parse(input) } catch { /* 按原始引用继续检查 */ }
  }
  const raw = Array.isArray(input) ? input : empty(input) ? [] : [input]
  const tokens = raw.flatMap(token => {
    if (typeof token !== 'string') return [token]
    // 文件名本身允许含逗号；完整匹配优先。
    if (attachments.some((a,i) => a.name === token.trim() || [`${i}-${a.name}`,`${i}:${a.name}`,`${i}：${a.name}`].includes(token.trim()))) return [token.trim()]
    const parts = []; let current = '', depth = 0
    for (const char of token) {
      if ('（('.includes(char)) depth++
      if (depth === 0 && /[,，;；\n]/.test(char)) { if (current.trim()) parts.push(current.trim()); current = ''; continue }
      current += char
      if ('）)'.includes(char)) depth = Math.max(0, depth - 1)
    }
    if (current.trim()) parts.push(current.trim())
    return parts
  })
  const indexes = [], invalid = []
  for (const token of tokens) {
    let index = -1
    if (typeof token === 'number' || /^\d+$/.test(String(token))) index = Number(token)
    else if (token && typeof token === 'object') {
      const candidate = token.index
      if (/^\d+$/.test(String(candidate)) && (!token.name || attachments[+candidate]?.name === token.name)) index = +candidate
    } else {
      const text = String(token), prefix = text.match(/^(?:附件\s*)?(\d+)\s*[-:：、]\s*(.+)$/)
      if (prefix) {
        const name = attachments[+prefix[1]]?.name
        if (name && (prefix[2] === name || prefix[2].startsWith(name + '（') || prefix[2].startsWith(name + '('))) index = +prefix[1]
      } else {
        const matches = attachments.flatMap((a, i) => a.name === text ? [i] : [])
        if (matches.length === 1) index = matches[0]
      }
    }
    if (Number.isSafeInteger(index) && index >= 0 && attachments[index]) {
      if (!indexes.includes(index)) indexes.push(index)
    } else invalid.push(typeof token === 'object' ? JSON.stringify(token) : String(token))
  }
  // 旧版复选框会将无效引用写成NaN；已有明确有效附件时只清理该历史标记。
  return { indexes, invalid: indexes.length && (attachments.length === 1 || indexes.length === attachments.length) ? invalid.filter(s => s !== 'NaN') : invalid }
}

export function normalizeAttachmentParams(params, order = {}) {
  const next = { ...params }
  for (const key of ['materialFiles', 'reportFiles', 'callFile', 'kbFile', 'bundleFile']) {
    if (empty(next[key])) continue
    const refs = resolveAttachmentRefs(next[key], order.attachments || [])
    const multiple = ['materialFiles', 'reportFiles'].includes(key)
    if (!refs.invalid.length && (multiple || refs.indexes.length === 1)) next[key] = refs.indexes.join(',')
  }
  return next
}
export function orderPeriodDates(period) {
  const { start, end } = readPeriod(period)
  try { validateDateRange(start, end); return [start, end] } catch { return [] }
}
export function operationDefaults(kind, order = {}) {
  const spec = GD_OPERATIONS[kind]
  if (!spec) return {}
  const text = [order.requirements, order.remarks].filter(v => !empty(v)).join('\n备注：')
  const [periodStart, periodEnd] = orderPeriodDates(order.period)
  const candidate = { tenantId: order.tenant_id, botId: order.bot_id,
    periodStart, periodEnd,
    needNote: text, brief: text, requirementBrief: text, remarks: text }
  const near = text.match(/(?:最近|近)\s*(\d+)\s*天/)
  if (near && +near[1] >= 1 && +near[1] <= 366) candidate.days = +near[1]
  const inbound = /呼入|来电/.test(text), outbound = /外呼|呼出/.test(text)
  if (['inbound','outbound'].includes(order.call_direction)) candidate.table = order.call_direction
  else if (inbound !== outbound) candidate.table = inbound ? 'inbound' : 'outbound'
  if (/未(?:外呼|呼出|呼入|产生通话)|尚未(?:外呼|呼出|呼入)/.test(text)) candidate.mode = 'draft'
  else if (/已(?:经)?(?:外呼|呼出|呼入)|已有通话/.test(text)) candidate.mode = 'called'
  if (kind === 'xj') {
    if (order.media === '语音' && candidate.table === 'inbound') candidate.templateId = /余杭/.test(text) ? 'yuhang-shebao' : 'voice-inbound'
    else if (order.media === '语音') candidate.templateId = 'saas-general'
    else if (order.media === '文本') candidate.templateId = 'text-project'
  }
  if (kind === 'ao' && !candidate.days) candidate.days = 7
  if (!periodStart && !periodEnd && candidate.days) { const range=recentDateRange(candidate.days);candidate.periodStart=range.start;candidate.periodEnd=range.end }
  if (kind === 'prompt') candidate.templateBotId = '6411520'
  if (kind === 'xs') candidate.perKb = 5
  const attachments = Array.isArray(order.attachments) ? order.attachments : []
  const uniqueFile = re => { const matches = attachments.flatMap((a,i) => re.test(a.name || '') ? [i] : []); return matches.length === 1 ? matches[0] : undefined }
  candidate.callFile = uniqueFile(/(?:通话|录音|calls?).*\.(?:csv|xlsx?|jsonl|zip)$/i)
  candidate.kbFile = uniqueFile(/(?:知识库|knowledge|kb).*\.(?:csv|xlsx?)$/i)
  candidate.bundleFile = uniqueFile(/(?:话术|bundle).*\.zip$/i)
  if (!empty(candidate.callFile)) candidate.callSource = 'upload'
  else if (candidate.periodStart || candidate.days) candidate.callSource = 'fetch'
  if (['prompt','ao'].includes(kind)) {
    const files = attachments.flatMap((a,i) => /\.(?:txt|md|json|csv|xlsx?|docx|pdf|xmind)$/i.test(a.name || '') ? [i] : [])
    if (files.length) candidate.materialFiles = files.join(',')
  }
  return Object.fromEntries(spec.fields.filter(f => !empty(candidate[f.key])).map(f => [f.key, candidate[f.key]]))
}
// 只补齐缺失项；基础信息变更时，仅同步仍与旧基础信息一致的字段，保留单项覆盖及上游bot引用。
export function inheritOperation(op, order, previousOrder) {
  const params = normalizeAttachmentParams(op.params || {}, order), defaults = operationDefaults(op.kind, order)
  const previous = previousOrder ? operationDefaults(op.kind, previousOrder) : {}
  if (['saas','zj','ao'].includes(op.kind) && params.callSource!=='upload' && !(op.kind==='ao'&&params.mode==='draft') && !orderPeriodDates(order.period).length && !params.periodStart && !params.periodEnd && Number.isInteger(+params.days) && +params.days>=1 && +params.days<=366) {
    const range=recentDateRange(+params.days+(op.kind==='ao'?0:1));params.periodStart=range.start;params.periodEnd=range.end
  }
  for (const key of new Set([...Object.keys(defaults), ...Object.keys(previous)])) {
    if (['periodStart','periodEnd'].includes(key) && (params.callSource==='upload' || op.kind==='ao'&&params.mode==='draft')) continue
    if (!empty(previous[key]) && String(params[key]) === String(previous[key])) {
      if (empty(defaults[key])) delete params[key]
      else params[key] = defaults[key]
    } else if (empty(params[key]) && !empty(defaults[key])) params[key] = defaults[key]
  }

  return { ...op, params }
}
export function inheritPlan(plan, order, previousOrder) {
  const operations = (plan.operations || []).map(op => inheritOperation(op, order, previousOrder))
  const prompts = operations.filter(op => op.selected && op.kind === 'prompt')
  for (const op of operations) {
    if (empty(op.params.botId) && ['xs', 'zj', 'ao'].includes(op.kind) && prompts.length === 1) op.params.botId = `@${prompts[0].id}.botId`
    const ref = String(op.params.botId || '').match(/^@([\w-]+)\.botId$/)
    if (ref && prompts.some(p => p.id === ref[1]) && ref[1] !== op.id) op.dependsOn = [...new Set([...(op.dependsOn || []), ref[1]])]
    if (empty(op.params.callSource) && ['zj', 'saas'].includes(op.kind)) {
      if (!empty(op.params.callFile)) op.params.callSource = 'upload'
      else if (!empty(op.params.tenantId) && !empty(op.params.days)) op.params.callSource = 'fetch'
    }
  }
  for (const op of operations) {
    if (!['xj','zj','saas','ao'].includes(op.kind) || !empty(op.params.table)) continue
    const directions = [...new Set(operations.filter(up => up.selected && op.dependsOn?.includes(up.id)).map(up => up.params.table).filter(v => ['inbound','outbound'].includes(v)))]
    if (directions.length === 1) op.params.table = directions[0]
  }
  return { ...plan, operations }
}

// 人工交付按操作类型提供最少必要信息，文件上传与产物链接可二选一。
export const GD_MANUAL_DELIVERY = {
  prompt: { fields: [['botId','交付Bot ID','例如：6634220']], required: ['botId'] },
  flow: { fields: [['botId','交付Bot ID','例如：6634220'],['artifactUrl','流程图或话术包链接','也可在下方上传文件']], required: ['botId'] },
  kw: { fields: [['artifactUrl','知识库／关键词文件链接','也可在下方上传Excel']], artifact: true },
  xs: { fields: [['botId','目标Bot ID（可选）','例如：6634220'],['artifactUrl','相似问知识库文件链接','也可在下方上传Excel']], artifact: true },
  xj: { fields: [['artifactUrl','巡检报告链接','也可在下方上传Word或PDF']], artifact: true },
  zj: { fields: [['botId','质检Bot ID','例如：6634220'],['artifactUrl','质检报告链接','也可在下方上传报告']], required: ['botId'], artifact: true },
  ao: { fields: [['botId','优化后Bot ID','例如：6634220'],['artifactUrl','优化说明或报告链接（可选）','也可上传优化记录']], required: ['botId'] },
  saas: { fields: [['botId','优化后Bot ID','例如：6634220'],['artifactUrl','巡检／优化报告链接','也可上传报告']], required: ['botId'], artifact: true },
  private: { fields: [['botId','交付Bot ID（可选）','例如：6634220'],['artifactUrl','优化话术包或报告链接','也可上传ZIP或报告']], artifact: true },
  lt: { fields: [['objectId','创建的分支／知识库ID','例如：64020'],['sceneId','导入的场景ID','例如：659'],['artifactUrl','查看链接（可选）','可填写配置页面链接']], required: ['objectId','sceneId'] },
}
export function safeDeliveryHref(value) {
  const text = String(value || '').trim()
  if (!text || /[\u0000-\u0020\\]/.test(text)) return ''
  if (/^\/(?!\/)/.test(text)) return text
  try { const u = new URL(text); return ['http:','https:'].includes(u.protocol) && !u.username && !u.password ? u.href : '' } catch { return '' }
}
export function validateManualDelivery(kind, raw, files = []) {
  const spec = GD_MANUAL_DELIVERY[kind]
  if (!spec) throw new Error('请选择交付的操作类型')
  const out = { detail: String(raw?.detail || '').trim().slice(0,10000) }
  if (!out.detail) throw new Error('请说明完成内容，例如：已制作燃气接待流程，Bot 6634220，可按附件用例验收')
  for (const [key,label] of spec.fields) {
    out[key] = String(raw?.[key] || '').trim()
    if (spec.required?.includes(key) && !out[key]) throw new Error(`请填写${label}，例如：${key==='sceneId'?'659':key==='objectId'?'64020':'6634220'}`)
    if (['botId','sceneId','objectId'].includes(key) && out[key] && !/^[1-9]\d{0,17}$/.test(out[key])) throw new Error(`${label}应为有效数字编号，请勿填写名称或网页地址`)
    if (key==='artifactUrl' && out[key] && !safeDeliveryHref(out[key])) throw new Error('产物链接需为有效的http或https地址，也可直接上传交付文件')
  }
  if (spec.artifact && !out.artifactUrl && !files.length) throw new Error('请提供交付文件或产物链接，例如：上传巡检报告.docx，或粘贴飞书文档链接')
  return out
}
