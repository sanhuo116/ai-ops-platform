// 工单与自动化共用的参数目录，必填规则由服务端再次校验。
const f = (key, label, type = 'text', options) => ({ key, label, type, options })
const bot = f('botId', '目标botID')
const tenant = f('tenantId', '数据租户ID')
const days = f('days', '取数天数', 'number')
const source = f('callSource', '通话来源', 'select', ['fetch', 'upload'])
const calls = f('callFile', '通话记录', 'file')
const direction = f('table', '通话方向', 'select', ['outbound', 'inbound'])
export const GD_OPERATIONS = {
  prompt: { label: 'prompt制作', module: 'Agent-demo生成', fields: [f('tenantName', '目标租户名称或ID'), f('needNote', '制作需求及业务规则', 'textarea'), f('materialFiles', '需求资料（可多选）'), f('templateBotId', '模板botID（默认6411520）')] },
  flow: { label: '规则版话术流程制作', module: '人工制作', manual: true, fields: [f('brief', '节点、分支、转接与交付要求', 'textarea')] },
  kw: { label: '规则版知识库制作', module: '批量关键词生成', fields: [f('questions', '标准问清单（每行一条；答案编写与导入由接收人审核）', 'textarea')] },
  xs: { label: '相似问版知识库制作', module: '批量相似问生成', fields: [tenant, bot, f('scene', '场景', 'select', ['wenlv','ranqi','yiyuan','shebao','fanzha','yibao','xinfang','yunyingshang','yinhang','other']), f('perKb', '每条生成数量', 'number'), f('kb', '知识库条目', 'textarea')] },
  xj: { label: '巡检报告产出', module: '巡检报告中心', fields: [f('tenantName', '租户名称'), f('templateId', '模板', 'select', ['saas-general','text-project','hangzhou-shebao','yuhang-shebao']), f('periodStart', '报告开始日期', 'date'), f('periodEnd', '报告结束日期', 'date'), tenant, f('periodYm', '自动取数月份yyyyMM（限完整单月；其他周期请上传对应数据）'), f('reportFiles', '报告材料（按选择顺序）'), f('metricsJson', '指标JSON', 'textarea'), f('remarks', '报告要求', 'textarea')] },
  zj: { label: 'prompt质检', module: 'Agent质检', fields: [bot, tenant, f('prompt', '提示词全文（或选择知识库附件）', 'textarea'), f('kbFile', '质检依据知识库', 'file'), source, days, direction, calls, f('customRules', '自定义质检规则', 'textarea')] },
  ao: { label: 'agent优化', module: 'Agent自动优化', fields: [bot, f('mode', '是否外呼', 'select', ['called','draft']), tenant, f('requirementBrief', '优化目标与验收标准', 'textarea'), f('materialFiles', '需求资料（可多选）')] },
  saas: { label: 'saas规则版话术优化', module: 'SaaS规则版话术优化', fields: [bot, tenant, source, days, direction, f('minDuration', '最短通话秒数（0不限制）', 'number'), calls] },
  private: { label: '私有化规则版话术优化', module: '私有化规则版话术优化', fields: [bot, calls, f('bundleFile', '话术包ZIP（与botID二选一）', 'file')] },
  lt: { label: '垒土创建', module: '垒土创建', fields: [f('kind', '类型', 'select', ['branch','question']), f('name', '分支或知识库名称'), f('sceneId', '目标场景ID', 'number'), f('question', '用户问句'), f('regex', '正则'), f('remark', '说明', 'textarea')] },
}
export const GD_STATUS_LABELS = { analyzing:'需求分析中', needs_info:'待补充材料', awaiting_scope:'待提交人确认', dispatching:'派发中', processing:'执行中', task_failed:'部分任务失败', awaiting_receiver:'待接收人确认', awaiting_acceptance:'待提交人验收', rework:'待返工', done:'完成', cancelled:'已取消', submitted:'已提交', received:'已接收', rejected:'已驳回' }
