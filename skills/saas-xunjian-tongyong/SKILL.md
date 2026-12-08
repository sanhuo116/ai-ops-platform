---
name: saas-xunjian-tongyong
description: Generate client-facing SaaS AI call-inspection reports from call-record Excel files and optional DOCX/brand assets. Use when Codex needs to analyze call volume, call status, duration, scripts, labels, transcripts, or produce updated charts, tables, 待优化案例, and 优秀案例 sections in a customer-ready DOCX report.
---

# SaaS通用巡检报告

Use this skill to turn raw AI call records into a complete, customer-facing inspection report. Keep the report factual and explicit: do not expose internal export terminology, review-status language, uncertainty, placeholders, or implementation notes.

## Workflow

### 1. Collect Inputs

Identify:

- Call-record `.xlsx` file.
- Customer name for the title, footer, and summary tables.
- Optional logo image.
- Optional prior DOCX only as a visual/layout reference; the bundled generator uses the standardized report structure.

Use the bundled runtime with `openpyxl`, `python-docx`, and `Pillow`.

### 2. Inspect and Normalize the Workbook

Read the first worksheet and confirm the presence of these logical fields, allowing minor header variations:

- Call ID.
- Script or campaign name.
- Start/end time.
- Call status.
- Call duration.
- Transcript.
- Call labels.

Deduplicate by call ID before calculating any metric. Count a repeated call ID once. Record the deduplicated count in the report as a data rule, without describing the source as an export file.

If a required field is absent, inspect the headers and map the closest available field. Do not silently invent a metric.

### 3. Calculate Report Metrics

Calculate from the deduplicated records:

- Total calls and calls by script.
- Counts and percentages by call status.
- Effective calls after excluding clearly unavailable statuses such as shutdown, powered-off, invalid number, or platform interception. State the exclusion rule in the report.
- Full-volume connect rate and effective-call connect rate.
- Average, median, bucketed, and threshold-based durations using answered calls.
- Transcript coverage.
- Label counts and percentages.

Treat labels such as `宣传成功`, `预警准确`, `疑似存在风险`, and `已被骗` as categorical labels. Report their counts as label statistics; never rewrite label counts as a human accuracy rate unless a ground-truth field is present.

### 4. Build Charts and Tables

Generate all visual assets from the current workbook:

- Script/campaign distribution.
- Call-status distribution.
- Answered-duration distribution.
- Script summary table.
- Call-status summary table.
- Label/persona analysis table.

Use the customer name in the report title, summary table title, footer, and document properties. Remove any previous customer's name and remove phrases such as “排版优化模板”.

### 5. Select Concrete Cases

Create both sections from actual transcript content:

- **待优化案例**: select clear instances of internal node leakage, repeated questioning after a clear denial, role confusion with assistants/voicemail, communication failure, wrong branch, duplicated warning, or abrupt/incoherent closure. Each case must include the actual transcript card, scenario, observed behavior, impact, and a concrete optimization action.
- **优秀案例**: select conversations with explicit user action or confirmation, scenario-matched AI response, complete key-risk reminder, and a clear closure. Prefer records with positive labels such as `宣传成功`, `预警准确`, `未被骗`, `已卸载`, or `自主识诈`, but verify the transcript itself.

Every case in both sections must have a non-empty source call ID. Show it as an explicit `通话记录ID：<原始ID>` field on the embedded transcript card; do not shorten the field label to `通话ID`, omit it, or substitute a row number. Verify each displayed ID against the source workbook. If the source record has no call ID, do not present it as a traceable case.

Do not hard-code call IDs from one customer. Select cases by transcript patterns, labels, script names, and explicit user confirmations. Keep cases in report order and preserve the original IDs exactly.

### 6. Use Customer-Facing Language

Write conclusions as direct facts and actions:

- Use “本期纳入”“明确发现”“统计结果为”“已形成”“本期确定的优化动作”.
- Avoid “导出文件”“待复核”“建议优先复核”“可能”“不确定”“待验证”“持续跟踪” in report narration.
- Use “优化动作”“处置动作”“标准化动作” instead of tentative recommendation labels.
- Keep uncertain wording that is part of a verbatim user transcript inside the transcript card only; do not use it as the report’s conclusion.

Preserve the established section structure:

1. 一、AI外呼诈骗类型分析
2. 二、外呼情况分析
3. 三、通话时长分析
4. 系统通话分析
5. 待优化案例
6. 优秀案例
7. 五、后续的AI智能度训练优化

### 7. Generate and Validate

Run:

```bash
python scripts/generate_report.py \
  --calls "/path/to/calls.xlsx" \
  --customer-name "客户名称" \
  --output "/path/to/customer-inspection-report.docx"
```

Optional:

