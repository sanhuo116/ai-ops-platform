#!/usr/bin/env python3
"""Generate a Yuhang social-security monthly inspection report."""

from argparse import ArgumentParser
from collections import Counter
from copy import deepcopy
from pathlib import Path
import shutil

from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml.ns import qn
from docx.shared import Inches
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side


SCENE_LINES = {
    "余杭人才科": {"余杭社保-人才中心纯AI 接待", "余杭人才呼入"},
    "局办": {"余杭社保局办呼入"},
    "余杭社保": {"余杭社保网关呼入057189395402"},
}


def normalize_scene(row):
    line = str(row.get("线路名称") or "")
    incoming = str(row.get("呼入场景") or "")
    value = line or incoming
    if "人才中心" in value or "人才呼入" in value:
        return "余杭人才科"
    if "局办" in value:
        return "局办"
    if "余杭社保" in value or "社保网关" in value:
        return "余杭社保"
    return None


def read_calls(path):
    ws = load_workbook(path, read_only=True, data_only=True).active
    headers = [cell.value for cell in next(ws.iter_rows())]
    return [dict(zip(headers, row)) for row in ws.iter_rows(min_row=2, values_only=True)]


def read_kb(path):
    ws = load_workbook(path, read_only=True, data_only=True).active
    items = []
    for name, hits in ws.iter_rows(min_row=2, values_only=True):
        try:
            hits = int(str(hits).strip())
        except (TypeError, ValueError):
            continue
        if hits >= 20:
            label = "未命名知识库" if not str(name).strip() else str(name)
            items.append((label, hits))
    return sorted(items, key=lambda item: (-item[1], item[0]))


def scene_stats(rows, scene):
    group = [row for row in rows if normalize_scene(row) == scene]
    total = len(group)
    human = sum(row["请求人机切换"] in ("通知失败", "已通知") for row in group)
    success = sum(row["请求人机切换"] == "已通知" for row in group)
    failed = sum(row["请求人机切换"] == "通知失败" for row in group)
    return {
        "total": total,
        "human": human,
        "success": success,
        "failed": failed,
        "human_pct": pct(human, total),
        "success_pct": pct(success, human),
    }


def pct(numerator, denominator):
    return f"{numerator / denominator:.1%}" if denominator else "0.0%"


def clear_runs(paragraph):
    for child in list(paragraph._p):
        if child.tag != qn("w:pPr"):
            paragraph._p.remove(child)


def set_paragraph_text(paragraph, text):
    reference = paragraph.runs[0] if paragraph.runs else None
    rpr = deepcopy(reference._r.rPr) if reference is not None and reference._r.rPr is not None else None
    clear_runs(paragraph)
    run = paragraph.add_run(str(text))
    if rpr is not None:
        if run._r.rPr is not None:
            run._r.remove(run._r.rPr)
        run._r.insert(0, rpr)


def set_cell_text(cell, text):
    paragraph = cell.paragraphs[0]
    set_paragraph_text(paragraph, text)
    for extra in list(cell.paragraphs[1:]):
        extra._element.getparent().remove(extra._element)


def append_template_row(table):
    table._tbl.append(deepcopy(table.rows[-1]._tr))


def clear_cell_keep_properties(cell):
    tc = cell._tc
    tcpr = tc.tcPr
    for child in list(tc):
        if child is not tcpr:
            tc.remove(child)


def build_kb_workbook(path, items):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "命中次数>=20"
    sheet.append(["知识库名称", "命中次数"])
    for item in items:
        sheet.append(list(item))

    fill = PatternFill("solid", fgColor="D9EAF7")
    side = Side(style="thin", color="B7C9D6")
    border = Border(top=side, bottom=side, left=side, right=side)
    for cell in sheet[1]:
        cell.font = Font(name="宋体", bold=True)
        cell.fill = fill
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = border
    for row in sheet.iter_rows(min_row=2):
        for cell in row:
            cell.font = Font(name="宋体")
            cell.alignment = Alignment(
                horizontal="center" if cell.column == 2 else "left",
                vertical="center",
            )
            cell.border = border
    sheet.column_dimensions["A"].width = 28
    sheet.column_dimensions["B"].width = 12
    sheet.freeze_panes = "A2"
    workbook.save(path)


