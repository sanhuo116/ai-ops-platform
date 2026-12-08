#!/usr/bin/env python3
"""文本项目通用巡检报告生成器（chatbot-xjbg 泛化版）。

原 skill 自带脚本 generate_tianjin_weekly_report.py 是针对「天津河北分局」一次性
写死的成品（含位图化版式与 19 处硬编码地名/数字）。本脚本保留其配色与版式规范
（references/report_spec.md），把全部业务内容改为 JSON 驱动，适配任意政务文本
客服/聊天机器人项目。

用法：
    python3 generate_text_project_report.py --data metrics.json --output 报告.docx \
        [--logo logo.png] [--asset-dir 图表目录]

数据 JSON 结构见 references/data-schema.md。
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

SKILL_ROOT = Path(__file__).resolve().parents[1]

# ---- 版式与配色（沿用原报告规范 report_spec.md） ----
NAVY = "1F3A5F"
BLUE = "D8EAF6"
PALE_BLUE = "F2F9FF"
PALE_GREEN = "E9F5E9"
PALE_YELLOW = "FFF4CC"
GRAY = "66717D"
TEXT = "2B3440"
LIGHT_BORDER = "B7C9D6"
DEFAULT_FONT = "Songti SC"

TITLE_PINK = "#E2586F"
CHART_BLUE = "#4A83F6"
CHART_TEAL = "#48BAA3"
CHART_ORANGE = "#F6AF5D"
CHART_GREEN = "#53B495"
CHART_RED = "#F0807F"
CHART_GRAY = "#C9D2DB"


def font(size: int, bold: bool = False):
    candidates = [
        "/System/Library/Fonts/Supplemental/Songti.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
    ]
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size, index=1 if bold else 0)
            except Exception:
                continue
    return ImageFont.load_default()


# ---------------- Python-docx 排版助手 ----------------
def set_run_font(run, size=10.5, bold=False, color=TEXT, name=DEFAULT_FONT) -> None:
    run.font.name = name
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), name)


def clear_paragraph(paragraph) -> None:
    for child in list(paragraph._p):
        if child.tag != qn("w:pPr"):
            paragraph._p.remove(child)


def set_para(paragraph, text, size=10.5, bold=False, color=TEXT,
             align=WD_ALIGN_PARAGRAPH.LEFT, first_line=True, before=0, after=6,
             line=1.45, name=DEFAULT_FONT) -> None:
    clear_paragraph(paragraph)
    paragraph.alignment = align
    fmt = paragraph.paragraph_format
    fmt.space_before = Pt(before)
    fmt.space_after = Pt(after)
    fmt.line_spacing = line
    fmt.first_line_indent = Pt(size * 2) if first_line else Pt(0)
    run = paragraph.add_run(str(text))
    set_run_font(run, size, bold, color, name)


def add_body(doc, text, first_line=True, after=6):
    p = doc.add_paragraph()
    set_para(p, text, size=10.5, first_line=first_line, after=after)
    return p


def add_heading(doc, text, level=1):
    p = doc.add_paragraph()
    if level == 1:
        set_para(p, text, size=14, bold=True, color=NAVY, first_line=False, before=14, after=8)
    else:
        set_para(p, text, size=11.5, bold=True, color=NAVY, first_line=False, before=10, after=6)
    return p


def add_caption(doc, text):
    p = doc.add_paragraph()
    set_para(p, text, size=9, color=GRAY, align=WD_ALIGN_PARAGRAPH.CENTER,
             first_line=False, before=4, after=10)


def add_image(doc, path: Path, width_cm=15.8, caption=None):
    doc.add_picture(str(path), width=Cm(width_cm))
    doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
    if caption:
        add_caption(doc, caption)


def set_cell_shading(cell, fill: str) -> None:
    tcpr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tcpr.append(shd)


def set_cell_border(cell, color=LIGHT_BORDER, sz="6") -> None:
    tcpr = cell._tc.get_or_add_tcPr()
    borders = OxmlElement("w:tcBorders")
    for edge in ("top", "left", "bottom", "right"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), sz)
        el.set(qn("w:color"), color)
        borders.append(el)
    tcpr.append(borders)


def set_cell_margins(cell, top=90, start=120, bottom=90, end=120) -> None:
    tcpr = cell._tc.get_or_add_tcPr()
    mar = OxmlElement("w:tcMar")
    for tag, val in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        el = OxmlElement(f"w:{tag}")
        el.set(qn("w:w"), str(val))
        el.set(qn("w:type"), "dxa")
        mar.append(el)
    tcpr.append(mar)


def add_table(doc, headers, rows, widths_cm, header_fill=BLUE):
    table = doc.add_table(rows=1, cols=len(headers))
    table.alignment = 1
    table.autofit = False
    for i, (head, width) in enumerate(zip(headers, widths_cm)):
        cell = table.rows[0].cells[i]
        cell.width = Cm(width)
        set_cell_shading(cell, header_fill)
        set_cell_border(cell)
        set_cell_margins(cell)
        set_para(cell.paragraphs[0], head, size=9.5, bold=True, color=NAVY,
                 align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False, after=0, line=1.2)
    for r_index, row in enumerate(rows):
        cells = table.add_row().cells
        for i, (value, width) in enumerate(zip(row, widths_cm)):
            cell = cells[i]
            cell.width = Cm(width)
            set_cell_border(cell)
            set_cell_margins(cell)
            if r_index % 2 == 1:
                set_cell_shading(cell, PALE_BLUE)
            set_para(cell.paragraphs[0], value, size=9, align=WD_ALIGN_PARAGRAPH.CENTER,
                     first_line=False, after=0, line=1.2)
    return table


def add_case_table(doc, headers, cases, widths_cm, header_fill):
    """案例表：序号 / 场景 / 截图 / 表现 / 动作。截图缺失时给出说明而非留空。"""
    table = doc.add_table(rows=1, cols=len(headers))
    table.alignment = 1
    table.autofit = False
    for i, (head, width) in enumerate(zip(headers, widths_cm)):
        cell = table.rows[0].cells[i]
        cell.width = Cm(width)
        set_cell_shading(cell, header_fill)
        set_cell_border(cell)
        set_cell_margins(cell)
        set_para(cell.paragraphs[0], head, size=9.5, bold=True, color=NAVY,
                 align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False, after=0, line=1.2)
    for case in cases:
        cells = table.add_row().cells
        for i, width in enumerate(widths_cm):
            cells[i].width = Cm(width)
            set_cell_border(cells[i])
            set_cell_margins(cells[i])
        set_para(cells[0].paragraphs[0], case.get("no", ""), size=9,
                 align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False, after=0, line=1.2)
        set_para(cells[1].paragraphs[0], case.get("scene", ""), size=9,
                 align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False, after=0, line=1.2)
        image_path = case.get("image")
        if image_path and Path(image_path).exists():
            p = cells[2].paragraphs[0]
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.add_run().add_picture(str(image_path), width=Cm(4.4))
        else:
            set_para(cells[2].paragraphs[0], case.get("note", "本期无截图"), size=8.5,
                     color=GRAY, align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False, after=0, line=1.2)
        set_para(cells[3].paragraphs[0], case.get("finding", ""), size=8.5,
                 first_line=False, after=0, line=1.3)
        set_para(cells[4].paragraphs[0], case.get("action", ""), size=8.5,
                 first_line=False, after=0, line=1.3)
    return table


# ---------------- 图表（复用原报告配色，数据驱动） ----------------
def draw_dashboard(path: Path, data: dict):
    title = f"{data['project_name']} AI 文本机器人运行概况"
    metrics = data["summary_cards"]
    daily = data["daily_sessions"]

    width, height = 1600, 960
    im = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(im)
    draw.text((60, 36), title, fill="#1F3A5F", font=font(42, True))

    fills = ["#E7F0F8", "#E5F4F1", "#FFF1D9", "#FBE9E7"]
    card_w, card_h, gap = 350, 150, 28
    for i, card in enumerate(metrics[:4]):
        x = 60 + i * (card_w + gap)
        draw.rounded_rectangle((x, 115, x + card_w, 115 + card_h), radius=8,
                               fill=fills[i % len(fills)], outline="#B5C1CC", width=2)
        draw.text((x + 28, 140), card["label"], fill="#1F3A5F", font=font(23))
        draw.text((x + 28, 186), f"{card['value']:,}", fill="#1F3A5F", font=font(40, True))

    x0, y0, x1, y1 = 80, 380, 1510, 790
    draw.text((x0, 315), "每日会话量", fill="#1F3A5F", font=font(23))
    values = list(daily.values())
    if values:
        peak = max(values)
        top_tick = max(50, int(peak / 50 + 1) * 50)
        for tick in range(0, top_tick + 1, max(10, top_tick // 4)):
            y = y1 - (y1 - y0) * tick / top_tick
            draw.line((x0, y, x1, y), fill="#D7E0E8", width=2)
            draw.text((x0 - 55, y - 12), str(tick), fill="#777777", font=font(19))
        points = []
        n = len(values)
        for i, val in enumerate(values):
            x = x0 + i * (x1 - x0) / max(1, n - 1)
            y = y1 - (y1 - y0) * val / top_tick
            points.append((x, y))
        if len(points) > 1:
            draw.line(points, fill=CHART_BLUE, width=5, joint="curve")
        for i, (x, y) in enumerate(points):
            draw.ellipse((x - 6, y - 6, x + 6, y + 6), fill=CHART_BLUE)
            if i in {0, n // 3, 2 * n // 3, n - 1}:
                draw.text((x - 14, y - 36), str(values[i]), fill="#1F3A5F", font=font(19))
        keys = list(daily.keys())
        step = max(1, n // 9)
        for i in range(0, n, step):
            x = x0 + i * (x1 - x0) / max(1, n - 1)
            draw.text((x - 20, y1 + 18), keys[i], fill="#777777", font=font(19))
    draw.text((60, 875), data["period_label"], fill="#777777", font=font(19))
    im.save(path)


def draw_distribution(path: Path, data: dict):
    panels = data["distribution_panels"]
    width, height = 1600, 940
    im = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(im)
    draw.text((60, 36), "会话识别方式与回复标签分布", fill="#1F3A5F", font=font(38, True))

    palette = [CHART_BLUE, CHART_TEAL, CHART_ORANGE, CHART_GRAY, CHART_RED]
    positions = [60, 830]
    for idx, panel in enumerate(panels[:2]):
        px = positions[idx]
        draw.text((px, 130), panel["title"], fill="#1F3A5F", font=font(24))
        items = panel["items"]
        total = sum(v for _, v in items) or 1
        cx, cy, radius, inner = px + 230, 435, 170, 78
        start = -90
        for j, (label, value) in enumerate(items):
            angle = value / total * 360
            draw.pieslice((cx - radius, cy - radius, cx + radius, cy + radius),
                          start, start + angle, fill=palette[j % len(palette)],
                          outline="white", width=3)
            start += angle
        draw.ellipse((cx - inner, cy - inner, cx + inner, cy + inner), fill="white")
        draw.text((cx, cy - 12), f"{total:,}", fill="#1F3A5F", font=font(24), anchor="mm")
        draw.text((cx, cy + 28), "条会话", fill="#777777", font=font(20), anchor="mm")
        ly = 210
        for j, (label, value) in enumerate(items):
            draw.rounded_rectangle((px + 430, ly + 4, px + 454, ly + 28), radius=4,
                                   fill=palette[j % len(palette)])
            draw.text((px + 470, ly), label, fill="#2B3440", font=font(20))
            draw.text((px + 610, ly), f"{value:,}  ({value / total * 100:.1f}%)",
                      fill="#66717D", font=font(20))
            ly += 65
    im.save(path)


# ---------------- 报告构建 ----------------
def build(data: dict, output: Path, asset_dir: Path, logo: Path | None):
    asset_dir.mkdir(parents=True, exist_ok=True)
    dashboard = asset_dir / "dashboard.png"
    distribution = asset_dir / "distribution.png"
    draw_dashboard(dashboard, data)
    draw_distribution(distribution, data)

    project = data["project_name"]
    period = data["period_label"]
    totals = data["totals"]

    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = Cm(21.0), Cm(29.7)
    section.left_margin = section.right_margin = Cm(3.18)
    section.top_margin = section.bottom_margin = Cm(2.54)
    if logo and Path(logo).exists():
        hp = section.header.paragraphs[0]
        hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        hp.add_run().add_picture(str(logo), width=Cm(1.35))
    fp = section.footer.paragraphs[0]
    set_para(fp, f"{project} AI运营巡检报告", size=8.5, color=GRAY,
             align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False, after=0, line=1.0)

    p = doc.add_paragraph()
    set_para(p, f"“{project}”AI巡检报告", size=22, bold=True, color=NAVY,
             align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False, before=28, after=12, line=1.1)
    p = doc.add_paragraph()
    set_para(p, f"{period}  AI文本机器人运营与巡检报告", size=12, color=TEXT,
             align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False, after=20, line=1.15)
    add_body(
        doc,
        f"以下是{period}{project}AI文本机器人的运营巡检报告。本期对{totals['sessions']:,}条会话逐条查看，"
        f"并从咨询数据、会话明细、线上优化动作和优秀案例四个维度进行分析。",
        after=10,
    )

    add_heading(doc, "一、咨询数据分析")
    add_heading(doc, "咨询情况", level=2)
    add_image(doc, dashboard, caption=f"图1  {project}AI文本机器人本期运行概况")
    for para in data["narrative"]["consultation"]:
        add_body(doc, para)

    add_heading(doc, "二、会话明细分析")
    add_heading(doc, "会话识别与回复标签", level=2)
    add_image(doc, distribution, caption="图2  本期会话识别方式与回复标签分布")
    add_body(doc, data["narrative"]["distribution"], after=8)
    add_table(doc, ["指标", "数量", "占比", "分析说明"],
              [(r["label"], f"{r['value']:,}", r["ratio"], r["note"]) for r in data["detail_rows"]],
              [3.5, 2.7, 2.7, 7.0])
    add_caption(doc, "表1  本期会话明细关键指标")

    add_heading(doc, "三、待优化案例与线上优化AI动作")
    add_body(doc, data["narrative"]["issue_intro"], after=8)
    add_case_table(doc, ["序号", "问题场景", "案例截图", "问题表现", "优化动作"],
                   data["issue_cases"], [1.2, 3.1, 5.0, 5.4, 5.4], PALE_YELLOW)
    add_caption(doc, "表2  本期典型待优化案例")
    add_body(doc, data["narrative"]["issue_action"], after=8)

    add_heading(doc, "四、本期优秀案例")
    add_body(doc, data["narrative"]["good_intro"], after=8)
    add_case_table(doc, ["序号", "业务场景", "案例截图", "优秀表现", "可复用动作"],
                   data["good_cases"], [1.2, 3.1, 5.0, 5.4, 5.4], PALE_GREEN)
    add_caption(doc, "表3  本期优秀案例")

    add_heading(doc, "五、后续优化重点")
    add_body(doc, "围绕本期巡检结果，下一阶段确定以下AI训练与运营动作：", first_line=False, after=6)
    for item in data["next_actions"]:
        add_body(doc, item, first_line=False, after=4)

    doc.core_properties.title = f"{project}AI巡检报告（{period}）"
    doc.core_properties.subject = "AI文本机器人运营与会话巡检报告"
    doc.core_properties.author = "AI Operations Team"
    doc.save(output)
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path, help="指标与文案 JSON")
    parser.add_argument("--output", required=True, type=Path, help="输出 DOCX 路径")
    parser.add_argument("--asset-dir", type=Path, default=None, help="图表中间产物目录")
    parser.add_argument("--logo", type=Path, default=SKILL_ROOT / "assets" / "logo.png")
    args = parser.parse_args()

    data = json.loads(args.data.read_text(encoding="utf-8"))
    required = ["project_name", "period_label", "totals", "summary_cards",
                "daily_sessions", "distribution_panels", "narrative",
                "detail_rows", "issue_cases", "good_cases", "next_actions"]
    missing = [k for k in required if k not in data]
    if missing:
        raise SystemExit(f"数据 JSON 缺少字段：{', '.join(missing)}")

    args.output.parent.mkdir(parents=True, exist_ok=True)
    asset_dir = args.asset_dir or (args.output.parent / f".{args.output.stem}_assets")
    build(data, args.output, asset_dir, args.logo)
    print(args.output)


if __name__ == "__main__":
    main()