```bash
--title "客户名称AI外呼巡检报告"
--logo "/path/to/logo.png"
--case-layout detailed   # 默认：5 列案例表，含通话卡片缩略图
--case-layout compact    # 精简：待优化用「通话记录id/问题/优化动作」，优秀用「通话记录id/备注」
--skip-case "关键词"     # 按场景关键词跳过案例，逗号分隔；序号与引言条数自动重排
```

When the customer has a prior report, follow its layout: the summary block is a single
12-column table that stacks the date summary row and the call-status detail rows
(merged cells), the label table is 3 columns (`标签说明/出现次数/占总通话量`), and case
tables follow whichever variant the customer used (`detailed` or `compact`).

Then:

- Reopen the DOCX with `python-docx` and verify headings, table dimensions, key numbers, footer, and case count.
- Verify every pending and excellent case card visibly includes a non-empty `通话记录ID` field matching its source record.
- Run `unzip -t` on the DOCX.
- Convert to PDF with headless LibreOffice and inspect that charts and case cards are present.
- Search the final text for forbidden internal phrases and previous customer names.

## Bundled Resources

- `scripts/generate_report.py`: parameterized report generator.
- `scripts/report_helpers.py`: DOCX formatting and table helpers.
- `assets/logo.png`: default 百应 logo used when no customer logo is supplied.
- `references/report_spec.md`: data fields, metric definitions, case-selection rules, and customer-facing wording rules.

## 通话标签统计（2026-11 模板定稿口径）

> **已废弃的旧口径**：早期版本因数据源 `track_result` 只有风险等级、没有受骗语义，
> 曾用 `scripts/fraud_tag.py` 从通话文本推断「已受骗/未受骗/需关注/未接通」四分类。
> **2026-11 起不再使用该口径**，改为直接统计数据源的 `call_tags`（DLC 字段，多值，全角分号 `；` 分隔）。

「系统通话分析」一节必须按下列规则出表：

| 项目 | 规则 |
|---|---|
| 数据字段 | 优先 `call_tags`；导出时 SQL 必须 `SELECT ... call_tags ...`，不要取 `track_result` |
| 表头 | `通话标签` / `通话量（次）` / `占已标注通话（%）` |
| 展示标签 | 已被骗、未被骗、已报警、未报警、宣传成功、重点已宣传、预警准确、自主识诈、非诈骗、疑似存在风险、高危群众（命中才展示） |
| 占比分母 | **已标注通话数**（`call_tags` 非空的通话数），不是全部通话数 |
| 合计行 | 标签写 `已标注通话合计`，值填已标注通话数，占比列填 `—` |
| 表题 | `表3  通话标签（系统标签）分析` |

**关键口径**：`call_tags` 是多值字段，一条通话可同时命中多个标签（如 `宣传成功；未被骗；预警准确`），
因此各标签通话量之和**大于**已标注通话数，占比之和**不等于** 100%。合计行绝不能写「合计 / 100.0%」，
否则会得出错误结论。

表前叙述固定为：

> 受骗状态方面，已被骗N条、未被骗N条；报警情况方面，已报警N条、未报警N条；宣传结果方面，宣传成功N条、预警准确N条、非诈骗N条、疑似存在风险N条。标签仅覆盖已生成标签的通话，未生成标签的通话不计入占比分母。

表后结论固定为：

> 本期系统标签明确记录语音助手挂机N条、质疑是机器人N条、在忙N条；本期确定的优化动作聚焦于无有效对话识别退出、机器人身份自证与拉黑拦截处理，以及宣传结果标签的回传完整性。

## 模板文案规则（2026-11 定稿）

外呼巡检报告统一按以下文案规范生成，勿再引入旧措辞：

1. **话术类型不含供应商/制作人后缀与项目前缀**。由 `call_type_label()` 清洗：
   `通用劝阻（垒土）`→`通用劝阻`、`大额取现【岚夕】`→`大额取现`、
   `青田宣防-虚假投资理财`→`虚假投资理财`、`青田分局-购买黄金+取现`→`购买黄金+取现`。
2. **「一、AI外呼诈骗类型分析」开篇不写「共纳入 N 类话术记录」**，
   固定为：`本期累计纳入{N}条独立通话记录。其中{top4话术}。`
3. **时长分析结尾不加评价性后缀**。段落以「…其中{区间}区间条数最多，为{N}条；」结束，
   不再追加「时长分布用于描述通话时长，不单独作为宣防完成度判断依据」。
4. **标签段不写覆盖率与多值说明前缀**。直接从「受骗状态方面…」开始，
   「标签仅覆盖已生成标签的通话…」只作为末句保留。

## Transcript format

Call transcripts arrive either as a JSON array string (`'["0000:AI:…","0001:ME:…"]'`)
or as newline-separated text with four-digit turn prefixes (`0000:AI:…`). Both are
normalized before turn parsing, so role detection works without pre-cleaning the workbook.
