---
name: inbound-inspection-report
description: 按租户ID、Bot ID和日历起止日期，对呼入通话全量取数、结合线上提示词与知识库逐通归类咨询事项，复核优秀和待优化案例，给出下一月计划，交付Word及PDF。用于呼入通用巡检和余杭社保呼入报告。
---

# 呼入全量语义巡检报告

在本项目仓库内运行。输入租户ID、Bot ID、起止日期（中国时间，包含首尾日），可选上传一通一行且标明AI/用户角色的Excel或CSV。自动取数只读，不修改Bot或业务数据。发布本项目的授权不代表可以修改目标Bot配置。

## 运行

平台入口：巡检报告中心 → 呼入巡检 → 通用模板或余杭社保。两个模板以及历史显式呼入任务都调用 `server/inboundreport.mjs`，接入工单时复用已填写的租户、Bot和日期。呼入需要Bot ID，才能核对相应配置。

独立执行时依次运行（路径相对仓库，Python使用项目 `data/runtime/venv/bin/python`）：

1. `skills/voiceagent-evidence-driven-optimizer/scripts/planet.py export <BOT> --environment prod --out <work>/baseline-prod`
2. `skills/inbound-inspection-report/scripts/extract.py --tenant <TENANT> --bot <BOT> --start <YYYY-MM-DD> --end <YYYY-MM-DD> --out <work>/evidence`
3. `node skills/inbound-inspection-report/scripts/review.mjs <work>`
4. `node skills/inbound-inspection-report/scripts/refine.mjs <work>`（其他事项偏多时重读细分）
5. `node skills/inbound-inspection-report/scripts/finalize.mjs <work>`
6. `skills/inbound-inspection-report/scripts/report.py --work <work> --out <output> --title <客户名> --start <YYYY-MM-DD> --end <YYYY-MM-DD>`

Python路径置于每条Python脚本命令之前。不要把客户原文、配置、凭据或数据文件提交Git；技能代码不包含特定租户答案。凭据沿用qushu-xunjian系统凭据库及项目LLM适配层。PDF需可执行的LibreOffice无头转换器，可设置 `AIOPS_SOFFICE`，项目优先使用Codex运行时中内置的转换器。

## 证据与统计口径

- 取数复用 `qushu-xunjian` 客户端，仅使用 `dwd_call_inbound_instance_sh_di`、`dwd_call_byrobotprod_inbound_instance_log_di`。实例限定company_id、robot_def_id和dt；日志限定这些实例ID，并延伸至次日或实际结束日以覆盖跨午夜。逐日实例COUNT、全部日志COUNT与明细分别对账；不抽样，不因无数据切换外呼表。
- 保留SQL、DLC任务ID、原始实例、逐轮日志、来源SHA256。读取完整线上prod提示词与全部知识答案，核对Bot所属租户。记录抓取时间；当前配置不等于历史月份生效版本。历史与当前差异只能标注改进线索，不能直接判定当时违规。
- 日志start_time为相对毫秒。部分AI回复在通话结束后补录、偏移为0；这种记录不具有可靠跨角色顺序，保留原日志ID顺序并标记，不将所有0偏移AI内容放在开场，不凭空穿插双方发言。角色人工客服不能变成用户。
- 通话总数按实例ID去重；接听仅取finish_status=0。时长汇总duration、ai_duration、cs_duration；不以end_time-start_time替代完整时长。转人工状态0无转接、1成功、2失败，未知单列；转接话术不证明成功。转接尝试率分母全部呼入，转接成功率分母成功+失败。未转接不等于解决，转接成功不等于人工解决。
- 每通完整阅读并只归一个主要事项；多问题按主诉，避免重复计算。仅要求人工但没说明业务、无明确诉求和无正文独立统计。咨询前十来自具名的明确业务类别，“其他明确事项”单列计数且不参与具体事项排名，列出全部呼入和明确事项两种分母；不得以抽样类别分布代替全量。“其他明确事项”达到20通且占明确业务10%时，完善分类目录并重读这部分及受影响既有类别的完整通话细分。

## 案例与计划

逐通分析结果先作为候选，二次阅读全文和配置复核。引文必须为原角色/原政策的连续原文，程序校验ID、角色和来源位置。会话与政策引用均由模型选择原文片段编号、程序直接带入原文，不让模型抄写或改写。报告脱敏个人手机号。

优秀案例目标4例：AI完整解决全部核心需求，且用户明确认可；普通“嗯”“好”、沉默、挂机或转人工均不能单独证明达标。没有充分证据时写实际例数及缺口，不凑数。转人工状态未知时不能断言无转接。

待优化目标2例：需求未解决、与当前口径差异、明确不满AI等；区分不满政策价格与不满AI。合理转人工不是缺陷。列通话ID、用户原诉求、AI原答、当前配置原文与ID、具体影响和改进措施；两例不外推整体错误率。

下一月计划须绑定两例问题，说明实施动作、周次及可验证验收用例/指标。不要虚构政策、预期收益或声称已经修改Bot。外部正式政策需管理员核实；报告记录证据冲突，不替管理方裁决。

## 交付与恢复

交付同内容DOCX与PDF，展示场景、基础指标、咨询前十、4例优秀、2例待优化、下一月计划及数据限制。生成后渲染并检查所有页面，确认引文、分母和计数。两种文件必须同时生成后才将平台任务标记成功。

查询及语义分析按输入指纹保存断点；重试只复用同SQL/同配置/同通话原文的成功结果。数量不齐、截断、引用不符、配置串租户或PDF失败时显式失败，保留已完成证据，不能返回伪造的成功报告。案例不足应明确披露。上传数据未提供的字段保持未知，也不能声称已与数仓全量对账。
