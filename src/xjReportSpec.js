// 页面、工单和执行器共用的巡检契约。余杭保留模板ID以兼容历史任务，执行统一呼入流程。
const voiceInputs = { kind: 'calls', label: '通话记录', min: 1, desc: '自动取数或上传通话记录' }
export const XJ_TEMPLATES = {
  'voice-inbound': { name: '通用模板', scene: 'inbound', skill: 'inbound-inspection-report', taskName: '呼入巡检', ready: true, inputs: voiceInputs },
  'saas-general': { name: '通用模板', scene: 'outbound', skill: 'saas-xunjian-tongyong', taskName: '外呼巡检', ready: true, inputs: voiceInputs },
  'yuhang-shebao': { name: '余杭社保', scene: 'inbound', skill: 'inbound-inspection-report', taskName: '余杭社保呼入巡检', ready: true, inputs: voiceInputs },
  'text-project': { name: '通用模板', scene: 'text', skill: 'chatbot-xjbg', taskName: '文本项目巡检', ready: true, inputs: { kind: 'metrics-json+cases', label: '指标JSON + 案例截图（可选）', min: 1 } },
  'hangzhou-shebao': { name: '杭州社保', scene: 'text', skill: 'hangzhoushebao-report', taskName: '杭州社保巡检', ready: true, inputs: { kind: 'metrics-json+images', label: '指标JSON + 报告模板 + 7张截图', min: 2, needsTemplate: true, imageCount: 7 } },
}

export const isVoiceReport = id => XJ_TEMPLATES[id]?.inputs?.kind === 'calls'

export function reportDirection(id, direction) {
  if (!isVoiceReport(id)) return null
  // 旧saas-general允许显式呼入，兼容历史任务和已确认工单；新呼入模板锁定方向。
  if (XJ_TEMPLATES[id].scene === 'inbound') {
    if (direction && direction !== 'inbound') throw Error('呼入巡检模板仅支持呼入，请选择呼入或改用外呼模板')
    return 'inbound'
  }
  if (!['inbound', 'outbound'].includes(direction)) throw Error('请选择通话方向：呼入或外呼')
  return direction
}