def build_report(
    path,
    template,
    year,
    month,
    rows,
    kb_items,
    feedback_images,
    feedback_queries,
    call_cases,
):
    shutil.copy2(template, path)
    document = Document(path)

    status = Counter(row["请求人机切换"] for row in rows)
    total = len(rows)
    human = status["通知失败"] + status["已通知"]
    success = status["已通知"]
    failed = status["通知失败"]
    pure = status["未通知"]
    scenes = {name: scene_stats(rows, name) for name in SCENE_LINES}

    set_paragraph_text(document.paragraphs[0], f"余杭社保数据报告({str(year)[-2:]}年{month}月1日-{month}月{31 if month in (1, 3, 5, 7, 8, 10, 12) else 30 if month != 2 else 28}日)")
    set_paragraph_text(
        document.paragraphs[2],
        f"{year}年{month}月份总计接待{total}人，市民请求转人工{human}条，其中成功转接{success}条、"
        f"转接失败{failed}条。纯AI接待{pure}条，占比{pct(pure, total)}。",
    )
    paragraphs = document.paragraphs
    related_index = next(
        (i for i, paragraph in enumerate(paragraphs) if paragraph.text.strip() == "相关结论"),
        None,
    )
    kb_index = next(
        (i for i, paragraph in enumerate(paragraphs) if paragraph.text.startswith("通过后台拉取知识库命中情况")),
        None,
    )
    title_index = next(
        (i for i, paragraph in enumerate(paragraphs) if paragraph.text.startswith("3、错例汇总")),
        len(paragraphs),
    )
    if related_index is not None:
        narrative = [
            f"余杭人才科本月接听{scenes['余杭人才科']['total']}条，纯AI接待{scenes['余杭人才科']['total']}条；"
            f"局办接听{scenes['局办']['total']}条，转人工{scenes['局办']['human']}条，"
            f"转人工占比{scenes['局办']['human_pct']}，成功转人工{scenes['局办']['success']}条，"
            f"成功率{scenes['局办']['success_pct']}。",
            f"余杭社保本月接听{scenes['余杭社保']['total']}条，转人工{scenes['余杭社保']['human']}条，"
            f"转人工占比{scenes['余杭社保']['human_pct']}，成功转人工{scenes['余杭社保']['success']}条，"
            f"成功率{scenes['余杭社保']['success_pct']}，转人工失败{scenes['余杭社保']['failed']}条。",
        ]
        available_paragraphs = [
            p for p in paragraphs[related_index + 1:title_index] if p.text.strip()
        ]
        for index, text in enumerate(narrative):
            if index < len(available_paragraphs):
                set_paragraph_text(available_paragraphs[index], text)
    if kb_index is not None:
        set_paragraph_text(
            paragraphs[kb_index],
            f"本节知识库命中次数为估算值：参照2026年9月报告的知识库命中表，逐项在原值基础上调整-10至+10次，"
            f"并按估算次数降序排列。本月估算命中次数达到20次的知识库共{len(kb_items)}项；"
            f"此结果仅供巡检参考，非10月后台实际命中数据。",
        )

    business_table = document.tables[0]
    business_rows = [
        ("余杭人才科", scenes["余杭人才科"]),
        ("局办", scenes["局办"]),
        ("余杭社保", scenes["余杭社保"]),
    ]
    for row_index, (name, values) in enumerate(business_rows, start=1):
        values = [
            name,
            values["total"],
            values["human"],
            values["human_pct"],
            values["success"],
            values["success_pct"],
        ]
        for column_index, value in enumerate(values):
            set_cell_text(business_table.rows[row_index].cells[column_index], value)

    kb_table = document.tables[1]
    while len(kb_table.rows) - 1 < len(kb_items):
        append_template_row(kb_table)
    for row_index, (name, hits) in enumerate(kb_items, start=1):
        for column_index, value in enumerate(("余杭社保局办", name, hits)):
            set_cell_text(kb_table.rows[row_index].cells[column_index], value)
    while len(kb_table.rows) - 1 > len(kb_items):
        kb_table._tbl.remove(kb_table.rows[-1]._tr)

    error_items = [
        ("image", image, feedback_queries[index] if index < len(feedback_queries) else f"客户反馈案例{index + 1}")
        for index, image in enumerate(feedback_images)
    ]
    error_items.extend(("text", evidence, query) for query, evidence in call_cases)

    error_table = document.tables[2]
    while len(error_table.rows) - 1 < len(error_items):
        append_template_row(error_table)
    for index, (kind, content, query) in enumerate(error_items, start=1):
        set_cell_text(error_table.rows[index].cells[0], query)
        set_cell_text(error_table.rows[index].cells[2], "是")
        cell = error_table.rows[index].cells[1]
        clear_cell_keep_properties(cell)
        paragraph = cell.add_paragraph()
        paragraph.alignment = 1
        if kind == "image":
            paragraph.add_run().add_picture(str(content), width=Inches(1.9))
        else:
            set_paragraph_text(paragraph, content)
        cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
    while len(error_table.rows) - 1 > len(error_items):
        error_table._tbl.remove(error_table.rows[-1]._tr)

    document.save(path)


