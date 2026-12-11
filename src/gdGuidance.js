import { GD_OPERATIONS, resolveAttachmentRefs } from './gdOperationSpec.js'

const tips = {
 receiver: ['接收人', '在工单信息中选择负责交付的人。', '例如：三火或吉米。'],
 due_date: ['期望交付日期', '在工单信息中选择希望完成的日期。', '例如：2026-12-15。'],
 version: ['版本', '选择客户使用的部署版本。', '例如：使用线上平台选saas，客户独立部署选私有化。'],
 engine: ['引擎', '选择本次制作或处理的话术类型。', '例如：大模型Agent选agent，节点和正则话术选规则版。'],
 tenantName: ['目标租户', '填写本次交付所在的租户名称或ID；工单中已有的会自动带入。', '例如：公安saas测试账号，或租户ID 67966。'],
 tenantId: ['租户ID', '填写取数或制作所用租户的数字ID，已有信息会自动带入。', '例如：279220；不要填写租户名称。'],
 botId: ['botID', '填写需要处理的机器人编号；若依赖本单新建Agent，系统会自动关联。', '例如：6090720。'],
 templateBotId: ['模板botID', '使用数字编号；无需指定时可使用平台默认模板。', '例如：6411520。'],
 needNote: ['制作需求', '写清服务对象、要完成的事、重要规则和交付要求。', '例如：制作户籍咨询Agent，依据附件回答，无法确认时转人工，不承诺办理结果。'],
 brief: ['流程与交付说明', '说明开场、主要分支、转人工和结束条件。', '例如：开场询问需求→选择业务→回答问题→无法解答转人工。'],
 questions: ['标准问清单', '每行写一个用户可能提出的问题，单条不超过100字；可直接上传已有问答表让系统提取。', '例如：第一行“办理迁户需要什么材料”，第二行“在哪里办理”。'],
 scene: ['业务场景', '在操作参数中选择最接近的业务场景。', '例如：反诈咨询选反诈；没有对应场景选其他。'],
 perKb: ['每条生成数量', '填写每个标准问需要生成多少条相似问，范围1—50；平台默认5条。', '例如：填写5，表示每个标准问生成5种问法。'],
 kb: ['知识库条目', '在条目表格中填写标准问，可补充答案和分组；也可上传已有问答表重新分析。', '例如：标准问“办理需要多久”，答案填写客户确认的办理时限。'],
 prompt: ['质检依据', '提供当前话术提示词，或在“质检依据知识库”选择已上传的问答表，二选一即可。', '例如：上传包含“标准问、答案”两列的知识库.xlsx。'],
 kbFile: ['知识库附件', '选择已上传的知识库表格，表头包含标准问（或知识库名称）和答案。', '例如：知识库.xlsx，第一列“标准问”，第二列“答案”。'],
 callSource: ['通话来源', '选择让平台取数，还是使用你上传的通话记录。', '例如：已有记录文件选“上传记录”，需要从平台查询选“平台取数”。'],
 days: ['取数天数', '填写要查询最近多少天的通话，必须是1—366的整数。', '例如：填写3表示最近3天；不是填写日期。'],
 table: ['通话方向', '选择本次需要查询的是呼入还是外呼。', '例如：机器人主动拨打电话选外呼，用户打进来选呼入。'],
 callFile: ['通话记录附件', '在操作参数中选择已上传的通话记录；没有文件时在下方上传。', '例如：通话记录.xlsx；私有化也可使用通话记录.zip。'],
 mode: ['是否已有通话', '选择机器人是否已经产生过呼入或外呼通话，通话方向另行确认。', '例如：已上线有来电或外呼记录选“已有通话”，新制作待体验选“尚无通话”。'],
 requirementBrief: ['优化目标', '写清现有问题以及希望优化后的表现。', '例如：减少重复追问；遇到材料未覆盖的问题先澄清，再转人工。'],
 minDuration: ['最短通话秒数', '填写大于等于0的秒数；0表示不过滤通话时长。', '例如：填10，只分析至少10秒的通话。'],
 bundleFile: ['话术包附件', '选择已上传的话术包ZIP；如果不用话术包，请填写目标botID。', '例如：客户话术包.zip。'],
 kind: ['创建类型', '选择需要创建分支还是知识库。', '例如：增加流程路径选分支，增加问答条目选知识库。'],
 name: ['名称', '填写便于识别的分支或知识库名称。', '例如：户籍迁移材料咨询。'],
 sceneId: ['目标场景ID', '填写需要导入的场景数字编号；不清楚时可请接收人协助确认。', '例如：659；不能填写场景名称或0。'],
 question: ['问句或正则', '至少填写一句用户问法；已有匹配正则也可以填写正则。', '例如：迁户口需要什么材料。'],
 templateId: ['报告模板', '选择与业务对应的报告模板。', '例如：普通SaaS语音巡检选“语音SaaS通用”。'],
 periodStart: ['报告周期', '选择真实的开始和结束日期，开始不能晚于结束；支持跨月、跨年。', '例如：2026-11-28至2026-12-03，无需按整月拆分。'],
 periodEnd: ['报告结束日期', '选择真实存在、且不早于开始日期的结束日期；日期格式为年-月-日。', '例如：开始为2026-12-01，结束可选2026-12-09。'],
 materialFiles: ['需求材料', '在操作参数中核对关联材料；原文件已上传时，无需重复上传。', '例如：选择“需求说明.docx”和“知识库.xlsx”。'],
 reportFiles: ['报告材料', '在操作参数中选择报告需要的已上传材料。', '例如：通话记录.xlsx、知识库命中.xlsx。'],
 metricsJson: ['报告指标', '提供报告所需的统计指标文件，或请接收人协助填写指标数据。', '例如：包含通话总量、接通率等统计项的指标.json文件。'],
 customRules: ['自定义质检规则', '最多填写10条，每条包含规则名称和有效的触发规则；非必需时可以移除自定义规则。', '例如：规则名“不得保证结果”，触发词“保证成功”。'],
}
const fieldRules = [
 ['templateBotId',/模板botID/], ['botId',/botID/], ['tenantName',/缺少目标租户|缺少租户名称/], ['tenantId',/租户ID|取数租户/],
 ['needNote',/缺少制作需求/], ['brief',/流程与交付说明/], ['questions',/标准问清单|超过100字/], ['kb',/含title/], ['perKb',/每条生成数量/],
 ['prompt',/提示词或知识库依据/], ['callSource',/通话来源|fetch或upload/], ['days',/取数天数/], ['table',/呼入或外呼/],
 ['scene',/缺少业务场景/], ['mode',/是否外呼|是否已有通话/], ['requirementBrief',/优化目标/], ['minDuration',/最短通话秒数/], ['kind',/创建类型/], ['name',/缺少名称/], ['sceneId',/场景ID|目标场景/], ['question',/问句或正则/],
 ['templateId',/缺少报告模板/], ['periodStart',/开始日期|起止日期|报告月份/], ['periodEnd',/结束日期/], ['metricsJson',/指标JSON无效|文本模板/], ['reportFiles',/杭州模板|余杭模板/], ['customRules',/自定义规则/],
 ['kbFile',/知识库附件/], ['callFile',/通话记录.*附件|缺少通话记录/], ['bundleFile',/话术包.*附件/],
]

