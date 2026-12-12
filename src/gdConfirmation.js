import { explainGaps, gapSummary } from './gdGuidance.js'
import { GD_OPERATIONS } from './gdOperationSpec.js'

// 使用当前工单及方案展示五点理解，基础信息修改后立即同步，原始分析依据另行保留。
export function understandingPoints(plan, order) {
  const operations = plan.operations || []
  const materials = plan.materials || []
  const issues = explainGaps(plan,order), userIssues=issues.filter(i=>i.owner==='submitter'), systemIssues=issues.filter(i=>i.owner==='system')
  return [
    { number: '一', title: '需求目标', text: [order.requirements || '请补充需求与交付要求', [order.media, order.version, order.engine].filter(Boolean).join(' · '), order.call_direction && `通话方向：${order.call_direction==='inbound'?'呼入（用户打进来）':'呼出（机器人主动拨打）'}`, order.tenant_id && `租户ID：${order.tenant_id}`, order.bot_id && `botID：${order.bot_id}`, order.period && `周期：${order.period}`, order.remarks && `备注：${order.remarks}`].filter(Boolean).join('；') },
    { number: '二', title: '建议操作与依据', text: operations.length ? operations.map(o => `${GD_OPERATIONS[o.kind]?.label || o.kind}：${o.reason || '依据工单需求推荐，请核对下方参数'}${o.selected ? '' : '（暂不执行，可在下方确认纳入）'}`).join('\n') : '系统尚未生成有效操作清单，请重新分析需求；无需自行添加操作类型。' },
    { number: '三', title: '材料与信息流转', text: materials.length ? materials.map(a => `${a.name}${a.kbCount ? `（识别到${a.kbCount}条知识库）` : ''}${a.error ? '：文件已保留，读取问题及处理方式见下方说明' : '：已解析，关联材料会带入对应操作'}`).join('\n') : '已录入的租户、bot、周期及需求会直接带入对应操作；如需附件，请在下方补充。', warning: materials.some(a => a.error) },
    { number: '四', title: '待补充信息', text: issues.length ? [userIssues.length?`还需你补充${userIssues.length}项：${userIssues.map(i=>i.title).join('；')}。请按下方说明填写，每项附有示例。`:'',systemIssues.length?`另有${systemIssues.length}项系统问题，已单独说明，不需要补填技术参数。`:''].filter(Boolean).join('\n') : '当前方案信息已齐全，确认后系统会再次校验并下发。', warning: !!issues.length },
    { number: '五', title: '交付与确认流程', text: `接收人：${order.receiver || '待补充'}；期望交付：${order.due_date || '待补充'}。提交人确认操作范围后正式下发并启动自动化；全部完成后先由接收人检查，通过后再通知提交人验收。` },
  ]
}

// 选择下游时带入依赖；跳过上游时同步跳过依赖它的操作，避免要求用户手工编排。
export function selectOperation(operations, id, selected) {
  const affected = new Set([id])
  let changed = true
  while (changed) {
    changed = false
    for (const op of operations) {
      if (selected && affected.has(op.id)) {
        for (const dep of op.dependsOn || []) if (!affected.has(dep)) { affected.add(dep); changed = true }
      } else if (!selected && (op.dependsOn || []).some(dep => affected.has(dep)) && !affected.has(op.id)) {
        affected.add(op.id); changed = true
      }
    }
  }
  return operations.map(op => affected.has(op.id) ? { ...op, selected } : op)
}

// 一次确认包含保存和校验，始终使用服务端返回的新版本；材料不全时绝不派单。
export async function confirmProposedPlan({ dirty, order, save, confirm }) {
  const current = dirty ? await save() : order
  if (current.workflow.plan.gaps?.length) throw Error(gapSummary(current.workflow.plan,current))
  if (!current.workflow.plan.operations?.some(o => o.selected)) throw Error('请确认至少一项系统建议的操作')
  return confirm(current.workflow.revision)
}