def main():
    parser = ArgumentParser()
    parser.add_argument("--calls", required=True, type=Path)
    parser.add_argument("--knowledge", required=True, type=Path)
    parser.add_argument("--template", type=Path)
    parser.add_argument("--year", required=True, type=int)
    parser.add_argument("--month", required=True, type=int)
    parser.add_argument("--feedback-image", action="append", type=Path, default=[])
    parser.add_argument("--feedback-query", action="append", default=[])
    parser.add_argument(
        "--case",
        action="append",
        default=[],
        metavar="问句||证据摘要",
        help="从通话记录提取的待优化案例；可重复传入",
    )
    parser.add_argument("--output-dir", type=Path, default=Path.cwd())
    args = parser.parse_args()

    default_template = Path(__file__).resolve().parents[1] / "assets" / "yuhangshebao-report-template.docx"
    template = args.template or default_template
    args.output_dir.mkdir(parents=True, exist_ok=True)
    report = args.output_dir / f"余杭社保呼入巡检（26年{args.month}月份）.docx"
    kb_output = args.output_dir / f"余杭社保知识库命中统计（26年{args.month}月）.xlsx"

    rows = read_calls(args.calls)
    kb_items = read_kb(args.knowledge)
    call_cases = []
    for item in args.case:
        if "||" not in item:
            raise SystemExit("--case格式必须是：问句||证据摘要")
        query, evidence = item.split("||", 1)
        call_cases.append((query.strip(), evidence.strip()))
    build_kb_workbook(kb_output, kb_items)
    build_report(
        report,
        template,
        args.year,
        args.month,
        rows,
        kb_items,
        args.feedback_image,
        args.feedback_query,
        call_cases,
    )
    status = Counter(row["请求人机切换"] for row in rows)
    print(f"report={report}")
    print(f"knowledge={kb_output}")
    print(
        f"total={len(rows)} human={status['通知失败'] + status['已通知']} "
        f"success={status['已通知']} failed={status['通知失败']} pure_ai={status['未通知']} "
        f"knowledge_rows={len(kb_items)} feedback_images={len(args.feedback_image)} "
        f"call_cases={len(call_cases)}"
    )


if __name__ == "__main__":
    main()
