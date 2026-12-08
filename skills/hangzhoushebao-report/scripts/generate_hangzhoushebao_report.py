#!/usr/bin/env python3
"""Update a standard Hangzhou social-security monthly DOCX report."""

from copy import deepcopy
import argparse
import json
import os
from pathlib import Path
import zipfile

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt
from PIL import Image


def set_east_asia_font(run, font_name="Hiragino Sans GB"):
    rpr = run._r.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    rfonts.set(qn("w:eastAsia"), font_name)


def copy_font(source, target):
    target.bold = source.bold
    target.italic = source.italic
    target.underline = source.underline
    target.font.name = source.font.name
    if source.font.size:
        target.font.size = Pt(source.font.size.pt)
    if source.font.color and source.font.color.rgb:
        target.font.color.rgb = source.font.color.rgb
    set_east_asia_font(target)


def replace_paragraph(paragraph, text, bold_prefix=None):
    sources = list(paragraph.runs)
    normal = sources[1] if len(sources) > 1 else (sources[0] if sources else None)
    bold = sources[0] if sources else normal
    paragraph.clear()
    if bold_prefix is None:
        run = paragraph.add_run(text)
        if normal:
            copy_font(normal, run)
        else:
            set_east_asia_font(run)
        return
    prefix, suffix = bold_prefix
    run = paragraph.add_run(prefix)
    if bold:
        copy_font(bold, run)
    run.bold = True
    run = paragraph.add_run(suffix)
    if normal:
        copy_font(normal, run)
    else:
        set_east_asia_font(run)
    run.bold = False


def set_cell_text(cell, text, template_cell):
    source = next(
        (run for paragraph in template_cell.paragraphs for run in paragraph.runs),
        None,
    )
    cell.text = ""
    run = cell.paragraphs[0].add_run(str(text))
    if source:
        copy_font(source, run)
    else:
        set_east_asia_font(run)


def update_table(table, rows):
    if not rows:
        return
    template_left = table.cell(1, 0)
    template_right = table.cell(1, 1)
    while len(table.rows) < len(rows) + 1:
        table._tbl.append(deepcopy(table.rows[-1]._tr))
    while len(table.rows) > len(rows) + 1:
        table._tbl.remove(table.rows[-1]._tr)
    for index, (name, count) in enumerate(rows, start=1):
        set_cell_text(table.rows[index].cells[0], name, template_left)
        set_cell_text(table.rows[index].cells[1], count, template_right)


def replace_media(docx_path, image_paths):
    temp_path = docx_path.with_suffix(".media.tmp.docx")
    with zipfile.ZipFile(docx_path, "r") as source, zipfile.ZipFile(
        temp_path, "w", compression=zipfile.ZIP_DEFLATED
    ) as target:
        replacements = {
            f"word/media/image{index}.png": path.read_bytes()
            for index, path in enumerate(image_paths, start=1)
        }
        for info in source.infolist():
            data = replacements.get(info.filename, source.read(info.filename))
            target.writestr(info, data)
    os.replace(temp_path, docx_path)


def update_image_heights(docx_path, image_paths):
    document = Document(docx_path)
    for shape, image_path in zip(document.inline_shapes, image_paths):
        with Image.open(image_path) as image:
            shape.height = int(shape.width * image.height / image.width)
    document.save(docx_path)


def remove_trailing_empty_paragraphs(document):
    while document.paragraphs and not document.paragraphs[-1].text.strip():
        element = document.paragraphs[-1]._element
        element.getparent().remove(element)


