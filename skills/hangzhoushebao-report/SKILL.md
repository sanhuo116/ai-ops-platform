---
name: hangzhoushebao-report
description: Generate and update monthly Hangzhou social-security AI service reports from a prior-month DOCX template and current-month dashboard screenshots. Use when the user provides a previous report plus PNG/JPG screenshots and asks to extract metrics, replace charts, refresh narrative or tables, validate the DOCX, or deliver a same-format monthly report.
---

# Hangzhou Shebao Report

## Purpose

Produce a Chinese monthly data-analysis report for the Hangzhou social-security intelligent reception service. Preserve the prior report's layout, paragraph styles, table borders, image placement, and chapter order while replacing the month-specific content with the new screenshots and metrics.

Use the previous month's DOCX as the template unless the user explicitly provides another template. Do not carry forward old numerical claims that are not supported by the new screenshots.

## Inputs

Expect some or all of:

- Previous-month `.docx` report.
- Seven dashboard screenshots for the report's existing chart positions.
- An eighth screenshot containing a high-frequency business/match table, or a manually transcribed two-column list.
- Optional metric notes if a screenshot omits a label.

Call `load_workspace_dependencies` before document work and use its bundled Python, `python-docx`, Pillow, and `soffice` paths.

## Screenshot Mapping

For the standard six-month report template, map embedded chart screenshots in this order:

1. Overview cards: reception volume and consultation volume.
2. Average total rounds and effective average rounds.
3. Daily reception volume line chart.
4. Daily consultation volume line chart.
5. Donut charts: intent recognition, user question type, session type, single/multi-round.
6. Weekly distribution chart.
7. Hourly distribution chart.

The match-item table screenshot is an additional source image. Use it to populate the editable DOCX table rather than treating it as an eighth embedded chart.

The template may use a different paragraph/image order. Inspect the DOCX relationships and `inline_shapes` before editing; never assume an image filename from visual order without checking.

## Workflow

### 1. Inspect the template

Read:

- Non-empty paragraphs and their indexes.
- Table count, row count, column count, and cell text.
- Inline image count, image relationships, dimensions, and body order.
- Existing media filenames and image dimensions with `unzip` and Pillow.

Identify the title, date line, section headings, summary paragraphs, chart paragraphs, and high-frequency table. Keep the existing document structure.

### 2. Read and reconcile screenshot data

Extract exact card values and clearly labeled chart values. Use the chart totals as reconciliation checks:

- Sum daily reception values and compare with the reception card.
- Sum daily consultation values and compare with the consultation card.
- Compute percentages only after confirming the denominator.
- If a chart label is hidden but the total and all other daily values are available, infer the missing value from the total and disclose the inference in the delivery note.
- Do not invent transfer-success, transfer-failure, pure-AI, accuracy-sampling, or other metrics that are absent from the new materials.

Useful derived calculations:

- Intent recognition rate = recognized intent count / consultation volume.
- Unrecognized count and silent/fallback count should remain separate when the donut chart shows both.
- High-frequency match share = match-item count / reception volume, but describe it as “人工客服相关咨询” or “匹配项” unless the source explicitly defines it as a transfer count.
- For weekday/weekend ranges, map dates to the actual calendar month rather than guessing from the chart position.

### 3. Update text

Update at minimum:

- Report title and date range, using the exact month boundaries.
- Month labels in section headings and chart captions.
- Overall reception and consultation totals.
- The AI intent-recognition paragraph when the intent donut supplies counts.
- Consultation pattern paragraph with screenshot-supported weekday/weekend ranges.
- High-frequency question paragraph with the top business items.
- Peak-day/week and peak-hour paragraphs from the weekly/hourly charts.
- Optimization plan based on observed unrecognized, silent, fallback, or low-coverage signals.

Keep the narrative concise and evidence-based. Distinguish “人工客服相关咨询” from formal transfer metrics. If formal transfer success/failure data is not provided, say so in the delivery note rather than fabricating it.

### 4. Update the business table

Use the match-item screenshot or supplied list as the table source. Preserve source order unless the user asks for sorting. Replace all old data rows, append enough rows for the new list, and remove surplus rows. Clone an existing styled row at the XML level when adding rows so borders, shading, row height, and font formatting remain consistent.

Keep the standard columns:

| 业务知识 | 接待量 |
|---|---:|

### 5. Replace chart images

Copy the template to the output path before editing. Replace the actual blobs under `word/media/` while preserving the template's relationship IDs and inline image slots. Match each replacement image to the inspected slot, not merely to its filesystem sort order. Preserve the slot width and update height to the replacement image's aspect ratio when needed.

Do not embed the match-item table screenshot if the existing report represents that information as an editable DOCX table; use the screenshot to populate the table instead.

### 6. Validate the output

Run all applicable checks:

1. Read the output with `python-docx`; verify title, date, key numbers, table rows, and image count.
2. Run `unzip -t` on the DOCX.
3. Render with `soffice --headless --convert-to pdf` and check page count and visible image placement.
4. Treat missing Chinese fonts in the local render environment as a preview warning only; do not damage the original font settings to compensate.
5. Confirm that every screenshot intended for the report is embedded and that no old month-specific image remains.

## Reusable Script

Use [`scripts/generate_hangzhoushebao_report.py`](scripts/generate_hangzhoushebao_report.py) for the deterministic edit-and-replace step when the template follows the standard structure. Supply a JSON file for narrative metrics and exactly seven chart images in the mapping order above:

```bash
python scripts/generate_hangzhoushebao_report.py \
  --template "/path/to/上月报告.docx" \
  --output "/path/to/杭州社保26年7月份数据报告.docx" \
  --data "/path/to/july.json" \
  --image "/path/to/overview.png" \
  --image "/path/to/rounds.png" \
  --image "/path/to/daily-reception.png" \
  --image "/path/to/daily-consultation.png" \
  --image "/path/to/donuts.png" \
  --image "/path/to/weekly.png" \
  --image "/path/to/hourly.png"
```

Inspect the generated document and adapt the paragraph indexes or table logic manually if the template differs.

## Delivery

Return the output DOCX path and a compact summary of the extracted totals, derived metrics, table row count, screenshot count, and any inferred or unavailable metrics. Mention render/font warnings only when they occurred.
