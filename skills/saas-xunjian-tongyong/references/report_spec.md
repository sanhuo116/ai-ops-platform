# SaaS巡检报告规范

## Data Field Mapping

Prefer exact headers, then map close variants:

| Logical field | Common headers |
|---|---|
| Call ID | `通话记录id`, `通话记录ID`, `call_id` |
| Script | `话术名称`, `活动名称`, `campaign`, `script` |
| Start time | `通话开始时间`, `开始时间`, `start_time` |
| End time | `通话结束时间`, `结束时间`, `end_time` |
| Status | `通话状态`, `呼叫状态`, `status` |
| Duration | `通话时长`, `时长`, `duration` |
| Transcript | `通话记录`, `通话内容`, `transcript` |
| Labels | `通话标签`, `标签`, `tags` |

## Metric Rules

1. Deduplicate by call ID before any aggregation.
2. Report the deduplicated count and the deduplication rule in client language.
3. Use answered calls as the denominator for duration distributions.
4. Show both full-volume connect rate and effective-call connect rate when unavailable statuses are present.
5. Treat labels as categorical results. Do not call label counts an accuracy rate without a ground-truth column.
6. Keep count/percentage denominators visible in prose or table headers.

## Case Rules

### 待优化案例

Select actual transcripts containing one or more of:

- Internal workflow/debug text exposed to the user.
- Repeated confirmation after a clear negative answer.
- Assistant, voicemail, or automated-response role confusion.
- Repeated “在吗”/“没听懂” loops.
- A branch that does not match the user's stated scenario.
- Duplicated warning content or incoherent closure.

Every case must contain:

- Scenario and script.
- Embedded transcript card with an explicit `通话记录ID：<原始ID>` field, duration, labels, and transcript excerpt.
- Exact observed behavior.
- Customer-facing impact.
- Concrete optimization action.
- The ID must be copied exactly from the source workbook and match the case transcript. Do not shorten the label to `通话ID`, omit the ID, or replace it with a row number. Exclude records with a missing source ID from the report's case sections.

### 优秀案例

Select actual transcripts showing:

- Clear user action such as deleting, blocking, leaving a group, refusing a transfer, or explicitly confirming understanding.
- AI response that matches the script and the user's state.
- Key safety guidance delivered without unnecessary branch expansion.
- A clear close with a hotline or police-station channel where appropriate.

Positive labels are supporting evidence, not a substitute for reading the transcript.
Apply the same required `通话记录ID` field and source-ID validation to every excellent case.

## Client-Facing Wording

Use:

- “本期纳入”
- “统计结果为”
- “明确发现”
- “已形成宣传闭环”
- “本期确定的优化动作”
- “标准化动作”

Do not use in report narration:

- “导出文件”
- “待复核”
- “建议优先复核”
- “可能”
- “不确定”
- “待验证”
- “持续跟踪”
- “排版优化模板”