export function explainGaps(plan, order = {}) {
 const records = (plan.gaps || []).flatMap(message=>{const details=plan.gapDetails?.filter(d=>d.message===message);return details?.length?details:[{message}]})
 const result = []
 for (const record of records) {
  const message = String(record.message || '')
  const op = (plan.operations || []).find(o=>o.id===record.opId) || (plan.operations || []).find(o=>o.selected && message.startsWith(`${GD_OPERATIONS[o.kind]?.label}：`))
  let field, owner = 'submitter', title, reason, action, example
  const scope = op ? GD_OPERATIONS[op.kind]?.label || '操作' : '工单'
  const system = /附件.*(?:关联异常|不存在)|依赖项|引用须依赖|依赖存在循环|未知操作|请重新分析|重试需求分析|手工添加操作|No module named/.test(message)
  if (system) {
   owner='system'; title=/附件/.test(message)?'系统需要重新关联附件':'系统需要重新整理操作方案'
   reason='这是系统生成或关联参数的问题，当前不能下发，不需要你补填技术参数。'
   action='点击“重新分析需求”，系统将使用已保存的信息和附件重新整理；无需重复上传已有文件。'
   example='例如：已上传知识库.xlsx，系统应自动关联该文件，不需要填写附件编号。'
  } else if (/请至少选择一项操作/.test(message)) {
   owner=plan.operations?.length?'submitter':'system';title=plan.operations?.length?'请确认至少一项建议操作':'系统尚未生成建议操作'
   reason=plan.operations?.length?'当前所有建议都已取消，无法确定执行范围。':'需求分析未完成，当前不能下发。'
   action=plan.operations?.length?'在下方勾选需要执行的建议。':'点击“重新分析需求”，系统生成清单后再确认。'
   example='例如：制作供客户体验的Agent，确认“prompt制作”。'
  } else {
   const common = [['receiver',/请选择工单接收人/],['due_date',/期望交付日期/],['version',/请选择版本/],['engine',/请选择引擎/]].find(([,pattern])=>pattern.test(message))
   field=record.field || common?.[0] || GD_OPERATIONS[op?.kind]?.fields.find(f=>message.includes(`${f.label}取值不支持`))?.key || fieldRules.find(([,pattern])=>pattern.test(message))?.[0]
   if (!field && /材料|未提取|解析失败|容量|附件/.test(message)) field=op?.kind==='xj'?'reportFiles':'materialFiles'
   const tip=tips[field]
   if (tip) {
    title=`${scope}：${tip[0]}需要补充或调整`;reason=/缺少|需要提示词/.test(message)?'本次执行还需要这项信息，已填写在工单中的内容会自动带入。':'当前内容暂不符合执行要求，请按下方说明调整。';action=tip[1];example=tip[2]
   } else {
    owner='system';title='系统校验需要处理';reason='系统未能识别这条校验结果，当前不能下发。';action='请点击“重新分析需求”；如果仍出现，请将工单编号交给接收人排查。';example='已有需求和文件会保留，无需重新创建工单。'
   }
   if (/11000|超出.*容量|超过.*容量/.test(message)) {
    title=`${scope}：材料过长，需要一份重点摘要`;const selected=resolveAttachmentRefs(op?.params?.materialFiles,order.attachments||[]).indexes,names=(plan.materials||[]).filter(a=>selected.includes(a.index)&&a.textLength>0).map(a=>`《${a.name}》`);reason=`需求文字${names.length?'及关联材料'+names.join('、'):''}超过现有处理容量，直接执行可能遗漏业务规则。`
    action='上传一份“需求摘要.txt”或“需求摘要.docx”，重点列出业务目标、关键规则、例外和问答示例；在关联材料中使用摘要，总文字控制在11000字以内。'
    example='例如：目标是户籍咨询；需要核实哪些条件；遇到哪些情况转人工；再附3—5组典型问答。原始大文件仍保留。'
    if(op?.kind!=='prompt'){action='把材料按业务主题拆分成可读取的文件，或提供重点摘要后上传；每份文字不超过80000字，保留全部关键条件和例外。';example='例如：把综合资料拆成“办理条件.docx”“特殊情况.docx”，原始文件继续保留。'}
   } else if (/未自动理解|未提取到文字/.test(message)) {
    title=`${scope}：这份文件没有读出可用文字`;const name=order.attachments?.find(a=>message.includes(a.name))?.name;reason=`${name?'《'+name+'》':'文件'}已上传，但当前无法从中提取任务所需的内容。`
    action='在下方补充一份可复制文字的TXT、DOCX或表格，也可以在需求中直接写明关键规则。';example='例如：将扫描图中的办理条件复制到“需求说明.docx”后上传。'
   } else if (/材料解析失败/.test(message)) {
    title=`${scope}：这份文件暂时无法读取`;const name=order.attachments?.find(a=>message.includes(a.name))?.name;reason=`已收到${name?'《'+name+'》':'附件'}，但读取内容失败。`;action='先确认文件能正常打开，再另存为TXT、DOCX或普通XLSX后上传；原件不用删除。';example='例如：将旧版或加密表格另存为未加密的“知识库.xlsx”。'
   } else if (/杭州模板/.test(message)) {
    action='上传并关联指标数据、上月报告DOCX和7张图表。';example='例如：上月报告.docx、指标.json，以及图表1.png至图表7.png。'
   } else if (/余杭模板/.test(message)) {
    action='上传并关联两份表格：通话统计、知识库命中统计。';example='例如：通话记录.xlsx和知识库命中.xlsx。'
   }
  }
  const baseField = !op ? field : /缺少/.test(message) ? ({tenantId:'tenant_id',botId:'bot_id',tenantName:order.tenant_name?'tenant_name':'tenant_id'})[field] : undefined
  const target = owner==='submitter' && field ? baseField ? `gd-base-${baseField}` : op ? `gd-${op.id}-${field}` : `gd-base-${field}` : ''
  if(owner==='submitter'&&baseField){const tip=tips[({tenant_id:'tenantId',bot_id:'botId',tenant_name:'tenantName'})[baseField]||baseField];if(tip){title=`${tip[0]}需要补充（填写一次即可带入各操作）`;action=tip[1];example=tip[2];}}
  const issue={owner,opId:op?.id||'',field:field||'',title,reason,action,example,target}
  const key=owner==='submitter'&&target.startsWith('gd-base-')?target:[owner,op?.id||'',field||title].join(':')
  const previous=result.findIndex(item=>item.key===key)
  if(previous<0) result.push({...issue,key})
  else if(/11000/.test(message))result[previous]={...issue,key}
 }
 return result
}

export function gapSummary(plan, order) {
 return explainGaps(plan,order).map(i=>`${i.title}。${i.action} ${i.example}`).join('\n')
}