def build_text(data):
    year = data["year"]
    month = data["month"]
    period_label = data.get("period_label", f"{month}月份")
    period_sentence = data.get("period_sentence", f"{year}年{month}月")
    date_display = data.get(
        "date_display",
        f"（{str(year)[-2:]}年{month}月1日-{month}月{data['last_day']}日）",
    )
    reception = data["reception_total"]
    consultation = data["consultation_total"]
    recognized = data.get("intent_recognized")
    unrecognized = data.get("intent_unrecognized")
    silent = data.get("silent_fallback")
    rate = data.get("intent_rate")
    if rate is None and recognized is not None:
        rate = recognized / consultation * 100
    rate_text = f"{rate:.1f}%" if rate is not None else "未提供"
    service_heading = data.get("service_heading", "转人工分析。")
    service_body = data.get(
        "service_body",
        f"{data['service_label']}相关咨询{data['service_count']}条，占接待量约{data['service_share']:.1f}%，是本月最高频匹配项。",
    )
    if recognized is not None and unrecognized is not None and silent is not None:
        intent_text = (
            f"{period_label}共处理咨询量{consultation}次，其中识别到用户意图{recognized}次，"
            f"识别率约{rate_text}；未识别{unrecognized}次，另有静默或兜底{silent}次。"
        )
    elif recognized is not None and unrecognized is not None:
        intent_text = (
            f"{period_label}共处理咨询量{consultation}次，其中识别到用户意图{recognized}次，"
            f"识别率约{rate_text}；未识别（含静默与兜底）{unrecognized}次，"
            f"占咨询量约{unrecognized / consultation * 100:.2f}%。"
        )
    else:
        intent_text = f"{period_label}截图未提供完整的AI意图识别统计，暂不对该指标作判断。"
    summary = f"总体咨询情况。{period_sentence}，“杭州社保”智能机器人接待的会话总数达{reception}次，处理咨询量达{consultation}次。"
    if data.get("source_note"):
        summary += data["source_note"]
    return {
        "title": f"杭州社保智能接待{period_label}数据分析报告",
        "date": date_display,
        "intro": f"以下是{period_sentence}“杭州社保”智能AI接待的数据分析汇报，我们将从咨询数据分析、会话明细分析以及线上优化动作五个维度进行深入分析，以确保我们的AI模型更加精准、可靠，同时也反映AI线上实际运行情况。",
        "summary": summary,
        "intent": f"当前AI意图识别情况。{intent_text}",
        "consultation_range": (
            f"当前咨询量分析。{period_label}每日咨询量有如下特征："
            f"周末咨询量在{data['weekend_consult_range']}之间波动，"
            f"工作日咨询量在{data['weekday_consult_range']}之间波动。"
        ),
        "scenario": f"会话场景分析。{period_sentence}市民关心的问题包括{data['top_topics']}等相关业务。",
        "service": f"{service_heading}{service_body}",
        "service_heading": service_heading,
        "weekly": f"接待高峰时间分析。{period_label}线上问题咨询高峰主要集中在工作日，周末咨询量明显下降；{data['weekly_peak']}。",
        "hourly": f"3、接待时段分析。AI接待时段主要集中在{data['hour_peak']}。",
        "optimization": data.get(
            "optimization_text",
            f"通过{period_label}巡检发现，当前AI仍有部分用户意图未能识别，"
            f"{period_label}未识别意图{unrecognized}条，另有静默或兜底{silent}条。"
            "后续我们将通过以下措施持续优化此问题："
            if unrecognized is not None and silent is not None
            else f"通过{period_label}巡检发现，当前AI在部分知识库的识别上仍存在优化空间。后续我们将通过以下措施持续优化此问题："
        ),
        "heading_consultation": f"杭州社保{period_label}咨询情况",
        "heading_sessions": f"杭州社保{period_label}会话数分布",
        "heading_questions": f"杭州社保{period_label}咨询量分布",
        "heading_topics": f"{period_label}市民关心的问题",
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--template", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--image", action="append", required=True, type=Path)
    args = parser.parse_args()
    if len(args.image) != 7:
        parser.error("--image must be supplied exactly seven times")

    data = json.loads(args.data.read_text(encoding="utf-8"))
    data.setdefault(
        "service_share",
        data["service_count"] / data["reception_total"] * 100,
    )
    document = Document(args.template)
    text = build_text(data)

    paragraphs = document.paragraphs
    replace_paragraph(paragraphs[0], text["title"])
    replace_paragraph(paragraphs[1], text["date"])
    replace_paragraph(paragraphs[2], text["intro"])
    replace_paragraph(paragraphs[6], text["heading_consultation"])
    replace_paragraph(paragraphs[8], text["heading_sessions"])
    replace_paragraph(paragraphs[10], text["heading_questions"])
    replace_paragraph(paragraphs[11], text["summary"], ("总体咨询情况。", text["summary"][len("总体咨询情况。"):]))
    replace_paragraph(paragraphs[12], text["intent"], ("当前AI意图识别情况。", text["intent"][len("当前AI意图识别情况。"):]))
    replace_paragraph(paragraphs[13], text["consultation_range"], ("当前咨询量分析。", text["consultation_range"][len("当前咨询量分析。"):]))
    replace_paragraph(paragraphs[15], text["heading_topics"])
    replace_paragraph(paragraphs[17], text["scenario"], ("会话场景分析。", text["scenario"][len("会话场景分析。"):]))
    replace_paragraph(
        paragraphs[18],
        text["service"],
        (text["service_heading"], text["service"][len(text["service_heading"]):]),
    )
    replace_paragraph(paragraphs[19], text["weekly"], ("接待高峰时间分析。", text["weekly"][len("接待高峰时间分析。"):]))
    replace_paragraph(paragraphs[21], text["hourly"], ("3、接待时段分析。", text["hourly"][len("3、接待时段分析。"):]))
    replace_paragraph(paragraphs[24], text["optimization"])
    replace_paragraph(paragraphs[25], "日常巡检打标市民日常咨询问题；")
    replace_paragraph(paragraphs[26], "将AI未识别的案例进行泛化；")
    replace_paragraph(paragraphs[27], "泛化语料喂入模型进行训练；")

    update_table(document.tables[0], data.get("business_rows", []))
    remove_trailing_empty_paragraphs(document)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    document.save(args.output)
    replace_media(args.output, args.image)
    update_image_heights(args.output, args.image)
    replace_media(args.output, args.image)
    print(args.output)


if __name__ == "__main__":
    main()
